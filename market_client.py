"""
ProInvest — Free Public US Equities, Indices, Fundamentals & Sentiment Data Client.

Zero paid API keys required:
- Yahoo Finance v8 chart API (OHLCV candles across 1m..1w + dividends/splits events + infinite scroll-left)
- Yahoo Finance cookie+crumb v7 batch quotes & v10 quoteSummary (Market Cap, P/E, 52W, Div Yield,
  Next Earnings, Ex-Dividend, Institutional %, Short Interest, Analyst Consensus, EPS History, Upgrades)
- Yahoo Finance v1 search API (ticker & company name search + news)
- Nasdaq Public API (live NASDAQ-100 constituents + summary/dividend fallback)
- S&P 500 constituents dataset (GitHub datasets CSV + built-in resilient fallback)
- CNN Fear & Greed Index public JSON (current score, rating, sub-indicators, 1Y history)
"""

from __future__ import annotations

import asyncio
import csv
import datetime as dt
import html as html_mod
import io
import logging
import re
import time
from typing import Any
from urllib.parse import quote

import aiohttp

from analyzer import _format_px, _format_usd, _round_px

logger = logging.getLogger("market_client")

TF_SECONDS: dict[str, int] = {
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
    "1w": 604800,
}

# Initial Yahoo range & interval mapping per ProInvest timeframe
TF_YAHOO_CFG: dict[str, tuple[str, str]] = {
    "1m": ("1m", "5d"),
    "5m": ("5m", "5d"),
    "15m": ("15m", "1mo"),
    "30m": ("30m", "1mo"),
    "1h": ("1h", "6mo"),
    "4h": ("1h", "1y"),   # aggregated cleanly into 4h bars
    "1d": ("1d", "5y"),
    "1w": ("1wk", "max"),
}

RS_RANGE_CFG: dict[str, tuple[str, str]] = {
    "1m": ("1d", "1mo"),
    "3m": ("1d", "3mo"),
    "6m": ("1d", "6mo"),
    "1y": ("1d", "1y"),
    "2y": ("1wk", "2y"),
}

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)

INDEX_TICKERS: dict[str, dict[str, Any]] = {
    "^NDX": {"symbol": "^NDX", "name": "NASDAQ-100 Index", "sector": "Индекс", "market": "nasdaq", "is_index": True},
    "^IXIC": {"symbol": "^IXIC", "name": "NASDAQ Composite", "sector": "Индекс", "market": "nasdaq", "is_index": True},
    "^GSPC": {"symbol": "^GSPC", "name": "S&P 500 Index", "sector": "Индекс", "market": "sp500", "is_index": True},
    "^VIX": {"symbol": "^VIX", "name": "CBOE Volatility Index (VIX)", "sector": "Волатильность", "market": "sp500", "is_index": True},
}

# Built-in fallback leaders so catalogs work instantaneously even before remote enrichment finishes
CORE_NASDAQ_STOCKS: list[tuple[str, str, str]] = [
    ("NVDA", "NVIDIA Corporation", "Технологии / AI"),
    ("AAPL", "Apple Inc.", "Технологии"),
    ("MSFT", "Microsoft Corporation", "Технологии / Cloud"),
    ("AMZN", "Amazon.com Inc.", "Ритейл / Cloud"),
    ("META", "Meta Platforms Inc.", "Коммуникации"),
    ("GOOGL", "Alphabet Inc. (Class A)", "Технологии"),
    ("GOOG", "Alphabet Inc. (Class C)", "Технологии"),
    ("TSLA", "Tesla Inc.", "Авто / AI"),
    ("AVGO", "Broadcom Inc.", "Полупроводники"),
    ("AMD", "Advanced Micro Devices", "Полупроводники"),
    ("NFLX", "Netflix Inc.", "Стриминг"),
    ("COST", "Costco Wholesale", "Потребсектор"),
    ("ASML", "ASML Holding N.V.", "Полупроводники"),
    ("PLTR", "Palantir Technologies", "Софт / AI"),
    ("PANW", "Palo Alto Networks", "Кибербезопасность"),
    ("CRWD", "CrowdStrike Holdings", "Кибербезопасность"),
    ("QCOM", "Qualcomm Inc.", "Полупроводники"),
    ("MU", "Micron Technology", "Полупроводники"),
    ("INTC", "Intel Corporation", "Полупроводники"),
    ("CSCO", "Cisco Systems", "Сети / IT"),
    ("ADBE", "Adobe Inc.", "Софт"),
    ("PEP", "PepsiCo Inc.", "Потребсектор"),
    ("AMAT", "Applied Materials", "Полупроводники"),
    ("LRCX", "Lam Research", "Полупроводники"),
    ("KLAC", "KLA Corporation", "Полупроводники"),
    ("TXN", "Texas Instruments", "Полупроводники"),
    ("ISRG", "Intuitive Surgical", "Медтех"),
    ("BKNG", "Booking Holdings", "Путешествия"),
    ("MRVL", "Marvell Technology", "Полупроводники"),
    ("ARM", "Arm Holdings", "Полупроводники"),
    ("SNPS", "Synopsys Inc.", "Софт EDA"),
    ("CDNS", "Cadence Design Systems", "Софт EDA"),
    ("MELI", "MercadoLibre Inc.", "E-commerce"),
    ("APP", "AppLovin Corporation", "Софт / AdTech"),
    ("PYPL", "PayPal Holdings", "Финтех"),
    ("SBUX", "Starbucks Corporation", "Потребсектор"),
    ("ABNB", "Airbnb Inc.", "Путешествия"),
    ("COIN", "Coinbase Global", "Финтех"),
    ("MSTR", "Strategy Inc.", "Софт / BTC"),
]

CORE_SP500_EXTRA: list[tuple[str, str, str]] = [
    ("BRK-B", "Berkshire Hathaway Inc.", "Финансы"),
    ("JPM", "JPMorgan Chase & Co.", "Банки"),
    ("LLY", "Eli Lilly and Company", "Фарма"),
    ("V", "Visa Inc.", "Платежи"),
    ("MA", "Mastercard Inc.", "Платежи"),
    ("UNH", "UnitedHealth Group", "Здравоохранение"),
    ("XOM", "Exxon Mobil Corp.", "Нефть и газ"),
    ("WMT", "Walmart Inc.", "Ритейл"),
    ("JNJ", "Johnson & Johnson", "Фарма"),
    ("PG", "Procter & Gamble", "Потребсектор"),
    ("ORCL", "Oracle Corporation", "Софт / Cloud"),
    ("HD", "Home Depot Inc.", "Ритейл"),
    ("BAC", "Bank of America Corp.", "Банки"),
    ("CVX", "Chevron Corporation", "Нефть и газ"),
    ("KO", "Coca-Cola Company", "Потребсектор"),
    ("MRK", "Merck & Co.", "Фарма"),
    ("ABBV", "AbbVie Inc.", "Фарма"),
    ("CRM", "Salesforce Inc.", "Софт"),
    ("GS", "Goldman Sachs Group", "Инвестбанки"),
    ("MS", "Morgan Stanley", "Инвестбанки"),
    ("DIS", "Walt Disney Company", "Медиа"),
    ("MCD", "McDonald's Corp.", "Потребсектор"),
    ("CAT", "Caterpillar Inc.", "Промышленность"),
    ("BA", "Boeing Company", "Аэрокосмос"),
    ("GE", "GE Aerospace", "Аэрокосмос"),
    ("UBER", "Uber Technologies", "Транспорт / Tech"),
    ("IBM", "IBM Corp.", "IT / AI"),
    ("NKE", "NIKE Inc.", "Потребсектор"),
    ("PFE", "Pfizer Inc.", "Фарма"),
    ("T", "AT&T Inc.", "Телеком"),
    ("VZ", "Verizon Communications", "Телеком"),
    ("AXP", "American Express", "Финансы"),
    ("BLK", "BlackRock Inc.", "Управление активами"),
]

