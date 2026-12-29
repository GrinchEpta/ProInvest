"""
ProInvest — Equity Technical, Relative Strength & Macro Sentiment Analysis Engine.

Computes:
- Swing High / Swing Low & Market Structure Breaks (MSB)
- Support & Resistance zones (Impulse Blocks + Volume Profile HVN) with strength % and POC
- Technical Oscillators: RSI(14) & CCI(20)
- ★ RinSignal Pro (non-repainting closed-candle RSI + MACD + EMA regime confluence)
- Relative Strength (RS) & Alpha vs Benchmark Index (S&P 500 / NASDAQ-100)
- Volatility & Sentiment alignment: CBOE VIX + CNN Fear & Greed
- Institutional Accumulation / Distribution Volume Z-Score
"""

from __future__ import annotations

import time
from typing import Any

import numpy as np


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _price_decimals(price: float) -> int:
    ap = abs(float(price or 0.0))
    if ap >= 1000.0:
        return 2
    if ap >= 1.0:
        return 2
    if ap >= 0.01:
        return 4
    return 6


def _round_px(val: float, ref: float | None = None) -> float:
    dec = _price_decimals(ref if (ref is not None and ref > 0) else val)
    return round(float(val), dec)


def _format_px(val: float, is_index: bool = False) -> str:
    v = float(val or 0.0)
    prefix = "" if is_index else "$"
    if abs(v) >= 1000.0:
        return f"{prefix}{v:,.2f}"
    if abs(v) >= 1.0:
        return f"{prefix}{v:,.2f}"
    return f"{prefix}{v:.4f}"


def _format_usd(val: float) -> str:
    abs_v = abs(float(val or 0.0))
    sign = "-" if val < 0 else ""
    if abs_v >= 1_000_000_000_000:
        return f"{sign}${abs_v / 1_000_000_000_000:.2f}T"
    if abs_v >= 1_000_000_000:
        return f"{sign}${abs_v / 1_000_000_000:.2f}B"
    if abs_v >= 1_000_000:
        return f"{sign}${abs_v / 1_000_000:.1f}M"
    if abs_v >= 1_000:
        return f"{sign}${abs_v / 1_000:.1f}K"
    return f"{sign}${abs_v:.0f}"


def _format_shares(val: float) -> str:
    abs_v = abs(float(val or 0.0))
    if abs_v >= 1_000_000_000:
        return f"{abs_v / 1_000_000_000:.2f}B"
    if abs_v >= 1_000_000:
        return f"{abs_v / 1_000_000:.1f}M"
    if abs_v >= 1_000:
        return f"{abs_v / 1_000:.1f}K"
    return f"{abs_v:.0f}"


