"""
ProInvest — Fast Async US Equities & Macro Intelligence Server (PWA + WebSocket Hub).

Features:
- Auto-enables uvloop on Linux cloud containers (Render, Docker)
- Uses orjson for fast zero-copy JSON serialization
- Live NASDAQ (NASDAQ-100 + Indices) and S&P 500 catalogs + Yahoo search (zero API keys)
- Per-ticker pooled StockEngine with candle/fundamental/news caching & LRU eviction
- Automatic Stock & Macro/Geopolitics News + Past & Upcoming Events Timeline on Chart
- Investment Subcharts: Relative Strength (RS) vs S&P 500 / NASDAQ-100, VIX & CNN Fear & Greed,
  and Institutional Accumulation / Volume Flow
- Server-side 24/7 Web Push alerts across stocks & indices (Price, RSI, CCI, VIX, ★ RinSignal Pro)
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import time
from pathlib import Path
from typing import Any

if sys.platform != "win32":
    try:
        import uvloop

        uvloop.install()
    except ImportError:
        pass

try:
    import orjson

    def fast_dumps(obj: Any) -> str:
        return orjson.dumps(obj, option=orjson.OPT_SERIALIZE_NUMPY).decode("utf-8")

    def fast_loads(text: str | bytes) -> Any:
        return orjson.loads(text)

except ImportError:

    def fast_dumps(obj: Any) -> str:
        return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))

    def fast_loads(text: str | bytes) -> Any:
        return json.loads(text)


import aiohttp
from aiohttp import WSMsgType, web

from analyzer import StockAnalyzer, _format_usd, _round_px
from market_client import (
    INDEX_TICKERS,
    RS_RANGE_CFG,
    TF_SECONDS,
    MarketDataHub,
    is_index_symbol,
    normalize_market,
    normalize_ticker,
)
from news_calendar import NewsCalendarEngine
from push_alerts import AlertManager

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("app")

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

DEFAULT_MARKET = "nasdaq"
DEFAULT_SYMBOL = "NVDA"
DEFAULT_TF = "1d"
MAX_WARM_ENGINES = 10
ENGINE_IDLE_TTL_SEC = 300.0


class StockEngine:
    """Self-contained live analyzer + candle/profile/news caches for a single ticker."""

    def __init__(
        self,
        symbol: str,
        market: str,
        hub: MarketDataHub,
        news_eng: NewsCalendarEngine,
        meta: dict[str, Any] | None = None,
    ) -> None:
        self.symbol: str = normalize_ticker(symbol)
        self.market: str = normalize_market(market)
        self.hub = hub
        self.news_eng = news_eng
        self.analyzer = StockAnalyzer(symbol=self.symbol)
        self.meta: dict[str, Any] = dict(meta or {})

        self.candles_by_tf: dict[str, list[dict[str, Any]]] = {}
        self.candles_updated_at: dict[str, float] = {}
        self.chart_events: dict[str, Any] = {}
        self.quote_meta: dict[str, Any] = {}
        self.live_quote: dict[str, Any] = {}
        self.last_quote_poll: float = 0.0
        self.last_latency_ms: int = 0

        self.structure_cache: dict[str, tuple[float, int, dict[str, Any]]] = {}
        self.rinsig_alert_cache: dict[str, tuple[float, int, dict[str, Any]]] = {}
        self.timeline_cache: tuple[float, dict[str, Any]] | None = None

        self.state_version: int = 0
        self.last_sent_version: int = -1
        self.last_used_ts: float = time.time()
        self._locks: dict[str, asyncio.Lock] = {}

    def _tf_ttl(self, tf: str) -> float:
        if tf in ("1m", "5m"):
            return 8.0
        if tf in ("15m", "30m"):
            return 20.0
        if tf in ("1h", "4h"):
            return 35.0
        return 60.0

    async def ensure_candles(self, tf: str = DEFAULT_TF, force: bool = False) -> list[dict[str, Any]]:
        if tf not in TF_SECONDS:
            tf = DEFAULT_TF
        now = time.time()
        cached = self.candles_by_tf.get(tf)
        last_t = self.candles_updated_at.get(tf, 0.0)
        if not force and cached and (now - last_t) < self._tf_ttl(tf):
            return cached

        lock = self._locks.setdefault(f"tf:{tf}", asyncio.Lock())
        async with lock:
            now = time.time()
            cached = self.candles_by_tf.get(tf)
            last_t = self.candles_updated_at.get(tf, 0.0)
            if not force and cached and (now - last_t) < self._tf_ttl(tf):
                return cached

            t0 = time.perf_counter()
            candles, meta, raw_ev = await self.hub.fetch_yahoo_chart(self.symbol, tf=tf)
            self.last_latency_ms = max(1, round((time.perf_counter() - t0) * 1000))
            if candles:
                self.candles_by_tf[tf] = candles
                self.candles_updated_at[tf] = time.time()
                if meta:
                    self.quote_meta = meta
                if raw_ev and (tf in ("1d", "1w") or not self.chart_events):
                    self.chart_events = raw_ev
                self.state_version += 1
            return self.candles_by_tf.get(tf, [])

    async def fetch_older_candles(self, tf: str, before_ts: int) -> list[dict[str, Any]]:
        if tf not in TF_SECONDS or before_ts <= 0:
            return []
        sec = TF_SECONDS[tf]
        # Yahoo limits intraday lookback windows cleanly
        if tf == "1m":
            span = 6 * 86400
        elif tf in ("5m", "15m", "30m"):
            span = 55 * 86400
        elif tf in ("1h", "4h"):
            span = 360 * 86400
        elif tf == "1d":
            span = 1825 * 86400
        else:
            span = 3650 * 86400
        p2 = before_ts - 1
        p1 = max(0, p2 - span)
        older, _, _ = await self.hub.fetch_yahoo_chart(self.symbol, tf=tf, period1=p1, period2=p2)
        if not older:
            return []
        existing = self.candles_by_tf.get(tf, [])
        existing_times = {int(c["time"]) for c in existing}
        fresh = [c for c in older if int(c["time"]) < before_ts and int(c["time"]) not in existing_times]
        if fresh:
            merged = sorted(fresh + existing, key=lambda c: int(c["time"]))
            self.candles_by_tf[tf] = merged[-5000:]
        return fresh

    async def ensure_live_quote(self, force: bool = False) -> dict[str, Any]:
        now = time.time()
        if not force and self.live_quote and (now - self.last_quote_poll) < 5.0:
            return self.live_quote
        lock = self._locks.setdefault("quote", asyncio.Lock())
        async with lock:
            now = time.time()
            if not force and self.live_quote and (now - self.last_quote_poll) < 5.0:
                return self.live_quote
            t0 = time.perf_counter()
            quotes = await self.hub.fetch_batch_quotes([self.symbol])
            self.last_latency_ms = max(1, round((time.perf_counter() - t0) * 1000))
            q = quotes.get(self.symbol)
            if q:
                self.live_quote = q
                self.last_quote_poll = time.time()
                self.state_version += 1
            return self.live_quote

    async def ensure_profile(self) -> dict[str, Any]:
        return await self.hub.fetch_stock_profile(self.symbol)

    async def ensure_timeline(self, profile: dict[str, Any], force: bool = False) -> dict[str, Any]:
        now = time.time()
        if not force and self.timeline_cache and (now - self.timeline_cache[0]) < 240.0:
            return self.timeline_cache[1]
        # Ensure daily chart events (dividends/splits) are loaded if timeline built on intraday TF
        if not self.chart_events and "1d" not in self.candles_by_tf:
            _, _, ev = await self.hub.fetch_yahoo_chart(self.symbol, tf="1d", range_override="2y")
            if ev:
                self.chart_events = ev
        co_name = str(self.live_quote.get("name") or self.meta.get("name") or self.symbol)
        tl = await self.news_eng.get_timeline(
            symbol=self.symbol,
            company_name=co_name,
            profile=profile,
            chart_events=self.chart_events,
        )
        self.timeline_cache = (time.time(), tl)
        return tl


class ProInvestServer:
    def __init__(self) -> None:
        self.alerts = AlertManager(BASE_DIR / "data")
        self._http_session: aiohttp.ClientSession | None = None
        self.hub: MarketDataHub | None = None
        self.news_eng: NewsCalendarEngine | None = None

        self.engines: dict[tuple[str, str], StockEngine] = {}
        self._engine_locks: dict[tuple[str, str], asyncio.Lock] = {}

        # ws -> {"market": "nasdaq", "symbol": "NVDA", "tf": "1d", "rs_bench": "^NDX", "rs_range": "6m", "client_id": ""}
        self.clients: dict[web.WebSocketResponse, dict[str, str]] = {}
        self._poll_task: asyncio.Task | None = None
        self._prune_task: asyncio.Task | None = None
        self._alert_task: asyncio.Task | None = None
        self._catalog_task: asyncio.Task | None = None
        self._keep_alive_task: asyncio.Task | None = None
        self._started_at: float = time.time()

    async def _safe_send(self, ws: web.WebSocketResponse, text: str) -> None:
        try:
            await ws.send_str(text)
        except Exception:
            self.clients.pop(ws, None)

    def _resolve_symbol(self, raw: str | None, market: str = DEFAULT_MARKET) -> str:
        return normalize_ticker(raw)

    async def get_engine(
        self,
        raw_symbol: str | None,
        market: str = DEFAULT_MARKET,
    ) -> StockEngine:
        mkt = normalize_market(market)
        sym = self._resolve_symbol(raw_symbol, mkt)
        ekey = (mkt, sym)
        eng = self.engines.get(ekey)
        if eng:
            eng.last_used_ts = time.time()
            return eng

        lock = self._engine_locks.setdefault(ekey, asyncio.Lock())
        async with lock:
            eng = self.engines.get(ekey)
            if eng:
                eng.last_used_ts = time.time()
                return eng
            assert self.hub is not None and self.news_eng is not None
            meta = (self.hub.catalog_maps.get(mkt) or {}).get(sym) or INDEX_TICKERS.get(sym) or {}
            eng = StockEngine(sym, mkt, self.hub, self.news_eng, meta=meta)
            self.engines[ekey] = eng
            logger.info("Created StockEngine %s:%s (total active: %d)", mkt.upper(), sym, len(self.engines))
            asyncio.create_task(self._evict_idle_engines())
            return eng

    async def _evict_idle_engines(self) -> None:
        active_client_keys = {
            (cfg.get("market", DEFAULT_MARKET), cfg.get("symbol", DEFAULT_SYMBOL))
            for cfg in self.clients.values()
        }
        active_alert_keys = self.alerts.get_active_targets()
        pinned = active_client_keys | active_alert_keys | {(DEFAULT_MARKET, DEFAULT_SYMBOL)}
        now = time.time()

        for ekey, eng in list(self.engines.items()):
            if ekey not in pinned and (now - eng.last_used_ts) >= ENGINE_IDLE_TTL_SEC:
                self.engines.pop(ekey, None)

        if len(self.engines) > MAX_WARM_ENGINES:
            unpinned = sorted(
                ((ek, e) for ek, e in self.engines.items() if ek not in pinned),
                key=lambda kv: kv[1].last_used_ts,
            )
            while len(self.engines) > MAX_WARM_ENGINES and unpinned:
                ekey, _ = unpinned.pop(0)
                self.engines.pop(ekey, None)

    def _build_quote_payload(self, eng: StockEngine, candles: list[dict[str, Any]], profile: dict[str, Any]) -> dict[str, Any]:
        q = eng.live_quote or {}
        m = eng.quote_meta or {}
        last_close = float(candles[-1]["close"]) if candles else 0.0
        price = float(q.get("price") or m.get("regularMarketPrice") or last_close or 0.0)
        prev_close = float(q.get("prev_close") or m.get("chartPreviousClose") or m.get("previousClose") or 0.0)
        chg_pct = q.get("change_pct")
        if chg_pct is None:
            if m.get("regularMarketChangePercent") is not None:
                chg_pct = float(m["regularMarketChangePercent"])
            elif prev_close > 0 and price > 0:
                chg_pct = ((price - prev_close) / prev_close) * 100.0
            else:
                chg_pct = 0.0
        chg_abs = q.get("change_abs")
        if chg_abs is None and prev_close > 0 and price > 0:
            chg_abs = price - prev_close

        mcap = float(profile.get("market_cap") or q.get("market_cap") or 0.0)
        w52_lo = float(profile.get("week52_low") or q.get("week52_low") or m.get("fiftyTwoWeekLow") or 0.0)
        w52_hi = float(profile.get("week52_high") or q.get("week52_high") or m.get("fiftyTwoWeekHigh") or 0.0)
        w52_pos = 50.0
        if w52_hi > w52_lo and price > 0:
            w52_pos = max(0.0, min(100.0, ((price - w52_lo) / (w52_hi - w52_lo)) * 100.0))

        return {
            "symbol": eng.symbol,
            "name": str(q.get("name") or m.get("shortName") or m.get("longName") or eng.meta.get("name") or eng.symbol),
            "is_index": is_index_symbol(eng.symbol),
            "exchange": str(q.get("exchange") or m.get("fullExchangeName") or m.get("exchangeName") or ""),
            "sector": str(profile.get("sector") or eng.meta.get("sector") or ""),
            "industry": str(profile.get("industry") or ""),
            "price": round(price, 4),
            "change_pct": round(float(chg_pct or 0.0), 2),
            "change_abs": round(float(chg_abs or 0.0), 2),
            "prev_close": round(prev_close, 4),
            "market_state": str(q.get("market_state") or m.get("marketState") or "REGULAR"),
            "pre_price": float(q.get("pre_price") or 0.0),
            "pre_chg_pct": round(float(q.get("pre_chg_pct") or 0.0), 2),
            "post_price": float(q.get("post_price") or 0.0),
            "post_chg_pct": round(float(q.get("post_chg_pct") or 0.0), 2),
            "market_cap": mcap,
            "market_cap_fmt": "Индекс" if is_index_symbol(eng.symbol) else (_format_usd(mcap) if mcap > 0 else "—"),
            "pe_ttm": profile.get("pe_ttm") if profile.get("pe_ttm") is not None else q.get("pe_ttm"),
            "pe_fwd": profile.get("pe_fwd") if profile.get("pe_fwd") is not None else q.get("pe_fwd"),
            "week52_low": round(w52_lo, 2),
            "week52_high": round(w52_hi, 2),
            "week52_pos": round(w52_pos, 1),
            "div_yield_pct": profile.get("div_yield_pct") if profile.get("div_yield_pct") is not None else q.get("div_yield_pct"),
            "annual_div": profile.get("annual_div"),
            "beta": profile.get("beta"),
            "volume": float(q.get("volume") or m.get("regularMarketVolume") or 0.0),
            "avg_volume": float(q.get("avg_volume") or 0.0),
        }

    def _get_status(self, eng: StockEngine) -> dict[str, Any]:
        return {
            "connected": True,
            "latency_ms": eng.last_latency_ms or 45,
            "clients": len(self.clients),
            "active_engines": len(self.engines),
            "market_state": str((eng.live_quote or {}).get("market_state") or (eng.quote_meta or {}).get("marketState") or "REGULAR"),
        }

    async def build_rs_payload(
        self,
        eng: StockEngine,
        bench_symbol: str | None = None,
        rs_range: str = "6m",
    ) -> dict[str, Any]:
        assert self.hub is not None
        if rs_range not in RS_RANGE_CFG:
            rs_range = "6m"
        iv, rng = RS_RANGE_CFG[rs_range]
        if not bench_symbol:
            bench_symbol = "^NDX" if eng.market == "nasdaq" else "^GSPC"
        bench_symbol = normalize_ticker(bench_symbol)
        if bench_symbol not in ("^NDX", "^IXIC", "^GSPC"):
            bench_symbol = "^NDX" if eng.market == "nasdaq" else "^GSPC"
        bench_name = "NASDAQ-100" if bench_symbol == "^NDX" else ("NASDAQ" if bench_symbol == "^IXIC" else "S&P 500")

        stock_tf = "1d" if iv == "1d" else "1w"
        stock_rs_c, _, _ = await self.hub.fetch_yahoo_chart(eng.symbol, tf=stock_tf, range_override=rng)
        bench_c = await self.hub.fetch_benchmark_candles(bench_symbol, interval=iv, rng=rng)
        rs_data = eng.analyzer.compute_relative_strength(
            stock_rs_c,
            bench_c,
            bench_name=bench_name,
            bench_symbol=bench_symbol,
        )
        rs_data["range"] = rs_range
        return rs_data

    async def build_snapshot(
        self,
        symbol: str = DEFAULT_SYMBOL,
        market: str = DEFAULT_MARKET,
        tf: str = DEFAULT_TF,
        rs_bench: str | None = None,
        rs_range: str = "6m",
    ) -> dict[str, Any]:
        if tf not in TF_SECONDS:
            tf = DEFAULT_TF
        mkt = normalize_market(market)
        eng = await self.get_engine(symbol, market=mkt)
        assert self.hub is not None

        if not rs_bench:
            rs_bench = "^NDX" if mkt == "nasdaq" else "^GSPC"

        candles, live_q, profile, vix_c, fg_data = await asyncio.gather(
            eng.ensure_candles(tf),
            eng.ensure_live_quote(),
            eng.ensure_profile(),
            self.hub.fetch_benchmark_candles("^VIX", interval="1d", rng="6mo"),
            self.hub.fetch_cnn_fear_greed(),
        )

        # Fetch RS + Timeline concurrently
        rs_data, timeline = await asyncio.gather(
            self.build_rs_payload(eng, bench_symbol=rs_bench, rs_range=rs_range),
            eng.ensure_timeline(profile),
        )

        quote_info = self._build_quote_payload(eng, candles, profile)
        cur_price = quote_info["price"]

        # Structure analysis cached by candle length + last close
        k_sig = len(candles)
        cached_st = eng.structure_cache.get(tf)
        now = time.time()
        if cached_st and (now - cached_st[0]) < 15.0 and cached_st[1] == k_sig:
            structure = cached_st[2]
        else:
            structure = eng.analyzer.analyze_candles(candles, cur_price)
            eng.structure_cache[tf] = (now, k_sig, structure)

        oscillators = eng.analyzer.compute_oscillators(candles)
        vix_daily_c = await self.hub.fetch_benchmark_candles(eng.symbol, interval="1d", rng="6mo") if tf != "1d" else candles
        vix_sentiment = eng.analyzer.compute_vix_sentiment(vix_daily_c or candles, vix_c, fg_data)
        volume_flow = eng.analyzer.compute_volume_flow(candles)
        smart_flow = eng.analyzer.compute_smart_flow(candles)
        proai = eng.analyzer.compute_proai_quant(candles, structure=structure, timeline=timeline, rs_data=rs_data)

        return {
            "type": "snapshot",
            "server_ts": int(time.time()),
            "market": eng.market,
            "symbol": eng.symbol,
            "timeframe": tf,
            "status": self._get_status(eng),
            "quote": quote_info,
            "profile": profile,
            "candles": candles[-1200:],
            "oscillators": oscillators,
            "structure": structure,
            "rs_chart": rs_data,
            "vix_sentiment": vix_sentiment,
            "volume_flow": volume_flow,
            "smart_flow": smart_flow,
            "proai": proai,
            "timeline": timeline,
        }

    async def build_delta_tick(self, eng: StockEngine, tf: str = DEFAULT_TF) -> dict[str, Any]:
        if tf not in TF_SECONDS:
            tf = DEFAULT_TF
        candles = eng.candles_by_tf.get(tf) or await eng.ensure_candles(tf)
        profile = await eng.ensure_profile()
        quote_info = self._build_quote_payload(eng, candles, profile)
        last_candle = candles[-1] if candles else None
        osc = eng.analyzer.compute_oscillators(candles[-60:]) if candles else {}

        assert self.hub is not None
        vix_c = await self.hub.fetch_benchmark_candles("^VIX", interval="1d", rng="6mo")
        vix_last = round(float(vix_c[-1]["close"]), 2) if vix_c else 0.0

        return {
            "type": "tick",
            "server_ts": int(time.time()),
            "market": eng.market,
            "symbol": eng.symbol,
            "timeframe": tf,
            "status": self._get_status(eng),
            "quote": quote_info,
            "last_candle": last_candle,
            "osc_tick": {
                "rsi": osc.get("rsi", [])[-1] if osc.get("rsi") else None,
                "cci": osc.get("cci", [])[-1] if osc.get("cci") else None,
            },
            "vix_last": vix_last,
        }

    async def _poll_and_broadcast_loop(self) -> None:
        """Periodically refresh active client quotes/candles and push delta ticks via WebSocket."""
        cycle = 0
        while True:
            try:
                if self.clients:
                    groups: dict[tuple[str, str, str], list[web.WebSocketResponse]] = {}
                    for ws, cfg in list(self.clients.items()):
                        if ws.closed:
                            self.clients.pop(ws, None)
                            continue
                        groups.setdefault(
                            (
                                cfg.get("market", DEFAULT_MARKET),
                                cfg.get("symbol", DEFAULT_SYMBOL),
                                cfg.get("tf", DEFAULT_TF),
                            ),
                            [],
                        ).append(ws)

                    for (mkt, sym, tf), sockets in groups.items():
                        eng = self.engines.get((mkt, sym))
                        if not eng:
                            continue
                        await eng.ensure_live_quote()
                        if cycle % 3 == 0:
                            await eng.ensure_candles(tf)
                        tick = await self.build_delta_tick(eng, tf=tf)
                        payload = fast_dumps(tick)
                        await asyncio.gather(
                            *(self._safe_send(ws, payload) for ws in sockets),
                            return_exceptions=True,
                        )
                cycle += 1
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("Broadcast loop error: %s", exc)
            await asyncio.sleep(5.0)

    async def _prune_loop(self) -> None:
        while True:
            await asyncio.sleep(45.0)
            await self._evict_idle_engines()

    async def _catalog_loop(self) -> None:
        while True:
            await asyncio.sleep(180.0)
            if self.hub:
                await self.hub.refresh_catalogs()

    async def _keep_alive_loop(self) -> None:
        base_url = (os.environ.get("KEEP_ALIVE_URL") or os.environ.get("RENDER_EXTERNAL_URL") or "").strip().rstrip("/")
        if not base_url:
            return
        ping_url = f"{base_url}/api/health?ka=1"
        interval_sec = max(120, int(os.environ.get("KEEP_ALIVE_INTERVAL_SEC", "540")))
        logger.info("Keep-alive enabled: pinging %s every %ss", ping_url, interval_sec)
        while True:
            try:
                await asyncio.sleep(interval_sec)
                if not self._http_session or self._http_session.closed:
                    continue
                async with self._http_session.get(
                    ping_url,
                    timeout=aiohttp.ClientTimeout(total=20, connect=10),
                    headers={"User-Agent": "ProInvestKeepAlive/1.0"},
                ) as resp:
                    await resp.read()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("Keep-alive ping warning: %s", exc)

    async def _alerts_loop(self) -> None:
        """Evaluates user alerts across ALL alerted stocks/indices every 10s and sends Web Push."""
        while True:
            try:
                if self.alerts.has_active_alerts() and self.hub:
                    active_targets = self.alerts.get_active_targets()
                    metrics_by_target: dict[tuple[str, str], dict[str, float]] = {}

                    vix_c = await self.hub.fetch_benchmark_candles("^VIX", interval="1d", rng="1mo")
                    vix_last = float(vix_c[-1]["close"]) if vix_c else 0.0

                    syms = list({sym for _, sym in active_targets})
                    batch_q = await self.hub.fetch_batch_quotes(syms) if syms else {}
                    for mkt, sym in active_targets:
                        q = batch_q.get(sym, {})
                        metrics_by_target[(mkt, sym)] = {
                            "price": float(q.get("price") or 0.0),
                            "vix": vix_last,
                        }

                    osc_by_target: dict[tuple[str, str, str], dict[str, float]] = {}
                    for mkt, sym, tf in self.alerts.get_active_osc_targets():
                        if tf not in TF_SECONDS:
                            continue
                        eng = await self.get_engine(sym, market=mkt)
                        candles = await eng.ensure_candles(tf)
                        if candles:
                            osc = eng.analyzer.compute_oscillators(candles)
                            entry_osc: dict[str, float] = {}
                            if osc.get("rsi"):
                                entry_osc["rsi"] = float(osc["rsi"][-1]["value"])
                            if osc.get("cci"):
                                entry_osc["cci"] = float(osc["cci"][-1]["value"])
                            if entry_osc:
                                osc_by_target[(mkt, sym, tf)] = entry_osc

                    rinsig_by_target: dict[tuple[str, str, str], dict[str, Any]] = {}
                    now_rs = time.time()
                    for mkt, sym, tf in self.alerts.get_active_rinsignal_targets():
                        if tf not in TF_SECONDS:
                            continue
                        eng = await self.get_engine(sym, market=mkt)
                        candles = await eng.ensure_candles(tf)
                        if not candles or len(candles) < 62:
                            continue
                        closed_ts = int(candles[-2]["time"])
                        cached = eng.rinsig_alert_cache.get(tf)
                        if cached and cached[1] == closed_ts and (now_rs - cached[0]) < 20.0:
                            rinsig_by_target[(mkt, sym, tf)] = cached[2]
                        else:
                            rs_res = eng.analyzer.compute_rinsignal_pro(candles)
                            eng.rinsig_alert_cache[tf] = (now_rs, closed_ts, rs_res)
                            rinsig_by_target[(mkt, sym, tf)] = rs_res

                    proai_by_target: dict[tuple[str, str, str], dict[str, Any]] = {}
                    for mkt, sym, tf in self.alerts.get_active_proai_targets():
                        if tf not in TF_SECONDS:
                            continue
                        eng = await self.get_engine(sym, market=mkt)
                        candles = await eng.ensure_candles(tf)
                        if not candles or len(candles) < 65:
                            continue
                        st = eng.analyzer.analyze_candles(candles, float(candles[-1]["close"]))
                        proai_by_target[(mkt, sym, tf)] = eng.analyzer.compute_proai_quant(candles, structure=st)

                    adx_by_target: dict[tuple[str, str, str], dict[str, Any]] = {}
                    for mkt, sym, tf in self.alerts.get_active_adx_targets():
                        if tf not in TF_SECONDS:
                            continue
                        eng = await self.get_engine(sym, market=mkt)
                        candles = await eng.ensure_candles(tf)
                        if not candles or len(candles) < 35:
                            continue
                        adx_by_target[(mkt, sym, tf)] = eng.analyzer.compute_adx_di(candles)

                    ribbon_by_target: dict[tuple[str, str, str], dict[str, Any]] = {}
                    for mkt, sym, tf in self.alerts.get_active_ribbon_targets():
                        if tf not in TF_SECONDS:
                            continue
                        eng = await self.get_engine(sym, market=mkt)
                        candles = await eng.ensure_candles(tf)
                        if not candles or len(candles) < 95:
                            continue
                        ribbon_by_target[(mkt, sym, tf)] = eng.analyzer.compute_trend_ribbon_pro(candles)

                    smartflow_by_target: dict[tuple[str, str, str], dict[str, Any]] = {}
                    for mkt, sym, tf in self.alerts.get_active_smartflow_targets():
                        if tf not in TF_SECONDS:
                            continue
                        eng = await self.get_engine(sym, market=mkt)
                        candles = await eng.ensure_candles(tf)
                        if not candles or len(candles) < 25:
                            continue
                        smartflow_by_target[(mkt, sym, tf)] = eng.analyzer.compute_smart_flow(candles)

                    triggered = await self.alerts.evaluate_and_dispatch(
                        metrics_by_target, osc_by_target, rinsig_by_target, proai_by_target, adx_by_target,
                        ribbon_by_target, smartflow_by_target,
                    )
                    for ev in triggered:
                        payload = fast_dumps({"type": "alert_triggered", "data": ev})
                        cid = ev.get("client_id", "")
                        for ws, cfg in list(self.clients.items()):
                            if ws.closed:
                                continue
                            ws_cid = cfg.get("client_id", "")
                            if not cid or cid == "default" or ws_cid == cid:
                                asyncio.create_task(self._safe_send(ws, payload))
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("Alerts loop error: %s", exc)
            await asyncio.sleep(10.0)

    # ------------------------------------------------------------------
    # HTTP & WebSocket Handlers
    # ------------------------------------------------------------------
    async def handle_index(self, request: web.Request) -> web.StreamResponse:
        resp = web.FileResponse(STATIC_DIR / "index.html")
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    async def handle_manifest(self, request: web.Request) -> web.StreamResponse:
        resp = web.FileResponse(STATIC_DIR / "manifest.json")
        resp.headers["Content-Type"] = "application/manifest+json; charset=utf-8"
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    async def handle_sw(self, request: web.Request) -> web.StreamResponse:
        resp = web.FileResponse(STATIC_DIR / "sw.js")
        resp.headers["Content-Type"] = "application/javascript; charset=utf-8"
        resp.headers["Service-Worker-Allowed"] = "/"
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    async def handle_health(self, request: web.Request) -> web.Response:
        assert self.hub is not None
        nvda = self.engines.get((DEFAULT_MARKET, DEFAULT_SYMBOL))
        return web.Response(
            text=fast_dumps({
                "ok": True,
                "app": "ProInvest",
                "uptime_sec": int(time.time() - self._started_at),
                "catalog_counts": {k: len(v) for k, v in self.hub.catalogs.items()},
                "active_engines": [f"{mk}:{sym}" for mk, sym in self.engines.keys()],
                "nvda_price": (nvda.live_quote or {}).get("price", 0) if nvda else 0,
                "clients": len(self.clients),
            }),
            content_type="application/json",
        )

    async def handle_symbols(self, request: web.Request) -> web.Response:
        assert self.hub is not None
        mkt = normalize_market(request.query.get("market"))
        if not self.hub.catalogs.get(mkt):
            await self.hub.refresh_catalogs()
        items = self.hub.catalogs.get(mkt) or []
        return web.Response(
            text=fast_dumps({
                "market": mkt,
                "updated_at": int(self.hub.catalog_updated_at.get(mkt, 0.0)),
                "count": len(items),
                "symbols": items,
            }),
            content_type="application/json",
        )

    async def handle_search(self, request: web.Request) -> web.Response:
        assert self.hub is not None
        q = request.query.get("q", "")
        mkt = normalize_market(request.query.get("market"))
        items = await self.hub.search_symbols(q, market_hint=mkt)
        return web.Response(
            text=fast_dumps({"query": q, "count": len(items), "symbols": items}),
            content_type="application/json",
        )

    async def handle_state(self, request: web.Request) -> web.Response:
        mkt = normalize_market(request.query.get("market"))
        symbol = request.query.get("symbol", DEFAULT_SYMBOL)
        tf = request.query.get("tf", DEFAULT_TF)
        rs_bench = request.query.get("rs_bench") or None
        rs_range = request.query.get("rs_range", "6m")
        snap = await self.build_snapshot(symbol=symbol, market=mkt, tf=tf, rs_bench=rs_bench, rs_range=rs_range)
        return web.Response(text=fast_dumps(snap), content_type="application/json")

    async def handle_history(self, request: web.Request) -> web.Response:
        mkt = normalize_market(request.query.get("market"))
        symbol = request.query.get("symbol", DEFAULT_SYMBOL)
        tf = request.query.get("tf", DEFAULT_TF)
        try:
            before_ts = int(request.query.get("before", "0"))
        except ValueError:
            before_ts = 0
        eng = await self.get_engine(symbol, market=mkt)
        older = await eng.fetch_older_candles(tf=tf, before_ts=before_ts)
        return web.Response(
            text=fast_dumps({"market": eng.market, "symbol": eng.symbol, "candles": older, "has_more": len(older) >= 15}),
            content_type="application/json",
        )

    async def handle_rs(self, request: web.Request) -> web.Response:
        mkt = normalize_market(request.query.get("market"))
        symbol = request.query.get("symbol", DEFAULT_SYMBOL)
        rs_bench = request.query.get("rs_bench") or None
        rs_range = request.query.get("rs_range", "6m")
        eng = await self.get_engine(symbol, market=mkt)
        data = await self.build_rs_payload(eng, bench_symbol=rs_bench, rs_range=rs_range)
        return web.Response(text=fast_dumps(data), content_type="application/json")

    async def handle_news(self, request: web.Request) -> web.Response:
        mkt = normalize_market(request.query.get("market"))
        symbol = request.query.get("symbol", DEFAULT_SYMBOL)
        force = request.query.get("force") == "1"
        eng = await self.get_engine(symbol, market=mkt)
        profile = await eng.ensure_profile()
        tl = await eng.ensure_timeline(profile, force=force)
        return web.Response(text=fast_dumps(tl), content_type="application/json")

    async def handle_vapid_key(self, request: web.Request) -> web.Response:
        return web.Response(
            text=fast_dumps({"publicKey": self.alerts.vapid.public_key_b64}),
            content_type="application/json",
        )

    async def handle_alerts_sync(self, request: web.Request) -> web.Response:
        try:
            body = fast_loads(await request.read())
        except Exception:
            return web.Response(status=400, text=fast_dumps({"ok": False, "error": "Invalid JSON"}), content_type="application/json")
        cid = str(body.get("client_id") or "")
        alerts = body.get("alerts")
        sub = body.get("subscription")
        res = self.alerts.sync_client(cid, alerts=alerts, subscription=sub)
        return web.Response(text=fast_dumps(res), content_type="application/json")

    async def handle_push_subscribe(self, request: web.Request) -> web.Response:
        try:
            body = fast_loads(await request.read())
        except Exception:
            return web.Response(status=400, text=fast_dumps({"ok": False, "error": "Invalid JSON"}), content_type="application/json")
        cid = str(body.get("client_id") or "")
        sub = body.get("subscription") or {}
        res = self.alerts.register_subscription(cid, sub)
        return web.Response(text=fast_dumps(res), content_type="application/json")

    async def handle_push_unsubscribe(self, request: web.Request) -> web.Response:
        try:
            body = fast_loads(await request.read())
        except Exception:
            return web.Response(status=400, text=fast_dumps({"ok": False, "error": "Invalid JSON"}), content_type="application/json")
        cid = str(body.get("client_id") or "")
        ep = str(body.get("endpoint") or "")
        res = self.alerts.remove_subscription(cid, ep)
        return web.Response(text=fast_dumps(res), content_type="application/json")

    async def handle_push_test(self, request: web.Request) -> web.Response:
        try:
            body = fast_loads(await request.read())
        except Exception:
            body = {}
        cid = str(body.get("client_id") or "")
        res = await self.alerts.send_test_push(cid)
        return web.Response(text=fast_dumps(res), content_type="application/json")

    async def handle_ws(self, request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(heartbeat=20.0, compress=False)
        await ws.prepare(request)

        mkt = normalize_market(request.query.get("market"))
        symbol = self._resolve_symbol(request.query.get("symbol", DEFAULT_SYMBOL), mkt)
        tf = request.query.get("tf", DEFAULT_TF)
        rs_bench = request.query.get("rs_bench") or ("^NDX" if mkt == "nasdaq" else "^GSPC")
        rs_range = request.query.get("rs_range", "6m")
        client_id = request.query.get("cid", "")[:80]
        if tf not in TF_SECONDS:
            tf = DEFAULT_TF
        if rs_range not in RS_RANGE_CFG:
            rs_range = "6m"

        self.clients[ws] = {
            "market": mkt,
            "symbol": symbol,
            "tf": tf,
            "rs_bench": rs_bench,
            "rs_range": rs_range,
            "client_id": client_id,
        }

        try:
            snap = await self.build_snapshot(symbol=symbol, market=mkt, tf=tf, rs_bench=rs_bench, rs_range=rs_range)
            await ws.send_str(fast_dumps(snap))
        except Exception as exc:
            logger.warning("Initial WS snapshot (%s:%s) error: %s", mkt, symbol, exc)

        try:
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    try:
                        cmd = fast_loads(msg.data)
                    except Exception:
                        continue
                    if cmd.get("action") == "config":
                        new_mkt = normalize_market(cmd.get("market", self.clients[ws]["market"]))
                        new_sym = self._resolve_symbol(cmd.get("symbol", self.clients[ws]["symbol"]), new_mkt)
                        new_tf = cmd.get("tf", self.clients[ws]["tf"])
                        new_bench = cmd.get("rs_bench") or ("^NDX" if new_mkt == "nasdaq" else "^GSPC")
                        new_rng = cmd.get("rs_range", self.clients[ws]["rs_range"])
                        self.clients[ws]["market"] = new_mkt
                        self.clients[ws]["symbol"] = new_sym
                        if new_tf in TF_SECONDS:
                            self.clients[ws]["tf"] = new_tf
                        self.clients[ws]["rs_bench"] = new_bench
                        if new_rng in RS_RANGE_CFG:
                            self.clients[ws]["rs_range"] = new_rng

                        snap = await self.build_snapshot(
                            symbol=new_sym,
                            market=new_mkt,
                            tf=self.clients[ws]["tf"],
                            rs_bench=self.clients[ws]["rs_bench"],
                            rs_range=self.clients[ws]["rs_range"],
                        )
                        await ws.send_str(fast_dumps(snap))
                elif msg.type == WSMsgType.ERROR:
                    break
        finally:
            self.clients.pop(ws, None)

        return ws

    async def on_startup(self, app: web.Application) -> None:
        timeout = aiohttp.ClientTimeout(total=15, connect=6)
        connector = aiohttp.TCPConnector(limit=64, ttl_dns_cache=300, keepalive_timeout=60)
        self._http_session = aiohttp.ClientSession(
            timeout=timeout,
            connector=connector,
            headers={"User-Agent": "ProInvest/1.0", "Accept": "application/json"},
            json_serialize=lambda obj: json.dumps(obj),
        )
        self.hub = MarketDataHub(self._http_session)
        self.news_eng = NewsCalendarEngine(self._http_session)

        await self.hub.refresh_catalogs()
        # Pre-warm NVDA + VIX + Fear & Greed concurrently
        eng = await self.get_engine(DEFAULT_SYMBOL, market=DEFAULT_MARKET)
        await asyncio.gather(
            eng.ensure_candles(DEFAULT_TF),
            eng.ensure_live_quote(),
            self.hub.fetch_benchmark_candles("^VIX", interval="1d", rng="6mo"),
            self.hub.fetch_cnn_fear_greed(),
            return_exceptions=True,
        )
        await self.alerts.start()
        self._poll_task = asyncio.create_task(self._poll_and_broadcast_loop(), name="poll_broadcast")
        self._prune_task = asyncio.create_task(self._prune_loop(), name="prune")
        self._alert_task = asyncio.create_task(self._alerts_loop(), name="alerts")
        self._catalog_task = asyncio.create_task(self._catalog_loop(), name="catalog")
        self._keep_alive_task = asyncio.create_task(self._keep_alive_loop(), name="keep_alive")
        logger.info(
            "ProInvest started (NASDAQ: %d tickers, S&P 500: %d tickers)",
            len(self.hub.catalogs["nasdaq"]),
            len(self.hub.catalogs["sp500"]),
        )

    async def on_cleanup(self, app: web.Application) -> None:
        for task in (
            self._poll_task,
            self._prune_task,
            self._alert_task,
            self._catalog_task,
            self._keep_alive_task,
        ):
            if task:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        await self.alerts.stop()
        self.engines.clear()
        for ws in list(self.clients.keys()):
            await ws.close()
        if self._http_session and not self._http_session.closed:
            await self._http_session.close()


def create_app() -> web.Application:
    srv = ProInvestServer()
    app = web.Application()
    app.on_startup.append(srv.on_startup)
    app.on_cleanup.append(srv.on_cleanup)

    app.router.add_get("/", srv.handle_index)
    app.router.add_get("/manifest.json", srv.handle_manifest)
    app.router.add_get("/sw.js", srv.handle_sw)
    app.router.add_get("/api/health", srv.handle_health)
    app.router.add_get("/api/symbols", srv.handle_symbols)
    app.router.add_get("/api/search", srv.handle_search)
    app.router.add_get("/api/state", srv.handle_state)
    app.router.add_get("/api/history", srv.handle_history)
    app.router.add_get("/api/rs", srv.handle_rs)
    app.router.add_get("/api/news", srv.handle_news)
    app.router.add_get("/api/push/vapid-key", srv.handle_vapid_key)
    app.router.add_post("/api/alerts/sync", srv.handle_alerts_sync)
    app.router.add_post("/api/push/subscribe", srv.handle_push_subscribe)
    app.router.add_post("/api/push/unsubscribe", srv.handle_push_unsubscribe)
    app.router.add_post("/api/push/test", srv.handle_push_test)
    app.router.add_get("/ws", srv.handle_ws)
    app.router.add_static("/static", STATIC_DIR, show_index=False)
    return app


if __name__ == "__main__":
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    web.run_app(create_app(), host=host, port=port, access_log=None)
