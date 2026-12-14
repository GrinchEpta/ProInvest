"""
ProInvest — Automatic Stock News, Sentiment Classifier & Past/Future Event Calendar Engine.

Zero paid API keys required:
- Stock news: Yahoo Finance Search API, Yahoo Ticker RSS, Google News RSS (EN + RU)
- Macro & Geopolitical news: Google News Macro/Geopolitics RSS (EN + RU) + Federal Reserve Press RSS
- Corporate events: Yahoo calendarEvents (Next Earnings, Ex-Dividend), earningsHistory,
  upgradeDowngradeHistory, historical dividends & splits
- Macro calendar (past & upcoming): Federal Reserve official FOMC schedule parser +
  ForexFactory USD High-Impact Economic Calendar JSON + 2026-2027 CPI/NFP/FOMC baseline schedule
"""

from __future__ import annotations

import asyncio
import datetime as dt
import email.utils
import html
import logging
import re
import time
import xml.etree.ElementTree as ET
from typing import Any
from urllib.parse import quote

import aiohttp

from market_client import USER_AGENT, is_index_symbol

logger = logging.getLogger("news_calendar")

# Verified 2026-2027 FOMC decision dates (2nd day of meeting, 14:00 ET = 19:00 UTC / 18:00 EDT)
FALLBACK_FOMC_DATES: list[tuple[str, bool]] = [
    ("2026-01-28", False), ("2026-03-18", True), ("2026-04-29", False), ("2026-06-17", True),
    ("2026-07-29", False), ("2026-09-16", True), ("2026-10-28", False), ("2026-12-09", True),
    ("2027-01-27", False), ("2027-03-17", True), ("2027-04-28", False), ("2027-06-09", True),
    ("2027-07-28", False), ("2027-09-15", True), ("2027-10-27", False), ("2027-12-08", True),
]

# Known 2026-2027 US CPI & NFP dates (supplemented & overridden by live ForexFactory JSON)
KNOWN_CPI_DATES: list[str] = [
    "2026-11-12", "2026-12-10", "2027-01-13", "2027-02-10", "2027-03-10",
    "2027-04-13", "2027-05-12", "2027-06-10", "2027-07-14", "2027-08-11",
    "2027-09-14", "2027-10-13", "2027-11-10", "2027-12-10",
]

POS_WORDS = (
    "surge", "soar", "jump", "rally", "beat", "beats", "upgrade", "raises target", "raise target",
    "outperform", "buy rating", "record", "growth", "profit", "buyback", "dividend hike", "boom",
    "bullish", "approval", "deal", "partnership", "rebound", "upside", "ai demand", "breakout",
    "рост", "вырос", "взлет", "подскоч", "рекорд", "повысил", "прибыль выше", "одобрил",
    "байбэк", "оптимизм", "лидер", "ралли", "дивиденд",
)

NEG_WORDS = (
    "drop", "plunge", "fall", "slump", "miss", "misses", "downgrade", "cuts target", "cut target",
    "lower target", "lawsuit", "probe", "investigation", "recall", "warning", "weak", "selloff",
    "slashed", "bearish", "ban", "restrict", "delay", "resign", "risk", "layoff", "loss", "crash",
    "паден", "упал", "снизил", "обвал", "риск", "штраф", "расслед", "иск", "убыт", "слаб",
    "замедл", "уход", "отстав", "санкц", "запрет",
)

GEO_WORDS = (
    "tariff", "tariffs", "china", "taiwan", "sanction", "war", "conflict", "iran", "oil", "opec",
    "geopolit", "export curb", "export control", "trump", "xi ", "eu ", "nato", "middle east",
    "тариф", "пошлин", "китай", "тайван", "санкц", "геополит", "нефть", "опек", "трамп", "ближн",
)

MACRO_WORDS = (
    "fed", "fomc", "powell", "cpi", "inflation", "pce", "nfp", "payroll", "unemployment", "gdp",
    "treasury", "yield", "interest rate", "rate cut", "rate hike", "ppi", "retail sales",
    "фрс", "пауэлл", "инфляц", "ставк", "ввп", "безработ", "доходност", "казначей",
)


def _clean_text(s: str) -> str:
    txt = html.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    return re.sub(r"\s+", " ", txt).strip()