class StockAnalyzer:
    """Pure equity structure, oscillator, RS, VIX & volume accumulation analyzer."""

    def __init__(self, symbol: str = "NVDA") -> None:
        self.symbol: str = symbol.upper()

    def analyze_candles(
        self,
        candles: list[dict[str, Any]],
        current_price: float,
    ) -> dict[str, Any]:
        if len(candles) < 30:
            return {
                "zones": [],
                "msbs": [],
                "structure": "neutral",
                "structure_ru": "Накопление данных...",
                "atr": 0.0,
                "poc": _round_px(current_price) if current_price else 0.0,
            }

        data = candles[-260:]
        n = len(data)
        times = np.array([int(c["time"]) for c in data], dtype=np.int64)
        opens = np.array([float(c["open"]) for c in data], dtype=np.float64)
        highs = np.array([float(c["high"]) for c in data], dtype=np.float64)
        lows = np.array([float(c["low"]) for c in data], dtype=np.float64)
        closes = np.array([float(c["close"]) for c in data], dtype=np.float64)
        vols = np.array([max(float(c.get("volume", 0.0)), 1.0) for c in data], dtype=np.float64)

        if current_price <= 0:
            current_price = float(closes[-1])

        # ATR(14)
        prev_close = np.roll(closes, 1)
        prev_close[0] = closes[0]
        tr = np.maximum(
            highs - lows,
            np.maximum(np.abs(highs - prev_close), np.abs(lows - prev_close)),
        )
        atr = float(np.mean(tr[-14:]))
        atr = max(atr, current_price * 0.001)

        # 1. Volume Profile (48 price bins -> POC & High-Volume Nodes)
        price_min = float(np.min(lows))
        price_max = float(np.max(highs))
        price_span = max(price_max - price_min, atr)
        num_bins = 48
        bin_size = price_span / num_bins
        vp_bins = np.zeros(num_bins, dtype=np.float64)

        for i in range(n):
            typical = (highs[i] + lows[i] + closes[i]) / 3.0
            b_idx = int(_clamp((typical - price_min) / bin_size, 0, num_bins - 1))
            lo_idx = int(_clamp((lows[i] - price_min) / bin_size, 0, num_bins - 1))
            hi_idx = int(_clamp((highs[i] - price_min) / bin_size, 0, num_bins - 1))
            span_bins = max(hi_idx - lo_idx + 1, 1)
            vp_bins[lo_idx : hi_idx + 1] += vols[i] / span_bins
            vp_bins[b_idx] += vols[i] * 0.35

        max_vp = float(np.max(vp_bins)) if np.max(vp_bins) > 0 else 1.0
        poc_idx = int(np.argmax(vp_bins))
        poc_price = price_min + (poc_idx + 0.5) * bin_size

        def volume_score_at(lo_p: float, hi_p: float) -> float:
            li = int(_clamp((lo_p - price_min) / bin_size, 0, num_bins - 1))
            hi = int(_clamp((hi_p - price_min) / bin_size, 0, num_bins - 1))
            peak = float(np.max(vp_bins[li : hi + 1]))
            return _clamp(peak / max_vp, 0.0, 1.0)

        # 2. Swing Highs & Swing Lows -> MSB (Market Structure Breaks)
        pivot_len = 4
        swing_highs: list[tuple[int, float]] = []
        swing_lows: list[tuple[int, float]] = []

        for i in range(pivot_len, n - pivot_len):
            win_h = highs[i - pivot_len : i + pivot_len + 1]
            win_l = lows[i - pivot_len : i + pivot_len + 1]
            if highs[i] == np.max(win_h) and highs[i] > highs[i - 1]:
                swing_highs.append((i, float(highs[i])))
            if lows[i] == np.min(win_l) and lows[i] < lows[i - 1]:
                swing_lows.append((i, float(lows[i])))

        msbs: list[dict[str, Any]] = []
        raw_zones: list[dict[str, Any]] = []

        sh_ptr = 0
        sl_ptr = 0
        active_sh: tuple[int, float] | None = None
        active_sl: tuple[int, float] | None = None
        last_msb_dir = "neutral"

        for i in range(pivot_len + 1, n):
            while sh_ptr < len(swing_highs) and swing_highs[sh_ptr][0] <= i - pivot_len:
                active_sh = swing_highs[sh_ptr]
                sh_ptr += 1
            while sl_ptr < len(swing_lows) and swing_lows[sl_ptr][0] <= i - pivot_len:
                active_sl = swing_lows[sl_ptr]
                sl_ptr += 1

            if active_sh is not None and closes[i] > active_sh[1]:
                sh_idx, sh_price = active_sh
                msbs.append({
                    "type": "bullish",
                    "price": _round_px(sh_price, current_price),
                    "start_time": int(times[sh_idx]),
                    "end_time": int(times[i]),
                    "label": "MSB",
                })
                last_msb_dir = "bullish"

                ob_idx = i - 1
                lowest_val = float("inf")
                for k in range(max(sh_idx, i - 18), i):
                    if closes[k] < opens[k] and lows[k] < lowest_val:
                        lowest_val = float(lows[k])
                        ob_idx = k
                if lowest_val == float("inf"):
                    ob_idx = int(sh_idx + np.argmin(lows[sh_idx:i]))

                z_low = float(lows[ob_idx])
                z_high = float(max(opens[ob_idx], closes[ob_idx]))
                if z_high - z_low < atr * 0.25:
                    z_high = z_low + atr * 0.45
                if z_high - z_low > atr * 1.4:
                    z_high = z_low + atr * 1.1

                raw_zones.append({
                    "origin_idx": ob_idx,
                    "start_time": int(times[ob_idx]),
                    "low": z_low,
                    "high": z_high,
                    "bias": "demand",
                    "source": "Зона спроса (MSB)",
                    "impulse": float((closes[i] - z_low) / atr),
                })
                active_sh = None

            if active_sl is not None and closes[i] < active_sl[1]:
                sl_idx, sl_price = active_sl
                msbs.append({
                    "type": "bearish",
                    "price": _round_px(sl_price, current_price),
                    "start_time": int(times[sl_idx]),
                    "end_time": int(times[i]),
                    "label": "MSB",
                })
                last_msb_dir = "bearish"

                ob_idx = i - 1
                highest_val = -1.0
                for k in range(max(sl_idx, i - 18), i):
                    if closes[k] > opens[k] and highs[k] > highest_val:
                        highest_val = float(highs[k])
                        ob_idx = k
                if highest_val < 0:
                    ob_idx = int(sl_idx + np.argmax(highs[sl_idx:i]))

                z_high = float(highs[ob_idx])
                z_low = float(min(opens[ob_idx], closes[ob_idx]))
                if z_high - z_low < atr * 0.25:
                    z_low = z_high - atr * 0.45
                if z_high - z_low > atr * 1.4:
                    z_low = z_high - atr * 1.1

                raw_zones.append({
                    "origin_idx": ob_idx,
                    "start_time": int(times[ob_idx]),
                    "low": z_low,
                    "high": z_high,
                    "bias": "supply",
                    "source": "Зона предложения (MSB)",
                    "impulse": float((z_high - closes[i]) / atr),
                })
                active_sl = None

        # 3. High-Volume Nodes (Volume Profile S/R zones)
        vp_peaks: list[tuple[int, float]] = []
        for b in range(1, num_bins - 1):
            if vp_bins[b] >= vp_bins[b - 1] and vp_bins[b] >= vp_bins[b + 1]:
                if vp_bins[b] / max_vp >= 0.45:
                    vp_peaks.append((b, float(vp_bins[b] / max_vp)))
        vp_peaks.sort(key=lambda x: x[1], reverse=True)

        for b_idx, rel_vol in vp_peaks[:6]:
            mid = price_min + (b_idx + 0.5) * bin_size
            half_w = max(bin_size * 0.65, atr * 0.28)
            raw_zones.append({
                "origin_idx": max(0, n - 120),
                "start_time": int(times[max(0, n - 120)]),
                "low": mid - half_w,
                "high": mid + half_w,
                "bias": "demand" if mid <= current_price else "supply",
                "source": "Кластер объёма (VP)",
                "impulse": 1.2 + rel_vol * 1.5,
            })

        # 4. Merge overlapping zones & score each zone (0-99%)
        merged: list[dict[str, Any]] = []
        raw_zones.sort(key=lambda z: (z["low"] + z["high"]) * 0.5)

        for z in raw_zones:
            placed = False
            for m in merged:
                overlap_pad = atr * 0.35
                if z["low"] <= m["high"] + overlap_pad and z["high"] >= m["low"] - overlap_pad:
                    m["low"] = min(m["low"], z["low"])
                    m["high"] = max(m["high"], z["high"])
                    if m["high"] - m["low"] > atr * 1.35:
                        mid = (m["low"] + m["high"]) * 0.5
                        m["low"] = mid - atr * 0.65
                        m["high"] = mid + atr * 0.65
                    m["start_time"] = min(m["start_time"], z["start_time"])
                    m["origin_idx"] = min(m["origin_idx"], z["origin_idx"])
                    m["impulse"] = max(m["impulse"], z["impulse"])
                    m["confluences"] += 1
                    if "MSB" in z["source"] and "MSB" not in m["source"]:
                        m["source"] = "MSB + Объём (VP)"
                    placed = True
                    break
            if not placed:
                z_copy = dict(z)
                z_copy["confluences"] = 1
                merged.append(z_copy)

        max_allowed_dist_pct = max(12.0, (price_span / max(current_price, 1e-9)) * 95.0)
        bucket_step = max(current_price * 0.0005, atr * 0.25, 1e-6)

        scored_zones: list[dict[str, Any]] = []
        for z in merged:
            z_low = z["low"]
            z_high = z["high"]
            mid = (z_low + z_high) * 0.5

            dist_pct = ((mid - current_price) / current_price) * 100.0 if current_price > 0 else 0.0
            if abs(dist_pct) > max_allowed_dist_pct:
                continue

            if current_price > z_high:
                z_type = "support"
            elif current_price < z_low:
                z_type = "resistance"
            else:
                z_type = "support" if z["bias"] == "demand" else "resistance"

            touches = 0
            breaches = 0
            start_scan = min(z["origin_idx"] + 2, n - 1)
            for k in range(start_scan, n):
                if lows[k] <= z_high and highs[k] >= z_low:
                    touches += 1
                if z_type == "support" and closes[k] < z_low:
                    breaches += 1
                elif z_type == "resistance" and closes[k] > z_high:
                    breaches += 1

            vp_s = volume_score_at(z_low, z_high)
            imp_s = _clamp(z["impulse"] / 2.8, 0.25, 1.0)
            conf_s = _clamp(0.45 + (z["confluences"] - 1) * 0.24, 0.45, 1.0)
            fresh_bonus = 0.16 if touches <= 2 else (0.06 if touches <= 5 else -0.05)
            breach_penalty = min(breaches * 0.05, 0.18)

            raw_strength = 0.46 * vp_s + 0.30 * imp_s + 0.24 * conf_s + fresh_bonus - breach_penalty
            strength_pct = int(round(_clamp(raw_strength * 100.0, 30.0, 96.0)))
            in_zone_now = z_low - current_price * 0.002 <= current_price <= z_high + current_price * 0.002
            bucket_key = f"{z_type[0]}-{int(round(mid / bucket_step))}"

            if in_zone_now:
                status_label = "Цена тестирует ключевую зону"
            elif z_type == "support":
                status_label = f"Зона интереса покупателей • касаний: {touches}"
            else:
                status_label = f"Зона фиксации / сопротивления • касаний: {touches}"

            scored_zones.append({
                "id": bucket_key,
                "type": z_type,
                "type_ru": "Поддержка" if z_type == "support" else "Сопротивление",
                "low": _round_px(z_low, current_price),
                "high": _round_px(z_high, current_price),
                "mid": _round_px(mid, current_price),
                "start_time": z["start_time"],
                "strength": strength_pct,
                "source": z["source"],
                "touches": touches,
                "dist_pct": round(dist_pct, 2),
                "in_zone": in_zone_now,
                "vp_pct": int(round(vp_s * 100)),
                "status_label": status_label,
            })

        supports = [z for z in scored_zones if z["type"] == "support"]
        resistances = [z for z in scored_zones if z["type"] == "resistance"]
        supports.sort(key=lambda z: (abs(z["dist_pct"]) * 0.55 - z["strength"] * 0.04))
        resistances.sort(key=lambda z: (abs(z["dist_pct"]) * 0.55 - z["strength"] * 0.04))

        final_zones = supports[:4] + resistances[:4]
        final_zones.sort(key=lambda z: z["mid"], reverse=True)

        structure_ru = {
            "bullish": "Восходящая (MSB ↑)",
            "bearish": "Нисходящая (MSB ↓)",
            "neutral": "Консолидация / Боковик",
        }[last_msb_dir]

        return {
            "zones": final_zones,
            "msbs": msbs[-12:],
            "structure": last_msb_dir,
            "structure_ru": structure_ru,
            "atr": _round_px(atr, current_price),
            "poc": _round_px(poc_price, current_price),
        }

    # ------------------------------------------------------------------
    # Technical Oscillators: RSI(14) & CCI(20)
    # ------------------------------------------------------------------
    def compute_oscillators(
        self,
        candles: list[dict[str, Any]],
        rsi_period: int = 14,
        cci_period: int = 20,
    ) -> dict[str, Any]:
        n = len(candles)
        if n < max(rsi_period, cci_period) + 2:
            return {"rsi": [], "cci": [], "rsi_last": None, "cci_last": None}

        times = [int(c["time"]) for c in candles]
        highs = np.array([float(c["high"]) for c in candles], dtype=np.float64)
        lows = np.array([float(c["low"]) for c in candles], dtype=np.float64)
        closes = np.array([float(c["close"]) for c in candles], dtype=np.float64)

        deltas = np.diff(closes)
        gains = np.where(deltas > 0, deltas, 0.0)
        losses = np.where(deltas < 0, -deltas, 0.0)

        avg_gain = float(np.mean(gains[:rsi_period]))
        avg_loss = float(np.mean(losses[:rsi_period]))

        rsi_points: list[dict[str, Any]] = []
        for i in range(rsi_period, n):
            if i > rsi_period:
                avg_gain = (avg_gain * (rsi_period - 1) + float(gains[i - 1])) / rsi_period
                avg_loss = (avg_loss * (rsi_period - 1) + float(losses[i - 1])) / rsi_period
            if avg_loss <= 1e-12:
                val = 100.0 if avg_gain > 0 else 50.0
            else:
                rs = avg_gain / avg_loss
                val = 100.0 - (100.0 / (1.0 + rs))
            rsi_points.append({"time": times[i], "value": round(val, 2)})

        tp = (highs + lows + closes) / 3.0
        cci_points: list[dict[str, Any]] = []
        for i in range(cci_period - 1, n):
            window = tp[i - cci_period + 1 : i + 1]
            sma = float(np.mean(window))
            mad = float(np.mean(np.abs(window - sma)))
            cci_val = 0.0 if mad <= 1e-12 else (float(tp[i]) - sma) / (0.015 * mad)
            cci_points.append({"time": times[i], "value": round(_clamp(cci_val, -400.0, 400.0), 1)})

        return {
            "rsi": rsi_points[-1000:],
            "cci": cci_points[-1000:],
            "rsi_last": rsi_points[-1]["value"] if rsi_points else None,
            "cci_last": cci_points[-1]["value"] if cci_points else None,
        }

    # ------------------------------------------------------------------
    # ★ RinSignal Pro (Non-repainting closed-candle confluence)
    # ------------------------------------------------------------------
    def compute_rinsignal_pro(self, candles: list[dict[str, Any]]) -> dict[str, Any]:
        if not candles or len(candles) < 62:
            return {"latest_closed_ts": 0, "osc_last": None, "signal": None}

        closed = candles[:-1]
        n = len(closed)
        closes = [float(c["close"]) for c in closed]

        def _ema(vals: list[float], p: int) -> list[float]:
            k = 2.0 / (p + 1)
            out = [vals[0]] * len(vals)
            for idx in range(1, len(vals)):
                out[idx] = vals[idx] * k + out[idx - 1] * (1.0 - k)
            return out

        ema8 = _ema(closes, 8)
        ema13 = _ema(closes, 13)
        ema50 = _ema(closes, 50)

        rsi_full = [50.0] * n
        ag = 0.0
        al = 0.0
        for i in range(1, 15):
            d = closes[i] - closes[i - 1]
            if d > 0:
                ag += d
            else:
                al -= d
        ag /= 14.0
        al /= 14.0
        for i in range(14, n):
            if i > 14:
                d = closes[i] - closes[i - 1]
                ag = (ag * 13.0 + (d if d > 0 else 0.0)) / 14.0
                al = (al * 13.0 + (-d if d < 0 else 0.0)) / 14.0
            rsi_full[i] = (100.0 if ag > 0 else 50.0) if al <= 1e-12 else (100.0 - 100.0 / (1.0 + ag / al))

        rsi_s = [50.0] * n
        for i in range(14, n):
            rsi_s[i] = rsi_full[i] if i == 14 else (rsi_full[i] * 0.5 + rsi_s[i - 1] * 0.5)

        e_f = _ema(closes, 12)
        e_s = _ema(closes, 26)
        macd_l = [e_f[i] - e_s[i] for i in range(n)]
        sig_l = _ema(macd_l, 9)
        macd_h = [macd_l[i] - sig_l[i] for i in range(n)]

        osc = [50.0] * n
        for i in range(34, n):
            max_abs = 1e-6
            for j in range(max(26, i - 49), i + 1):
                a = abs(macd_h[j])
                if a > max_abs:
                    max_abs = a
            macd_norm = 50.0 + max(-50.0, min(50.0, (macd_h[i] / max_abs) * 48.0))
            raw = max(2.0, min(98.0, 0.72 * rsi_s[i] + 0.28 * macd_norm))
            osc[i] = raw if i == 34 else (raw * 0.62 + osc[i - 1] * 0.38)

        p_lows: list[tuple[int, float, float, float]] = []
        p_highs: list[tuple[int, float, float, float]] = []
        for i in range(38, n - 2):
            is_l = True
            is_h = True
            oi = osc[i]
            for j in range(i - 4, i + 3):
                if j == i:
                    continue
                if osc[j] <= oi:
                    is_l = False
                if osc[j] >= oi:
                    is_h = False
            if is_l:
                p_lows.append((i, oi, macd_h[i], float(closed[i]["low"])))
            if is_h:
                p_highs.append((i, oi, macd_h[i], float(closed[i]["high"])))

        last_long_bar = -999
        last_short_bar = -999
        latest_sig: dict[str, Any] | None = None

        for i in range(55, n):
            c = closed[i]
            c_open = float(c["open"])
            c_close = float(c["close"])
            bull_regime = ema50[i] > ema50[i - 5] and c_close >= ema50[i] * 0.985
            bear_regime = ema50[i] < ema50[i - 5] and c_close <= ema50[i] * 1.015

            osc_hook_up = osc[i] > osc[i - 1] and (osc[i - 1] <= osc[i - 2] or osc[i - 2] <= osc[i - 3])
            osc_hook_dn = osc[i] < osc[i - 1] and (osc[i - 1] >= osc[i - 2] or osc[i - 2] >= osc[i - 3])
            macd_up = macd_h[i] > macd_h[i - 1]
            macd_dn = macd_h[i] < macd_h[i - 1]

            if osc_hook_up and macd_up and c_close > c_open and (i - last_long_bar) >= 14 and osc[i] <= 48.0:
                min_rec = min(osc[k] for k in range(i - 5, i + 1))
                cur_low = min(float(closed[k]["low"]) for k in range(i - 4, i + 1))
                cur_osc_l = min(osc[k] for k in range(i - 4, i + 1))
                cur_macd_l = min(macd_h[k] for k in range(i - 4, i + 1))
                has_div = False
                for pi, pv, pm, p_price in reversed(p_lows):
                    gap = i - pi
                    if gap < 10:
                        continue
                    if gap > 75:
                        break
                    if cur_low <= p_price * 1.003 and cur_osc_l > pv + 2.5 and cur_macd_l > pm and pv <= 38.0:
                        has_div = True
                        break
                trend_long = bull_regime and c_close > ema8[i] and (min_rec <= 40.0 or has_div)
                rev_long = (not bull_regime) and ((has_div and min_rec <= 32.0 and c_close > ema13[i]) or (min_rec <= 22.0 and c_close > ema8[i]))
                if trend_long or rev_long:
                    last_long_bar = i
                    latest_sig = {
                        "side": "long",
                        "bar_idx": i,
                        "bar_age": (n - 1) - i,
                        "time": int(c["time"]),
                        "price": c_close,
                        "osc_val": round(osc[i], 1),
                        "is_div": has_div,
                    }

            if osc_hook_dn and macd_dn and c_close < c_open and (i - last_short_bar) >= 14 and osc[i] >= 52.0:
                max_rec = max(osc[k] for k in range(i - 5, i + 1))
                cur_high = max(float(closed[k]["high"]) for k in range(i - 4, i + 1))
                cur_osc_h = max(osc[k] for k in range(i - 4, i + 1))
                cur_macd_h = max(macd_h[k] for k in range(i - 4, i + 1))
                has_div = False
                for pi, pv, pm, p_price in reversed(p_highs):
                    gap = i - pi
                    if gap < 10:
                        continue
                    if gap > 75:
                        break
                    if cur_high >= p_price * 0.997 and cur_osc_h < pv - 2.5 and cur_macd_h < pm and pv >= 62.0:
                        has_div = True
                        break
                trend_short = bear_regime and c_close < ema8[i] and (max_rec >= 60.0 or has_div)
                rev_short = (not bear_regime) and ((has_div and max_rec >= 68.0 and c_close < ema13[i]) or (max_rec >= 78.0 and c_close < ema8[i]))
                if trend_short or rev_short:
                    last_short_bar = i
                    latest_sig = {
                        "side": "short",
                        "bar_idx": i,
                        "bar_age": (n - 1) - i,
                        "time": int(c["time"]),
                        "price": c_close,
                        "osc_val": round(osc[i], 1),
                        "is_div": has_div,
                    }

        return {
            "latest_closed_ts": int(closed[-1]["time"]),
            "osc_last": round(osc[-1], 1),
            "signal": latest_sig,
        }

    # ------------------------------------------------------------------
    # Investment Subchart 1: Relative Strength (RS) vs Index (S&P 500 / NASDAQ-100)
    # ------------------------------------------------------------------
    def compute_relative_strength(
        self,
        stock_candles: list[dict[str, Any]],
        bench_candles: list[dict[str, Any]],
        bench_name: str = "S&P 500",
        bench_symbol: str = "^GSPC",
    ) -> dict[str, Any]:
        if not stock_candles or not bench_candles:
            return {
                "points": [],
                "bench_name": bench_name,
                "bench_symbol": bench_symbol,
                "stock_ret_pct": 0.0,
                "bench_ret_pct": 0.0,
                "alpha_pct": 0.0,
                "status": "neutral",
                "label": "Загрузка сравнения с индексом...",
            }

        # Two-pointer nearest-previous alignment so daily/intraday bars align cleanly
        b_sorted = sorted(bench_candles, key=lambda x: int(x["time"]))
        b_times = [int(c["time"]) for c in b_sorted]
        b_closes = [float(c["close"]) for c in b_sorted]

        aligned: list[tuple[int, float, float]] = []
        b_idx = 0
        for sc in stock_candles:
            st = int(sc["time"])
            s_px = float(sc["close"])
            if s_px <= 0:
                continue
            while b_idx + 1 < len(b_times) and b_times[b_idx + 1] <= st:
                b_idx += 1
            if abs(b_times[b_idx] - st) > 7 * 86400 and st < b_times[0]:
                continue
            b_px = b_closes[b_idx]
            if b_px > 0:
                aligned.append((st, s_px, b_px))

        if len(aligned) < 4:
            return {
                "points": [],
                "bench_name": bench_name,
                "bench_symbol": bench_symbol,
                "stock_ret_pct": 0.0,
                "bench_ret_pct": 0.0,
                "alpha_pct": 0.0,
                "status": "neutral",
                "label": "Недостаточно общих баров для RS",
            }

        s0 = aligned[0][1]
        b0 = aligned[0][2]
        points: list[dict[str, Any]] = []
        for t, sp, bp in aligned:
            s_ret = ((sp / s0) - 1.0) * 100.0
            b_ret = ((bp / b0) - 1.0) * 100.0
            rs_idx = ((sp / bp) / (s0 / b0)) * 100.0
            points.append({
                "time": t,
                "stock_pct": round(s_ret, 2),
                "bench_pct": round(b_ret, 2),
                "rs": round(rs_idx, 2),
                "price": _round_px(sp),
            })

        s_last = points[-1]["stock_pct"]
        b_last = points[-1]["bench_pct"]
        alpha = round(s_last - b_last, 2)

        if alpha >= 5.0:
            status = "leader"
            label = f"Лидер рынка: {alpha:+.1f}% к {bench_name} ({s_last:+.1f}% vs {b_last:+.1f}%)"
        elif alpha >= 0.8:
            status = "outperform"
            label = f"Сильнее {bench_name}: {alpha:+.1f}% ({s_last:+.1f}% vs {b_last:+.1f}%)"
        elif alpha <= -5.0:
            status = "laggard"
            label = f"Слабее {bench_name}: {alpha:+.1f}% ({s_last:+.1f}% vs {b_last:+.1f}%)"
        elif alpha <= -0.8:
            status = "underperform"
            label = f"Отстаёт от {bench_name}: {alpha:+.1f}% ({s_last:+.1f}% vs {b_last:+.1f}%)"
        else:
            status = "neutral"
            label = f"Вровень с {bench_name}: {alpha:+.1f}% ({s_last:+.1f}% vs {b_last:+.1f}%)"

        return {
            "points": points[-260:],
            "bench_name": bench_name,
            "bench_symbol": bench_symbol,
            "stock_ret_pct": round(s_last, 2),
            "bench_ret_pct": round(b_last, 2),
            "alpha_pct": alpha,
            "status": status,
            "label": label,
        }

    # ------------------------------------------------------------------
    # Investment Subchart 2: CBOE VIX & CNN Fear & Greed Sentiment
    # ------------------------------------------------------------------
    def compute_vix_sentiment(
        self,
        stock_candles: list[dict[str, Any]],
        vix_candles: list[dict[str, Any]],
        fg_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        points: list[dict[str, Any]] = []
        vix_last = 0.0
        vix_chg_pct = 0.0

        if vix_candles:
            v_sorted = sorted(vix_candles, key=lambda x: int(x["time"]))
            vix_last = round(float(v_sorted[-1]["close"]), 2)
            if len(v_sorted) >= 2 and float(v_sorted[-2]["close"]) > 0:
                vix_chg_pct = round(
                    ((float(v_sorted[-1]["close"]) - float(v_sorted[-2]["close"])) / float(v_sorted[-2]["close"])) * 100.0,
                    2,
                )

            if stock_candles:
                s_sorted = sorted(stock_candles, key=lambda x: int(x["time"]))
                s_times = [int(c["time"]) for c in s_sorted]
                s_closes = [float(c["close"]) for c in s_sorted]
                s_idx = 0
                for vc in v_sorted:
                    vt = int(vc["time"])
                    v_px = float(vc["close"])
                    while s_idx + 1 < len(s_times) and s_times[s_idx + 1] <= vt:
                        s_idx += 1
                    points.append({
                        "time": vt,
                        "vix": round(v_px, 2),
                        "price": _round_px(s_closes[s_idx]),
                    })
            else:
                points = [{"time": int(vc["time"]), "vix": round(float(vc["close"]), 2), "price": 0.0} for vc in v_sorted]

        if vix_last >= 28:
            vix_regime = "Высокий страх"
            vix_tone = "fear"
        elif vix_last >= 20:
            vix_regime = "Повышенная тревога"
            vix_tone = "warn"
        elif vix_last >= 14:
            vix_regime = "Умеренный рынок"
            vix_tone = "neutral"
        elif vix_last > 0:
            vix_regime = "Низкий страх / Жадность"
            vix_tone = "calm"
        else:
            vix_regime = "Ожидание VIX"
            vix_tone = "neutral"

        fg = fg_data or {}
        return {
            "vix_last": vix_last,
            "vix_chg_pct": vix_chg_pct,
            "vix_regime": vix_regime,
            "vix_tone": vix_tone,
            "vix_points": points[-260:],
            "fear_greed": fg,
        }

    # ------------------------------------------------------------------
    # Investment Subchart 3: Unusual Volume / Institutional Accumulation Flow
    # ------------------------------------------------------------------
    def compute_volume_flow(self, candles: list[dict[str, Any]]) -> dict[str, Any]:
        if not candles or len(candles) < 10:
            return {
                "points": [],
                "status": "neutral",
                "label": "Недостаточно данных объёма",
                "vol_ratio": 1.0,
                "acc_days": 0,
                "dist_days": 0,
            }

        data = candles[-180:]
        vols = np.array([max(float(c.get("volume", 0.0)), 0.0) for c in data], dtype=np.float64)
        points: list[dict[str, Any]] = []
        acc_days = 0
        dist_days = 0

        for i, c in enumerate(data):
            start_w = max(0, i - 19)
            avg_v = float(np.mean(vols[start_w : i + 1])) if i > 0 else float(vols[0])
            ratio = (float(vols[i]) / avg_v) if avg_v > 0 else 1.0
            is_up = float(c["close"]) >= float(c["open"])
            signed_z = ratio if is_up else -ratio
            if i >= len(data) - 20 and ratio >= 1.15:
                if is_up:
                    acc_days += 1
                else:
                    dist_days += 1
            points.append({
                "time": int(c["time"]),
                "price": _round_px(float(c["close"])),
                "volume": float(vols[i]),
                "ratio": round(ratio, 2),
                "signed_ratio": round(signed_z, 2),
                "up": is_up,
            })

        last_ratio = points[-1]["ratio"] if points else 1.0
        if acc_days >= dist_days + 2:
            status = "acc"
            label = f"Накопление объёмом: {acc_days} дн. роста vs {dist_days} дн. продаж (20 баров)"
        elif dist_days >= acc_days + 2:
            status = "dist"
            label = f"Фиксация / распределение: {dist_days} дн. продаж vs {acc_days} дн. роста"
        else:
            status = "neutral"
            label = f"Сбалансированный объём ({acc_days}↑ / {dist_days}↓ всплесков за 20 баров)"

        return {
            "points": points,
            "status": status,
            "label": label,
            "vol_ratio": last_ratio,
            "acc_days": acc_days,
            "dist_days": dist_days,
        }

    # ------------------------------------------------------------------
    # Wilder ADX (14) + DI+ / DI- (Trend Filter & Crossover Alerts)
    # ------------------------------------------------------------------
    def compute_adx_di(self, candles: list[dict[str, Any]], period: int = 14) -> dict[str, Any]:
        n = len(candles)
        if n < period * 2 + 4:
            return {"latest_closed_ts": 0, "adx": None, "di_plus": None, "di_minus": None, "cross_signal": None}

        highs = np.array([float(c["high"]) for c in candles], dtype=np.float64)
        lows = np.array([float(c["low"]) for c in candles], dtype=np.float64)
        closes = np.array([float(c["close"]) for c in candles], dtype=np.float64)
        times = [int(c["time"]) for c in candles]

        tr = np.zeros(n, dtype=np.float64)
        dm_p = np.zeros(n, dtype=np.float64)
        dm_m = np.zeros(n, dtype=np.float64)
        for i in range(1, n):
            up = highs[i] - highs[i - 1]
            dn = lows[i - 1] - lows[i]
            dm_p[i] = up if (up > dn and up > 0) else 0.0
            dm_m[i] = dn if (dn > up and dn > 0) else 0.0
            tr[i] = max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))

        atr_s = float(np.sum(tr[1 : period + 1]))
        p_s = float(np.sum(dm_p[1 : period + 1]))
        m_s = float(np.sum(dm_m[1 : period + 1]))

        di_p = np.zeros(n, dtype=np.float64)
        di_m = np.zeros(n, dtype=np.float64)
        dx = np.zeros(n, dtype=np.float64)
        adx = np.zeros(n, dtype=np.float64)

        for i in range(period, n):
            if i > period:
                atr_s = atr_s - (atr_s / period) + tr[i]
                p_s = p_s - (p_s / period) + dm_p[i]
                m_s = m_s - (m_s / period) + dm_m[i]
            if atr_s > 1e-12:
                di_p[i] = 100.0 * p_s / atr_s
                di_m[i] = 100.0 * m_s / atr_s
            s_di = di_p[i] + di_m[i]
            dx[i] = (100.0 * abs(di_p[i] - di_m[i]) / s_di) if s_di > 1e-12 else 0.0

        adx_start = period * 2
        adx[adx_start] = float(np.mean(dx[period : adx_start + 1]))
        for i in range(adx_start + 1, n):
            adx[i] = (adx[i - 1] * (period - 1) + dx[i]) / period

        closed_idx = n - 2
        cross_sig: dict[str, Any] | None = None
        for age in (0, 1):
            idx = closed_idx - age
            if idx <= adx_start:
                continue
            prev_diff = di_p[idx - 1] - di_m[idx - 1]
            cur_diff = di_p[idx] - di_m[idx]
            if prev_diff <= 0 < cur_diff:
                cross_sig = {
                    "time": times[idx],
                    "side": "bull",
                    "price": _round_px(float(closes[idx])),
                    "adx": round(float(adx[idx]), 1),
                    "di_plus": round(float(di_p[idx]), 1),
                    "di_minus": round(float(di_m[idx]), 1),
                    "bar_age": age,
                }
                break
            if prev_diff >= 0 > cur_diff:
                cross_sig = {
                    "time": times[idx],
                    "side": "bear",
                    "price": _round_px(float(closes[idx])),
                    "adx": round(float(adx[idx]), 1),
                    "di_plus": round(float(di_p[idx]), 1),
                    "di_minus": round(float(di_m[idx]), 1),
                    "bar_age": age,
                }
                break

        return {
            "latest_closed_ts": times[closed_idx],
            "adx": round(float(adx[-1]), 1),
            "di_plus": round(float(di_p[-1]), 1),
            "di_minus": round(float(di_m[-1]), 1),
            "cross_signal": cross_sig,
        }

    # ------------------------------------------------------------------
    # Institutional Smart Flow (Stock Adaptation of Smart Money / Whales)
    # ------------------------------------------------------------------
    def compute_smart_flow(self, candles: list[dict[str, Any]]) -> dict[str, Any]:
        if not candles or len(candles) < 25:
            return {
                "series": [],
                "clusters": [],
                "levels": [],
                "net_usd": 0.0,
                "net_fmt": "$0",
                "long_clusters": 0,
                "short_clusters": 0,
                "bias": "neutral",
                "bias_label": "Нейтральный поток",
            }

        data = candles[-220:]
        n = len(data)
        vols = np.array([max(float(c.get("volume", 0.0)), 0.0) for c in data], dtype=np.float64)
        series: list[dict[str, Any]] = []
        clusters: list[dict[str, Any]] = []
        long_cnt = 0
        short_cnt = 0
        net_recent = 0.0

        for i, c in enumerate(data):
            o = float(c["open"])
            h = float(c["high"])
            l = float(c["low"])
            cl = float(c["close"])
            v = float(vols[i])
            t = int(c["time"])
            rng = max(h - l, 1e-9)
            body_ratio = abs(cl - o) / rng
            # Close-location directional pressure [-1, +1]
            clv = ((cl - l) - (h - cl)) / rng
            w0 = max(0, i - 19)
            avg_v = float(np.mean(vols[w0 : i + 1])) if i > 0 else max(v, 1.0)
            rvol = (v / avg_v) if avg_v > 0 else 1.0
            dollar_vol = v * cl
            signed_usd = dollar_vol * clv

            if i >= n - 30:
                net_recent += signed_usd

            series.append({
                "time": t,
                "value": round(signed_usd / 1e6, 2),
                "rvol": round(rvol, 2),
            })

            if rvol >= 1.65 and dollar_vol > 0:
                if body_ratio < 0.25 and rvol >= 1.9:
                    side = "absorb"
                    lbl = f"◆ Поглощение {_format_usd(dollar_vol)}"
                elif clv >= 0.22:
                    side = "long"
                    long_cnt += 1
                    lbl = f"▲ Фонды {_format_usd(dollar_vol)}"
                elif clv <= -0.22:
                    side = "short"
                    short_cnt += 1
                    lbl = f"▼ Сброс {_format_usd(dollar_vol)}"
                else:
                    continue
                clusters.append({
                    "time": t,
                    "price": _round_px(cl),
                    "high": _round_px(h),
                    "low": _round_px(l),
                    "side": side,
                    "usd_vol": round(dollar_vol, 0),
                    "usd_fmt": _format_usd(dollar_vol),
                    "rvol": round(rvol, 2),
                    "label": lbl,
                })

        # Top institutional cost-basis levels from biggest recent clusters
        top_clusters = sorted(clusters[-28:], key=lambda x: x["usd_vol"], reverse=True)
        levels: list[dict[str, Any]] = []
        last_px = float(data[-1]["close"])
        for clu in top_clusters:
            if len(levels) >= 4:
                break
            if any(abs(clu["price"] - lv["price"]) / max(last_px, 1e-6) < 0.014 for lv in levels):
                continue
            levels.append({
                "price": clu["price"],
                "side": clu["side"],
                "usd_fmt": clu["usd_fmt"],
                "rvol": clu["rvol"],
                "time": clu["time"],
            })

        sign = "+" if net_recent >= 0 else "-"
        net_fmt = f"{sign}{_format_usd(abs(net_recent))}"
        if net_recent > 0 and long_cnt >= short_cnt:
            bias = "bull"
            bias_label = f"Набор фондов {net_fmt}"
        elif net_recent < 0 and short_cnt >= long_cnt:
            bias = "bear"
            bias_label = f"Сброс фондов {net_fmt}"
        else:
            bias = "neutral"
            bias_label = f"Баланс фондов {net_fmt}"

        latest_closed_ts = int(data[-2]["time"]) if len(data) >= 2 else 0
        latest_spike = None
        if latest_closed_ts and clusters:
            for clu in reversed(clusters):
                if clu["time"] == latest_closed_ts and clu["rvol"] >= 1.8:
                    latest_spike = clu
                    break

        return {
            "series": series,
            "clusters": clusters[-24:],
            "levels": levels,
            "net_usd": round(net_recent, 0),
            "net_fmt": net_fmt,
            "long_clusters": long_cnt,
            "short_clusters": short_cnt,
            "bias": bias,
            "bias_label": bias_label,
            "latest_closed_ts": latest_closed_ts,
            "latest_spike": latest_spike,
        }

    # ------------------------------------------------------------------
    # ✦ ProAI Quant (Multi-Factor Stock Signals + Backtest Hit-Rates + Smart SL/TP)
    # ------------------------------------------------------------------
    def compute_proai_quant(
        self,
        candles: list[dict[str, Any]],
        structure: dict[str, Any] | None = None,
        timeline: dict[str, Any] | None = None,
        rs_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        n = len(candles)
        if n < 65:
            return {
                "signals": [],
                "stats": {"total": 0, "tp1_hits": 0, "tp1_rate": 0, "tp2_hits": 0, "tp2_rate": 0},
                "active": None,
                "latest_closed_ts": int(candles[-2]["time"]) if n >= 2 else 0,
                "latest_signal": None,
                "news_guard": "",
            }

        data = candles[-360:]
        m = len(data)
        closes = np.array([float(c["close"]) for c in data], dtype=np.float64)
        highs = np.array([float(c["high"]) for c in data], dtype=np.float64)
        lows = np.array([float(c["low"]) for c in data], dtype=np.float64)
        vols = np.array([max(float(c.get("volume", 0.0)), 0.0) for c in data], dtype=np.float64)
        times = [int(c["time"]) for c in data]

        def _ema_arr(arr: np.ndarray, p: int) -> np.ndarray:
            out = np.zeros_like(arr)
            k = 2.0 / (p + 1.0)
            out[0] = arr[0]
            for i in range(1, len(arr)):
                out[i] = arr[i] * k + out[i - 1] * (1.0 - k)
            return out

        ema20 = _ema_arr(closes, 20)
        ema50 = _ema_arr(closes, 50)
        ema12 = _ema_arr(closes, 12)
        ema26 = _ema_arr(closes, 26)
        macd = ema12 - ema26
        macd_sig = _ema_arr(macd, 9)
        macd_hist = macd - macd_sig

        # ATR(14) & RSI(14)
        tr = np.zeros(m, dtype=np.float64)
        tr[0] = highs[0] - lows[0]
        for i in range(1, m):
            tr[i] = max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))
        atr = _ema_arr(tr, 14)

        delta = np.diff(closes, prepend=closes[0])
        gains = np.where(delta > 0, delta, 0.0)
        losses = np.where(delta < 0, -delta, 0.0)
        avg_g = _ema_arr(gains, 14)
        avg_l = _ema_arr(losses, 14)
        rs_arr = np.where(avg_l > 1e-12, avg_g / np.maximum(avg_l, 1e-12), 100.0)
        rsi = 100.0 - (100.0 / (1.0 + rs_arr))

        zones = (structure or {}).get("zones") or []
        rs_spread = float((rs_data or {}).get("spread_pct") or 0.0)

        # Check upcoming high-impact stock/macro catalyst within 36h
        now_ts = int(time.time())
        news_guard = ""
        for ev in (timeline or {}).get("upcoming") or []:
            dt_sec = int(ev.get("time") or 0) - now_ts
            if 0 <= dt_sec <= 36 * 3600 and ev.get("kind") in ("earnings", "fomc", "cpi", "nfp"):
                news_guard = f"Осторожно: скоро {ev.get('short_label') or ev.get('title')}"
                break

        signals: list[dict[str, Any]] = []
        last_sig_idx = -10
        closed_end = m - 1  # exclude currently forming last bar from signal creation

        for i in range(52, closed_end):
            if i - last_sig_idx < 7:
                continue
            cl = float(closes[i])
            a_val = max(float(atr[i]), cl * 0.005)
            w0 = max(0, i - 19)
            avg_v = float(np.mean(vols[w0 : i + 1])) if i > 0 else max(float(vols[i]), 1.0)
            rvol = (float(vols[i]) / avg_v) if avg_v > 0 else 1.0

            # Long confluence
            l_score = 4.6
            l_factors: list[str] = []
            if ema20[i] > ema50[i] and cl >= ema20[i] * 0.992:
                l_score += 1.2
                l_factors.append("Тренд EMA20>EMA50")
            if rsi[i - 1] < 44 and rsi[i] > rsi[i - 1] + 1.5:
                l_score += 1.1
                l_factors.append("Разворот RSI ↑")
            elif 45 <= rsi[i] <= 62 and rsi[i] > rsi[i - 1]:
                l_score += 0.7
                l_factors.append("Импульс RSI ↑")
            if macd_hist[i] > macd_hist[i - 1] and macd_hist[i - 1] <= macd_hist[i - 2]:
                l_score += 1.1
                l_factors.append("Перелом MACD ↑")
            if rvol >= 1.15 and closes[i] > float(data[i]["open"]):
                l_score += 0.9
                l_factors.append(f"Объём {rvol:.1f}×")
            near_sup = any(z.get("type") == "support" and float(z["low"]) * 0.99 <= cl <= float(z["high"]) * 1.025 for z in zones)
            if near_sup:
                l_score += 0.9
                l_factors.append("От зоны S/R")
            if rs_spread > 2.0:
                l_score += 0.4
                l_factors.append("RS сильнее индекса")

            # Short confluence
            s_score = 4.6
            s_factors: list[str] = []
            if ema20[i] < ema50[i] and cl <= ema20[i] * 1.008:
                s_score += 1.2
                s_factors.append("Тренд EMA20<EMA50")
            if rsi[i - 1] > 58 and rsi[i] < rsi[i - 1] - 1.5:
                s_score += 1.1
                s_factors.append("Разворот RSI ↓")
            elif 38 <= rsi[i] <= 55 and rsi[i] < rsi[i - 1]:
                s_score += 0.7
                s_factors.append("Импульс RSI ↓")
            if macd_hist[i] < macd_hist[i - 1] and macd_hist[i - 1] >= macd_hist[i - 2]:
                s_score += 1.1
                s_factors.append("Перелом MACD ↓")
            if rvol >= 1.15 and closes[i] < float(data[i]["open"]):
                s_score += 0.9
                s_factors.append(f"Объём {rvol:.1f}×")
            near_res = any(z.get("type") == "resistance" and float(z["low"]) * 0.975 <= cl <= float(z["high"]) * 1.01 for z in zones)
            if near_res:
                s_score += 0.9
                s_factors.append("От зоны сопротивления")
            if rs_spread < -2.0:
                s_score += 0.4
                s_factors.append("RS слабее индекса")

            side = ""
            score = 0.0
            factors: list[str] = []
            if l_score >= 6.8 and l_score >= s_score + 0.6 and len(l_factors) >= 3:
                side, score, factors = "long", min(9.6, round(l_score, 1)), l_factors
            elif s_score >= 6.8 and s_score >= l_score + 0.6 and len(s_factors) >= 3:
                side, score, factors = "short", min(9.6, round(s_score, 1)), s_factors
            else:
                continue

            # Structural Smart SL / TP (behind swing/S/R + ATR buffer)
            sw_low = float(np.min(lows[max(0, i - 8) : i + 1]))
            sw_high = float(np.max(highs[max(0, i - 8) : i + 1]))
            if side == "long":
                sup_below = [float(z["low"]) for z in zones if z.get("type") == "support" and float(z["low"]) < cl and (cl - float(z["low"])) <= a_val * 3.2]
                anchor = min(sup_below) if sup_below else sw_low
                sl = min(anchor - a_val * 0.35, cl - a_val * 1.35)
                risk = max(cl - sl, a_val * 1.1)
                tp1 = cl + risk * 1.65
                tp2 = cl + risk * 2.85
                sl_reason = "за зоной S/R + ATR" if sup_below else "за свингом + ATR"
            else:
                res_above = [float(z["high"]) for z in zones if z.get("type") == "resistance" and float(z["high"]) > cl and (float(z["high"]) - cl) <= a_val * 3.2]
                anchor = max(res_above) if res_above else sw_high
                sl = max(anchor + a_val * 0.35, cl + a_val * 1.35)
                risk = max(sl - cl, a_val * 1.1)
                tp1 = cl - risk * 1.65
                tp2 = cl - risk * 2.85
                sl_reason = "за зоной S/R + ATR" if res_above else "за свингом + ATR"

            grade = "A++" if score >= 8.2 else ("A+" if score >= 7.5 else "A")
            # Forward backtest check on subsequent bars
            tp1_hit = False
            tp2_hit = False
            sl_hit = False
            for j in range(i + 1, min(m, i + 26)):
                if side == "long":
                    if lows[j] <= sl and not tp1_hit:
                        sl_hit = True
                        break
                    if highs[j] >= tp1:
                        tp1_hit = True
                    if highs[j] >= tp2:
                        tp2_hit = True
                        break
                else:
                    if highs[j] >= sl and not tp1_hit:
                        sl_hit = True
                        break
                    if lows[j] <= tp1:
                        tp1_hit = True
                    if lows[j] <= tp2:
                        tp2_hit = True
                        break

            signals.append({
                "time": times[i],
                "bar_age": (closed_end - 1) - i,
                "side": side,
                "price": _round_px(cl),
                "score": score,
                "confidence": int(round(min(96.0, max(55.0, score * 10.0)))),
                "grade": grade,
                "sl": _round_px(sl),
                "tp1": _round_px(tp1),
                "tp2": _round_px(tp2),
                "sl_pct": round((sl - cl) / max(cl, 1e-9) * 100.0, 2),
                "tp1_pct": round((tp1 - cl) / max(cl, 1e-9) * 100.0, 2),
                "tp2_pct": round((tp2 - cl) / max(cl, 1e-9) * 100.0, 2),
                "sl_reason": sl_reason,
                "factors": factors[:4],
                "tp1_hit": tp1_hit,
                "tp2_hit": tp2_hit,
                "sl_hit": sl_hit,
            })
            last_sig_idx = i

        eval_sigs = [s for s in signals if s["bar_age"] >= 2]
        tot = len(eval_sigs)
        t1 = sum(1 for s in eval_sigs if s["tp1_hit"])
        t2 = sum(1 for s in eval_sigs if s["tp2_hit"])
        active = signals[-1] if signals else None

        return {
            "signals": signals[-24:],
            "stats": {
                "total": tot,
                "tp1_hits": t1,
                "tp1_rate": int(round(t1 / tot * 100.0)) if tot else 0,
                "tp2_hits": t2,
                "tp2_rate": int(round(t2 / tot * 100.0)) if tot else 0,
            },
            "active": active,
            "latest_closed_ts": times[closed_end - 1] if closed_end > 0 else 0,
            "latest_signal": active if (active and active["bar_age"] <= 1) else None,
            "news_guard": news_guard,
        }

    # ------------------------------------------------------------------
    # Trend Ribbon Pro (6-Factor Multi-Dependency Trend Strength Engine)
    # ------------------------------------------------------------------
    def compute_trend_ribbon_pro(
        self,
        candles: list[dict[str, Any]],
        rs_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """6-factor trend strength score [-100..+100] for server alerts & diagnostics."""
        n = len(candles)
        if n < 95:
            return {"latest_closed_ts": 0, "score": 0, "prev_score": 0, "regime": "flat", "adx": 0.0, "price": 0.0}

        data = candles[-260:]
        m = len(data)
        closes = np.array([float(c["close"]) for c in data], dtype=np.float64)
        highs = np.array([float(c["high"]) for c in data], dtype=np.float64)
        lows = np.array([float(c["low"]) for c in data], dtype=np.float64)
        vols = np.array([max(float(c.get("volume", 0.0)), 0.0) for c in data], dtype=np.float64)
        times = [int(c["time"]) for c in data]

        def _ema(arr: np.ndarray, p: int) -> np.ndarray:
            out = np.zeros_like(arr)
            k = 2.0 / (p + 1.0)
            out[0] = arr[0]
            for i in range(1, len(arr)):
                out[i] = arr[i] * k + out[i - 1] * (1.0 - k)
            return out

        emas = [_ema(closes, p) for p in (8, 13, 21, 34, 55, 89)]
        macd_h = (_ema(closes, 12) - _ema(closes, 26)) - _ema(_ema(closes, 12) - _ema(closes, 26), 9)
        delta = np.diff(closes, prepend=closes[0])
        avg_g = _ema(np.where(delta > 0, delta, 0.0), 14)
        avg_l = _ema(np.where(delta < 0, -delta, 0.0), 14)
        rsi = 100.0 - (100.0 / (1.0 + np.where(avg_l > 1e-12, avg_g / np.maximum(avg_l, 1e-12), 100.0)))

        tr = np.zeros(m, dtype=np.float64)
        dm_p = np.zeros(m, dtype=np.float64)
        dm_m = np.zeros(m, dtype=np.float64)
        tr[0] = highs[0] - lows[0]
        for i in range(1, m):
            up, dn = highs[i] - highs[i - 1], lows[i - 1] - lows[i]
            dm_p[i] = up if (up > dn and up > 0) else 0.0
            dm_m[i] = dn if (dn > up and dn > 0) else 0.0
            tr[i] = max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))
        atr = _ema(tr, 14)
        p_sm = _ema(dm_p, 14)
        m_sm = _ema(dm_m, 14)
        di_p = np.where(atr > 1e-12, 100.0 * p_sm / np.maximum(atr, 1e-12), 0.0)
        di_m = np.where(atr > 1e-12, 100.0 * m_sm / np.maximum(atr, 1e-12), 0.0)
        dx = np.where((di_p + di_m) > 1e-12, 100.0 * np.abs(di_p - di_m) / np.maximum(di_p + di_m, 1e-12), 0.0)
        adx = _ema(dx, 14)
        rs_spread = float((rs_data or {}).get("spread_pct") or 0.0)

        def _score_at(i: int) -> float:
            # 1. EMA fan order + spread + slope
            order_hits = sum((1 if emas[k][i] > emas[k + 1][i] else -1) for k in range(5)) / 5.0
            spread_norm = _clamp((emas[0][i] - emas[4][i]) / max(atr[i] * 2.5, 1e-9), -1.0, 1.0)
            slope_norm = _clamp((emas[2][i] - emas[2][max(0, i - 4)]) / max(atr[i] * 1.2, 1e-9), -1.0, 1.0)
            f_ema = (order_hits * 0.55 + spread_norm * 0.25 + slope_norm * 0.20) * 28.0

            # 2. ADX / DI directional strength
            di_sum = di_p[i] + di_m[i]
            di_bias = ((di_p[i] - di_m[i]) / di_sum) if di_sum > 1e-9 else 0.0
            f_adx = di_bias * min(1.0, adx[i] / 28.0) * 22.0

            # 3. Swing structure (HH/HL vs LH/LL)
            if i >= 24:
                h_cur, l_cur = float(np.max(highs[i - 11 : i + 1])), float(np.min(lows[i - 11 : i + 1]))
                h_prv, l_prv = float(np.max(highs[i - 23 : i - 11])), float(np.min(lows[i - 23 : i - 11]))
                st_v = (1.0 if h_cur > h_prv else -1.0) + (1.0 if l_cur > l_prv else -1.0)
                f_struct = (st_v / 2.0) * 16.0
            else:
                f_struct = 0.0

            # 4. Momentum (RSI + MACD)
            rsi_s = _clamp((rsi[i] - 50.0) / 20.0, -1.0, 1.0)
            mh_s = 1.0 if (macd_h[i] > 0 and macd_h[i] >= macd_h[i - 1]) else (-1.0 if (macd_h[i] < 0 and macd_h[i] <= macd_h[i - 1]) else (0.4 if macd_h[i] > 0 else -0.4))
            f_mom = (rsi_s * 0.55 + mh_s * 0.45) * 14.0

            # 5. Volume Delta pressure (5 bars)
            w0 = max(0, i - 4)
            v_num = 0.0
            v_den = 0.0
            for j in range(w0, i + 1):
                rng = max(highs[j] - lows[j], 1e-9)
                clv = ((closes[j] - lows[j]) - (highs[j] - closes[j])) / rng
                v_num += clv * vols[j]
                v_den += vols[j]
            f_vol = (_clamp(v_num / v_den, -1.0, 1.0) if v_den > 0 else 0.0) * 10.0

            # 6. RS vs Index + 20-bar institutional flow
            rs_s = _clamp(rs_spread / 12.0, -1.0, 1.0)
            f_rs = rs_s * 10.0

            raw = f_ema + f_adx + f_struct + f_mom + f_vol + f_rs
            # Non-gradient ADX gate: low ADX dampens false trend extremes
            if adx[i] < 16.0:
                raw *= 0.48
            elif adx[i] < 20.0:
                raw *= 0.72
            elif adx[i] >= 28.0:
                raw *= 1.12
            return round(_clamp(raw, -100.0, 100.0), 1)

        idx = m - 2
        sc = _score_at(idx)
        prev_sc = _score_at(idx - 1)
        regime = (
            "strong_bull" if sc >= 62 else
            "weak_bull" if sc >= 22 else
            "strong_bear" if sc <= -62 else
            "weak_bear" if sc <= -22 else
            "flat"
        )
        return {
            "latest_closed_ts": times[idx],
            "score": sc,
            "prev_score": prev_sc,
            "regime": regime,
            "adx": round(float(adx[idx]), 1),
            "price": _round_px(float(closes[idx])),
        }