PRIORITY_TICKERS: dict[str, int] = {
    "^NDX": 0,
    "^IXIC": 1,
    "^GSPC": 0,
    "^VIX": 1,
    "NVDA": 2,
    "AAPL": 3,
    "MSFT": 4,
    "AMZN": 5,
    "META": 6,
    "GOOGL": 7,
    "TSLA": 8,
    "AVGO": 9,
    "AMD": 10,
    "NFLX": 11,
    "JPM": 12,
    "XOM": 13,
    "LLY": 14,
    "BRK-B": 15,
    "V": 16,
    "MA": 17,
    "COST": 18,
    "PLTR": 19,
    "ORCL": 20,
}


def normalize_market(raw: str | None) -> str:
    m = str(raw or "nasdaq").strip().lower()
    if m in ("sp500", "sp", "s&p", "s&p500", "s&p 500", "nyse"):
        return "sp500"
    return "nasdaq"


def normalize_ticker(raw: str | None) -> str:
    s = str(raw or "NVDA").strip().upper()
    if not s:
        return "NVDA"
    if s in ("NDX", "IXIC", "GSPC", "VIX", "DJI"):
        return f"^{s}"
    if s.startswith("^"):
        clean = "^" + "".join(c for c in s[1:] if c.isalnum())
        return clean if len(clean) > 1 else "NVDA"
    # Convert BRK.B -> BRK-B for Yahoo Finance compatibility
    s = s.replace(".", "-")
    clean = "".join(c for c in s if c.isalnum() or c == "-")
    return clean[:12] or "NVDA"


def is_index_symbol(symbol: str) -> bool:
    return symbol.startswith("^")


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    if isinstance(val, dict):
        val = val.get("raw", val.get("fmt"))
    if isinstance(val, (int, float)):
        f = float(val)
        return f if f == f else default
    s = str(val).replace("$", "").replace(",", "").replace("%", "").strip()
    if not s or s.upper() in ("N/A", "NA", "NONE", "-"):
        return default
    try:
        return float(s)
    except ValueError:
        return default


def _parse_compact_money(raw: Any) -> float:
    """Parse values like '3.404T', '3404.28B', '850.5M', '120K' into USD float."""
    if raw is None:
        return 0.0
    s = str(raw).replace("$", "").replace(",", "").strip().upper()
    if not s or s in ("-", "N/A", "NA", "NONE"):
        return 0.0
    mult = 1.0
    if s.endswith("T"):
        mult, s = 1e12, s[:-1]
    elif s.endswith("B"):
        mult, s = 1e9, s[:-1]
    elif s.endswith("M"):
        mult, s = 1e6, s[:-1]
    elif s.endswith("K"):
        mult, s = 1e3, s[:-1]
    try:
        val = float(s.strip())
        return val * mult if val == val else 0.0
    except ValueError:
        return 0.0


def _parse_us_date(raw: Any) -> tuple[int, str]:
    """Parse '02/23/2027(est)', 'Dec 09, 2026', or '2027-02-23' into (epoch_ts, YYYY-MM-DD)."""
    if not raw:
        return 0, ""
    s = re.sub(r"\([^)]*\)", "", str(raw)).strip()
    for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%b %d, %Y", "%B %d, %Y", "%b %d %Y"):
        try:
            d = dt.datetime.strptime(s, fmt).replace(tzinfo=dt.timezone.utc)
            return int(d.timestamp()), d.strftime("%Y-%m-%d")
        except ValueError:
            continue
    return 0, ""


def _strip_html(raw: str) -> str:
    txt = re.sub(r"<[^>]+>", "", raw)
    return html_mod.unescape(txt).strip()