def _parse_rfc822_ts(raw: str | None) -> int:
    if not raw:
        return 0
    try:
        parsed = email.utils.parsedate_to_datetime(raw.strip())
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return int(parsed.timestamp())
    except Exception:
        return 0


def _parse_iso_ts(raw: str | None) -> int:
    if not raw:
        return 0
    try:
        d = dt.datetime.fromisoformat(raw.strip())
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return int(d.timestamp())
    except Exception:
        return 0


def _classify_headline(title: str, default_cat: str = "stock") -> tuple[str, str, str]:
    """Return (category, impact, impact_ru) for a headline."""
    low = title.lower()
    is_geo = any(w in low for w in GEO_WORDS)
    is_macro = any(w in low for w in MACRO_WORDS)
    pos_hits = sum(1 for w in POS_WORDS if w in low)
    neg_hits = sum(1 for w in NEG_WORDS if w in low)

    if default_cat == "macro":
        cat = "geopolitics" if is_geo else "macro"
    else:
        if is_geo and pos_hits == 0 and neg_hits == 0:
            cat = "geopolitics"
        elif is_macro and default_cat == "macro":
            cat = "macro"
        else:
            cat = default_cat

    if pos_hits > neg_hits:
        impact = "positive"
        impact_ru = "Позитив ↑"
    elif neg_hits > pos_hits:
        impact = "negative"
        impact_ru = "Негатив ↓"
    elif cat == "geopolitics":
        impact = "geopolitics"
        impact_ru = "Геополитика"
    elif cat == "macro":
        impact = "macro"
        impact_ru = "Макро / ФРС"
    else:
        impact = "neutral"
        impact_ru = "Новость"

    return cat, impact, impact_ru


def _first_friday_of_month(year: int, month: int) -> dt.date:
    d = dt.date(year, month, 1)
    while d.weekday() != 4:  # Friday = 4
        d += dt.timedelta(days=1)
    if d.month == 1 and d.day == 1:  # New Year's Day market holiday -> NFP shifts 1 week
        d += dt.timedelta(days=7)
    return d


