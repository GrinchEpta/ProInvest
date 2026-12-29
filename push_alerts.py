"""
ProInvest — Async Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID) & Multi-Stock Alerts Engine.

Supports up to 100 active alerts per client across NASDAQ & S&P 500 stocks/indices:
- price (Stock / Index price levels)
- rinsignal (★ RinSignal Pro non-repainting closed-candle entries)
- rsi (RSI 14 across 1m..1w)
- cci (CCI 20 across 1m..1w)
- vix (CBOE Volatility Index ^VIX threshold alerts)
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import struct
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import aiohttp
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils as asym_utils
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from analyzer import _format_px
from market_client import is_index_symbol, normalize_market, normalize_ticker

logger = logging.getLogger("push_alerts")

VALID_CHARTS = {"price", "rinsignal", "ribbon", "smartflow", "proai", "adx", "rsi", "cci", "vix"}
VALID_CONDITIONS = {
    "above", "below", "cross",
    "signal_both", "signal_long", "signal_short", "signal_div",
    "di_both", "di_bull", "di_bear",
    "trend_flip", "trend_strong_bull", "trend_strong_bear",
    "flow_both", "flow_buy", "flow_sell",
}
MAX_ALERTS_PER_CLIENT = 100
REPEAT_COOLDOWN_SEC = 60.0

CHART_LABELS_RU = {
    "price": "Цена",
    "rinsignal": "★ RinSignal Pro",
    "ribbon": "Trend Ribbon Pro",
    "smartflow": "🏛 Сделки юрлиц / Китов",
    "proai": "✦ ProAI Quant",
    "adx": "ADX (14) +DI/-DI",
    "rsi": "RSI (14)",
    "cci": "CCI (20)",
    "vix": "Индекс страха VIX",
}


def _norm_mkt(raw: Any) -> str:
    return normalize_market(str(raw or "nasdaq"))


def _norm_sym(raw: Any) -> str:
    return normalize_ticker(str(raw or "NVDA"))


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode(text + pad)


def format_alert_val(chart: str, val: float, symbol: str = "NVDA") -> str:
    if chart == "price":
        return _format_px(val, is_index=is_index_symbol(symbol))
    if chart == "vix":
        return f"{val:.2f}"
    return f"{val:.1f}"


class VapidKeyPair:
    """Manages ES256 (P-256) VAPID keys from env vars or persistent JSON file."""

    def __init__(self, store_path: Path) -> None:
        self.store_path = store_path
        self.private_key: ec.EllipticCurvePrivateKey
        self.public_key_b64: str
        self._load_or_generate()

    def _load_or_generate(self) -> None:
        env_priv = os.environ.get("VAPID_PRIVATE_KEY", "").strip()
        if env_priv:
            try:
                self.private_key = self._decode_private_key(env_priv)
                self.public_key_b64 = self._export_public_b64(self.private_key)
                logger.info("Loaded VAPID keypair from environment variable")
                return
            except Exception as exc:
                logger.warning("Invalid VAPID_PRIVATE_KEY env var (%s); falling back to file", exc)

        if self.store_path.exists():
            try:
                raw = json.loads(self.store_path.read_text(encoding="utf-8"))
                self.private_key = self._decode_private_key(raw["private_key"])
                self.public_key_b64 = self._export_public_b64(self.private_key)
                return
            except Exception as exc:
                logger.warning("Failed to read VAPID file (%s); regenerating", exc)

        self.private_key = ec.generate_private_key(ec.SECP256R1())
        priv_num = self.private_key.private_numbers().private_value
        priv_b64 = _b64url_encode(priv_num.to_bytes(32, "big"))
        self.public_key_b64 = self._export_public_b64(self.private_key)
        try:
            self.store_path.parent.mkdir(parents=True, exist_ok=True)
            self.store_path.write_text(
                json.dumps(
                    {
                        "private_key": priv_b64,
                        "public_key": self.public_key_b64,
                        "created_at": int(time.time()),
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )
            logger.info("Generated new VAPID keypair at %s", self.store_path)
        except Exception as exc:
            logger.warning("Could not persist VAPID keys: %s", exc)

    @staticmethod
    def _decode_private_key(raw_str: str) -> ec.EllipticCurvePrivateKey:
        if "BEGIN" in raw_str:
            key = serialization.load_pem_private_key(raw_str.encode("utf-8"), password=None)
            assert isinstance(key, ec.EllipticCurvePrivateKey)
            return key
        raw_bytes = _b64url_decode(raw_str)
        if len(raw_bytes) == 32:
            priv_int = int.from_bytes(raw_bytes, "big")
            return ec.derive_private_key(priv_int, ec.SECP256R1())
        key = serialization.load_der_private_key(raw_bytes, password=None)
        assert isinstance(key, ec.EllipticCurvePrivateKey)
        return key

    @staticmethod
    def _export_public_b64(priv: ec.EllipticCurvePrivateKey) -> str:
        pub_bytes = priv.public_key().public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        return _b64url_encode(pub_bytes)

    def build_auth_header(self, endpoint: str, subject: str = "mailto:alerts@proinvest.app") -> str:
        parsed = urlparse(endpoint)
        aud = f"{parsed.scheme}://{parsed.netloc}"
        header = _b64url_encode(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
        payload = _b64url_encode(
            json.dumps(
                {"aud": aud, "exp": int(time.time()) + 43200, "sub": subject},
                separators=(",", ":"),
            ).encode()
        )
        signing_input = f"{header}.{payload}".encode("ascii")
        der_sig = self.private_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
        r, s = asym_utils.decode_dss_signature(der_sig)
        raw_sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")
        jwt_token = f"{header}.{payload}.{_b64url_encode(raw_sig)}"
        return f"vapid t={jwt_token}, k={self.public_key_b64}"


def encrypt_webpush_payload(p256dh_b64: str, auth_b64: str, plaintext: bytes) -> bytes:
    """RFC 8291 (aes128gcm) content encryption for Web Push."""
    ua_pub_bytes = _b64url_decode(p256dh_b64)
    auth_secret = _b64url_decode(auth_b64)
    ua_pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_pub_bytes)

    as_priv = ec.generate_private_key(ec.SECP256R1())
    as_pub_bytes = as_priv.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    ecdh_secret = as_priv.exchange(ec.ECDH(), ua_pub)

    key_info = b"WebPush: info\x00" + ua_pub_bytes + as_pub_bytes
    ikm = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=auth_secret,
        info=key_info,
    ).derive(ecdh_secret)

    salt = os.urandom(16)
    cek = HKDF(
        algorithm=hashes.SHA256(),
        length=16,
        salt=salt,
        info=b"Content-Encoding: aes128gcm\x00",
    ).derive(ikm)
    nonce = HKDF(
        algorithm=hashes.SHA256(),
        length=12,
        salt=salt,
        info=b"Content-Encoding: nonce\x00",
    ).derive(ikm)

    ciphertext = AESGCM(cek).encrypt(nonce, plaintext + b"\x02", None)
    header = salt + struct.pack("!I", 4096) + bytes([len(as_pub_bytes)]) + as_pub_bytes
    return header + ciphertext


async def send_web_push(
    session: aiohttp.ClientSession,
    vapid: VapidKeyPair,
    subscription: dict[str, Any],
    payload: dict[str, Any],
) -> tuple[bool, int, str]:
    endpoint = str(subscription.get("endpoint") or "").strip()
    keys = subscription.get("keys") or {}
    p256dh = str(keys.get("p256dh") or "").strip()
    auth = str(keys.get("auth") or "").strip()
    if not endpoint or not p256dh or not auth:
        return False, 0, "Incomplete push subscription"

    try:
        plaintext = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        body = encrypt_webpush_payload(p256dh, auth, plaintext)
        headers = {
            "Authorization": vapid.build_auth_header(endpoint),
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": "86400",
            "Urgency": "high",
        }
        async with session.post(
            endpoint,
            data=body,
            headers=headers,
            timeout=aiohttp.ClientTimeout(total=10),
        ) as resp:
            if 200 <= resp.status < 300:
                return True, resp.status, ""
            txt = (await resp.text())[:180]
            return False, resp.status, txt or f"HTTP {resp.status}"
    except Exception as exc:
        return False, 0, str(exc)


class AlertManager:
    """Stores per-client alerts + push subscriptions and evaluates triggers across US equities."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self.vapid = VapidKeyPair(data_dir / "vapid_keys.json")
        self.store_path = data_dir / "alerts_store.json"
        self.clients: dict[str, dict[str, Any]] = {}
        self._last_values: dict[str, float] = {}
        self._session: aiohttp.ClientSession | None = None
        self._load_store()

    async def start(self) -> None:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession()

    async def stop(self) -> None:
        if self._session and not self._session.closed:
            await self._session.close()
        self._save_store()

    def _load_store(self) -> None:
        if not self.store_path.exists():
            return
        try:
            raw = json.loads(self.store_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                self.clients = raw
                logger.info("Loaded alerts store (%d clients)", len(self.clients))
        except Exception as exc:
            logger.warning("Failed to load alerts store: %s", exc)

    def _save_store(self) -> None:
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.store_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.clients, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.store_path)
        except Exception as exc:
            logger.warning("Failed to save alerts store: %s", exc)

    def _ensure_client(self, client_id: str) -> dict[str, Any]:
        cid = str(client_id or "").strip()[:80] or "default"
        if cid not in self.clients:
            self.clients[cid] = {"alerts": [], "subscriptions": [], "updated_at": time.time()}
        return self.clients[cid]

    def _sanitize_alert(self, raw: dict[str, Any]) -> dict[str, Any] | None:
        chart = str(raw.get("chart") or "price").strip().lower()
        if chart not in VALID_CHARTS:
            return None
        cond = str(raw.get("condition") or (
            "signal_both" if chart in ("rinsignal", "proai") else ("di_both" if chart == "adx" else "cross")
        )).strip().lower()
        if chart == "rinsignal":
            if cond not in ("signal_both", "signal_long", "signal_short", "signal_div"):
                cond = "signal_both"
            target = 0.0
        elif chart == "proai":
            if cond not in ("signal_both", "signal_long", "signal_short"):
                cond = "signal_both"
            try:
                target = float(raw.get("target") or 7.5)
            except (TypeError, ValueError):
                target = 7.5
            target = max(6.8, min(9.0, target))
        elif chart == "adx":
            if cond not in ("di_both", "di_bull", "di_bear"):
                cond = "di_both"
            target = 0.0
        elif chart == "ribbon":
            if cond not in ("trend_flip", "trend_strong_bull", "trend_strong_bear"):
                cond = "trend_flip"
            target = 0.0
        elif chart == "smartflow":
            if cond not in ("flow_both", "flow_buy", "flow_sell"):
                cond = "flow_both"
            target = 0.0
        else:
            if cond not in ("above", "below", "cross"):
                cond = "cross"
            try:
                target = float(raw.get("target"))
            except (TypeError, ValueError):
                return None
            if not (target == target):
                return None
        aid = str(raw.get("id") or f"al_{int(time.time() * 1000)}").strip()[:64]
        mkt = _norm_mkt(raw.get("market") or "nasdaq")
        sym = _norm_sym(raw.get("symbol") or "NVDA")
        tf = str(raw.get("tf") or "1d").strip()
        note = str(raw.get("note") or "").strip()[:80]
        return {
            "id": aid,
            "market": mkt,
            "symbol": sym,
            "chart": chart,
            "tf": tf,
            "condition": cond,
            "target": target,
            "repeat": bool(raw.get("repeat", chart in ("rinsignal", "proai", "adx", "ribbon", "smartflow"))),
            "note": note,
            "active": bool(raw.get("active", True)),
            "triggered_count": int(raw.get("triggered_count", 0) or 0),
            "last_triggered_ts": float(raw.get("last_triggered_ts", 0.0) or 0.0),
            "last_signal_bar_ts": int(raw.get("last_signal_bar_ts", 0) or 0),
            "created_at": float(raw.get("created_at", time.time()) or time.time()),
        }

    def sync_client(
        self,
        client_id: str,
        alerts: list[dict[str, Any]] | None = None,
        subscription: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        entry = self._ensure_client(client_id)
        if alerts is not None and isinstance(alerts, list):
            prev_by_id = {a["id"]: a for a in entry.get("alerts", []) if isinstance(a, dict) and "id" in a}
            cleaned: list[dict[str, Any]] = []
            seen_ids: set[str] = set()
            for item in alerts[:MAX_ALERTS_PER_CLIENT]:
                if not isinstance(item, dict):
                    continue
                al = self._sanitize_alert(item)
                if al and al["id"] not in seen_ids:
                    prev = prev_by_id.get(al["id"])
                    if prev and prev.get("last_signal_bar_ts") and not al.get("last_signal_bar_ts"):
                        al["last_signal_bar_ts"] = int(prev["last_signal_bar_ts"])
                    seen_ids.add(al["id"])
                    cleaned.append(al)
            entry["alerts"] = cleaned
        if subscription and isinstance(subscription, dict) and subscription.get("endpoint"):
            self._upsert_subscription(entry, subscription)
        entry["updated_at"] = time.time()
        self._save_store()
        return {
            "ok": True,
            "count": len(entry["alerts"]),
            "has_push": len(entry["subscriptions"]) > 0,
            "push_count": len(entry["subscriptions"]),
        }

    @staticmethod
    def _upsert_subscription(entry: dict[str, Any], sub: dict[str, Any]) -> None:
        ep = str(sub.get("endpoint") or "").strip()
        keys = sub.get("keys") or {}
        if not ep or not keys.get("p256dh") or not keys.get("auth"):
            return
        clean = {
            "endpoint": ep,
            "keys": {"p256dh": str(keys["p256dh"]), "auth": str(keys["auth"])},
            "updated_at": time.time(),
        }
        subs = [s for s in entry.get("subscriptions", []) if s.get("endpoint") != ep]
        subs.append(clean)
        entry["subscriptions"] = subs[-6:]

    def register_subscription(self, client_id: str, subscription: dict[str, Any]) -> dict[str, Any]:
        entry = self._ensure_client(client_id)
        self._upsert_subscription(entry, subscription)
        entry["updated_at"] = time.time()
        self._save_store()
        return {"ok": True, "has_push": len(entry["subscriptions"]) > 0}

    def remove_subscription(self, client_id: str, endpoint: str) -> dict[str, Any]:
        entry = self._ensure_client(client_id)
        entry["subscriptions"] = [s for s in entry.get("subscriptions", []) if s.get("endpoint") != endpoint]
        self._save_store()
        return {"ok": True, "has_push": len(entry["subscriptions"]) > 0}

    def get_active_targets(self) -> set[tuple[str, str]]:
        targets: set[tuple[str, str]] = set()
        for entry in self.clients.values():
            for al in entry.get("alerts", []):
                if al.get("active"):
                    targets.add((_norm_mkt(al.get("market")), _norm_sym(al.get("symbol") or "NVDA")))
        return targets

    def get_active_osc_targets(self) -> set[tuple[str, str, str]]:
        pairs: set[tuple[str, str, str]] = set()
        for entry in self.clients.values():
            for al in entry.get("alerts", []):
                if al.get("active") and al.get("chart") in ("rsi", "cci"):
                    pairs.add((_norm_mkt(al.get("market")), _norm_sym(al.get("symbol") or "NVDA"), al.get("tf") or "1d"))
        return pairs

    def get_active_rinsignal_targets(self) -> set[tuple[str, str, str]]:
        pairs: set[tuple[str, str, str]] = set()
        for entry in self.clients.values():
            for al in entry.get("alerts", []):
                if al.get("active") and al.get("chart") == "rinsignal":
                    pairs.add((_norm_mkt(al.get("market")), _norm_sym(al.get("symbol") or "NVDA"), al.get("tf") or "1d"))
        return pairs

    def get_active_proai_targets(self) -> set[tuple[str, str, str]]:
        pairs: set[tuple[str, str, str]] = set()
        for entry in self.clients.values():
            for al in entry.get("alerts", []):
                if al.get("active") and al.get("chart") == "proai":
                    pairs.add((_norm_mkt(al.get("market")), _norm_sym(al.get("symbol") or "NVDA"), al.get("tf") or "1d"))
        return pairs

    def get_active_adx_targets(self) -> set[tuple[str, str, str]]:
        pairs: set[tuple[str, str, str]] = set()
        for entry in self.clients.values():
            for al in entry.get("alerts", []):
                if al.get("active") and al.get("chart") == "adx":
                    pairs.add((_norm_mkt(al.get("market")), _norm_sym(al.get("symbol") or "NVDA"), al.get("tf") or "1d"))
        return pairs

    def get_active_ribbon_targets(self) -> set[tuple[str, str, str]]:
        pairs: set[tuple[str, str, str]] = set()
        for entry in self.clients.values():
            for al in entry.get("alerts", []):
                if al.get("active") and al.get("chart") == "ribbon":
                    pairs.add((_norm_mkt(al.get("market")), _norm_sym(al.get("symbol") or "NVDA"), al.get("tf") or "1d"))
        return pairs

    def get_active_smartflow_targets(self) -> set[tuple[str, str, str]]:
        pairs: set[tuple[str, str, str]] = set()
        for entry in self.clients.values():
            for al in entry.get("alerts", []):
                if al.get("active") and al.get("chart") == "smartflow":
                    pairs.add((_norm_mkt(al.get("market")), _norm_sym(al.get("symbol") or "NVDA"), al.get("tf") or "1d"))
        return pairs

    def has_active_alerts(self) -> bool:
        return any(al.get("active") for entry in self.clients.values() for al in entry.get("alerts", []))

    async def send_test_push(self, client_id: str) -> dict[str, Any]:
        await self.start()
        entry = self._ensure_client(client_id)
        subs = list(entry.get("subscriptions", []))
        if not subs:
            return {"ok": False, "sent": 0, "error": "Подписка на пуш-уведомления не найдена"}
        payload = {
            "title": "🔔 ProInvest • Тест уведомлений",
            "body": "Уведомления подключены! Вы получите сигнал, как только акция, VIX или индикатор достигнет цели.",
            "tag": "proinvest-test",
            "url": "/",
        }
        sent = 0
        errors: list[str] = []
        dead_endpoints: set[str] = set()
        assert self._session is not None
        for sub in subs:
            ok, status, err = await send_web_push(self._session, self.vapid, sub, payload)
            if ok:
                sent += 1
            else:
                errors.append(f"HTTP {status}: {err}")
                if status in (404, 410):
                    dead_endpoints.add(sub["endpoint"])
        if dead_endpoints:
            entry["subscriptions"] = [s for s in entry["subscriptions"] if s.get("endpoint") not in dead_endpoints]
            self._save_store()
        return {"ok": sent > 0, "sent": sent, "errors": errors}

    async def evaluate_and_dispatch(
        self,
        metrics: dict[tuple[str, str], dict[str, float]],
        osc_metrics: dict[tuple[str, str, str], dict[str, float]],
        rinsig_metrics: dict[tuple[str, str, str], dict[str, Any]] | None = None,
        proai_metrics: dict[tuple[str, str, str], dict[str, Any]] | None = None,
        adx_metrics: dict[tuple[str, str, str], dict[str, Any]] | None = None,
        ribbon_metrics: dict[tuple[str, str, str], dict[str, Any]] | None = None,
        smartflow_metrics: dict[tuple[str, str, str], dict[str, Any]] | None = None,
    ) -> list[dict[str, Any]]:
        if not self.clients:
            return []

        rinsig_metrics = rinsig_metrics or {}
        proai_metrics = proai_metrics or {}
        adx_metrics = adx_metrics or {}
        ribbon_metrics = ribbon_metrics or {}
        smartflow_metrics = smartflow_metrics or {}
        now = time.time()
        triggered_events: list[dict[str, Any]] = []
        dirty = False
        push_jobs: list[tuple[str, dict[str, Any], dict[str, Any]]] = []

        for cid, entry in list(self.clients.items()):
            alerts = entry.get("alerts", [])
            subs = list(entry.get("subscriptions", []))
            for al in alerts:
                if not al.get("active"):
                    continue

                chart = al["chart"]
                aid = al["id"]
                mkt = _norm_mkt(al.get("market"))
                mkt_lbl = "NASDAQ" if mkt == "nasdaq" else "S&P 500"
                sym = _norm_sym(al.get("symbol") or "NVDA")

                if chart == "rinsignal":
                    tf = al.get("tf") or "1d"
                    rs_info = rinsig_metrics.get((mkt, sym, tf))
                    if not rs_info or not rs_info.get("latest_closed_ts"):
                        continue
                    latest_closed_ts = int(rs_info["latest_closed_ts"])
                    last_bar_ts = int(al.get("last_signal_bar_ts") or 0)
                    if last_bar_ts == 0:
                        al["last_signal_bar_ts"] = latest_closed_ts
                        dirty = True
                        continue
                    sig = rs_info.get("signal")
                    if not sig:
                        continue
                    sig_ts = int(sig.get("time") or 0)
                    sig_age = int(sig.get("bar_age", 99))
                    if sig_ts <= last_bar_ts or sig_age > 1:
                        continue

                    cond = al.get("condition") or "signal_both"
                    side = sig.get("side")
                    is_div = bool(sig.get("is_div"))
                    matched = (
                        (cond == "signal_both")
                        or (cond == "signal_long" and side == "long")
                        or (cond == "signal_short" and side == "short")
                        or (cond == "signal_div" and is_div)
                    )
                    if not matched:
                        al["last_signal_bar_ts"] = sig_ts
                        dirty = True
                        continue

                    al["last_signal_bar_ts"] = sig_ts
                    al["triggered_count"] = int(al.get("triggered_count", 0)) + 1
                    al["last_triggered_ts"] = now
                    if not al.get("repeat", True):
                        al["active"] = False
                    dirty = True

                    is_long = side == "long"
                    side_icon = "🟢 ЛОНГ" if is_long else "🔴 ШОРТ"
                    div_tag = " ★ ДИВ" if is_div else ""
                    price_str = _format_px(float(sig["price"]), is_index=is_index_symbol(sym))
                    osc_v = sig.get("osc_val", 50.0)
                    div_desc = " • Двойная дивергенция RSI+MACD" if is_div else ""
                    note_part = f" • {al['note']}" if al.get("note") else ""

                    title = f"{side_icon}{div_tag} • {sym} ({mkt_lbl}) RinSignal Pro ({tf})"
                    body = f"Подтверждённый вход по закрытию бара @ {price_str} (индикатор: {osc_v}){div_desc}{note_part}"

                    ev = {
                        "client_id": cid,
                        "alert_id": aid,
                        "market": mkt,
                        "symbol": sym,
                        "chart": chart,
                        "tf": tf,
                        "target": float(sig["price"]),
                        "value": float(sig["price"]),
                        "condition": cond,
                        "side": side,
                        "is_div": is_div,
                        "note": al.get("note", ""),
                        "active": al["active"],
                        "triggered_count": al["triggered_count"],
                        "triggered_at": int(now),
                        "title": title,
                        "body": body,
                    }
                    triggered_events.append(ev)
                    if subs:
                        push_payload = {
                            "title": title,
                            "body": body,
                            "tag": f"pi-rinsig-{sym}-{tf}-{sig_ts}",
                            "alertId": aid,
                            "url": "/",
                        }
                        for sub in subs:
                            push_jobs.append((cid, sub, push_payload))
                    continue

                if chart == "proai":
                    tf = al.get("tf") or "1d"
                    ai_info = proai_metrics.get((mkt, sym, tf))
                    if not ai_info or not ai_info.get("latest_closed_ts"):
                        continue
                    latest_closed_ts = int(ai_info["latest_closed_ts"])
                    last_bar_ts = int(al.get("last_signal_bar_ts") or 0)
                    if last_bar_ts == 0:
                        al["last_signal_bar_ts"] = latest_closed_ts
                        dirty = True
                        continue
                    sig = ai_info.get("latest_signal")
                    if not sig:
                        continue
                    sig_ts = int(sig.get("time") or 0)
                    if sig_ts <= last_bar_ts:
                        continue
                    cond = al.get("condition") or "signal_both"
                    side = sig.get("side")
                    min_score = float(al.get("target") or 7.5)
                    score = float(sig.get("score") or 0.0)
                    matched = (
                        score >= min_score
                        and (
                            cond == "signal_both"
                            or (cond == "signal_long" and side == "long")
                            or (cond == "signal_short" and side == "short")
                        )
                    )
                    al["last_signal_bar_ts"] = sig_ts
                    dirty = True
                    if not matched:
                        continue
                    al["triggered_count"] = int(al.get("triggered_count", 0)) + 1
                    al["last_triggered_ts"] = now
                    if not al.get("repeat", True):
                        al["active"] = False
                    side_icon = "🟢 ЛОНГ" if side == "long" else "🔴 ШОРТ"
                    price_str = _format_px(float(sig["price"]), is_index=is_index_symbol(sym))
                    sl_str = _format_px(float(sig["sl"]), is_index=is_index_symbol(sym))
                    tp1_str = _format_px(float(sig["tp1"]), is_index=is_index_symbol(sym))
                    note_part = f" • {al['note']}" if al.get("note") else ""
                    title = f"✦ ProAI {sig.get('grade', 'A+')} {side_icon} • {sym} ({tf})"
                    body = f"Вход @ {price_str} ({score}/10) • SL {sl_str} • TP1 {tp1_str}{note_part}"
                    ev = {
                        "client_id": cid, "alert_id": aid, "market": mkt, "symbol": sym,
                        "chart": chart, "tf": tf, "target": min_score, "value": float(sig["price"]),
                        "condition": cond, "side": side, "note": al.get("note", ""),
                        "active": al["active"], "triggered_count": al["triggered_count"],
                        "triggered_at": int(now), "title": title, "body": body,
                    }
                    triggered_events.append(ev)
                    if subs:
                        push_payload = {
                            "title": title, "body": body,
                            "tag": f"pi-proai-{sym}-{tf}-{sig_ts}", "alertId": aid, "url": "/",
                        }
                        for sub in subs:
                            push_jobs.append((cid, sub, push_payload))
                    continue

                if chart == "adx":
                    tf = al.get("tf") or "1d"
                    adx_info = adx_metrics.get((mkt, sym, tf))
                    if not adx_info or not adx_info.get("latest_closed_ts"):
                        continue
                    latest_closed_ts = int(adx_info["latest_closed_ts"])
                    last_bar_ts = int(al.get("last_signal_bar_ts") or 0)
                    if last_bar_ts == 0:
                        al["last_signal_bar_ts"] = latest_closed_ts
                        dirty = True
                        continue
                    csig = adx_info.get("cross_signal")
                    if not csig:
                        continue
                    sig_ts = int(csig.get("time") or 0)
                    if sig_ts <= last_bar_ts:
                        continue
                    cond = al.get("condition") or "di_both"
                    side = csig.get("side")
                    matched = (
                        cond == "di_both"
                        or (cond == "di_bull" and side == "bull")
                        or (cond == "di_bear" and side == "bear")
                    )
                    al["last_signal_bar_ts"] = sig_ts
                    dirty = True
                    if not matched:
                        continue
                    al["triggered_count"] = int(al.get("triggered_count", 0)) + 1
                    al["last_triggered_ts"] = now
                    if not al.get("repeat", True):
                        al["active"] = False
                    dir_lbl = "🟢 +DI > -DI (Бычий)" if side == "bull" else "🔴 -DI > +DI (Медвежий)"
                    price_str = _format_px(float(csig["price"]), is_index=is_index_symbol(sym))
                    note_part = f" • {al['note']}" if al.get("note") else ""
                    title = f"ADX (14) {dir_lbl} • {sym} ({tf})"
                    body = f"Пересечение @ {price_str} • ADX: {csig['adx']} (+DI {csig['di_plus']} / -DI {csig['di_minus']}){note_part}"
                    ev = {
                        "client_id": cid, "alert_id": aid, "market": mkt, "symbol": sym,
                        "chart": chart, "tf": tf, "target": 0.0, "value": float(csig["adx"]),
                        "condition": cond, "side": side, "note": al.get("note", ""),
                        "active": al["active"], "triggered_count": al["triggered_count"],
                        "triggered_at": int(now), "title": title, "body": body,
                    }
                    triggered_events.append(ev)
                    if subs:
                        push_payload = {
                            "title": title, "body": body,
                            "tag": f"pi-adx-{sym}-{tf}-{sig_ts}", "alertId": aid, "url": "/",
                        }
                        for sub in subs:
                            push_jobs.append((cid, sub, push_payload))
                    continue

                if chart == "ribbon":
                    tf = al.get("tf") or "1d"
                    rb_info = ribbon_metrics.get((mkt, sym, tf))
                    if not rb_info or not rb_info.get("latest_closed_ts"):
                        continue
                    latest_closed_ts = int(rb_info["latest_closed_ts"])
                    last_bar_ts = int(al.get("last_signal_bar_ts") or 0)
                    if last_bar_ts == 0:
                        al["last_signal_bar_ts"] = latest_closed_ts
                        dirty = True
                        continue
                    if latest_closed_ts <= last_bar_ts:
                        continue
                    sc = float(rb_info.get("score") or 0.0)
                    prev_sc = float(rb_info.get("prev_score") or 0.0)
                    cond = al.get("condition") or "trend_flip"
                    matched = (
                        (cond == "trend_strong_bull" and sc >= 62.0 and prev_sc < 62.0)
                        or (cond == "trend_strong_bear" and sc <= -62.0 and prev_sc > -62.0)
                        or (cond == "trend_flip" and ((prev_sc < 22.0 <= sc) or (prev_sc > -22.0 >= sc)))
                    )
                    al["last_signal_bar_ts"] = latest_closed_ts
                    dirty = True
                    if not matched:
                        continue
                    al["triggered_count"] = int(al.get("triggered_count", 0)) + 1
                    al["last_triggered_ts"] = now
                    if not al.get("repeat", True):
                        al["active"] = False
                    dir_lbl = "🔵 Сильный рост" if sc >= 62 else ("🩵 Восходящий" if sc > 0 else ("🔴 Сильное падение" if sc <= -62 else "🩷 Нисходящий"))
                    price_str = _format_px(float(rb_info.get("price") or 0.0), is_index=is_index_symbol(sym))
                    note_part = f" • {al['note']}" if al.get("note") else ""
                    title = f"Trend Ribbon Pro • {sym} ({tf}) — {dir_lbl}"
                    body = f"Сила тренда: {sc:+.0f}% (ADX {rb_info.get('adx', 0)}) @ {price_str}{note_part}"
                    ev = {
                        "client_id": cid, "alert_id": aid, "market": mkt, "symbol": sym,
                        "chart": chart, "tf": tf, "target": 0.0, "value": sc,
                        "condition": cond, "note": al.get("note", ""),
                        "active": al["active"], "triggered_count": al["triggered_count"],
                        "triggered_at": int(now), "title": title, "body": body,
                    }
                    triggered_events.append(ev)
                    if subs:
                        for sub in subs:
                            push_jobs.append((cid, sub, {"title": title, "body": body, "tag": f"pi-rb-{sym}-{tf}-{latest_closed_ts}", "alertId": aid, "url": "/"}))
                    continue

                if chart == "smartflow":
                    tf = al.get("tf") or "1d"
                    sf_info = smartflow_metrics.get((mkt, sym, tf))
                    if not sf_info or not sf_info.get("latest_closed_ts"):
                        continue
                    latest_closed_ts = int(sf_info["latest_closed_ts"])
                    last_bar_ts = int(al.get("last_signal_bar_ts") or 0)
                    if last_bar_ts == 0:
                        al["last_signal_bar_ts"] = latest_closed_ts
                        dirty = True
                        continue
                    spike = sf_info.get("latest_spike")
                    if not spike or int(spike.get("time") or 0) <= last_bar_ts:
                        continue
                    cond = al.get("condition") or "flow_both"
                    side = spike.get("side")
                    matched = (
                        cond == "flow_both"
                        or (cond == "flow_buy" and side == "long")
                        or (cond == "flow_sell" and side == "short")
                    )
                    al["last_signal_bar_ts"] = int(spike["time"])
                    dirty = True
                    if not matched:
                        continue
                    al["triggered_count"] = int(al.get("triggered_count", 0)) + 1
                    al["last_triggered_ts"] = now
                    if not al.get("repeat", True):
                        al["active"] = False
                    price_str = _format_px(float(spike.get("price") or 0.0), is_index=is_index_symbol(sym))
                    note_part = f" • {al['note']}" if al.get("note") else ""
                    title = f"🏛 Сделки юрлиц • {sym} ({tf})"
                    body = f"{spike.get('label', 'Всплеск')} ({spike.get('rvol', 0)}× объём) @ {price_str}{note_part}"
                    ev = {
                        "client_id": cid, "alert_id": aid, "market": mkt, "symbol": sym,
                        "chart": chart, "tf": tf, "target": 0.0, "value": float(spike.get("price") or 0.0),
                        "condition": cond, "side": side, "note": al.get("note", ""),
                        "active": al["active"], "triggered_count": al["triggered_count"],
                        "triggered_at": int(now), "title": title, "body": body,
                    }
                    triggered_events.append(ev)
                    if subs:
                        for sub in subs:
                            push_jobs.append((cid, sub, {"title": title, "body": body, "tag": f"pi-sf-{sym}-{tf}-{spike['time']}", "alertId": aid, "url": "/"}))
                    continue

                val: float | None = None
                if chart in ("rsi", "cci"):
                    tf = al.get("tf") or "1d"
                    tf_map = osc_metrics.get((mkt, sym, tf))
                    if tf_map and chart in tf_map:
                        val = tf_map[chart]
                else:
                    sym_m = metrics.get((mkt, sym))
                    if isinstance(sym_m, dict):
                        val = sym_m.get(chart)

                if val is None or (val == 0.0 and chart in ("price", "vix")):
                    continue

                prev_val = self._last_values.get(aid)
                self._last_values[aid] = val

                target = float(al["target"])
                cond = al["condition"]
                last_trig = float(al.get("last_triggered_ts") or 0.0)
                if al.get("repeat") and (now - last_trig) < REPEAT_COOLDOWN_SEC:
                    continue

                hit = False
                if cond == "above":
                    hit = val >= target
                elif cond == "below":
                    hit = val <= target
                elif cond == "cross" and prev_val is not None:
                    hit = (prev_val < target <= val) or (prev_val > target >= val)

                if not hit:
                    continue

                al["triggered_count"] = int(al.get("triggered_count", 0)) + 1
                al["last_triggered_ts"] = now
                if not al.get("repeat"):
                    al["active"] = False
                dirty = True

                chart_name = CHART_LABELS_RU.get(chart, chart)
                tf_suffix = f" ({al['tf']})" if chart in ("rsi", "cci") else ""
                cond_sym = "≥" if cond == "above" else ("≤" if cond == "below" else "↕")
                val_str = format_alert_val(chart, val, sym)
                tgt_str = format_alert_val(chart, target, sym)
                note_part = f" • {al['note']}" if al.get("note") else ""

                title = f"🔔 ProInvest • {sym} ({mkt_lbl}) {chart_name}{tf_suffix}"
                body = f"Достигнуто {val_str} (цель {cond_sym} {tgt_str}){note_part}"

                ev = {
                    "client_id": cid,
                    "alert_id": aid,
                    "market": mkt,
                    "symbol": sym,
                    "chart": chart,
                    "tf": al.get("tf", "1d"),
                    "target": target,
                    "value": val,
                    "condition": cond,
                    "note": al.get("note", ""),
                    "active": al["active"],
                    "triggered_count": al["triggered_count"],
                    "triggered_at": int(now),
                    "title": title,
                    "body": body,
                }
                triggered_events.append(ev)
                if subs:
                    push_payload = {
                        "title": title,
                        "body": body,
                        "tag": f"pi-alert-{aid}",
                        "alertId": aid,
                        "url": "/",
                    }
                    for sub in subs:
                        push_jobs.append((cid, sub, push_payload))

        if dirty:
            self._save_store()

        if push_jobs:
            await self.start()
            assert self._session is not None
            results = await asyncio.gather(
                *(send_web_push(self._session, self.vapid, sub, pl) for _, sub, pl in push_jobs),
                return_exceptions=True,
            )
            dead_by_client: dict[str, set[str]] = {}
            for (cid, sub, _), res in zip(push_jobs, results):
                if isinstance(res, tuple):
                    ok, status, err = res
                    if not ok:
                        logger.warning("WebPush failed (status=%s): %s", status, err)
                        if status in (404, 410):
                            dead_by_client.setdefault(cid, set()).add(sub["endpoint"])
            if dead_by_client:
                for cid, eps in dead_by_client.items():
                    if cid in self.clients:
                        self.clients[cid]["subscriptions"] = [
                            s for s in self.clients[cid].get("subscriptions", [])
                            if s.get("endpoint") not in eps
                        ]
                self._save_store()

        return triggered_events