def _aggregate_4h_candles(candles_1h: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Aggregate 1h bars into clean 4h bars grouped by aligned 14400s epoch buckets."""
    if not candles_1h:
        return []
    out: list[dict[str, Any]] = []
    cur_bucket = -1
    cur: dict[str, Any] | None = None
    for c in candles_1h:
        t = int(c["time"])
        bucket = (t // 14400) * 14400
        if bucket != cur_bucket or cur is None:
            if cur is not None:
                out.append(cur)
            cur_bucket = bucket
            cur = {
                "time": t,
                "open": float(c["open"]),
                "high": float(c["high"]),
                "low": float(c["low"]),
                "close": float(c["close"]),
                "volume": float(c.get("volume", 0.0)),
            }
        else:
            cur["high"] = max(cur["high"], float(c["high"]))
            cur["low"] = min(cur["low"], float(c["low"]))
            cur["close"] = float(c["close"])
            cur["volume"] += float(c.get("volume", 0.0))
    if cur is not None:
        out.append(cur)
    return out


class YahooAuthManager:
    """Thread-safe / async-safe Yahoo Finance cookie + crumb manager."""

    def __init__(self, session: aiohttp.ClientSession) -> None:
        self.session = session
        self.crumb: str = ""
        self.updated_at: float = 0.0
        self._lock = asyncio.Lock()

    async def get_crumb(self, force: bool = False) -> str:
        now = time.time()
        if not force and self.crumb and (now - self.updated_at) < 1800.0:
            return self.crumb
        async with self._lock:
            now = time.time()
            if not force and self.crumb and (now - self.updated_at) < 1800.0:
                return self.crumb
            headers = {"User-Agent": USER_AGENT, "Accept": "text/html,application/json,*/*"}
            try:
                async with self.session.get(
                    "https://fc.yahoo.com",
                    headers=headers,
                    timeout=aiohttp.ClientTimeout(total=8),
                ) as resp:
                    await resp.read()
            except Exception:
                pass
            try:
                async with self.session.get(
                    "https://query1.finance.yahoo.com/v1/test/getcrumb",
                    headers=headers,
                    timeout=aiohttp.ClientTimeout(total=8),
                ) as resp:
                    if resp.status == 200:
                        txt = (await resp.text()).strip()
                        if txt and "<" not in txt and len(txt) < 64:
                            self.crumb = txt
                            self.updated_at = time.time()
                            logger.info("Refreshed Yahoo Finance crumb")
                            return self.crumb
            except Exception as exc:
                logger.warning("Yahoo crumb refresh failed: %s", exc)
            return self.crumb


class MarketDataHub:
    """Shared cached hub for catalogs, batch quotes, benchmarks (^NDX/^GSPC/^VIX), and Fear & Greed."""

    def __init__(self, session: aiohttp.ClientSession) -> None:
        self.session = session
        self.auth = YahooAuthManager(session)

        self.catalogs: dict[str, list[dict[str, Any]]] = {"nasdaq": [], "sp500": []}
        self.catalog_maps: dict[str, dict[str, dict[str, Any]]] = {"nasdaq": {}, "sp500": {}}
        self.catalog_updated_at: dict[str, float] = {"nasdaq": 0.0, "sp500": 0.0}

        # Shared caches: key -> (fetched_ts, data)
        self._bench_cache: dict[tuple[str, str], tuple[float, list[dict[str, Any]]]] = {}
        self._fg_cache: tuple[float, dict[str, Any]] | None = None
        self._profile_cache: dict[str, tuple[float, dict[str, Any]]] = {}

    async def refresh_catalogs(self) -> None:
        """Load NASDAQ-100 + S&P 500 constituents and enrich top stocks with live Yahoo quotes."""
        nasdaq_base: dict[str, dict[str, Any]] = {}
        sp500_base: dict[str, dict[str, Any]] = {}

        # Seed guaranteed fallbacks first
        for sym, name, sec in CORE_NASDAQ_STOCKS:
            nasdaq_base[sym] = {"symbol": sym, "name": name, "sector": sec, "market": "nasdaq", "is_index": False}
            sp500_base[sym] = {"symbol": sym, "name": name, "sector": sec, "market": "sp500", "is_index": False}
        for sym, name, sec in CORE_SP500_EXTRA:
            sp500_base[sym] = {"symbol": sym, "name": name, "sector": sec, "market": "sp500", "is_index": False}

        # Add indices
        for sym, meta in INDEX_TICKERS.items():
            if meta["market"] == "nasdaq":
                nasdaq_base[sym] = dict(meta)
            else:
                sp500_base[sym] = dict(meta)

        # Fetch live NASDAQ-100 and S&P 500 constituents concurrently
        nasdaq_res, sp500_res = await asyncio.gather(
            self._fetch_nasdaq100_list(),
            self._fetch_sp500_list(),
            return_exceptions=True,
        )

        if isinstance(nasdaq_res, list) and nasdaq_res:
            for item in nasdaq_res:
                sym = item["symbol"]
                nasdaq_base[sym] = {**nasdaq_base.get(sym, {}), **item, "market": "nasdaq"}

        if isinstance(sp500_res, list) and sp500_res:
            for item in sp500_res:
                sym = item["symbol"]
                sp500_base[sym] = {**sp500_base.get(sym, {}), **item, "market": "sp500"}

        # Enrich quotes in batches (all NASDAQ-100 + top 140 S&P 500 + indices)
        priority_syms = list(
            dict.fromkeys(
                list(INDEX_TICKERS.keys())
                + [s for s, _, _ in CORE_NASDAQ_STOCKS]
                + [s for s, _, _ in CORE_SP500_EXTRA]
                + list(nasdaq_base.keys())[:110]
                + list(sp500_base.keys())[:140]
            )
        )
        quotes = await self.fetch_batch_quotes(priority_syms)

        for market_key, base_map in (("nasdaq", nasdaq_base), ("sp500", sp500_base)):
            items: list[dict[str, Any]] = []
            for sym, meta in base_map.items():
                q = quotes.get(sym, {})
                price = float(q.get("price") or meta.get("price") or 0.0)
                chg_pct = float(q.get("change_pct") if q.get("change_pct") is not None else (meta.get("change_pct") or 0.0))
                mcap = float(q.get("market_cap") or meta.get("market_cap") or 0.0)
                item = {
                    "symbol": sym,
                    "name": q.get("name") or meta.get("name") or sym,
                    "sector": meta.get("sector") or "",
                    "market": market_key,
                    "is_index": bool(meta.get("is_index", is_index_symbol(sym))),
                    "price": price,
                    "change_pct": round(chg_pct, 2),
                    "market_cap": mcap,
                    "market_cap_fmt": _format_usd(mcap) if mcap > 0 else ("Индекс" if meta.get("is_index") else "—"),
                    "pe_ttm": q.get("pe_ttm"),
                    "div_yield_pct": q.get("div_yield_pct"),
                    "week52_range": q.get("week52_range") or "",
                    "volume": float(q.get("volume") or 0.0),
                    "market_state": q.get("market_state") or "REGULAR",
                }
                items.append(item)

            items.sort(
                key=lambda x: (
                    0 if x["is_index"] else 1,
                    PRIORITY_TICKERS.get(x["symbol"], 9999),
                    -(x["market_cap"] or 0.0),
                    x["symbol"],
                )
            )
            self.catalogs[market_key] = items
            self.catalog_maps[market_key] = {it["symbol"]: it for it in items}
            self.catalog_updated_at[market_key] = time.time()

        logger.info(
            "Refreshed catalogs (NASDAQ: %d tickers, S&P 500: %d tickers)",
            len(self.catalogs["nasdaq"]),
            len(self.catalogs["sp500"]),
        )

    async def _fetch_nasdaq100_list(self) -> list[dict[str, Any]]:
        url = "https://api.nasdaq.com/api/quote/list-type/nasdaq100"
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
        try:
            async with self.session.get(url, headers=headers, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                if resp.status != 200:
                    return []
                data = await resp.json()
                rows = data.get("data", {}).get("data", {}).get("rows") or []
                out: list[dict[str, Any]] = []
                for r in rows:
                    sym = normalize_ticker(r.get("symbol"))
                    out.append({
                        "symbol": sym,
                        "name": str(r.get("companyName") or sym).strip(),
                        "price": _safe_float(r.get("lastSalePrice")),
                        "change_pct": _safe_float(r.get("percentageChange")),
                        "market_cap": _safe_float(r.get("marketCap")),
                        "is_index": False,
                    })
                return out
        except Exception as exc:
            logger.warning("Nasdaq-100 catalog fetch warning: %s", exc)

        # Cloud-safe fallback (StockAnalysis NASDAQ-100 HTML table when api.nasdaq.com blocks datacenter IPs)
        try:
            sa_url = "https://stockanalysis.com/list/nasdaq-100-stocks/"
            async with self.session.get(
                sa_url,
                headers={"User-Agent": USER_AGENT, "Accept": "text/html,*/*;q=0.8"},
                timeout=aiohttp.ClientTimeout(total=10),
            ) as resp:
                if resp.status == 200:
                    body = await resp.text()
                    seen_syms: set[str] = set()
                    out_sa: list[dict[str, Any]] = []
                    # Match table rows linking /stocks/<sym>/ with adjacent company name cell
                    for m in re.finditer(
                        r'href="/stocks/([a-z0-9.\-]+)/"[^>]*>([A-Z0-9.\-]+)</a>\s*</td>\s*<td[^>]*>([^<]{2,120})</td>',
                        body,
                        re.S,
                    ):
                        sym = normalize_ticker(m.group(2))
                        if not sym or sym in seen_syms or len(sym) > 6:
                            continue
                        seen_syms.add(sym)
                        out_sa.append({
                            "symbol": sym,
                            "name": html_mod.unescape(m.group(3)).strip(),
                            "is_index": False,
                        })
                    if len(out_sa) >= 50:
                        return out_sa
        except Exception as exc:
            logger.warning("StockAnalysis Nasdaq-100 fallback warning: %s", exc)
        return []

    async def _fetch_sp500_list(self) -> list[dict[str, Any]]:
        url = "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"
        try:
            async with self.session.get(url, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                if resp.status != 200:
                    return []
                txt = await resp.text()
                reader = csv.DictReader(io.StringIO(txt))
                out: list[dict[str, Any]] = []
                for row in reader:
                    sym = normalize_ticker(row.get("Symbol"))
                    if not sym:
                        continue
                    out.append({
                        "symbol": sym,
                        "name": str(row.get("Security") or sym).strip(),
                        "sector": str(row.get("GICS Sector") or "").strip(),
                        "is_index": False,
                    })
                return out
        except Exception as exc:
            logger.warning("S&P 500 CSV fetch warning: %s", exc)
            return []

    async def fetch_batch_quotes(self, symbols: list[str]) -> dict[str, dict[str, Any]]:
        if not symbols:
            return {}
        crumb = await self.auth.get_crumb()
        out: dict[str, dict[str, Any]] = {}
        chunk_size = 75
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}

        for i in range(0, len(symbols), chunk_size):
            chunk = symbols[i : i + chunk_size]
            sym_param = quote(",".join(chunk), safe=",")
            url = f"https://query1.finance.yahoo.com/v7/finance/quote?symbols={sym_param}"
            if crumb:
                url += f"&crumb={quote(crumb, safe='')}"
            try:
                async with self.session.get(url, headers=headers, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                    if resp.status == 401:
                        crumb = await self.auth.get_crumb(force=True)
                        if crumb:
                            retry_url = f"https://query1.finance.yahoo.com/v7/finance/quote?symbols={sym_param}&crumb={quote(crumb, safe='')}"
                            async with self.session.get(retry_url, headers=headers, timeout=aiohttp.ClientTimeout(total=10)) as r2:
                                if r2.status != 200:
                                    continue
                                data = await r2.json()
                        else:
                            continue
                    elif resp.status != 200:
                        continue
                    else:
                        data = await resp.json()

                for item in data.get("quoteResponse", {}).get("result") or []:
                    sym = normalize_ticker(item.get("symbol"))
                    price = _safe_float(item.get("regularMarketPrice"))
                    chg_pct = _safe_float(item.get("regularMarketChangePercent"))
                    out[sym] = {
                        "symbol": sym,
                        "name": item.get("shortName") or item.get("longName") or sym,
                        "price": price,
                        "change_pct": chg_pct,
                        "change_abs": _safe_float(item.get("regularMarketChange")),
                        "prev_close": _safe_float(item.get("regularMarketPreviousClose")),
                        "market_cap": _safe_float(item.get("marketCap")),
                        "pe_ttm": round(_safe_float(item.get("trailingPE")), 2) if item.get("trailingPE") else None,
                        "pe_fwd": round(_safe_float(item.get("forwardPE")), 2) if item.get("forwardPE") else None,
                        "div_yield_pct": round(_safe_float(item.get("dividendYield")), 2) if item.get("dividendYield") else None,
                        "week52_low": _safe_float(item.get("fiftyTwoWeekLow")),
                        "week52_high": _safe_float(item.get("fiftyTwoWeekHigh")),
                        "week52_range": str(item.get("fiftyTwoWeekRange") or ""),
                        "volume": _safe_float(item.get("regularMarketVolume")),
                        "avg_volume": _safe_float(item.get("averageDailyVolume3Month")),
                        "market_state": str(item.get("marketState") or "REGULAR"),
                        "pre_price": _safe_float(item.get("preMarketPrice")),
                        "pre_chg_pct": _safe_float(item.get("preMarketChangePercent")),
                        "post_price": _safe_float(item.get("postMarketPrice")),
                        "post_chg_pct": _safe_float(item.get("postMarketChangePercent")),
                        "exchange": str(item.get("fullExchangeName") or item.get("exchange") or ""),
                    }
            except Exception as exc:
                logger.warning("Yahoo batch quote warning: %s", exc)
        return out

    async def search_symbols(self, query: str, market_hint: str = "nasdaq") -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return self.catalogs.get(normalize_market(market_hint), [])[:60]

        q_up = q.upper()
        # Local matches across both catalogs first
        seen: set[str] = set()
        results: list[dict[str, Any]] = []
        for mk in (normalize_market(market_hint), "sp500", "nasdaq"):
            for it in self.catalogs.get(mk, []):
                if it["symbol"] in seen:
                    continue
                if q_up in it["symbol"].upper() or q_up in (it.get("name") or "").upper() or q_up in (it.get("sector") or "").upper():
                    seen.add(it["symbol"])
                    results.append(it)

        # Remote Yahoo search if query looks specific or few local matches
        if len(results) < 12:
            url = f"https://query1.finance.yahoo.com/v1/finance/search?q={quote(q)}&quotesCount=15&newsCount=0"
            try:
                async with self.session.get(
                    url,
                    headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
                    timeout=aiohttp.ClientTimeout(total=6),
                ) as resp:
                    if resp.status == 200:
                        data = await resp.json()
                        remote_syms: list[str] = []
                        remote_meta: dict[str, dict[str, Any]] = {}
                        for qt in data.get("quotes") or []:
                            qtype = str(qt.get("quoteType") or "").upper()
                            if qtype not in ("EQUITY", "INDEX", "ETF"):
                                continue
                            sym = str(qt.get("symbol") or "").upper()
                            if not sym or sym in seen:
                                continue
                            if "." in sym and not sym.endswith(".B"):
                                # Keep US tickers cleanly prioritized
                                continue
                            exch = str(qt.get("exchDisp") or qt.get("exchange") or "")
                            mkt = "nasdaq" if "NASDAQ" in exch.upper() or sym in ("^NDX", "^IXIC") else "sp500"
                            seen.add(sym)
                            remote_syms.append(sym)
                            remote_meta[sym] = {
                                "symbol": sym,
                                "name": qt.get("shortname") or qt.get("longname") or sym,
                                "sector": qt.get("sectorDisp") or qt.get("typeDisp") or exch,
                                "market": mkt,
                                "is_index": qtype == "INDEX" or sym.startswith("^"),
                                "price": 0.0,
                                "change_pct": 0.0,
                                "market_cap": 0.0,
                                "market_cap_fmt": "—",
                            }
                        if remote_syms:
                            live_q = await self.fetch_batch_quotes(remote_syms[:12])
                            for sym in remote_syms[:12]:
                                base_m = remote_meta[sym]
                                qd = live_q.get(sym, {})
                                mcap = float(qd.get("market_cap") or 0.0)
                                base_m["price"] = float(qd.get("price") or 0.0)
                                base_m["change_pct"] = round(float(qd.get("change_pct") or 0.0), 2)
                                base_m["market_cap"] = mcap
                                base_m["market_cap_fmt"] = _format_usd(mcap) if mcap > 0 else ("Индекс" if base_m["is_index"] else "—")
                                results.append(base_m)
            except Exception as exc:
                logger.warning("Yahoo search warning: %s", exc)

        return results[:50]

    async def fetch_yahoo_chart(
        self,
        symbol: str,
        tf: str = "1d",
        period1: int | None = None,
        period2: int | None = None,
        range_override: str | None = None,
    ) -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
        """
        Fetch OHLCV candles, chart meta, and dividends/splits events from Yahoo Finance v8 chart.
        Returns (candles, meta, raw_events).
        """
        iv, def_rng = TF_YAHOO_CFG.get(tf, ("1d", "5y"))
        sym_enc = quote(symbol, safe="^")
        params = [f"interval={iv}", "includePrePost=false", "events=div,splits"]
        if period1 is not None and period2 is not None:
            params.append(f"period1={int(period1)}")
            params.append(f"period2={int(period2)}")
        else:
            params.append(f"range={range_override or def_rng}")

        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{sym_enc}?{'&'.join(params)}"
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}

        try:
            async with self.session.get(url, headers=headers, timeout=aiohttp.ClientTimeout(total=12)) as resp:
                if resp.status != 200:
                    return [], {}, {}
                data = await resp.json()
        except Exception as exc:
            logger.warning("Yahoo chart fetch error (%s %s): %s", symbol, tf, exc)
            return [], {}, {}

        results = data.get("chart", {}).get("result") or []
        if not results:
            return [], {}, {}

        res = results[0]
        meta = res.get("meta") or {}
        ts_list = res.get("timestamp") or []
        quote_list = (res.get("indicators", {}).get("quote") or [{}])[0]
        opens = quote_list.get("open") or []
        highs = quote_list.get("high") or []
        lows = quote_list.get("low") or []
        closes = quote_list.get("close") or []
        vols = quote_list.get("volume") or []

        candles: list[dict[str, Any]] = []
        seen_t: set[int] = set()
        for i, t in enumerate(ts_list):
            if t is None:
                continue
            ti = int(t)
            if ti in seen_t:
                continue
            o = opens[i] if i < len(opens) else None
            h = highs[i] if i < len(highs) else None
            l = lows[i] if i < len(lows) else None
            c = closes[i] if i < len(closes) else None
            if o is None or h is None or l is None or c is None:
                continue
            v = vols[i] if (i < len(vols) and vols[i] is not None) else 0.0
            seen_t.add(ti)
            candles.append({
                "time": ti,
                "open": float(o),
                "high": float(h),
                "low": float(l),
                "close": float(c),
                "volume": float(v),
            })

        candles.sort(key=lambda x: x["time"])
        if tf == "4h":
            candles = _aggregate_4h_candles(candles)

        raw_events = res.get("events") or {}
        return candles, meta, raw_events

    async def fetch_benchmark_candles(self, symbol: str, interval: str = "1d", rng: str = "6mo") -> list[dict[str, Any]]:
        key = (symbol, f"{interval}:{rng}")
        now = time.time()
        cached = self._bench_cache.get(key)
        if cached and (now - cached[0]) < 120.0:
            return cached[1]
        tf = "1d" if interval == "1d" else "1w"
        candles, _, _ = await self.fetch_yahoo_chart(symbol, tf=tf, range_override=rng)
        if candles:
            self._bench_cache[key] = (now, candles)
        return candles

    async def fetch_cnn_fear_greed(self) -> dict[str, Any]:
        now = time.time()
        if self._fg_cache and (now - self._fg_cache[0]) < 300.0:
            return self._fg_cache[1]

        url = "https://production.dataviz.cnn.io/index/fearandgreed/graphdata"
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
            "Referer": "https://edition.cnn.com/",
        }
        try:
            async with self.session.get(url, headers=headers, timeout=aiohttp.ClientTimeout(total=8)) as resp:
                if resp.status != 200:
                    return self._fg_cache[1] if self._fg_cache else {}
                raw = await resp.json()
        except Exception as exc:
            logger.warning("CNN Fear & Greed warning: %s", exc)
            return self._fg_cache[1] if self._fg_cache else {}

        fg = raw.get("fear_and_greed") or {}
        hist_raw = raw.get("fear_and_greed_historical", {}).get("data") or []
        hist: list[dict[str, Any]] = []
        seen_t: set[int] = set()
        for pt in hist_raw:
            tx = int(float(pt.get("x", 0)) / 1000.0)
            if tx <= 0 or tx in seen_t:
                continue
            seen_t.add(tx)
            hist.append({
                "time": tx,
                "value": round(float(pt.get("y", 50.0)), 1),
                "rating": str(pt.get("rating") or ""),
            })
        hist.sort(key=lambda x: x["time"])

        rating_map = {
            "extreme fear": "Экстремальный страх",
            "fear": "Страх",
            "neutral": "Нейтрально",
            "greed": "Жадность",
            "extreme greed": "Экстремальная жадность",
        }
        rating_en = str(fg.get("rating") or "neutral").lower()

        def _sub_score(k: str) -> dict[str, Any] | None:
            blk = raw.get(k)
            if not isinstance(blk, dict):
                return None
            return {
                "score": round(float(blk.get("score") or 50.0), 1),
                "rating": rating_map.get(str(blk.get("rating") or "").lower(), str(blk.get("rating") or "")),
            }

        out = {
            "score": round(float(fg.get("score") or 50.0), 1),
            "rating_en": rating_en,
            "rating_ru": rating_map.get(rating_en, rating_en),
            "prev_close": round(float(fg.get("previous_close") or 0.0), 1),
            "prev_1w": round(float(fg.get("previous_1_week") or 0.0), 1),
            "prev_1m": round(float(fg.get("previous_1_month") or 0.0), 1),
            "put_call": _sub_score("put_call_options"),
            "vix_score": _sub_score("market_volatility_vix"),
            "momentum": _sub_score("market_momentum_sp500"),
            "breadth": _sub_score("stock_price_breadth"),
            "junk_bond": _sub_score("junk_bond_demand"),
            "safe_haven": _sub_score("safe_haven_demand"),
            "history": hist[-260:],
        }
        self._fg_cache = (now, out)
        return out

    async def fetch_stock_profile(self, symbol: str) -> dict[str, Any]:
        """Fetch comprehensive fundamentals, calendar dates, institutional %, EPS & rating history."""
        now = time.time()
        cached = self._profile_cache.get(symbol)
        if cached and (now - cached[0]) < 180.0:
            return cached[1]

        profile: dict[str, Any] = {
            "symbol": symbol,
            "is_index": is_index_symbol(symbol),
            "market_cap": 0.0,
            "market_cap_fmt": "Индекс" if is_index_symbol(symbol) else "—",
            "pe_ttm": None,
            "pe_fwd": None,
            "week52_low": 0.0,
            "week52_high": 0.0,
            "div_yield_pct": None,
            "annual_div": None,
            "beta": None,
            "sector": INDEX_TICKERS.get(symbol, {}).get("sector", ""),
            "industry": "",
            "exchange": "",
            "next_earnings_ts": 0,
            "next_earnings_str": "",
            "is_earnings_est": True,
            "eps_forecast": None,
            "rev_forecast_fmt": "",
            "ex_dividend_ts": 0,
            "ex_dividend_str": "",
            "dividend_pay_str": "",
            "institutions_pct": None,
            "insiders_pct": None,
            "institutions_count": None,
            "short_pct_float": None,
            "short_ratio": None,
            "target_mean": None,
            "target_high": None,
            "target_low": None,
            "analyst_opinions": 0,
            "rec_key": "",
            "rec_counts": {},
            "earnings_history": [],
            "rating_actions": [],
        }

        if is_index_symbol(symbol):
            quotes = await self.fetch_batch_quotes([symbol])
            q = quotes.get(symbol, {})
            if q:
                profile["week52_low"] = q.get("week52_low") or 0.0
                profile["week52_high"] = q.get("week52_high") or 0.0
                profile["exchange"] = q.get("exchange") or "Index"
            self._profile_cache[symbol] = (now, profile)
            return profile

        crumb = await self.auth.get_crumb()
        modules = (
            "calendarEvents,summaryDetail,defaultKeyStatistics,financialData,"
            "majorHoldersBreakdown,recommendationTrend,earningsHistory,upgradeDowngradeHistory,assetProfile"
        )
        sym_enc = quote(symbol, safe="^")
        url = f"https://query1.finance.yahoo.com/v10/finance/quoteSummary/{sym_enc}?modules={modules}"
        if crumb:
            url += f"&crumb={quote(crumb, safe='')}"
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}

        res: dict[str, Any] | None = None
        try:
            async with self.session.get(url, headers=headers, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                if resp.status == 401:
                    crumb = await self.auth.get_crumb(force=True)
                    if crumb:
                        u2 = f"https://query1.finance.yahoo.com/v10/finance/quoteSummary/{sym_enc}?modules={modules}&crumb={quote(crumb, safe='')}"
                        async with self.session.get(u2, headers=headers, timeout=aiohttp.ClientTimeout(total=10)) as r2:
                            if r2.status == 200:
                                jd = await r2.json()
                                res = (jd.get("quoteSummary", {}).get("result") or [None])[0]
                elif resp.status == 200:
                    jd = await resp.json()
                    res = (jd.get("quoteSummary", {}).get("result") or [None])[0]
        except Exception as exc:
            logger.warning("Yahoo quoteSummary error (%s): %s", symbol, exc)

        if res:
            sd = res.get("summaryDetail") or {}
            ks = res.get("defaultKeyStatistics") or {}
            fd = res.get("financialData") or {}
            cal = res.get("calendarEvents") or {}
            mh = res.get("majorHoldersBreakdown") or {}
            rt = res.get("recommendationTrend", {}).get("trend") or []
            eh = res.get("earningsHistory", {}).get("history") or []
            uh = res.get("upgradeDowngradeHistory", {}).get("history") or []
            ap = res.get("assetProfile") or {}

            mcap = _safe_float(sd.get("marketCap"))
            profile["market_cap"] = mcap
            profile["market_cap_fmt"] = _format_usd(mcap) if mcap > 0 else "—"
            pe_t = _safe_float(sd.get("trailingPE"))
            pe_f = _safe_float(sd.get("forwardPE") or ks.get("forwardPE"))
            profile["pe_ttm"] = round(pe_t, 2) if pe_t > 0 else None
            profile["pe_fwd"] = round(pe_f, 2) if pe_f > 0 else None
            profile["week52_low"] = round(_safe_float(sd.get("fiftyTwoWeekLow")), 2)
            profile["week52_high"] = round(_safe_float(sd.get("fiftyTwoWeekHigh")), 2)

            dy_raw = _safe_float(sd.get("dividendYield"))
            profile["div_yield_pct"] = round(dy_raw * 100.0, 2) if dy_raw > 0 else None
            dr_raw = _safe_float(sd.get("dividendRate"))
            profile["annual_div"] = round(dr_raw, 2) if dr_raw > 0 else None
            beta_raw = _safe_float(sd.get("beta") or ks.get("beta"))
            profile["beta"] = round(beta_raw, 2) if beta_raw != 0 else None

            profile["sector"] = str(ap.get("sector") or profile["sector"] or "")
            profile["industry"] = str(ap.get("industry") or "")

            # Calendar events: Next Earnings & Ex-Dividend
            earn = cal.get("earnings") or {}
            e_dates = earn.get("earningsDate") or []
            if e_dates:
                profile["next_earnings_ts"] = int(_safe_float(e_dates[0].get("raw")))
                profile["next_earnings_str"] = str(e_dates[0].get("fmt") or "")
            profile["is_earnings_est"] = bool(earn.get("isEarningsDateEstimate", True))
            eps_avg = _safe_float(earn.get("earningsAverage"), default=-999999.0)
            if eps_avg != -999999.0:
                profile["eps_forecast"] = round(eps_avg, 2)
            rev_avg = _safe_float(earn.get("revenueAverage"))
            if rev_avg > 0:
                profile["rev_forecast_fmt"] = _format_usd(rev_avg)

            ex_div = cal.get("exDividendDate") or sd.get("exDividendDate") or {}
            if isinstance(ex_div, dict) and ex_div.get("raw"):
                profile["ex_dividend_ts"] = int(_safe_float(ex_div.get("raw")))
                profile["ex_dividend_str"] = str(ex_div.get("fmt") or "")
            div_pay = cal.get("dividendDate") or {}
            if isinstance(div_pay, dict) and div_pay.get("fmt"):
                profile["dividend_pay_str"] = str(div_pay.get("fmt"))

            # Institutional & Short Interest
            inst_p = _safe_float(mh.get("institutionsPercentHeld"))
            ins_p = _safe_float(mh.get("insidersPercentHeld"))
            profile["institutions_pct"] = round(inst_p * 100.0, 1) if inst_p > 0 else None
            profile["insiders_pct"] = round(ins_p * 100.0, 1) if ins_p > 0 else None
            inst_cnt = int(_safe_float(mh.get("institutionsCount")))
            profile["institutions_count"] = inst_cnt if inst_cnt > 0 else None

            sp_flt = _safe_float(ks.get("shortPercentOfFloat"))
            sr_val = _safe_float(ks.get("shortRatio"))
            profile["short_pct_float"] = round(sp_flt * 100.0, 2) if sp_flt > 0 else None
            profile["short_ratio"] = round(sr_val, 2) if sr_val > 0 else None

            # Analyst Consensus
            t_mean = _safe_float(fd.get("targetMeanPrice"))
            t_high = _safe_float(fd.get("targetHighPrice"))
            t_low = _safe_float(fd.get("targetLowPrice"))
            profile["target_mean"] = round(t_mean, 2) if t_mean > 0 else None
            profile["target_high"] = round(t_high, 2) if t_high > 0 else None
            profile["target_low"] = round(t_low, 2) if t_low > 0 else None
            profile["analyst_opinions"] = int(_safe_float(fd.get("numberOfAnalystOpinions")))
            profile["rec_key"] = str(fd.get("recommendationKey") or "").lower()
            if rt:
                cur_rt = rt[0]
                profile["rec_counts"] = {
                    "strongBuy": int(cur_rt.get("strongBuy") or 0),
                    "buy": int(cur_rt.get("buy") or 0),
                    "hold": int(cur_rt.get("hold") or 0),
                    "sell": int(cur_rt.get("sell") or 0),
                    "strongSell": int(cur_rt.get("strongSell") or 0),
                }

            # Quarterly Earnings History (Actual vs Estimate)
            eh_out: list[dict[str, Any]] = []
            for item in eh:
                q_obj = item.get("quarter") or {}
                q_ts = int(_safe_float(q_obj.get("raw")))
                q_str = str(q_obj.get("fmt") or "")
                eps_act = _safe_float(item.get("epsActual"), default=-999999.0)
                eps_est = _safe_float(item.get("epsEstimate"), default=-999999.0)
                surp = _safe_float(item.get("surprisePercent"), default=0.0) * 100.0
                if q_ts > 0 and eps_act != -999999.0:
                    eh_out.append({
                        "time": q_ts,
                        "date": q_str,
                        "period": str(item.get("period") or ""),
                        "eps_actual": round(eps_act, 2),
                        "eps_estimate": round(eps_est, 2) if eps_est != -999999.0 else None,
                        "surprise_pct": round(surp, 2),
                        "beat": surp >= 0,
                    })
            eh_out.sort(key=lambda x: x["time"], reverse=True)
            profile["earnings_history"] = eh_out[:8]

            # Analyst Upgrades / Downgrades / Targets
            uh_out: list[dict[str, Any]] = []
            for item in uh[:18]:
                ts = int(_safe_float(item.get("epochGradeDate")))
                if ts <= 0:
                    continue
                firm = str(item.get("firm") or "").strip()
                to_g = str(item.get("toGrade") or "").strip()
                from_g = str(item.get("fromGrade") or "").strip()
                act = str(item.get("action") or "").lower()
                pt_act = str(item.get("priceTargetAction") or "").strip()
                pt_cur = item.get("currentPriceTarget")
                pt_prev = item.get("priorPriceTarget")
                uh_out.append({
                    "time": ts,
                    "firm": firm,
                    "to_grade": to_g,
                    "from_grade": from_g,
                    "action": act,
                    "pt_action": pt_act,
                    "pt_current": round(float(pt_cur), 2) if pt_cur else None,
                    "pt_prior": round(float(pt_prev), 2) if pt_prev else None,
                })
            profile["rating_actions"] = uh_out

        # Cloud-IP fallback: when Yahoo quoteSummary is rate-limited/empty (e.g. on Render),
        # enrich fundamentals, institutional %, consensus targets, calendar & bank ratings from CNBC + Finviz + StockAnalysis
        needs_fallback = (
            profile["market_cap"] <= 0
            or profile["pe_ttm"] is None
            or profile["institutions_pct"] is None
            or not profile["rating_actions"]
        )
        if needs_fallback:
            await self._enrich_profile_from_cloud_fallbacks(symbol, profile)

        self._profile_cache[symbol] = (now, profile)
        return profile

    async def _enrich_profile_from_cloud_fallbacks(self, symbol: str, profile: dict[str, Any]) -> None:
        """Free cloud-friendly fallback enrichment via CNBC JSON + Finviz + StockAnalysis."""
        sym_clean = symbol.replace("-", ".")
        finviz_sym = symbol.replace(".", "-")
        sa_sym = symbol.lower().replace(".", "-")
        web_headers = {
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/json,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        }

        async def _fetch_cnbc() -> dict[str, Any]:
            url = (
                "https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol"
                f"?symbols={quote(sym_clean, safe='')}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1"
            )
            try:
                async with self.session.get(url, headers=web_headers, timeout=aiohttp.ClientTimeout(total=8)) as r:
                    if r.status != 200:
                        return {}
                    data = await r.json(content_type=None)
                    q_list = data.get("FormattedQuoteResult", {}).get("FormattedQuote") or []
                    return q_list[0] if q_list and isinstance(q_list[0], dict) else {}
            except Exception as exc:
                logger.debug("CNBC fallback warning (%s): %s", symbol, exc)
                return {}

        async def _fetch_finviz() -> str:
            url = f"https://finviz.com/quote.ashx?t={quote(finviz_sym, safe='')}"
            try:
                async with self.session.get(url, headers=web_headers, timeout=aiohttp.ClientTimeout(total=9)) as r:
                    return await r.text() if r.status == 200 else ""
            except Exception as exc:
                logger.debug("Finviz fallback warning (%s): %s", symbol, exc)
                return ""

        async def _fetch_stockanalysis_forecast() -> str:
            url = f"https://stockanalysis.com/stocks/{quote(sa_sym, safe='-')}/forecast/"
            try:
                async with self.session.get(url, headers=web_headers, timeout=aiohttp.ClientTimeout(total=9)) as r:
                    return await r.text() if r.status == 200 else ""
            except Exception as exc:
                logger.debug("StockAnalysis forecast fallback warning (%s): %s", symbol, exc)
                return ""

        cnbc_q, fv_html, sa_html = await asyncio.gather(
            _fetch_cnbc(),
            _fetch_finviz(),
            _fetch_stockanalysis_forecast(),
            return_exceptions=False,
        )

        # 1. CNBC JSON enrichment (Market Cap, P/E, Forward P/E, Dividend, Beta, 52W, Next Earnings, Ex-Div)
        if cnbc_q:
            if profile["market_cap"] <= 0:
                mc = _parse_compact_money(cnbc_q.get("mktcapView"))
                if mc > 0:
                    profile["market_cap"] = mc
                    profile["market_cap_fmt"] = _format_usd(mc)
            if profile["pe_ttm"] is None:
                pe = _safe_float(cnbc_q.get("pe"))
                if pe > 0:
                    profile["pe_ttm"] = round(pe, 2)
            if profile["pe_fwd"] is None:
                fpe = _safe_float(cnbc_q.get("fpe"))
                if fpe > 0:
                    profile["pe_fwd"] = round(fpe, 2)
            if profile["div_yield_pct"] is None:
                dy = _safe_float(cnbc_q.get("dividendyield"))
                if dy > 0:
                    profile["div_yield_pct"] = round(dy, 2)
            if profile["annual_div"] is None:
                dv = _safe_float(cnbc_q.get("dividend"))
                if dv > 0:
                    profile["annual_div"] = round(dv, 2)
            if profile["beta"] is None:
                bt = _safe_float(cnbc_q.get("beta"))
                if bt != 0:
                    profile["beta"] = round(bt, 2)
            if not profile["week52_high"]:
                yh = _safe_float(cnbc_q.get("yrhiprice"))
                if yh > 0:
                    profile["week52_high"] = round(yh, 2)
            if not profile["week52_low"]:
                yl = _safe_float(cnbc_q.get("yrloprice"))
                if yl > 0:
                    profile["week52_low"] = round(yl, 2)
            if not profile["exchange"] and cnbc_q.get("exchange"):
                profile["exchange"] = str(cnbc_q.get("exchange"))

            ev = cnbc_q.get("EventData") or {}
            if isinstance(ev, dict):
                if not profile["next_earnings_ts"] and ev.get("next_earnings_date"):
                    raw_ed = str(ev.get("next_earnings_date"))
                    ets, estr = _parse_us_date(raw_ed)
                    if ets > 0:
                        profile["next_earnings_ts"] = ets
                        profile["next_earnings_str"] = estr
                        profile["is_earnings_est"] = "est" in raw_ed.lower()
                if not profile["ex_dividend_ts"] and ev.get("div_ex_date"):
                    dts, dstr = _parse_us_date(ev.get("div_ex_date"))
                    if dts > 0:
                        profile["ex_dividend_ts"] = dts
                        profile["ex_dividend_str"] = dstr

        # 2. Finviz HTML enrichment (Inst Own, Insider Own, Short Float, Short Ratio, Target, Recom, Bank Ratings)
        if fv_html:
            cells = re.findall(r'<td[^>]*class="snapshot-td2[^"]*"[^>]*>(.*?)</td>', fv_html, re.S)
            clean_cells = [_strip_html(c) for c in cells]
            kv = dict(zip(clean_cells[0::2], clean_cells[1::2]))

            if profile["market_cap"] <= 0 and kv.get("Market Cap"):
                mc = _parse_compact_money(kv.get("Market Cap"))
                if mc > 0:
                    profile["market_cap"] = mc
                    profile["market_cap_fmt"] = _format_usd(mc)
            if profile["pe_ttm"] is None and kv.get("P/E"):
                pe = _safe_float(kv.get("P/E"))
                if pe > 0:
                    profile["pe_ttm"] = round(pe, 2)
            if profile["pe_fwd"] is None and kv.get("Forward P/E"):
                fpe = _safe_float(kv.get("Forward P/E"))
                if fpe > 0:
                    profile["pe_fwd"] = round(fpe, 2)
            if profile["div_yield_pct"] is None:
                div_str = kv.get("Dividend Est.") or kv.get("Dividend TTM") or kv.get("Dividend %") or ""
                m_pct = re.search(r"\(([\d.]+)%\)", div_str)
                if m_pct:
                    dy = _safe_float(m_pct.group(1))
                    if dy > 0:
                        profile["div_yield_pct"] = round(dy, 2)
                elif "%" in div_str:
                    dy = _safe_float(div_str)
                    if dy > 0:
                        profile["div_yield_pct"] = round(dy, 2)
                m_amt = re.match(r"^([\d.]+)", div_str)
                if profile["annual_div"] is None and m_amt:
                    dv = _safe_float(m_amt.group(1))
                    if dv > 0:
                        profile["annual_div"] = round(dv, 2)
            if profile["institutions_pct"] is None and kv.get("Inst Own"):
                val = _safe_float(kv.get("Inst Own"))
                if val > 0:
                    profile["institutions_pct"] = round(val, 1)
            if profile["insiders_pct"] is None and kv.get("Insider Own"):
                val = _safe_float(kv.get("Insider Own"))
                if val > 0:
                    profile["insiders_pct"] = round(val, 1)
            if profile["short_pct_float"] is None and kv.get("Short Float"):
                val = _safe_float(kv.get("Short Float"))
                if val > 0:
                    profile["short_pct_float"] = round(val, 2)
            if profile["short_ratio"] is None and kv.get("Short Ratio"):
                val = _safe_float(kv.get("Short Ratio"))
                if val > 0:
                    profile["short_ratio"] = round(val, 2)
            if profile["target_mean"] is None and kv.get("Target Price"):
                val = _safe_float(kv.get("Target Price"))
                if val > 0:
                    profile["target_mean"] = round(val, 2)
            if profile["beta"] is None and kv.get("Beta"):
                val = _safe_float(kv.get("Beta"))
                if val != 0:
                    profile["beta"] = round(val, 2)
            if not profile["rec_key"] and kv.get("Recom"):
                rec_num = _safe_float(kv.get("Recom"))
                if 0 < rec_num <= 1.65:
                    profile["rec_key"] = "strong_buy"
                elif rec_num <= 2.45:
                    profile["rec_key"] = "buy"
                elif rec_num <= 3.35:
                    profile["rec_key"] = "hold"
                elif rec_num > 3.35:
                    profile["rec_key"] = "sell"

            # Finviz sector & industry links
            if not profile["sector"]:
                sec_m = re.search(r'f=sec_[^"]+">([^<]+)</a>', fv_html)
                if sec_m:
                    profile["sector"] = html_mod.unescape(sec_m.group(1)).strip()
            if not profile["industry"]:
                ind_m = re.search(r'f=ind_[^"]+">([^<]+)</a>', fv_html)
                if ind_m:
                    profile["industry"] = html_mod.unescape(ind_m.group(1)).strip()

            # Finviz Bank Ratings table
            if not profile["rating_actions"]:
                ra_out: list[dict[str, Any]] = []
                for row_html in re.findall(r'<tr[^>]*class="styled-row[^"]*"[^>]*>(.*?)</tr>', fv_html, re.S)[:18]:
                    raw_tds = re.findall(r"<td[^>]*>(.*?)</td>", row_html, re.S)
                    if len(raw_tds) < 4:
                        continue
                    date_str = _strip_html(raw_tds[0])
                    ts, _ = _parse_us_date(date_str)
                    if ts <= 0:
                        continue
                    act_raw = _strip_html(raw_tds[1]).lower()
                    if "upgrade" in act_raw:
                        act = "up"
                    elif "downgrade" in act_raw:
                        act = "down"
                    elif "init" in act_raw:
                        act = "init"
                    else:
                        act = "main"
                    # Remove Finviz 1-letter monogram span before extracting firm name
                    firm_td = re.sub(r"<span[^>]*>[^<]{1,2}</span>", "", raw_tds[2])
                    firm = _strip_html(firm_td)
                    if len(firm) >= 3 and firm[0].isupper() and firm[1].isupper() and firm[0] == firm[1]:
                        firm = firm[1:]
                    grade_txt = _strip_html(raw_tds[3])
                    if "→" in grade_txt:
                        parts = [p.strip() for p in grade_txt.split("→", 1)]
                        from_g, to_g = parts[0], parts[1]
                    elif "->" in grade_txt:
                        parts = [p.strip() for p in grade_txt.split("->", 1)]
                        from_g, to_g = parts[0], parts[1]
                    else:
                        from_g, to_g = "", grade_txt
                    pt_prior = None
                    pt_cur = None
                    if len(raw_tds) >= 5:
                        pt_txt = _strip_html(raw_tds[4])
                        pts = re.findall(r"\$?([\d,]+(?:\.\d+)?)", pt_txt)
                        if len(pts) >= 2:
                            pt_prior = round(_safe_float(pts[0]), 2)
                            pt_cur = round(_safe_float(pts[1]), 2)
                        elif len(pts) == 1:
                            pt_cur = round(_safe_float(pts[0]), 2)
                    ra_out.append({
                        "time": ts,
                        "firm": firm,
                        "to_grade": to_g,
                        "from_grade": from_g,
                        "action": act,
                        "pt_action": _strip_html(raw_tds[1]),
                        "pt_current": pt_cur,
                        "pt_prior": pt_prior,
                    })
                if ra_out:
                    profile["rating_actions"] = ra_out

        # 3. StockAnalysis Forecast enrichment (Analyst Target Low/High/Avg/Count & Consensus)
        if sa_html:
            tm = re.search(r"targets:\s*\{([^}]+)\}", sa_html)
            if tm:
                blk = tm.group(1)
                def _sa_num(key: str) -> float:
                    m = re.search(rf"\b{key}:\s*([\d.]+)", blk)
                    return float(m.group(1)) if m else 0.0
                avg_t = _sa_num("average")
                low_t = _sa_num("low")
                hi_t = _sa_num("high")
                cnt_t = int(_sa_num("count"))
                if avg_t > 0 and profile["target_mean"] is None:
                    profile["target_mean"] = round(avg_t, 2)
                if low_t > 0 and profile["target_low"] is None:
                    profile["target_low"] = round(low_t, 2)
                if hi_t > 0 and profile["target_high"] is None:
                    profile["target_high"] = round(hi_t, 2)
                if cnt_t > 0 and not profile["analyst_opinions"]:
                    profile["analyst_opinions"] = cnt_t
            cm = re.search(r'consensus:"([^"]+)"', sa_html)
            if cm and not profile["rec_key"]:
                profile["rec_key"] = cm.group(1).strip().lower().replace(" ", "_")

            # Synthesize Buy/Hold/Sell counts from rating_actions when Yahoo recommendationTrend is unavailable
            if not profile["rec_counts"] and profile["rating_actions"]:
                sb = b = h = s_cnt = 0
                for ra in profile["rating_actions"]:
                    g = (ra.get("to_grade") or "").lower()
                    if any(w in g for w in ("strong buy", "top pick", "conviction")):
                        sb += 1
                    elif any(w in g for w in ("buy", "outperform", "overweight", "positive")):
                        b += 1
                    elif any(w in g for w in ("sell", "underperform", "underweight", "reduce")):
                        s_cnt += 1
                    elif g:
                        h += 1
                if (sb + b + h + s_cnt) > 0:
                    profile["rec_counts"] = {
                        "strongBuy": sb,
                        "buy": b,
                        "hold": h,
                        "sell": s_cnt,
                        "strongSell": 0,
                    }