class NewsCalendarEngine:
    """Fetches, classifies & caches stock news, macro/geopolitics feeds, and future catalysts."""

    def __init__(self, session: aiohttp.ClientSession) -> None:
        self.session = session
        self._stock_news_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}
        self._macro_news_cache: tuple[float, list[dict[str, Any]]] | None = None
        self._fomc_cache: tuple[float, list[dict[str, Any]]] | None = None
        self._ff_cache: tuple[float, list[dict[str, Any]]] | None = None

    async def get_timeline(
        self,
        symbol: str,
        company_name: str = "",
        profile: dict[str, Any] | None = None,
        chart_events: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Return unified past + upcoming events & categorized news for a stock/index."""
        sym = symbol.upper()
        prof = profile or {}
        c_ev = chart_events or {}

        stock_news, macro_news, fomc_events, ff_events = await asyncio.gather(
            self.fetch_stock_news(sym, company_name),
            self.fetch_macro_news(),
            self.fetch_fomc_calendar(),
            self.fetch_forexfactory_calendar(),
            return_exceptions=True,
        )

        s_news = stock_news if isinstance(stock_news, list) else []
        m_news = macro_news if isinstance(macro_news, list) else []
        fomc_list = fomc_events if isinstance(fomc_events, list) else []
        ff_list = ff_events if isinstance(ff_events, list) else []

        now_ts = int(time.time())
        items: list[dict[str, Any]] = []
        seen_ids: set[str] = set()

        def _add(ev: dict[str, Any]) -> None:
            eid = ev["id"]
            if eid in seen_ids:
                return
            seen_ids.add(eid)
            items.append(ev)

        # 1. Stock-specific news
        for it in s_news:
            _add(it)

        # 2. Macro & geopolitical news
        for it in m_news:
            _add(it)

        # 3. Historical Corporate Events (Quarterly Earnings, Dividends, Splits, Bank Ratings)
        for eh in prof.get("earnings_history") or []:
            t = int(eh.get("time") or 0)
            if t <= 0:
                continue
            act = eh.get("eps_actual")
            est = eh.get("eps_estimate")
            surp = float(eh.get("surprise_pct") or 0.0)
            beat = surp >= 0
            est_txt = f" vs прогноз ${est:.2f}" if est is not None else ""
            _add({
                "id": f"earn_hist_{sym}_{t}",
                "time": t,
                "date_str": eh.get("date") or dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%d.%m.%Y"),
                "title": f"Квартальный отчёт {sym}: EPS ${act:.2f}{est_txt} ({surp:+.1f}%)",
                "summary": "Фактическая прибыль на акцию оказалась выше ожиданий Уолл-Стрит." if beat else "Прибыль оказалась ниже консенсус-ожиданий рынка.",
                "source": "Корпоративный отчёт",
                "url": "",
                "scope": "stock",
                "category": "earnings",
                "impact": "positive" if beat else "negative",
                "impact_ru": "Отчёт ↑" if beat else "Отчёт ↓",
                "badge_short": "E",
                "is_future": False,
            })

        for _, div_info in (c_ev.get("dividends") or {}).items():
            t = int(div_info.get("date") or 0)
            amt = float(div_info.get("amount") or 0.0)
            if t > 0 and amt > 0:
                _add({
                    "id": f"div_hist_{sym}_{t}",
                    "time": t,
                    "date_str": dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%d.%m.%Y"),
                    "title": f"Экс-дивидендная дата {sym}: ${amt:.2f} на акцию",
                    "summary": "Отсечка реестра для получения квартальных дивидендов.",
                    "source": "Дивиденды",
                    "url": "",
                    "scope": "stock",
                    "category": "dividend",
                    "impact": "positive",
                    "impact_ru": "Дивиденды",
                    "badge_short": "D",
                    "is_future": t > now_ts,
                })

        for _, spl_info in (c_ev.get("splits") or {}).items():
            t = int(spl_info.get("date") or 0)
            ratio = str(spl_info.get("splitRatio") or f"{spl_info.get('numerator', 1)}:{spl_info.get('denominator', 1)}")
            if t > 0:
                _add({
                    "id": f"split_{sym}_{t}",
                    "time": t,
                    "date_str": dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%d.%m.%Y"),
                    "title": f"Сплит акций {sym} ({ratio})",
                    "summary": "Дробление акций для повышения ликвидности и доступности бумаг.",
                    "source": "Корп. событие",
                    "url": "",
                    "scope": "stock",
                    "category": "stock",
                    "impact": "positive",
                    "impact_ru": "Сплит",
                    "badge_short": "S",
                    "is_future": t > now_ts,
                })

        for ra in (prof.get("rating_actions") or [])[:10]:
            t = int(ra.get("time") or 0)
            if t <= 0:
                continue
            firm = ra.get("firm") or "Аналитик"
            pt_act = ra.get("pt_action") or ""
            pt_cur = ra.get("pt_current")
            to_g = ra.get("to_grade") or ""
            is_down = any(k in (pt_act + " " + ra.get("action", "")).lower() for k in ("down", "lower", "cut", "sell", "underperform"))
            is_up = any(k in (pt_act + " " + ra.get("action", "")).lower() for k in ("up", "raise", "init", "buy", "overweight", "outperform"))
            pt_txt = f" • Цель: ${pt_cur:.0f}" if pt_cur else ""
            _add({
                "id": f"rate_{sym}_{t}_{firm[:8]}",
                "time": t,
                "date_str": dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%d.%m.%Y"),
                "title": f"{firm}: рейтинг {to_g or 'обновлён'} ({pt_act or 'пересмотр'}){pt_txt}",
                "summary": f"Инвестиционный дом {firm} обновил оценку и целевую цену по акциям {sym}.",
                "source": firm,
                "url": "",
                "scope": "stock",
                "category": "rating",
                "impact": "negative" if is_down else ("positive" if is_up else "neutral"),
                "impact_ru": "Цель ↓" if is_down else ("Цель ↑" if is_up else "Рейтинг"),
                "badge_short": "★",
                "is_future": False,
            })

        # 4. Upcoming Corporate Catalysts (Earnings + Ex-Dividend)
        next_earn_ts = int(prof.get("next_earnings_ts") or 0)
        if next_earn_ts > now_ts - 86400 and not is_index_symbol(sym):
            eps_f = prof.get("eps_forecast")
            rev_f = prof.get("rev_forecast_fmt")
            ctx_parts = []
            if eps_f is not None:
                ctx_parts.append(f"Прогноз EPS: ${eps_f:.2f}")
            if rev_f:
                ctx_parts.append(f"Выручка: {rev_f}")
            if prof.get("is_earnings_est"):
                ctx_parts.append("ожидаемая дата")
            _add({
                "id": f"fut_earn_{sym}_{next_earn_ts}",
                "time": next_earn_ts,
                "date_str": prof.get("next_earnings_str") or dt.datetime.fromtimestamp(next_earn_ts, dt.timezone.utc).strftime("%Y-%m-%d"),
                "title": f"Квартальный отчёт {sym} (Earnings)",
                "summary": " • ".join(ctx_parts) if ctx_parts else "Публикация квартальных финансовых результатов.",
                "source": "Календарь отчётов",
                "url": "",
                "scope": "upcoming",
                "category": "earnings",
                "impact": "earnings",
                "impact_ru": "Отчёт",
                "badge_short": "E",
                "is_future": True,
            })

        ex_div_ts = int(prof.get("ex_dividend_ts") or 0)
        if ex_div_ts > now_ts and not is_index_symbol(sym):
            ann_d = prof.get("annual_div")
            dy = prof.get("div_yield_pct")
            div_desc = f"Годовой дивиденд: ${ann_d:.2f} ({dy:.2f}%)" if ann_d and dy else "Дата отсечки под выплату дивидендов."
            _add({
                "id": f"fut_div_{sym}_{ex_div_ts}",
                "time": ex_div_ts,
                "date_str": prof.get("ex_dividend_str") or dt.datetime.fromtimestamp(ex_div_ts, dt.timezone.utc).strftime("%Y-%m-%d"),
                "title": f"Ex-Dividend дата {sym}",
                "summary": div_desc,
                "source": "Дивиденды",
                "url": "",
                "scope": "upcoming",
                "category": "dividend",
                "impact": "positive",
                "impact_ru": "Дивиденды",
                "badge_short": "D",
                "is_future": True,
            })

        # 5. Macro Calendar (FOMC + ForexFactory live USD events + 90-day CPI/NFP schedule)
        macro_cal = self._merge_macro_calendar(fomc_list, ff_list, now_ts)
        for mc in macro_cal:
            _add(mc)

        items.sort(key=lambda x: x["time"], reverse=True)

        # Upcoming sorted soonest-first ONLY for genuinely future scheduled catalysts/macro releases
        upcoming = sorted(
            [x for x in items if x.get("is_future")],
            key=lambda x: x["time"],
        )
        past = [x for x in items if not x.get("is_future")]

        return {
            "symbol": sym,
            "updated_at": now_ts,
            "items": (upcoming[:24] + past[:140]),
            "upcoming": upcoming[:18],
            "past_count": len(past),
            "upcoming_count": len(upcoming),
        }

    def _merge_macro_calendar(
        self,
        fomc_list: list[dict[str, Any]],
        ff_list: list[dict[str, Any]],
        now_ts: int,
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        covered_keys: list[tuple[str, int]] = []  # (kind, ts) for deduplication

        # A) Live ForexFactory high/medium USD macro events (exact week)
        for ev in ff_list:
            t = int(ev.get("time") or 0)
            if t <= 0:
                continue
            title_raw = str(ev.get("title") or "")
            low = title_raw.lower()
            if "cpi" in low:
                kind = "cpi"
                ru_title = f"Инфляция США ({title_raw})"
            elif "non-farm" in low or "unemployment" in low:
                kind = "nfp"
                ru_title = f"Рынок труда США ({title_raw})"
            elif "fomc" in low or "federal funds" in low or "powell" in low:
                kind = "fomc"
                ru_title = f"ФРС США: {title_raw}"
            elif "ppi" in low:
                kind = "ppi"
                ru_title = f"Индекс цен производителей ({title_raw})"
            elif "gdp" in low:
                kind = "gdp"
                ru_title = f"ВВП США ({title_raw})"
            elif "retail" in low:
                kind = "retail"
                ru_title = f"Розничные продажи США ({title_raw})"
            else:
                kind = "macro"
                ru_title = title_raw

            covered_keys.append((kind, t))
            fc = ev.get("forecast") or ""
            prev = ev.get("previous") or ""
            ctx_bits = []
            if fc:
                ctx_bits.append(f"Прогноз: {fc}")
            if prev:
                ctx_bits.append(f"Пред.: {prev}")
            ctx_bits.append(f"Важность: {ev.get('impact', 'High')}")

            out.append({
                "id": f"ff_{kind}_{t}",
                "time": t,
                "date_str": dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%d.%m.%Y %H:%M UTC"),
                "title": ru_title,
                "summary": " • ".join(ctx_bits),
                "source": "Макро-календарь США",
                "url": "",
                "scope": "upcoming" if t > now_ts else "macro",
                "category": "macro",
                "impact": "macro",
                "impact_ru": "Макро / США",
                "badge_short": "🏛" if kind == "fomc" else "M",
                "is_future": t > now_ts,
            })

        # B) Official FOMC Meetings (live parsed from federalreserve.gov + fallback)
        seen_fomc_dates: set[str] = set()
        for fm in fomc_list:
            d_str = fm["date_iso"]
            if d_str in seen_fomc_dates:
                continue
            seen_fomc_dates.add(d_str)
            t = fm["time"]
            if t < now_ts - 180 * 86400 or t > now_ts + 210 * 86400:
                continue
            # Avoid duplicate if ForexFactory already has FOMC within 36 hours
            if any(k == "fomc" and abs(kt - t) < 130000 for k, kt in covered_keys):
                continue
            covered_keys.append(("fomc", t))
            has_sep = fm.get("has_sep", False)
            out.append({
                "id": f"fomc_{d_str}",
                "time": t,
                "date_str": d_str,
                "title": f"Заседание ФРС (FOMC){' + Прогноз Dot Plot' if has_sep else ''}",
                "summary": "Решение по ключевой процентной ставке США и пресс-конференция Джерома Пауэлла.",
                "source": "Federal Reserve",
                "url": "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
                "scope": "upcoming" if t > now_ts else "macro",
                "category": "macro",
                "impact": "macro",
                "impact_ru": "ФРС (FOMC)",
                "badge_short": "🏛",
                "is_future": t > now_ts,
            })

        # C) Upcoming CPI & NFP dates for next 95 days (so future rail always shows upcoming key releases)
        today = dt.datetime.fromtimestamp(now_ts, dt.timezone.utc).date()
        end_date = today + dt.timedelta(days=95)

        for d_iso in KNOWN_CPI_DATES:
            d_obj = dt.date.fromisoformat(d_iso)
            if today - dt.timedelta(days=30) <= d_obj <= end_date:
                t = int(dt.datetime(d_obj.year, d_obj.month, d_obj.day, 13, 30, tzinfo=dt.timezone.utc).timestamp())
                if any(k == "cpi" and abs(kt - t) < 5 * 86400 for k, kt in covered_keys):
                    continue
                covered_keys.append(("cpi", t))
                out.append({
                    "id": f"cpi_{d_iso}",
                    "time": t,
                    "date_str": d_iso,
                    "title": "Индекс инфляции США (CPI / Core CPI)",
                    "summary": "Ключевой ежемесячный отчёт BLS по потребительской инфляции в США (08:30 ET).",
                    "source": "BLS / Макро США",
                    "url": "",
                    "scope": "upcoming" if t > now_ts else "macro",
                    "category": "macro",
                    "impact": "macro",
                    "impact_ru": "CPI / Инфляция",
                    "badge_short": "C",
                    "is_future": t > now_ts,
                })

        # NFP: 1st Friday of current & next 3 months
        cur_ym = (today.year, today.month)
        for m_off in range(-1, 4):
            y = cur_ym[0] + (cur_ym[1] - 1 + m_off) // 12
            m = (cur_ym[1] - 1 + m_off) % 12 + 1
            nfp_d = _first_friday_of_month(y, m)
            if today - dt.timedelta(days=30) <= nfp_d <= end_date:
                t = int(dt.datetime(nfp_d.year, nfp_d.month, nfp_d.day, 13, 30, tzinfo=dt.timezone.utc).timestamp())
                if any(k == "nfp" and abs(kt - t) < 5 * 86400 for k, kt in covered_keys):
                    continue
                covered_keys.append(("nfp", t))
                out.append({
                    "id": f"nfp_{nfp_d.isoformat()}",
                    "time": t,
                    "date_str": nfp_d.isoformat(),
                    "title": "Занятость США (NFP & Уровень безработицы)",
                    "summary": "Отчёт Министерства труда США (Non-Farm Payrolls) — сильное влияние на доходности и акции.",
                    "source": "BLS / Макро США",
                    "url": "",
                    "scope": "upcoming" if t > now_ts else "macro",
                    "category": "macro",
                    "impact": "macro",
                    "impact_ru": "NFP / Труд",
                    "badge_short": "N",
                    "is_future": t > now_ts,
                })

        return out

    async def fetch_stock_news(self, symbol: str, company_name: str = "") -> list[dict[str, Any]]:
        now = time.time()
        cached = self._stock_news_cache.get(symbol)
        if cached and (now - cached[0]) < 300.0:
            return cached[1]

        short_co = re.sub(r"\b(Inc\.?|Corp\.?|Corporation|Company|Holdings|Class [AC]|Common Stock|N\.V\.|PLC)\b", "", company_name, flags=re.I).strip()
        short_co = re.sub(r"[^A-Za-z0-9\s&-]", "", short_co).strip()
        clean_sym = symbol.lstrip("^")

        if symbol == "^GSPC":
            q_en = '("S&P 500" OR SPY) stock market when:120d'
            q_ru = '"S&P 500" акции США when:120d'
        elif symbol in ("^NDX", "^IXIC"):
            q_en = '(NASDAQ OR QQQ OR "tech stocks") when:120d'
            q_ru = 'NASDAQ акции технологии США when:120d'
        elif symbol == "^VIX":
            q_en = '(VIX OR "volatility index" OR "stock market fear") when:120d'
            q_ru = 'VIX индекс волатильности рынок США when:120d'
        else:
            q_en = f'({clean_sym} OR "{short_co}") stock when:180d' if short_co and len(short_co) > 2 else f"{clean_sym} stock when:180d"
            q_ru = f'({clean_sym} OR "{short_co}") акции when:180d' if short_co and len(short_co) > 2 else f"{clean_sym} акции when:180d"

        tasks = [
            self._fetch_yahoo_search_news(symbol),
            self._fetch_rss_feed(
                f"https://feeds.finance.yahoo.com/rss/2.0/headline?s={quote(symbol, safe='^')}&region=US&lang=en-US",
                default_source="Yahoo Finance",
                scope="stock",
                limit=16,
            ),
            self._fetch_rss_feed(
                f"https://news.google.com/rss/search?q={quote(q_ru)}&hl=ru&gl=RU&ceid=RU:ru",
                default_source="Google Новости",
                scope="stock",
                limit=18,
            ),
            self._fetch_rss_feed(
                f"https://news.google.com/rss/search?q={quote(q_en)}&hl=en-US&gl=US&ceid=US:en",
                default_source="Google News",
                scope="stock",
                limit=26,
            ),
        ]
        results = await asyncio.gather(*tasks, return_exceptions=True)

        merged: list[dict[str, Any]] = []
        seen_titles: set[str] = set()
        for res in results:
            if not isinstance(res, list):
                continue
            for it in res:
                t_raw = it.get("title") or ""
                if not t_raw or "META_TITLE_QUOTE" in t_raw.upper() or len(t_raw) < 12:
                    continue
                norm = re.sub(r"[^a-zа-я0-9]", "", t_raw.lower())[:42]
                if not norm or norm in seen_titles:
                    continue
                seen_titles.add(norm)
                merged.append(it)

        merged.sort(key=lambda x: x["time"], reverse=True)
        out = merged[:48]
        self._stock_news_cache[symbol] = (now, out)
        return out

    async def fetch_macro_news(self) -> list[dict[str, Any]]:
        now = time.time()
        if self._macro_news_cache and (now - self._macro_news_cache[0]) < 600.0:
            return self._macro_news_cache[1]

        q_ru = '(ФРС OR инфляция США OR Пауэлл OR тарифы США OR геополитика) акции рынок when:90d'
        q_en = '(FOMC OR "Federal Reserve" OR CPI OR inflation OR tariffs OR geopolitics) "stock market" when:90d'

        results = await asyncio.gather(
            self._fetch_rss_feed(
                f"https://news.google.com/rss/search?q={quote(q_ru)}&hl=ru&gl=RU&ceid=RU:ru",
                default_source="Макро-лента",
                scope="macro",
                default_cat="macro",
                limit=16,
            ),
            self._fetch_rss_feed(
                f"https://news.google.com/rss/search?q={quote(q_en)}&hl=en-US&gl=US&ceid=US:en",
                default_source="Global Macro",
                scope="macro",
                default_cat="macro",
                limit=16,
            ),
            self._fetch_rss_feed(
                "https://www.federalreserve.gov/feeds/press_all.xml",
                default_source="Federal Reserve",
                scope="macro",
                default_cat="macro",
                limit=6,
            ),
            return_exceptions=True,
        )

        merged: list[dict[str, Any]] = []
        seen: set[str] = set()
        for res in results:
            if not isinstance(res, list):
                continue
            for it in res:
                t_raw = it.get("title") or ""
                if not t_raw or "META_TITLE_QUOTE" in t_raw.upper() or len(t_raw) < 12:
                    continue
                norm = re.sub(r"[^a-zа-я0-9]", "", t_raw.lower())[:40]
                if not norm or norm in seen:
                    continue
                seen.add(norm)
                merged.append(it)

        merged.sort(key=lambda x: x["time"], reverse=True)
        out = merged[:28]
        self._macro_news_cache = (now, out)
        return out

    async def _fetch_yahoo_search_news(self, symbol: str) -> list[dict[str, Any]]:
        url = f"https://query1.finance.yahoo.com/v1/finance/search?q={quote(symbol, safe='^')}&quotesCount=1&newsCount=25"
        try:
            async with self.session.get(
                url,
                headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
                timeout=aiohttp.ClientTimeout(total=7),
            ) as resp:
                if resp.status != 200:
                    return []
                data = await resp.json()
        except Exception:
            return []

        out: list[dict[str, Any]] = []
        for n in data.get("news") or []:
            title = _clean_text(str(n.get("title") or ""))
            ts = int(n.get("providerPublishTime") or 0)
            if not title or ts <= 0:
                continue
            pub = str(n.get("publisher") or "Yahoo Finance").strip()
            cat, impact, impact_ru = _classify_headline(title, "stock")
            out.append({
                "id": f"yn_{n.get('uuid') or ts}_{abs(hash(title)) % 10000}",
                "time": ts,
                "date_str": dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime("%d.%m.%Y %H:%M"),
                "title": title,
                "summary": f"Источник: {pub}. Новость по эмитенту {symbol}.",
                "source": pub,
                "url": str(n.get("link") or ""),
                "scope": "stock",
                "category": cat,
                "impact": impact,
                "impact_ru": impact_ru,
                "badge_short": "G" if cat == "geopolitics" else ("+" if impact == "positive" else ("-" if impact == "negative" else "N")),
                "is_future": False,
            })
        return out

    async def _fetch_rss_feed(
        self,
        url: str,
        default_source: str = "RSS",
        scope: str = "stock",
        default_cat: str = "stock",
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        try:
            async with self.session.get(
                url,
                headers={"User-Agent": USER_AGENT, "Accept": "application/xml,text/xml,*/*"},
                timeout=aiohttp.ClientTimeout(total=7),
            ) as resp:
                if resp.status != 200:
                    return []
                xml_txt = await resp.text(errors="ignore")
            root = ET.fromstring(xml_txt)
        except Exception:
            return []

        out: list[dict[str, Any]] = []
        for it in root.findall(".//item")[:limit]:
            raw_title = _clean_text(it.findtext("title") or "")
            if not raw_title:
                continue
            src = _clean_text(it.findtext("source") or "") or default_source
            # Strip trailing " - Source" that Google News appends
            if " - " in raw_title and raw_title.endswith(src):
                raw_title = raw_title[: -(len(src) + 3)].strip()
            ts = _parse_rfc822_ts(it.findtext("pubDate"))
            if ts <= 0:
                continue
            desc = _clean_text(it.findtext("description") or "")
            if desc and raw_title[:25].lower() in desc.lower():
                desc = ""
            cat, impact, impact_ru = _classify_headline(raw_title, default_cat)
            out.append({
                "id": f"rss_{scope}_{ts}_{abs(hash(raw_title)) % 100000}",
                "time": ts,
                "date_str": dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime("%d.%m.%Y %H:%M"),
                "title": raw_title,
                "summary": desc[:180] if desc else f"Публикация {src}.",
                "source": src,
                "url": (it.findtext("link") or "").strip(),
                "scope": scope,
                "category": cat,
                "impact": impact,
                "impact_ru": impact_ru,
                "badge_short": "G" if cat == "geopolitics" else ("M" if cat == "macro" else ("+" if impact == "positive" else ("-" if impact == "negative" else "N"))),
                "is_future": False,
            })
        return out

    async def fetch_fomc_calendar(self) -> list[dict[str, Any]]:
        now = time.time()
        if self._fomc_cache and (now - self._fomc_cache[0]) < 21600.0:
            return self._fomc_cache[1]

        parsed: list[dict[str, Any]] = []
        month_map = {
            "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
            "july": 7, "august": 8, "september": 9, "october": 10, "november": 11, "december": 12,
        }
        try:
            async with self.session.get(
                "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
                headers={"User-Agent": USER_AGENT},
                timeout=aiohttp.ClientTimeout(total=8),
            ) as resp:
                if resp.status == 200:
                    html_txt = await resp.text(errors="ignore")
                    cur_yr = dt.datetime.now(dt.timezone.utc).year
                    for yr in (cur_yr, cur_yr + 1):
                        m = re.search(rf"{yr} FOMC Meetings(.*?)(?:\d{{4}} FOMC Meetings|</article>|$)", html_txt, re.S)
                        if not m:
                            continue
                        blk = m.group(1)
                        rows = re.findall(
                            r'fomc-meeting__month[^>]*>(?:<strong>)?([A-Za-z]+).*?fomc-meeting__date[^>]*>([^<]+)',
                            blk,
                            re.S,
                        )
                        for m_name, d_raw in rows:
                            m_num = month_map.get(m_name.strip().lower())
                            if not m_num:
                                continue
                            has_sep = "*" in d_raw
                            nums = re.findall(r"\d+", d_raw)
                            if not nums:
                                continue
                            day_num = int(nums[-1])
                            # Handle month-crossing meetings like "April/May 30-1"
                            if len(nums) >= 2 and int(nums[-1]) < int(nums[0]):
                                m_num = 12 if m_num == 1 else m_num + 1
                            try:
                                d_obj = dt.date(yr, m_num, day_num)
                                t = int(dt.datetime(d_obj.year, d_obj.month, d_obj.day, 19, 0, tzinfo=dt.timezone.utc).timestamp())
                                parsed.append({"date_iso": d_obj.isoformat(), "time": t, "has_sep": has_sep})
                            except ValueError:
                                continue
        except Exception as exc:
            logger.warning("FOMC calendar fetch warning: %s", exc)

        if not parsed:
            for d_iso, has_sep in FALLBACK_FOMC_DATES:
                d_obj = dt.date.fromisoformat(d_iso)
                t = int(dt.datetime(d_obj.year, d_obj.month, d_obj.day, 19, 0, tzinfo=dt.timezone.utc).timestamp())
                parsed.append({"date_iso": d_iso, "time": t, "has_sep": has_sep})

        self._fomc_cache = (now, parsed)
        return parsed

    async def fetch_forexfactory_calendar(self) -> list[dict[str, Any]]:
        now = time.time()
        if self._ff_cache and (now - self._ff_cache[0]) < 1800.0:
            return self._ff_cache[1]

        out: list[dict[str, Any]] = []
        try:
            async with self.session.get(
                "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
                headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
                timeout=aiohttp.ClientTimeout(total=8),
            ) as resp:
                if resp.status == 200:
                    arr = await resp.json()
                    for ev in arr:
                        if str(ev.get("country") or "").upper() != "USD":
                            continue
                        imp = str(ev.get("impact") or "")
                        if imp not in ("High", "Medium"):
                            continue
                        t = _parse_iso_ts(ev.get("date"))
                        if t <= 0:
                            continue
                        out.append({
                            "title": str(ev.get("title") or "").strip(),
                            "time": t,
                            "impact": imp,
                            "forecast": str(ev.get("forecast") or "").strip(),
                            "previous": str(ev.get("previous") or "").strip(),
                        })
        except Exception as exc:
            logger.warning("ForexFactory calendar warning: %s", exc)

        self._ff_cache = (now, out)
        return out
