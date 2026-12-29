(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------------------------
  // Persistent State & Formatting Helpers
  // ------------------------------------------------------------------
  const SYMBOL_STORAGE_KEY = "proinvest_symbol_v1";
  const MARKET_STORAGE_KEY = "proinvest_market_v1";
  const FAV_STOCKS_KEY = "proinvest_fav_stocks_v1";

  let savedMkt = "nasdaq";
  let savedSym = "NVDA";
  try {
    const m = localStorage.getItem(MARKET_STORAGE_KEY);
    if (m === "nasdaq" || m === "sp500") savedMkt = m;
    const s = localStorage.getItem(SYMBOL_STORAGE_KEY);
    if (s && /^[A-Z0-9^.\-]{1,12}$/i.test(s.trim())) savedSym = s.trim().toUpperCase();
  } catch (_) {}

  const state = {
    market: savedMkt,
    symbol: savedSym,
    loadedMarket: "",
    loadedSymbol: "",
    loadedTf: "",
    tf: "1d",
    rsBench: savedMkt === "nasdaq" ? "^NDX" : "^GSPC",
    rsRange: "6m",
    vixMode: "vix",
    newsFilter: "all",
    focusedEventId: null,
    drawTool: "cursor",
    drawColor: "#facc15",
    drawFillColor: "#facc15",
    drawFillSynced: true,
    drawLineOpacity: 100,
    drawWidth: 2,
    drawLineStyle: "solid",
    drawFillOpacity: 16,
    drawMidline: false,
    drawExtendRight: false,
    drawShowLabels: true,
    drawPosTpColor: "#10b981",
    drawPosSlColor: "#ef4444",
    fibLevels: [
      { ratio: 0, color: "#94a3b8", enabled: true },
      { ratio: 0.236, color: "#94a3b8", enabled: true },
      { ratio: 0.382, color: "#94a3b8", enabled: true },
      { ratio: 0.5, color: "#94a3b8", enabled: true },
      { ratio: 0.618, color: "#94a3b8", enabled: true },
      { ratio: 0.786, color: "#94a3b8", enabled: true },
      { ratio: 1, color: "#94a3b8", enabled: true },
      { ratio: 1.272, color: "#94a3b8", enabled: true },
      { ratio: 1.618, color: "#94a3b8", enabled: true },
    ],
    fibShowBg: false,
    fibShowPrices: true,
    fibShowTrendline: false,
    fibReverse: false,
    fibFillOpacity: 12,
    drawings: [],
    selectedDrawId: null,
    layers: {
      newsMarkers: true,
      futureEvents: true,
      corpEvents: true,
      zones: true,
      compactZones: false,
      poc: true,
      msb: true,
    },
    rinSigShowBtcArrows: true,
    instFlowData: { hist: [], deals: [], absorptions: [], supLevel: null, resLevel: null, netUsd: 0, longCount: 0, shortCount: 0 },
    instFlowShowChart: true,
    instFlowShowLevels: true,
    oscMode: "both",
    snapshot: null,
    candles: [],
    futureTimes: [],
    oscTimes: [],
    rinSigData: null,
    rsiDivergences: [],
    ribbonData: null,
    lastPrice: 0,
    lastZonesHash: "",
    lastCandleSetKey: "",
    ws: null,
    reconnectTimer: null,
    cfgFallbackTimer: null,
    chartInitialized: false,
    loadingHistory: false,
    hasMoreHistory: true,
  };

  function isIndexSym(sym = state.symbol) {
    return String(sym || "").startsWith("^");
  }

  function getPriceDecimals(p, compactMobile = false) {
    const ap = Math.abs(Number(p || 0));
    if (ap >= 1000) return compactMobile ? 1 : 2;
    if (ap >= 1) return 2;
    if (ap >= 0.01) return 4;
    return 6;
  }

  function fmtPrice(p, idxOverride = null) {
    if (p === null || p === undefined || Number.isNaN(Number(p)) || Number(p) === 0) return "—";
    const num = Number(p);
    const dec = getPriceDecimals(num, false);
    const isIdx = idxOverride !== null ? idxOverride : isIndexSym();
    const pref = isIdx ? "" : "$";
    return pref + num.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtAxisPrice(v, isCompact = false) {
    const num = Number(v);
    if (!Number.isFinite(num)) return "";
    const dec = getPriceDecimals(num, isCompact);
    const pref = isIndexSym() ? "" : "$";
    if (isCompact && Math.abs(num) >= 10000) return pref + Math.round(num).toLocaleString("en-US");
    return pref + num.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function roundDrawVal(chartKey, val) {
    if (chartKey !== "btc") return Number(Number(val).toFixed(2));
    const dec = getPriceDecimals(val, false);
    return Number(Number(val).toFixed(dec));
  }

  function fmtSmallSigned(v) {
    const num = Number(v || 0);
    const abs = Math.abs(num);
    if (abs >= 10) return num.toFixed(1);
    if (abs >= 0.1) return num.toFixed(2);
    return num.toFixed(4);
  }

  function fmtTime(tsSec) {
    const d = new Date(tsSec * 1000);
    return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  }

  function fmtDateShort(tsSec) {
    const d = new Date(tsSec * 1000);
    return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "short" }).replace(".", "");
  }

  function fmtDateFull(tsSec) {
    const d = new Date(tsSec * 1000);
    return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
  }

  function fmtCompactUsd(v) {
    const a = Math.abs(Number(v || 0));
    if (a >= 1e12) return `$${(a / 1e12).toFixed(2)}T`;
    if (a >= 1e9) return `$${(a / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `$${(a / 1e6).toFixed(1)}M`;
    if (a >= 1e3) return `$${(a / 1e3).toFixed(0)}K`;
    return `$${Math.round(a)}`;
  }

  function fmtCompactVol(v) {
    const a = Math.abs(Number(v || 0));
    if (a >= 1e9) return `${(a / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${(a / 1e6).toFixed(1)}M`;
    if (a >= 1e3) return `${(a / 1e3).toFixed(1)}K`;
    return `${Math.round(a)}`;
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || "#ffffff").replace("#", "");
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0");
    const num = parseInt(full.slice(0, 6), 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function isLightHex(hex) {
    const clean = String(hex || "#000000").replace("#", "");
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0");
    const num = parseInt(full.slice(0, 6), 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
  }

  function shiftHex(hex, delta) {
    const clean = String(hex || "#111827").replace("#", "");
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0");
    const num = parseInt(full.slice(0, 6), 16);
    const clamp = (v) => Math.max(0, Math.min(255, v));
    const r = clamp(((num >> 16) & 255) + delta);
    const g = clamp(((num >> 8) & 255) + delta);
    const b = clamp((num & 255) + delta);
    return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  }

  function lerpHex(hexA, hexB, t) {
    const k = Math.max(0, Math.min(1, Number(t) || 0));
    const parse = (h) => {
      const c = String(h || "#64748b").replace("#", "");
      const f = c.length === 3 ? c.split("").map((x) => x + x).join("") : c.padEnd(6, "0");
      const n = parseInt(f.slice(0, 6), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    const [r1, g1, b1] = parse(hexA);
    const [r2, g2, b2] = parse(hexB);
    const r = Math.round(r1 + (r2 - r1) * k);
    const g = Math.round(g1 + (g2 - g1) * k);
    const b = Math.round(b1 + (b2 - b1) * k);
    return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  }

  // ------------------------------------------------------------------
  // Full Theme & Color Presets (5 Presets + Per-Element Customization)
  // ------------------------------------------------------------------
  const THEME_STORAGE_KEY = "proinvest_theme_v1";
  const THEME_PRESETS = {
    dark: {
      appBg: "#0a0e16", panelBg: "#111827", border: "#222e44", text: "#e5edf8", accent: "#3b82f6",
      btcBg: "#0c111b", grid: "#222e44", axisText: "#94a3b8", candleUp: "#10b981", candleDown: "#ef4444",
      bull: "#10b981", bear: "#ef4444", oscBg: "#0c111b", rsiColor: "#c084fc", cciColor: "#38bdf8",
      oiBg: "#0c111b", oiPriceColor: "#e2e8f0", oiAreaColor: "#38bdf8", liqBg: "#0c111b", frBg: "#0c111b",
    },
    light: {
      appBg: "#eef2f7", panelBg: "#ffffff", border: "#cbd5e1", text: "#0f172a", accent: "#2563eb",
      btcBg: "#ffffff", grid: "#e2e8f0", axisText: "#475569", candleUp: "#16a34a", candleDown: "#dc2626",
      bull: "#059669", bear: "#dc2626", oscBg: "#ffffff", rsiColor: "#7c3aed", cciColor: "#0284c7",
      oiBg: "#ffffff", oiPriceColor: "#1e293b", oiAreaColor: "#2563eb", liqBg: "#ffffff", frBg: "#ffffff",
    },
    graphite: {
      appBg: "#131722", panelBg: "#1e222d", border: "#363c4e", text: "#e2e8f0", accent: "#2962ff",
      btcBg: "#565a61", grid: "#474b52", axisText: "#f1f5f9", candleUp: "#ffffff", candleDown: "#0f172a",
      bull: "#26a69a", bear: "#ef5350", oscBg: "#565a61", rsiColor: "#111827", cciColor: "#38bdf8",
      oiBg: "#1b202b", oiPriceColor: "#f8fafc", oiAreaColor: "#26a69a", liqBg: "#1b202b", frBg: "#1b202b",
    },
    amoled: {
      appBg: "#000000", panelBg: "#090b10", border: "#1c2230", text: "#f1f5f9", accent: "#3b82f6",
      btcBg: "#000000", grid: "#141a24", axisText: "#94a3b8", candleUp: "#00e676", candleDown: "#ff3d57",
      bull: "#00e676", bear: "#ff3d57", oscBg: "#000000", rsiColor: "#d946ef", cciColor: "#22d3ee",
      oiBg: "#000000", oiPriceColor: "#ffffff", oiAreaColor: "#38bdf8", liqBg: "#000000", frBg: "#000000",
    },
    navy: {
      appBg: "#060f1d", panelBg: "#0b182b", border: "#1c3354", text: "#e2eeff", accent: "#0ea5e9",
      btcBg: "#081426", grid: "#152a47", axisText: "#8fb0d8", candleUp: "#22c55e", candleDown: "#f43f5e",
      bull: "#14b8a6", bear: "#f43f5e", oscBg: "#081426", rsiColor: "#a78bfa", cciColor: "#38bdf8",
      oiBg: "#081426", oiPriceColor: "#e2e8f0", oiAreaColor: "#38bdf8", liqBg: "#081426", frBg: "#081426",
    },
    tradingview: {
      appBg: "#131722", panelBg: "#1e222d", border: "#2a2e39", text: "#d1d4dc", accent: "#2962ff",
      btcBg: "#131722", grid: "#222631", axisText: "#787b86", candleUp: "#089981", candleDown: "#f23645",
      bull: "#089981", bear: "#f23645", oscBg: "#131722", rsiColor: "#7e57c2", cciColor: "#2962ff",
      oiBg: "#131722", oiPriceColor: "#d1d4dc", oiAreaColor: "#2962ff", liqBg: "#131722", frBg: "#131722",
    },
    mono: {
      appBg: "#09090b", panelBg: "#111114", border: "#27272a", text: "#fafafa", accent: "#ffffff",
      btcBg: "#0b0b0c", grid: "#1c1c1f", axisText: "#a1a1aa", candleUp: "#ffffff", candleDown: "#52525b",
      bull: "#e4e4e7", bear: "#71717a", oscBg: "#0b0b0c", rsiColor: "#f4f4f5", cciColor: "#a1a1aa",
      oiBg: "#0b0b0c", oiPriceColor: "#ffffff", oiAreaColor: "#a1a1aa", liqBg: "#0b0b0c", frBg: "#0b0b0c",
    },
    minimal_light: {
      appBg: "#f4f4f5", panelBg: "#ffffff", border: "#e4e4e7", text: "#18181b", accent: "#18181b",
      btcBg: "#fafafa", grid: "#e4e4e7", axisText: "#52525b", candleUp: "#18181b", candleDown: "#a1a1aa",
      bull: "#16a34a", bear: "#dc2626", oscBg: "#fafafa", rsiColor: "#18181b", cciColor: "#52525b",
      oiBg: "#fafafa", oiPriceColor: "#18181b", oiAreaColor: "#52525b", liqBg: "#fafafa", frBg: "#fafafa",
    },
    gold: {
      appBg: "#0b0905", panelBg: "#16120b", border: "#332815", text: "#fef3c7", accent: "#f59e0b",
      btcBg: "#0f0d08", grid: "#261f12", axisText: "#c2a878", candleUp: "#f59e0b", candleDown: "#ef4444",
      bull: "#eab308", bear: "#ef4444", oscBg: "#0f0d08", rsiColor: "#fbbf24", cciColor: "#38bdf8",
      oiBg: "#0f0d08", oiPriceColor: "#fef3c7", oiAreaColor: "#f59e0b", liqBg: "#0f0d08", frBg: "#0f0d08",
    },
    nordic: {
      appBg: "#242933", panelBg: "#2e3440", border: "#3b4252", text: "#eceff4", accent: "#88c0d0",
      btcBg: "#2e3440", grid: "#3b4252", axisText: "#d8dee9", candleUp: "#a3be8c", candleDown: "#bf616a",
      bull: "#a3be8c", bear: "#bf616a", oscBg: "#2e3440", rsiColor: "#b48ead", cciColor: "#88c0d0",
      oiBg: "#2e3440", oiPriceColor: "#eceff4", oiAreaColor: "#88c0d0", liqBg: "#2e3440", frBg: "#2e3440",
    },
    terminal: {
      appBg: "#020805", panelBg: "#06120b", border: "#123522", text: "#dcfce7", accent: "#22c55e",
      btcBg: "#040d08", grid: "#0c2618", axisText: "#86efac", candleUp: "#22c55e", candleDown: "#ef4444",
      bull: "#22c55e", bear: "#ef4444", oscBg: "#040d08", rsiColor: "#4ade80", cciColor: "#2dd4bf",
      oiBg: "#040d08", oiPriceColor: "#dcfce7", oiAreaColor: "#22c55e", liqBg: "#040d08", frBg: "#040d08",
    },
    cyberpunk: {
      appBg: "#090412", panelBg: "#130b24", border: "#2e1a54", text: "#f5f3ff", accent: "#00f5d4",
      btcBg: "#0e081a", grid: "#22143d", axisText: "#c4b5fd", candleUp: "#00f5d4", candleDown: "#ff2e93",
      bull: "#00f5d4", bear: "#ff2e93", oscBg: "#0e081a", rsiColor: "#f472b6", cciColor: "#00f5d4",
      oiBg: "#0e081a", oiPriceColor: "#f5f3ff", oiAreaColor: "#00f5d4", liqBg: "#0e081a", frBg: "#0e081a",
    },
    sand: {
      appBg: "#ece4d8", panelBg: "#f8f4ed", border: "#d6cbb8", text: "#292524", accent: "#b45309",
      btcBg: "#f5efe6", grid: "#e2d8c7", axisText: "#57534e", candleUp: "#2e7d32", candleDown: "#c62828",
      bull: "#2e7d32", bear: "#c62828", oscBg: "#f5efe6", rsiColor: "#7c3aed", cciColor: "#0284c7",
      oiBg: "#f5efe6", oiPriceColor: "#292524", oiAreaColor: "#b45309", liqBg: "#f5efe6", frBg: "#f5efe6",
    },
    wine: {
      appBg: "#0d070a", panelBg: "#180d12", border: "#381c28", text: "#fce7f3", accent: "#e11d48",
      btcBg: "#140b10", grid: "#2b1620", axisText: "#d8a8be", candleUp: "#10b981", candleDown: "#e11d48",
      bull: "#10b981", bear: "#f43f5e", oscBg: "#140b10", rsiColor: "#f472b6", cciColor: "#38bdf8",
      oiBg: "#140b10", oiPriceColor: "#fce7f3", oiAreaColor: "#fb7185", liqBg: "#140b10", frBg: "#140b10",
    },
  };

  const IND_COLOR_DEFAULTS = {
    evPosColor: "#10b981",
    evNegColor: "#ef4444",
    evMacroColor: "#f59e0b",
    evFutureColor: "#38bdf8",
    evGeoColor: "#a855f7",
    zoneSupColor: "#10b981",
    zoneResColor: "#ef4444",
    zoneAlpha: 22,
    zoneBorderStyle: 2,
    zoneBorderW: 1,
    pocColor: "#f59e0b",
    pocW: 1.5,
    pocStyle: 2,
    msbBullColor: "#10b981",
    msbBearColor: "#ef4444",
    msbW: 1.5,
    msbStyle: 0,
    ribbonBullStrong: "#1d4ed8",
    ribbonBullWeak: "#38bdf8",
    ribbonBearWeak: "#f472b6",
    ribbonBearStrong: "#dc2626",
    ribbonAlpha: 26,
    ribbonW: 1.5,
    rinsigBg: "#0c111b", rinsigLine: "#9333ea", rinsigW: 2, rinsigLine70: "#e11d48", rinsigLine70Style: 0,
    rinsigLine30: "#22c55e", rinsigLine30Style: 0, rinsigFillHigh: "#dc2626", rinsigFillLow: "#22c55e", rinsigFillAlpha: 36,
    rinsigLong: "#22c55e", rinsigShort: "#ef4444",
    sfBg: "#0c111b", sfBuyColor: "#00e5ff", sfSellColor: "#ff2e55", sfAbsorbColor: "#00ff88",
    adxBg: "#0c111b", adxColor: "#f59e0b", diPlusColor: "#10b981", diMinusColor: "#ef4444", adxW: 2,
  };

  function canvasDash(styleVal) {
    const s = Number(styleVal);
    if (s === 1) return [2, 2];
    if (s === 2) return [5, 3];
    return [];
  }

  const IND_ACC_KEYS = {
    ribbon: ["ribbonBullStrong", "ribbonBullWeak", "ribbonBearWeak", "ribbonBearStrong", "ribbonAlpha", "ribbonW"],
    rinsignal: ["rinsigBg", "rinsigLine", "rinsigW", "rinsigLine70", "rinsigLine70Style", "rinsigLine30", "rinsigLine30Style", "rinsigFillHigh", "rinsigFillLow", "rinsigFillAlpha", "rinsigLong", "rinsigShort"],
    smartflow: ["sfBg", "sfBuyColor", "sfSellColor", "sfAbsorbColor"],
    adx: ["adxBg", "adxColor", "diPlusColor", "diMinusColor", "adxW"],
    layers: ["pocColor", "pocW", "pocStyle", "evPosColor", "evNegColor", "evMacroColor", "evFutureColor", "evGeoColor", "zoneSupColor", "zoneResColor", "zoneAlpha", "zoneBorderStyle", "zoneBorderW", "msbBullColor", "msbBearColor", "msbW", "msbStyle"],
  };

  const IND_RECOMPUTE_KEYS = new Set([
    "ribbonBullStrong", "ribbonBullWeak", "ribbonBearWeak", "ribbonBearStrong", "ribbonW",
    "sfBuyColor", "sfSellColor", "sfAbsorbColor",
    "adxColor", "diPlusColor", "diMinusColor", "adxW",
  ]);

  function loadTheme() {
    try {
      const saved = JSON.parse(localStorage.getItem(THEME_STORAGE_KEY) || "{}");
      const s = saved && typeof saved === "object" ? saved : {};
      const baseOscBg = s.oscBg || THEME_PRESETS.dark.oscBg;
      return {
        ...IND_COLOR_DEFAULTS,
        ...THEME_PRESETS.dark,
        rinsigBg: baseOscBg,
        macdBg: baseOscBg,
        stochBg: baseOscBg,
        squeezeBg: baseOscBg,
        ...s,
      };
    } catch (_) {
      return { ...IND_COLOR_DEFAULTS, ...THEME_PRESETS.dark };
    }
  }

  let theme = loadTheme();

  // ------------------------------------------------------------------
  // TradingView Lightweight Charts Setup
  // ------------------------------------------------------------------
  const chartWrap = $("chart-wrap");
  const chartContainer = $("tv-chart");
  const overlayCanvas = $("overlay-canvas");
  const overlayCtx = overlayCanvas.getContext("2d");

  const chart = LightweightCharts.createChart(chartContainer, {
    layout: {
      background: { type: "solid", color: "#0c111b" },
      textColor: "#94a3b8",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 11,
    },
    grid: {
      vertLines: { color: "rgba(34, 46, 68, 0.45)" },
      horzLines: { color: "rgba(34, 46, 68, 0.45)" },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
      vertLine: { color: "rgba(148, 163, 184, 0.4)", width: 1, style: 2 },
      horzLine: { color: "rgba(148, 163, 184, 0.4)", width: 1, style: 2 },
    },
    rightPriceScale: {
      borderColor: "#222e44",
      minimumWidth: 72,
      scaleMargins: { top: 0.08, bottom: 0.22 },
    },
    timeScale: {
      borderColor: "#222e44",
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 16,
    },
  });

  // Auxiliary whitespace-only series that projects future dates right of current price!
  const futureGridSeries = chart.addLineSeries({
    priceScaleId: "future-ws",
    visible: true,
    lastValueVisible: false,
    priceLineVisible: false,
    crosshairMarkerVisible: false,
  });
  chart.priceScale("future-ws").applyOptions({ visible: false });

  const candleSeries = chart.addCandlestickSeries({
    upColor: "#10b981",
    downColor: "#ef4444",
    borderUpColor: "#10b981",
    borderDownColor: "#ef4444",
    wickUpColor: "#10b981",
    wickDownColor: "#ef4444",
  });

  const volumeSeries = chart.addHistogramSeries({
    priceFormat: { type: "volume" },
    priceScaleId: "",
  });
  volumeSeries.priceScale().applyOptions({
    scaleMargins: { top: 0.82, bottom: 0.03 },
  });

  // Trend & Overlay Indicator Series
  const mkOverlayLine = (color, lineWidth = 1.5, lineStyle = 0) =>
    chart.addLineSeries({
      color,
      lineWidth,
      lineStyle,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      visible: false,
    });

  const ribbonSeriesList = Array.from({ length: 6 }, (_, idx) =>
    mkOverlayLine("#38bdf8", idx === 0 || idx === 5 ? 1.6 : 1.05)
  );

  // Sub-Panes Helper (Curated v98 Stack: ★ RinSignal Pro, 🏛 Сделки юрлиц / Китов, ADX 14)
  function createIndicatorSubChart(containerEl) {
    return LightweightCharts.createChart(containerEl, {
      layout: {
        background: { type: "solid", color: "#0c111b" },
        textColor: "#94a3b8",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        fontSize: 10.5,
      },
      grid: {
        vertLines: { color: "rgba(34, 46, 68, 0.28)" },
        horzLines: { color: "rgba(34, 46, 68, 0.28)" },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: "rgba(148, 163, 184, 0.35)", width: 1, style: 2 },
        horzLine: { color: "rgba(148, 163, 184, 0.35)", width: 1, style: 2 },
      },
      rightPriceScale: { borderColor: "#222e44", minimumWidth: 72, scaleMargins: { top: 0.14, bottom: 0.14 } },
      timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 16 },
    });
  }

  // 1. ★ RinSignal Pro
  const rinsigWrap = $("rinsig-wrap");
  const rinsigOverlayCanvas = $("rinsig-overlay-canvas");
  const rinsigOverlayCtx = rinsigOverlayCanvas ? rinsigOverlayCanvas.getContext("2d") : null;
  const rinsigChart = createIndicatorSubChart($("rinsig-chart"));
  const rinsigSeries = rinsigChart.addLineSeries({
    color: "#9333ea",
    lineWidth: 2,
    priceLineVisible: false,
    lastValueVisible: true,
  });
  const rinsigPriceLine70 = rinsigSeries.createPriceLine({ price: 70, color: "#e11d48", lineWidth: 1, lineStyle: 0, axisLabelVisible: false });
  const rinsigPriceLine30 = rinsigSeries.createPriceLine({ price: 30, color: "#22c55e", lineWidth: 1, lineStyle: 0, axisLabelVisible: false });

  // 2. 🏛 Сделки юрлиц / Китов (Smart Flow)
  const smartflowWrap = $("smartflow-wrap");
  const smartflowChart = createIndicatorSubChart($("smartflow-chart"));
  const smartflowSeries = smartflowChart.addHistogramSeries({
    priceLineVisible: false,
    lastValueVisible: true,
    priceFormat: {
      type: "custom",
      formatter: (v) => {
        const n = Number(v) || 0;
        const a = Math.abs(n);
        const s = n < 0 ? "-" : "";
        if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(1)}B`;
        if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(0)}M`;
        if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(0)}K`;
        return "$0";
      },
    },
  });

  // 3. ADX (14) + DI+ / DI-
  const adxWrap = $("adx-wrap");
  const adxChart = createIndicatorSubChart($("adx-chart"));
  const adxSeries = adxChart.addLineSeries({ color: "#f59e0b", lineWidth: 2, priceLineVisible: false });
  const diPlusSeries = adxChart.addLineSeries({ color: "#10b981", lineWidth: 1.4, priceLineVisible: false });
  const diMinusSeries = adxChart.addLineSeries({ color: "#ef4444", lineWidth: 1.4, priceLineVisible: false });
  const adxLine25 = adxSeries.createPriceLine({ price: 25, color: "rgba(245, 158, 11, 0.45)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

  // 6. Investment Subchart 1: Relative Strength (RS) vs Index
  const rsWrap = $("rs-wrap");
  const rsChart = LightweightCharts.createChart($("rs-chart"), {
    layout: { background: { type: "solid", color: "#0c111b" }, textColor: "#94a3b8", fontFamily: "ui-monospace, Consolas, monospace", fontSize: 10.5 },
    grid: { vertLines: { visible: false }, horzLines: { color: "rgba(34, 46, 68, 0.28)" } },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: { visible: true, minimumWidth: 72, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 16 },
  });
  const rsBenchSeries = rsChart.addLineSeries({
    color: "#38bdf8",
    lineWidth: 1.8,
    priceLineVisible: false,
    priceFormat: { type: "custom", formatter: (v) => `${v >= 0 ? "+" : ""}${Number(v).toFixed(1)}%` },
  });
  const rsStockSeries = rsChart.addLineSeries({
    color: "#e2e8f0",
    lineWidth: 2.2,
    priceLineVisible: false,
    priceFormat: { type: "custom", formatter: (v) => `${v >= 0 ? "+" : ""}${Number(v).toFixed(1)}%` },
  });
  rsStockSeries.createPriceLine({ price: 0, color: "rgba(148, 163, 184, 0.35)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

  // 7. Investment Subchart 2: VIX & CNN Fear & Greed
  const vixWrap = $("vix-wrap");
  const vixChart = LightweightCharts.createChart($("vix-chart"), {
    layout: { background: { type: "solid", color: "#0c111b" }, textColor: "#94a3b8", fontFamily: "ui-monospace, Consolas, monospace", fontSize: 10.5 },
    grid: { vertLines: { visible: false }, horzLines: { color: "rgba(34, 46, 68, 0.28)" } },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    leftPriceScale: { visible: false, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    rightPriceScale: { visible: true, minimumWidth: 72, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 16 },
  });
  const vixAreaSeries = vixChart.addAreaSeries({
    priceScaleId: "right",
    lineColor: "#f59e0b",
    topColor: "rgba(245, 158, 11, 0.32)",
    bottomColor: "rgba(245, 158, 11, 0.02)",
    lineWidth: 2,
    priceLineVisible: false,
  });
  const vixPriceSeries = vixChart.addLineSeries({
    priceScaleId: "",
    color: "#e2e8f0",
    lineWidth: 1.6,
    priceLineVisible: false,
    lastValueVisible: false,
  });
  const fgSeries = vixChart.addAreaSeries({
    priceScaleId: "right",
    lineColor: "#38bdf8",
    topColor: "rgba(56, 189, 248, 0.32)",
    bottomColor: "rgba(56, 189, 248, 0.02)",
    lineWidth: 2,
    visible: false,
    priceLineVisible: false,
  });
  fgSeries.createPriceLine({ price: 25, color: "rgba(239, 68, 68, 0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: true });
  fgSeries.createPriceLine({ price: 75, color: "rgba(16, 185, 129, 0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: true });

  // 8. Investment Subchart 3: Institutional Volume Accumulation Flow
  const volWrap = $("vol-wrap");
  const volChart = LightweightCharts.createChart($("vol-chart"), {
    layout: { background: { type: "solid", color: "#0c111b" }, textColor: "#94a3b8", fontFamily: "ui-monospace, Consolas, monospace", fontSize: 10.5 },
    grid: { vertLines: { visible: false }, horzLines: { color: "rgba(34, 46, 68, 0.28)" } },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    leftPriceScale: { visible: false, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    rightPriceScale: { visible: true, minimumWidth: 72, borderColor: "#222e44", scaleMargins: { top: 0.25, bottom: 0.05 } },
    timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 16 },
  });
  const volFlowHistSeries = volChart.addHistogramSeries({
    priceScaleId: "right",
    priceFormat: { type: "volume" },
    priceLineVisible: false,
  });
  const volPriceSeries = volChart.addLineSeries({
    priceScaleId: "",
    color: "#e2e8f0",
    lineWidth: 1.7,
    priceLineVisible: false,
    lastValueVisible: false,
  });

  // ------------------------------------------------------------------
  // Subcharts Timeframe Sync + Scroll-Left History + Axis Drag
  // ------------------------------------------------------------------
  let syncingRange = false;
  let suppressRangeSync = false;

  function withRangeSyncPaused(fn) {
    suppressRangeSync = true;
    try {
      fn();
    } finally {
      suppressRangeSync = false;
    }
  }

  function padSeriesToCandles(candles, points) {
    if (!candles || !candles.length) return [];
    const map = new Map();
    for (const pt of points || []) {
      if (pt && pt.time !== undefined) map.set(pt.time, pt);
    }
    return candles.map((c) => {
      const hit = map.get(c.time);
      return hit ? hit : { time: c.time };
    });
  }

  function clearOverlaySeries(forceAll = false) {
    const pairs = ribbonSeriesList.map((rs) => ["ribbon", rs]);
    for (const [key, ser] of pairs) {
      if (forceAll || !activeInds[key]) {
        try { ser.setData([]); } catch (_) {}
      }
    }
  }

  function resetAllPriceScalesAuto() {
    for (const c of [chart, rinsigChart, smartflowChart, adxChart, rsChart, vixChart, volChart]) {
      try { c.priceScale("right").applyOptions({ autoScale: true }); } catch (_) {}
      try { c.priceScale("left").applyOptions({ autoScale: true }); } catch (_) {}
    }
  }

  const ALL_SYNC_CHARTS = [chart, rinsigChart, smartflowChart, adxChart];
  let rsTimesArr = [];
  let vixTimesArr = [];
  let volTimesArr = [];
  let activePanChart = null;
  let activePanTs = 0;

  function registerPanSource(wrapEl, chartObj) {
    if (!wrapEl || !chartObj) return;
    const mark = () => { activePanChart = chartObj; activePanTs = performance.now(); };
    wrapEl.addEventListener("pointerdown", mark, { passive: true, capture: true });
    wrapEl.addEventListener("wheel", mark, { passive: true, capture: true });
    wrapEl.addEventListener("touchstart", mark, { passive: true, capture: true });
  }
  registerPanSource(chartWrap, chart);
  registerPanSource(rinsigWrap, rinsigChart);
  registerPanSource(smartflowWrap, smartflowChart);
  registerPanSource(adxWrap, adxChart);
  registerPanSource(rsWrap, rsChart);
  registerPanSource(vixWrap, vixChart);
  registerPanSource(volWrap, volChart);

  function isUserDrivingChart(chartObj) {
    return activePanChart === chartObj && (performance.now() - activePanTs) <= 1800;
  }

  function estimateAvgStep(timesArr, fallback = 86400) {
    if (!timesArr || timesArr.length < 2) return fallback;
    const n = timesArr.length;
    const span = timesArr[n - 1] - timesArr[0];
    return Math.max(60, span / Math.max(1, n - 1));
  }

  function logicalIdxToTime(timesArr, fallbackStep, idx) {
    const n = timesArr ? timesArr.length : 0;
    if (!n) return null;
    if (idx <= 0) return timesArr[0] + idx * fallbackStep;
    if (idx >= n - 1) return timesArr[n - 1] + (idx - (n - 1)) * fallbackStep;
    const i0 = Math.floor(idx);
    const frac = idx - i0;
    return timesArr[i0] + frac * (timesArr[i0 + 1] - timesArr[i0]);
  }

  function timeToLogicalIdx(timesArr, fallbackStep, t) {
    const n = timesArr ? timesArr.length : 0;
    if (!n) return null;
    if (t <= timesArr[0]) return (t - timesArr[0]) / fallbackStep;
    if (t >= timesArr[n - 1]) return (n - 1) + (t - timesArr[n - 1]) / fallbackStep;
    let lo = 0, hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (timesArr[mid] <= t) lo = mid; else hi = mid;
    }
    const span = timesArr[hi] - timesArr[lo] || fallbackStep;
    return lo + (t - timesArr[lo]) / span;
  }

  function findClosestTime(timesArr, targetT, maxDiffSec = 172800) {
    const n = timesArr ? timesArr.length : 0;
    if (!n || !Number.isFinite(targetT)) return null;
    if (targetT <= timesArr[0]) return (timesArr[0] - targetT) <= maxDiffSec ? timesArr[0] : null;
    if (targetT >= timesArr[n - 1]) return (targetT - timesArr[n - 1]) <= maxDiffSec ? timesArr[n - 1] : null;
    let lo = 0, hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (timesArr[mid] <= targetT) lo = mid; else hi = mid;
    }
    const best = Math.abs(timesArr[lo] - targetT) <= Math.abs(timesArr[hi] - targetT) ? timesArr[lo] : timesArr[hi];
    return Math.abs(best - targetT) <= maxDiffSec ? best : null;
  }

  function getMainTimelineTimes() {
    const out = state.candles.map((c) => c.time);
    if (Array.isArray(state.futureTimes) && state.futureTimes.length) {
      for (const ft of state.futureTimes) out.push(ft);
    }
    return out;
  }

  function syncExtraChartToTimeWindow(extraChart, extraTimes, tFrom, tTo) {
    if (!extraChart || !extraTimes || extraTimes.length < 4) return;
    if (!Number.isFinite(tFrom) || !Number.isFinite(tTo) || tTo <= tFrom) return;
    const step = estimateAvgStep(extraTimes, 86400);
    const firstT = extraTimes[0], lastT = extraTimes[extraTimes.length - 1];
    const overlapFrom = Math.max(firstT, tFrom);
    const overlapTo = Math.min(lastT, tTo);
    if ((overlapTo - overlapFrom) < step * 2.5) return;
    const eFrom = timeToLogicalIdx(extraTimes, step, tFrom);
    const eTo = timeToLogicalIdx(extraTimes, step, tTo);
    if (eFrom !== null && eTo !== null && Number.isFinite(eFrom) && Number.isFinite(eTo) && (eTo - eFrom) >= 3) {
      try { extraChart.timeScale().setVisibleLogicalRange({ from: eFrom, to: eTo }); } catch (_) {}
    }
  }

  function syncAllExtraChartsFromMain(mainRange, exceptChart = null) {
    const mainTimes = getMainTimelineTimes();
    if (!mainRange || mainTimes.length < 4) return;
    const mainStep = TF_SEC_MAP[state.loadedTf || state.tf] || estimateAvgStep(mainTimes, 86400);
    const tFrom = logicalIdxToTime(mainTimes, mainStep, mainRange.from);
    const tTo = logicalIdxToTime(mainTimes, mainStep, mainRange.to);
    if (tFrom === null || tTo === null || tTo <= tFrom) return;
    if (exceptChart !== rsChart) syncExtraChartToTimeWindow(rsChart, rsTimesArr, tFrom, tTo);
    if (exceptChart !== vixChart) syncExtraChartToTimeWindow(vixChart, vixTimesArr, tFrom, tTo);
    if (exceptChart !== volChart) syncExtraChartToTimeWindow(volChart, volTimesArr, tFrom, tTo);
  }

  function syncAllSubRanges(range, exceptChart = null) {
    if (!range) return;
    syncingRange = true;
    try {
      for (const c of ALL_SYNC_CHARTS) {
        if (c !== exceptChart) {
          try { c.timeScale().setVisibleLogicalRange(range); } catch (_) {}
        }
      }
      syncAllExtraChartsFromMain(range, exceptChart);
    } finally {
      syncingRange = false;
    }
  }

  ALL_SYNC_CHARTS.forEach((src) => {
    src.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || suppressRangeSync || !range) return;
      syncAllSubRanges(range, src);
      scheduleOverlayDraw();
    });
  });

  // Reverse Time-Range Sync: scrolling/zooming RS, VIX, or Vol syncs Main Chart & ALL indicators back!
  [
    { chart: rsChart, getTimes: () => rsTimesArr },
    { chart: vixChart, getTimes: () => vixTimesArr },
    { chart: volChart, getTimes: () => volTimesArr },
  ].forEach(({ chart: exChart, getTimes }) => {
    exChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || suppressRangeSync || !range) return;
      if (!isUserDrivingChart(exChart)) return;
      const exTimes = getTimes();
      const mainTimes = getMainTimelineTimes();
      if (exTimes.length < 4 || mainTimes.length < 4) return;
      const exStep = estimateAvgStep(exTimes, 86400);
      const tFrom = logicalIdxToTime(exTimes, exStep, range.from);
      const tTo = logicalIdxToTime(exTimes, exStep, range.to);
      if (tFrom === null || tTo === null || tTo <= tFrom) return;
      const mainStep = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;
      const mFrom = timeToLogicalIdx(mainTimes, mainStep, tFrom);
      const mTo = timeToLogicalIdx(mainTimes, mainStep, tTo);
      if (mFrom !== null && mTo !== null && (mTo - mFrom) >= 4) {
        syncAllSubRanges({ from: mFrom, to: mTo }, exChart);
        scheduleOverlayDraw();
      }
    });
  });

  // ------------------------------------------------------------------
  // Bidirectional Synced Crosshair Dashed Line Across Main Chart & ALL 6 Subcharts
  // ------------------------------------------------------------------
  const ALL_CROSSHAIR_CHARTS = [
    { id: "btc", chart, wrap: chartWrap, cardId: null, getSeries: () => candleSeries, getTimes: getMainTimelineTimes, sameRange: true },
    { id: "rinsignal", chart: rinsigChart, wrap: rinsigWrap, cardId: "rinsig-card", getSeries: () => rinsigSeries, getTimes: getMainTimelineTimes, sameRange: true },
    { id: "smartflow", chart: smartflowChart, wrap: smartflowWrap, cardId: "smartflow-card", getSeries: () => smartflowSeries, getTimes: getMainTimelineTimes, sameRange: true },
    { id: "adx", chart: adxChart, wrap: adxWrap, cardId: "adx-card", getSeries: () => adxSeries, getTimes: getMainTimelineTimes, sameRange: true },
    { id: "rs", chart: rsChart, wrap: rsWrap, cardId: null, getSeries: () => rsStockSeries, getTimes: () => rsTimesArr, sameRange: false },
    { id: "vix", chart: vixChart, wrap: vixWrap, cardId: "vix-card", getSeries: () => (state.vixMode === "fg" ? fgSeries : vixAreaSeries), getTimes: () => vixTimesArr, sameRange: false },
    { id: "vol", chart: volChart, wrap: volWrap, cardId: "inst-card", getSeries: () => volFlowHistSeries, getTimes: () => volTimesArr, sameRange: false },
  ];

  for (const entry of ALL_CROSSHAIR_CHARTS) {
    if (entry.wrap) {
      const vl = document.createElement("div");
      vl.className = "sync-vline";
      entry.wrap.appendChild(vl);
      entry.vline = vl;
    }
  }

  let syncingCrosshair = false;

  function clearAllSyncedCrosshairs(exceptChart = null) {
    if (syncingCrosshair) return;
    syncingCrosshair = true;
    try {
      for (const entry of ALL_CROSSHAIR_CHARTS) {
        if (entry.chart !== exceptChart) {
          try { entry.chart.clearCrosshairPosition(); } catch (_) {}
        }
        if (entry.vline) entry.vline.style.display = "none";
      }
    } finally {
      syncingCrosshair = false;
    }
  }

  function syncCrosshairFromSource(sourceEntry, timeSec, logicalIdx, fallbackX) {
    if (syncingCrosshair) return;
    syncingCrosshair = true;
    try {
      let resolvedT = timeSec;
      if (resolvedT === null && logicalIdx !== null && Number.isFinite(logicalIdx)) {
        const srcTimes = sourceEntry.getTimes();
        const srcStep = sourceEntry.sameRange ? (TF_SEC_MAP[state.loadedTf || state.tf] || 86400) : estimateAvgStep(srcTimes, 86400);
        resolvedT = logicalIdxToTime(srcTimes, srcStep, logicalIdx);
      }

      for (const entry of ALL_CROSSHAIR_CHARTS) {
        if (entry.chart === sourceEntry.chart) {
          if (entry.vline) entry.vline.style.display = "none";
          continue;
        }
        if (entry.cardId) {
          const card = $(entry.cardId);
          if (card && card.classList.contains("ind-pane-hidden")) {
            if (entry.vline) entry.vline.style.display = "none";
            continue;
          }
        }
        const leftW = (() => {
          try { return entry.chart.priceScale("left")?.width?.() || 0; } catch (_) { return 0; }
        })();
        const rightW = (() => {
          try { return entry.chart.priceScale("right")?.width?.() || 72; } catch (_) { return 72; }
        })();
        const plotW = Math.max(20, (entry.wrap?.clientWidth || 0) - leftW - rightW);
        const series = entry.getSeries();
        let xCoord = null;
        let placedNative = false;

        if (resolvedT !== null && Number.isFinite(resolvedT)) {
          try {
            let tx = entry.chart.timeScale().timeToCoordinate(resolvedT);
            let useT = resolvedT;
            if (tx === null || !Number.isFinite(tx)) {
              const tArr = entry.getTimes();
              const maxSnap = entry.sameRange ? Math.max(86400, (TF_SEC_MAP[state.loadedTf || state.tf] || 86400) * 2) : 259200;
              const snapped = findClosestTime(tArr, resolvedT, maxSnap);
              if (snapped !== null) {
                tx = entry.chart.timeScale().timeToCoordinate(snapped);
                useT = snapped;
              }
            }
            if (tx !== null && Number.isFinite(tx)) {
              xCoord = tx;
              entry.chart.setCrosshairPosition(NaN, useT, series);
              placedNative = true;
            }
          } catch (_) {}
        }
        if (xCoord === null && sourceEntry.sameRange && entry.sameRange) {
          if (logicalIdx !== null && Number.isFinite(logicalIdx)) {
            try {
              const lx = entry.chart.timeScale().logicalToCoordinate(logicalIdx);
              if (lx !== null && Number.isFinite(lx)) xCoord = lx;
            } catch (_) {}
          }
          if (xCoord === null && fallbackX !== null && Number.isFinite(fallbackX)) {
            xCoord = fallbackX;
          }
        }
        if (!placedNative) {
          try { entry.chart.clearCrosshairPosition(); } catch (_) {}
        }
        if (entry.vline) {
          if (xCoord !== null && Number.isFinite(xCoord) && xCoord >= 0 && xCoord <= plotW) {
            entry.vline.style.transform = `translateX(${Math.round(leftW + xCoord)}px)`;
            entry.vline.style.display = "block";
          } else {
            entry.vline.style.display = "none";
          }
        }
      }
    } finally {
      syncingCrosshair = false;
    }
  }

  for (const entry of ALL_CROSSHAIR_CHARTS) {
    entry.chart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      if (!param || !param.point || param.point.x < 0 || param.point.y < 0) {
        clearAllSyncedCrosshairs(entry.chart);
        return;
      }
      const t = param.time !== undefined && param.time !== null ? Number(param.time) : null;
      const logicalIdx = param.logical !== undefined && param.logical !== null ? Number(param.logical) : null;
      syncCrosshairFromSource(entry, Number.isFinite(t) ? t : null, Number.isFinite(logicalIdx) ? logicalIdx : null, param.point.x);
    });
    if (entry.wrap) {
      entry.wrap.addEventListener("mouseleave", () => clearAllSyncedCrosshairs(null));
    }
  }

  function computeOscillatorsClient(candles) {
    const n = candles.length;
    if (n < 22) return { rsi: [], cci: [] };
    const rsiP = 14, cciP = 20;
    const rsi = [], cci = [];
    let ag = 0, al = 0;
    for (let i = 1; i <= rsiP; i++) {
      const d = candles[i].close - candles[i - 1].close;
      if (d > 0) ag += d; else al -= d;
    }
    ag /= rsiP; al /= rsiP;
    for (let i = rsiP; i < n; i++) {
      if (i > rsiP) {
        const d = candles[i].close - candles[i - 1].close;
        ag = (ag * (rsiP - 1) + (d > 0 ? d : 0)) / rsiP;
        al = (al * (rsiP - 1) + (d < 0 ? -d : 0)) / rsiP;
      }
      const v = al <= 1e-12 ? (ag > 0 ? 100 : 50) : 100 - 100 / (1 + ag / al);
      rsi.push({ time: candles[i].time, value: Number(v.toFixed(2)) });
    }
    const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
    for (let i = cciP - 1; i < n; i++) {
      let sum = 0;
      for (let j = i - cciP + 1; j <= i; j++) sum += tp[j];
      const sma = sum / cciP;
      let mad = 0;
      for (let j = i - cciP + 1; j <= i; j++) mad += Math.abs(tp[j] - sma);
      mad /= cciP;
      const cv = mad <= 1e-12 ? 0 : (tp[i] - sma) / (0.015 * mad);
      cci.push({ time: candles[i].time, value: Number(Math.max(-400, Math.min(400, cv)).toFixed(1)) });
    }
    return { rsi, cci };
  }

  async function loadOlderHistory() {
    if (state.loadingHistory || !state.hasMoreHistory || !state.candles.length) return;
    state.loadingHistory = true;
    const reqMkt = state.market;
    const reqSym = state.symbol;
    const reqTf = state.tf;
    const badge = $("hist-loading-badge");
    if (badge) {
      badge.textContent = "⏳ Загрузка истории...";
      badge.classList.remove("hidden");
    }

    try {
      const oldestTs = state.candles[0].time;
      const resp = await fetch(
        `/api/history?market=${encodeURIComponent(reqMkt)}&symbol=${encodeURIComponent(reqSym)}&tf=${reqTf}&before=${oldestTs}`
      );
      if (!resp.ok) return;
      const data = await resp.json();
      if (state.market !== reqMkt || state.symbol !== reqSym || state.tf !== reqTf) return;

      const older = data.candles || [];
      if (!older.length) {
        state.hasMoreHistory = false;
        return;
      }
      const existingTimes = new Set(state.candles.map((c) => c.time));
      const fresh = older.filter((c) => !existingTimes.has(c.time) && c.time < oldestTs);
      if (!fresh.length) {
        state.hasMoreHistory = false;
        return;
      }

      const prevRange = chart.timeScale().getVisibleLogicalRange();
      const addedCount = fresh.length;
      state.candles = [...fresh, ...state.candles];
      if (state.candles.length > 5000) state.candles = state.candles.slice(-5000);

      withRangeSyncPaused(() => {
        candleSeries.setData(state.candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
        volumeSeries.setData(state.candles.map((c) => ({
          time: c.time,
          value: c.volume,
          color: c.close >= c.open ? hexToRgba(theme.candleUp, 0.35) : hexToRgba(theme.candleDown, 0.35),
        })));
        state.oscTimes = state.candles.map((c) => c.time);
        recomputeAllIndicators(true);
      });

      if (prevRange) {
        syncAllSubRanges({ from: prevRange.from + addedCount, to: prevRange.to + addedCount }, null);
      }
      state.hasMoreHistory = Boolean(data.has_more);
      scheduleOverlayDraw();
    } catch (_) {
    } finally {
      state.loadingHistory = false;
      if (badge) badge.classList.add("hidden");
    }
  }

  let histScrollDebounce = null;
  chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    if (!range || !state.chartInitialized || state.loadingHistory || !state.hasMoreHistory) return;
    if (range.from < 20) {
      clearTimeout(histScrollDebounce);
      histScrollDebounce = setTimeout(loadOlderHistory, 180);
    }
  });

  function getUnlockedChartOpts(allowVertDrag = false) {
    const isMob = window.innerWidth <= 768;
    return {
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: allowVertDrag || !isMob },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    };
  }

  function attachSmartMobileAxisTouch(wrapEl, chartObj, canLockForDraw = false) {
    if (!wrapEl || !chartObj) return;
    let touchingAxis = false;
    wrapEl.addEventListener("touchstart", (e) => {
      if (window.innerWidth > 768) return;
      if (canLockForDraw && state.drawTool !== "cursor") return;
      const r = wrapEl.getBoundingClientRect();
      const t = e.touches[0];
      if (!t) return;
      const x = t.clientX - r.left;
      const lw = chartObj.priceScale("left").width() || 0;
      const rw = chartObj.priceScale("right").width() || 54;
      touchingAxis = x >= r.width - rw - 6 || (lw > 0 && x <= lw + 6);
      if (touchingAxis) {
        chartObj.applyOptions({
          handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: false, vertTouchDrag: true },
          handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
        });
      }
    }, { passive: true, capture: true });

    const restoreTouch = () => {
      if (!touchingAxis) return;
      touchingAxis = false;
      if (canLockForDraw && state.drawTool !== "cursor") return;
      chartObj.applyOptions(getUnlockedChartOpts(false));
    };
    wrapEl.addEventListener("touchend", restoreTouch, { passive: true });
    wrapEl.addEventListener("touchcancel", restoreTouch, { passive: true });
  }

  attachSmartMobileAxisTouch(chartWrap, chart, true);
  attachSmartMobileAxisTouch(rinsigWrap, rinsigChart, false);
  attachSmartMobileAxisTouch(smartflowWrap, smartflowChart, false);
  attachSmartMobileAxisTouch(adxWrap, adxChart, false);
  attachSmartMobileAxisTouch(rsWrap, rsChart, false);
  attachSmartMobileAxisTouch(vixWrap, vixChart, false);
  attachSmartMobileAxisTouch(volWrap, volChart, false);

  function applyResponsiveChartScales(force = false) {
    const isMob = window.innerWidth <= 768;
    chart.applyOptions({
      layout: { fontSize: isMob ? 9.5 : 11 },
      rightPriceScale: { borderColor: theme.border, minimumWidth: isMob ? 52 : 72, entireTextOnly: true, scaleMargins: { top: 0.08, bottom: 0.22 } },
      timeScale: { borderColor: theme.border, rightOffset: isMob ? 10 : 16 },
      ...(state.drawTool === "cursor" ? getUnlockedChartOpts(false) : {}),
    });
    for (const c of [rinsigChart, smartflowChart, adxChart, rsChart, vixChart, volChart]) {
      c.applyOptions({
        layout: { fontSize: isMob ? 9 : 10.5 },
        ...(force || isMob ? getUnlockedChartOpts(false) : {}),
      });
    }
  }

  let overlayRaf = null;
  function scheduleOverlayDraw() {
    if (overlayRaf) return;
    overlayRaf = requestAnimationFrame(() => {
      overlayRaf = null;
      drawOverlay();
      drawOscOverlay();
      drawRinSigOverlay();
    });
  }

  function getMobileAxisTrim() {
    return window.innerWidth <= 768 ? 6 : 0;
  }

  function resizeChart() {
    applyResponsiveChartScales();
    const axisTrim = getMobileAxisTrim();
    const vpMaxW = Math.max(240, document.documentElement.clientWidth - 10);
    const rect = chartWrap.getBoundingClientRect();
    const w = Math.max(200, Math.min(Math.floor(rect.width), vpMaxW));
    const h = Math.max(130, Math.floor(rect.height));
    if (rect.width > 50) {
      chart.applyOptions({ width: w + axisTrim, height: h });
      const dpr = window.devicePixelRatio || 1;
      overlayCanvas.width = Math.floor(w * dpr);
      overlayCanvas.height = Math.floor(h * dpr);
      overlayCanvas.style.width = w + "px";
      overlayCanvas.style.height = h + "px";
      overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (rinsigWrap) {
      const rr = rinsigWrap.getBoundingClientRect();
      if (rr.width > 50 && rr.height > 30) {
        const rw = Math.max(200, Math.min(Math.floor(rr.width), vpMaxW));
        const rh = Math.max(60, Math.floor(rr.height));
        rinsigChart.applyOptions({ width: rw, height: rh });
        if (rinsigOverlayCanvas && rinsigOverlayCtx) {
          const dpr = window.devicePixelRatio || 1;
          rinsigOverlayCanvas.width = Math.floor(rw * dpr);
          rinsigOverlayCanvas.height = Math.floor(rh * dpr);
          rinsigOverlayCanvas.style.width = rw + "px";
          rinsigOverlayCanvas.style.height = rh + "px";
          rinsigOverlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      }
    }

    for (const [subW, subC] of [
      [smartflowWrap, smartflowChart], [adxWrap, adxChart],
      [rsWrap, rsChart], [vixWrap, vixChart], [volWrap, volChart],
    ]) {
      if (!subW) continue;
      const sr = subW.getBoundingClientRect();
      if (sr.width > 50 && sr.height > 30) {
        subC.applyOptions({ width: Math.max(200, Math.min(Math.floor(sr.width), vpMaxW)), height: Math.max(60, Math.floor(sr.height)) });
      }
    }

    scheduleOverlayDraw();
  }

  window.addEventListener("resize", () => requestAnimationFrame(resizeChart));
  const ro = new ResizeObserver(resizeChart);
  [chartWrap, rinsigWrap, smartflowWrap, adxWrap, rsWrap, vixWrap, volWrap].forEach((el) => {
    if (el) ro.observe(el);
  });
  chart.timeScale().subscribeVisibleTimeRangeChange(scheduleOverlayDraw);
  chart.subscribeCrosshairMove(scheduleOverlayDraw);

  // Drag-to-Resize Chart Heights
  const HEIGHTS_STORAGE_KEY = "proinvest_chart_heights_v1";
  function loadSavedHeights() {
    try { return JSON.parse(localStorage.getItem(HEIGHTS_STORAGE_KEY) || "{}") || {}; } catch (_) { return {}; }
  }
  function saveChartHeight(key, px) {
    try {
      const cur = loadSavedHeights();
      cur[key] = Math.round(px);
      localStorage.setItem(HEIGHTS_STORAGE_KEY, JSON.stringify(cur));
    } catch (_) {}
  }

  const savedHeights = loadSavedHeights();
  document.querySelectorAll(".resize-handle").forEach((handle) => {
    const targetEl = $(handle.dataset.target);
    if (!targetEl) return;
    const key = handle.dataset.key;
    const defH = Number(handle.dataset.default) || 200;
    const minH = Number(handle.dataset.min) || 100;
    const maxH = Number(handle.dataset.max) || 900;
    if (savedHeights[key]) {
      targetEl.style.height = `${Math.max(minH, Math.min(maxH, Number(savedHeights[key])))}px`;
    }

    let startY = 0, startH = 0, activePointerId = null;
    const onMove = (e) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      e.preventDefault();
      const nextH = Math.max(minH, Math.min(maxH, Math.round(startH + (e.clientY - startY))));
      targetEl.style.height = `${nextH}px`;
      resizeChart();
    };
    const onUp = (e) => {
      if (activePointerId === null || (e && e.pointerId !== activePointerId)) return;
      activePointerId = null;
      handle.classList.remove("dragging");
      document.body.classList.remove("resizing-chart");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      saveChartHeight(key, targetEl.getBoundingClientRect().height);
      resizeChart();
    };
    handle.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" && !e.target.closest(".resize-handle > span")) return;
      e.preventDefault();
      activePointerId = e.pointerId;
      startY = e.clientY;
      startH = targetEl.getBoundingClientRect().height;
      handle.classList.add("dragging");
      document.body.classList.add("resizing-chart");
      try { e.target.setPointerCapture(e.pointerId); } catch (_) {}
      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
    handle.addEventListener("dblclick", () => {
      targetEl.style.height = `${defH}px`;
      saveChartHeight(key, defH);
      resizeChart();
    });
  });

  // ------------------------------------------------------------------
  // Future Timeline Generator (Projects future dates RIGHT of current price)
  // ------------------------------------------------------------------
  const TF_SEC_MAP = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400, "1w": 604800 };

  function buildFutureTimeline(candles, tf) {
    if (!candles || !candles.length) return [];
    const lastTs = candles[candles.length - 1].time;
    const out = [];
    if (tf === "1d") {
      let cur = new Date(lastTs * 1000);
      while (out.length < 70) {
        cur = new Date(cur.getTime() + 86400000);
        const day = cur.getUTCDay();
        if (day === 0 || day === 6) continue;
        out.push(Math.floor(cur.getTime() / 1000));
      }
    } else if (tf === "1w") {
      for (let i = 1; i <= 20; i++) out.push(lastTs + i * 604800);
    } else {
      const step = TF_SEC_MAP[tf] || 3600;
      for (let i = 1; i <= 40; i++) out.push(lastTs + i * step);
    }
    return out;
  }

  function getCombinedTimes() {
    const cTimes = state.candles.map((c) => c.time);
    return state.futureTimes && state.futureTimes.length ? cTimes.concat(state.futureTimes) : cTimes;
  }

  // ------------------------------------------------------------------
  // Interactive News & Event Pins on Chart + Hover Tooltip + Click Sync
  // ------------------------------------------------------------------
  let renderedEventPins = []; // { x, y, r, box:{x,y,w,h}, event, cluster }
  let hoveredEventId = null;

  function eventColor(ev) {
    if (!ev) return "#94a3b8";
    if (ev.is_future) {
      if (ev.category === "earnings") return theme.evFutureColor || "#38bdf8";
      if (ev.category === "dividend") return theme.evPosColor || "#10b981";
      return theme.evMacroColor || "#f59e0b";
    }
    if (ev.category === "geopolitics") return theme.evGeoColor || "#a855f7";
    if (ev.category === "macro") return theme.evMacroColor || "#f59e0b";
    if (ev.impact === "positive") return theme.evPosColor || "#10b981";
    if (ev.impact === "negative") return theme.evNegColor || "#ef4444";
    if (ev.category === "earnings" || ev.category === "rating") return "#38bdf8";
    return "#94a3b8";
  }

  function eventBadgeClass(ev) {
    if (ev.category === "geopolitics") return "geo";
    if (ev.category === "macro") return "macro";
    if (ev.category === "earnings" || ev.category === "rating") return "earn";
    if (ev.impact === "positive") return "pos";
    if (ev.impact === "negative") return "neg";
    return "macro";
  }

  function showEventTooltip(pin, pxX, pxY, plotW, plotH) {
    const tip = $("event-tooltip");
    if (!tip || !pin) return;
    const ev = pin.event;
    const extraCnt = (pin.cluster?.length || 1) - 1;
    const cls = eventBadgeClass(ev);
    const extraHtml = extraCnt > 0 ? `<div class="et-src">+ ещё ${extraCnt} событий(я) на эту дату • клик для просмотра в ленте</div>` : `<div class="et-src">${escapeHtml(ev.source)} • клик — показать в ленте</div>`;
    tip.innerHTML = `
      <div class="et-top">
        <span class="et-badge ${cls}">${escapeHtml(ev.impact_ru || "Событие")}${ev.is_future ? " • Впереди" : ""}</span>
        <span class="et-date mono">${escapeHtml(ev.date_str || fmtDateFull(ev.time))}</span>
      </div>
      <div class="et-title">${escapeHtml(ev.title)}</div>
      ${ev.summary ? `<div class="et-summary">${escapeHtml(ev.summary)}</div>` : ""}
      ${extraHtml}
    `;
    tip.classList.remove("hidden");
    const tw = tip.offsetWidth || 260;
    const th = tip.offsetHeight || 110;
    const left = pxX + 14 + tw > plotW ? Math.max(8, pxX - tw - 12) : pxX + 14;
    const top = pxY - th - 10 < 8 ? Math.min(plotH - th - 6, pxY + 14) : pxY - th - 10;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function hideEventTooltip() {
    const tip = $("event-tooltip");
    if (tip) tip.classList.add("hidden");
  }

  function hitTestEventPin(mx, my) {
    for (let i = renderedEventPins.length - 1; i >= 0; i--) {
      const p = renderedEventPins[i];
      if (p.box) {
        if (mx >= p.box.x - 4 && mx <= p.box.x + p.box.w + 4 && my >= p.box.y - 4 && my <= p.box.y + p.box.h + 4) {
          return p;
        }
      }
      if (Math.hypot(mx - p.x, my - p.y) <= (p.r || 11) + 4) {
        return p;
      }
    }
    return null;
  }

  function findCandleIndexForTime(tsSec) {
    const c = state.candles;
    if (!c.length) return -1;
    if (tsSec <= c[0].time) return 0;
    if (tsSec >= c[c.length - 1].time) return c.length - 1;
    let lo = 0, hi = c.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (c[mid].time <= tsSec) lo = mid;
      else hi = mid;
    }
    return Math.abs(c[hi].time - tsSec) < Math.abs(tsSec - c[lo].time) ? hi : lo;
  }

  function drawNewsAndEventsOverlay(ctx, plotW, plotH) {
    renderedEventPins = [];
    const tl = state.snapshot?.timeline;
    if (!tl || !state.candles.length) return;

    const btcMeta = getTargetMeta("btc");
    const lastCandleTs = state.candles[state.candles.length - 1].time;
    const firstCandleTs = state.candles[0].time;
    const isMob = plotW < 520;
    const allItems = Array.isArray(tl.items) ? tl.items : [];

    // 1. Past News & Corporate/Macro Events inside chart history
    const pastItems = allItems.filter((it) => {
      if (it.is_future || it.time > lastCandleTs + 43200) return false;
      if (it.time < firstCandleTs - 86400) return false;
      const isCorp = it.category === "earnings" || it.category === "dividend" || it.category === "rating";
      if (isCorp) return Boolean(state.layers.corpEvents);
      if (!state.layers.newsMarkers) return false;
      if (state.newsFilter === "stock") return it.scope === "stock";
      if (state.newsFilter === "macro") return it.scope === "macro" || it.category === "macro" || it.category === "geopolitics";
      return true;
    });

    // Group past items by horizontal proximity (>= 24px spacing) so pins stay crisp & readable
    const priorityScore = (it) => (it.id === state.focusedEventId ? 100 : it.category === "earnings" ? 50 : it.category === "dividend" ? 40 : it.category === "rating" ? 30 : it.scope === "stock" ? 20 : 10);
    const pastByX = [];
    for (const ev of pastItems) {
      const idx = findCandleIndexForTime(ev.time);
      if (idx < 0) continue;
      const cBar = state.candles[idx];
      const x = dataTimeToX(btcMeta, cBar.time);
      if (x === null || x < 10 || x > plotW - 10) continue;

      let bucket = pastByX.find((b) => Math.abs(b.x - x) < 23);
      if (!bucket) {
        bucket = { x, bar: cBar, items: [] };
        pastByX.push(bucket);
      }
      bucket.items.push(ev);
    }

    const railY = plotH - (isMob ? 15 : 17);
    ctx.save();
    for (const b of pastByX) {
      b.items.sort((a, c) => priorityScore(c) - priorityScore(a));
      const topEv = b.items[0];
      const col = eventColor(topEv);
      const isFocused = b.items.some((it) => it.id === state.focusedEventId) || topEv.id === hoveredEventId;
      const r = isFocused ? 10.5 : (isMob ? 8 : 9);

      // Subtle guide tick from candle low down to event badge
      const yLow = candleSeries.priceToCoordinate(b.bar.low);
      if (yLow !== null && yLow < railY - r - 4) {
        ctx.strokeStyle = hexToRgba(col, isFocused ? 0.72 : 0.24);
        ctx.lineWidth = isFocused ? 1.5 : 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(b.x, Math.max(8, yLow + 3));
        ctx.lineTo(b.x, railY - r - 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (isFocused) {
        ctx.beginPath();
        ctx.arc(b.x, railY, r + 4, 0, Math.PI * 2);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(b.x, railY, r, 0, Math.PI * 2);
      ctx.fillStyle = isLightHex(theme.btcBg) ? "#ffffff" : "#0b111e";
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = col;
      ctx.stroke();

      const lbl = b.items.length > 1 && !isFocused ? String(b.items.length) : (topEv.badge_short || "N");
      ctx.fillStyle = col;
      ctx.font = `800 ${isMob ? 8.5 : 9.5}px ui-monospace, Consolas, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(lbl, b.x, railY + 0.5);

      renderedEventPins.push({ x: b.x, y: railY, r, event: topEv, cluster: b.items });
    }
    ctx.restore();

    // 2. Future Events Timeline (RIGHT of current candle!)
    if (!state.layers.futureEvents) return;
    const futureList = (tl.upcoming || []).filter((it) => it.time > lastCandleTs);
    const xLastCandle = dataTimeToX(btcMeta, lastCandleTs);
    const minFutureX = xLastCandle !== null ? xLastCandle + 8 : 0;

    // Subtle divider shading right of current price when future area is visible
    if (xLastCandle !== null && xLastCandle < plotW - 14) {
      ctx.save();
      ctx.fillStyle = isLightHex(theme.btcBg) ? "rgba(37, 99, 235, 0.03)" : "rgba(56, 189, 248, 0.035)";
      ctx.fillRect(xLastCandle, 0, plotW - xLastCandle, plotH);
      ctx.restore();
    }

    const rowOccupiedEndX = [0, 0, 0, 0];
    ctx.save();
    ctx.font = `700 ${isMob ? 9 : 10}px -apple-system, Segoe UI, sans-serif`;
    for (const ev of futureList) {
      const fx = dataTimeToX(btcMeta, ev.time);
      if (fx === null || fx < minFutureX || fx > plotW - 8) continue;

      const col = eventColor(ev);
      const isFocused = ev.id === state.focusedEventId || ev.id === hoveredEventId;
      const d = new Date(ev.time * 1000);
      const dShort = `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      let shortName = "Событие";
      if (ev.category === "earnings") shortName = `Отчёт ${state.symbol}`;
      else if (ev.category === "dividend") shortName = "Див.";
      else if (/FOMC|ФРС/i.test(ev.title)) shortName = "ФРС";
      else if (/CPI/i.test(ev.title)) shortName = "CPI";
      else if (/NFP/i.test(ev.title)) shortName = "NFP";
      else if (/PPI/i.test(ev.title)) shortName = "PPI";
      else if (/Retail/i.test(ev.title)) shortName = "Retail";
      else shortName = ev.title.split(" ")[0].slice(0, 10);

      const pillTxt = `${shortName} ${dShort}`;
      const tw = ctx.measureText(pillTxt).width;
      const bw = tw + 12;
      const bh = isMob ? 16 : 18;

      // Pick lowest non-overlapping vertical row inside upper-middle / lower-middle future zone
      let rowIdx = 0;
      const bx = Math.min(plotW - bw - 4, Math.max(minFutureX + 2, fx - bw / 2));
      for (let r = 0; r < rowOccupiedEndX.length; r++) {
        if (bx >= rowOccupiedEndX[r] + 4) {
          rowIdx = r;
          break;
        }
        rowIdx = (r + 1) % rowOccupiedEndX.length;
      }
      rowOccupiedEndX[rowIdx] = bx + bw;
      const by = 14 + rowIdx * (bh + 6);

      // Vertical future event dashed guide line
      ctx.strokeStyle = hexToRgba(col, isFocused ? 0.9 : 0.45);
      ctx.lineWidth = isFocused ? 1.8 : 1.1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(fx, by + bh);
      ctx.lineTo(fx, plotH - 4);
      ctx.stroke();
      ctx.setLineDash([]);

      // Pill badge
      ctx.fillStyle = isFocused ? col : (isLightHex(theme.btcBg) ? "rgba(255,255,255,0.95)" : "rgba(15, 23, 42, 0.92)");
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 5);
      else ctx.rect(bx, by, bw, bh);
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = isFocused ? 2 : 1.2;
      ctx.stroke();

      ctx.fillStyle = isFocused ? "#0b0f17" : col;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(pillTxt, bx + bw / 2, by + bh / 2 + 0.5);

      renderedEventPins.push({
        x: fx,
        y: by + bh / 2,
        r: 12,
        box: { x: bx, y: by, w: bw, h: bh },
        event: ev,
        cluster: [ev],
      });
    }
    ctx.restore();
  }

  // ------------------------------------------------------------------
  // Custom Overlay Renderer (Trend Ribbon + POC + S/R Zones + MSB + News/Events + Drawings + Alerts)
  // ------------------------------------------------------------------
  function drawOverlay() {
    const rect = chartWrap.getBoundingClientRect();
    const fullW = rect.width;
    const fullH = rect.height;
    overlayCtx.clearRect(0, 0, fullW, fullH);

    const snap = state.snapshot;
    if (!snap || !snap.candles || !snap.candles.length) return;

    const axisTrim = getMobileAxisTrim();
    const priceScaleW = chart.priceScale("right").width() || (window.innerWidth <= 768 ? 50 : 62);
    const timeScaleH = chart.timeScale().height() || 28;
    const plotW = Math.max(50, fullW + axisTrim - priceScaleW);
    const plotH = Math.max(50, fullH - timeScaleH);

    overlayCtx.save();
    overlayCtx.beginPath();
    overlayCtx.rect(0, 0, plotW, plotH);
    overlayCtx.clip();

    const ts = chart.timeScale();
    const struct = snap.structure || {};

    const zoneMidYs = [];
    if (state.layers.zones && Array.isArray(struct.zones)) {
      for (const z of struct.zones) {
        const yT = candleSeries.priceToCoordinate(z.high);
        const yB = candleSeries.priceToCoordinate(z.low);
        if (yT !== null && yB !== null) zoneMidYs.push((yT + yB) / 2);
      }
    }

    // 0. Trend Ribbon Pro Cloud (6-factor multi-dependency dynamic color & alpha)
    if (activeInds.ribbon && state.ribbonData && state.ribbonData.length > 1) {
      const btcMeta0 = getTargetMeta("btc");
      const rb = state.ribbonData;
      const baseAlpha = Math.max(0, Math.min(0.65, Number(theme.ribbonAlpha ?? 26) / 100));
      for (let i = 1; i < rb.length; i++) {
        const a = rb[i - 1], b = rb[i];
        const x1 = dataTimeToX(btcMeta0, a.time);
        const x2 = dataTimeToX(btcMeta0, b.time);
        if (x1 === null || x2 === null || x2 < -20 || x1 > plotW + 20) continue;
        const y1F = candleSeries.priceToCoordinate(a.fast);
        const y1S = candleSeries.priceToCoordinate(a.slow);
        const y2F = candleSeries.priceToCoordinate(b.fast);
        const y2S = candleSeries.priceToCoordinate(b.slow);
        if (y1F === null || y1S === null || y2F === null || y2S === null) continue;
        overlayCtx.beginPath();
        overlayCtx.moveTo(x1, y1F);
        overlayCtx.lineTo(x2, y2F);
        overlayCtx.lineTo(x2, y2S);
        overlayCtx.lineTo(x1, y1S);
        overlayCtx.closePath();
        // Flat zones become subtler; strong confirmed trends become richer
        const strengthBoost = Math.abs(b.score || 0) < 22 ? 0.35 : (Math.abs(b.score || 0) >= 62 ? 1.25 : 0.85);
        overlayCtx.fillStyle = hexToRgba(b.color || "#64748b", Math.min(0.75, baseAlpha * strengthBoost));
        overlayCtx.fill();
      }
    }

    // 1. POC dashed line
    let pocLineY = null;
    if (state.layers.poc && struct.poc) {
      const yPoc = candleSeries.priceToCoordinate(struct.poc);
      if (yPoc !== null && yPoc >= 8 && yPoc <= plotH - 8) {
        pocLineY = yPoc;
        overlayCtx.save();
        overlayCtx.strokeStyle = hexToRgba(theme.pocColor || "#f59e0b", 0.82);
        overlayCtx.lineWidth = Number(theme.pocW || 1.5);
        overlayCtx.setLineDash(canvasDash(theme.pocStyle ?? 2));
        overlayCtx.beginPath();
        overlayCtx.moveTo(0, yPoc);
        overlayCtx.lineTo(plotW, yPoc);
        overlayCtx.stroke();
        overlayCtx.restore();
      }
    }

    // 2. Support & Resistance Zones
    const isCompactZones = plotW < 520 || Boolean(state.layers.compactZones);
    if (state.layers.zones && Array.isArray(struct.zones)) {
      const btcMeta = getTargetMeta("btc");
      const curPx = state.lastPrice || state.candles[state.candles.length - 1]?.close || 0;
      let zonesToDraw = struct.zones;
      if (isCompactZones && zonesToDraw.length > 4) {
        const sups = zonesToDraw.filter((z) => z.type === "support").sort((a, b) => Math.abs((a.mid || a.low) - curPx) - Math.abs((b.mid || b.low) - curPx)).slice(0, 2);
        const ress = zonesToDraw.filter((z) => z.type !== "support").sort((a, b) => Math.abs((a.mid || a.high) - curPx) - Math.abs((b.mid || b.high) - curPx)).slice(0, 2);
        zonesToDraw = [...ress, ...sups];
      }

      const xLastCandle = dataTimeToX(btcMeta, state.candles[state.candles.length - 1].time);
      const zoneRightBound = xLastCandle !== null ? Math.min(plotW - 4, Math.max(80, xLastCandle + 12)) : (plotW - 4);

      for (const z of zonesToDraw) {
        const yTop = candleSeries.priceToCoordinate(z.high);
        const yBot = candleSeries.priceToCoordinate(z.low);
        if (yTop === null || yBot === null) continue;
        const top = Math.min(yTop, yBot);
        const height = Math.max(isCompactZones ? 6 : 8, Math.abs(yBot - yTop));
        if (top > plotH || top + height < 0) continue;

        let xStart = dataTimeToX(btcMeta, z.start_time);
        if (xStart === null || xStart < 0) xStart = 0;
        const xEnd = zoneRightBound;
        if (xStart > xEnd - 12) continue;

        const isSup = z.type === "support";
        const baseCol = isSup ? (theme.zoneSupColor || theme.bull) : (theme.zoneResColor || theme.bear);
        const baseZoneAlpha = Math.max(0.03, Math.min(0.65, Number(theme.zoneAlpha ?? 22) / 100));
        const fillAlpha = isCompactZones ? (z.in_zone ? baseZoneAlpha * 0.65 : baseZoneAlpha * 0.3) : (z.in_zone ? baseZoneAlpha : baseZoneAlpha * 0.55);

        overlayCtx.fillStyle = hexToRgba(baseCol, fillAlpha);
        overlayCtx.fillRect(xStart, top, xEnd - xStart, height);

        overlayCtx.save();
        overlayCtx.strokeStyle = hexToRgba(baseCol, isCompactZones ? 0.42 : 0.62);
        const zbW = Number(theme.zoneBorderW || 1);
        overlayCtx.lineWidth = isCompactZones ? Math.max(0.85, zbW * 0.85) : (z.in_zone ? zbW + 0.5 : zbW);
        overlayCtx.setLineDash(canvasDash(theme.zoneBorderStyle ?? 2));
        overlayCtx.strokeRect(xStart + 0.5, top + 0.5, xEnd - xStart - 1, height - 1);
        overlayCtx.restore();

        const badgeText = `${z.strength}%`;
        overlayCtx.font = isCompactZones ? "700 9px ui-monospace, Consolas, monospace" : "700 10.5px ui-monospace, Consolas, monospace";
        const midY = top + height / 2;
        const bw = overlayCtx.measureText(badgeText).width;
        const bh = isCompactZones ? 13 : 16;
        overlayCtx.fillStyle = hexToRgba(theme.btcBg, 0.86);
        overlayCtx.fillRect(xEnd - bw - 8, midY - bh / 2, bw + 6, bh);
        overlayCtx.fillStyle = baseCol;
        overlayCtx.textAlign = "right";
        overlayCtx.textBaseline = "middle";
        overlayCtx.fillText(badgeText, xEnd - 5, midY);
      }
    }

    // 2b. POC Pill
    if (pocLineY !== null && struct.poc) {
      overlayCtx.save();
      const pocTxt = `POC ${fmtPrice(struct.poc)}`;
      overlayCtx.font = isCompactZones ? "700 9px ui-monospace, Consolas, monospace" : "700 10.5px ui-monospace, Consolas, monospace";
      const tw = overlayCtx.measureText(pocTxt).width;
      const phPoc = isCompactZones ? 14 : 18;
      const collidesZone = zoneMidYs.some((zy) => Math.abs(zy - pocLineY) < 16);
      const pillY = collidesZone ? Math.max(10, pocLineY - (phPoc + 2)) : pocLineY;
      const pocCol = theme.pocColor || "#f59e0b";
      overlayCtx.fillStyle = hexToRgba(pocCol, 0.94);
      overlayCtx.fillRect(6, pillY - phPoc / 2, tw + 10, phPoc);
      overlayCtx.fillStyle = isLightHex(pocCol) ? "#0b0f17" : "#ffffff";
      overlayCtx.textAlign = "left";
      overlayCtx.textBaseline = "middle";
      overlayCtx.fillText(pocTxt, 11, pillY);
      overlayCtx.restore();
    }

    // 3. MSB Lines
    if (state.layers.msb && Array.isArray(struct.msbs)) {
      overlayCtx.font = "700 10px ui-monospace, Consolas, monospace";
      for (const m of struct.msbs) {
        const y = candleSeries.priceToCoordinate(m.price);
        if (y === null || y < 0 || y > plotH) continue;
        let x1 = ts.timeToCoordinate(m.start_time);
        const x2 = ts.timeToCoordinate(m.end_time);
        if (x2 === null) continue;
        if (x1 === null) x1 = Math.max(0, x2 - 60);
        if (x2 < 0 || x1 > plotW) continue;
        const isBull = m.type === "bullish";
        const col = isBull ? (theme.msbBullColor || theme.bull) : (theme.msbBearColor || theme.bear);
        overlayCtx.save();
        overlayCtx.strokeStyle = col;
        overlayCtx.lineWidth = Number(theme.msbW || 1.5);
        overlayCtx.setLineDash(canvasDash(theme.msbStyle ?? 0));
        overlayCtx.beginPath();
        overlayCtx.moveTo(x1, y);
        overlayCtx.lineTo(x2, y);
        overlayCtx.stroke();
        overlayCtx.restore();
        const cx = (Math.max(0, x1) + Math.min(plotW, x2)) / 2;
        overlayCtx.fillStyle = col;
        overlayCtx.textAlign = "center";
        overlayCtx.textBaseline = isBull ? "bottom" : "top";
        overlayCtx.fillText("MSB", cx, isBull ? y - 3 : y + 3);
      }
    }

    // 4. ★ RinSignal Pro Markers
    if (activeInds.rinsignal && state.rinSigShowBtcArrows && state.rinSigData?.signals?.length) {
      const btcMetaS = getTargetMeta("btc");
      const compactSig = plotW < 520;
      overlayCtx.save();
      overlayCtx.font = compactSig ? "800 8.5px -apple-system, Segoe UI, sans-serif" : "800 9.5px -apple-system, Segoe UI, sans-serif";
      for (const sig of state.rinSigData.signals) {
        const sx = dataTimeToX(btcMetaS, sig.time);
        if (sx === null || sx < -20 || sx > plotW + 20) continue;
        const isLong = sig.side === "long";
        const sy = candleSeries.priceToCoordinate(isLong ? sig.low : sig.high);
        if (sy === null || sy < -20 || sy > plotH + 20) continue;
        const col = isLong ? (theme.rinsigLong || "#22c55e") : (theme.rinsigShort || "#ef4444");
        const lbl = isLong ? (sig.isDiv ? "▲ LONG★" : "▲ LONG") : (sig.isDiv ? "▼ SHORT★" : "▼ SHORT");
        const tw = overlayCtx.measureText(lbl).width;
        const bw = tw + 8;
        const bh = compactSig ? 14 : 16;
        const by = isLong ? Math.min(plotH - bh - 24, sy + 6) : Math.max(2, sy - bh - 6);
        const bx = Math.max(2, Math.min(plotW - bw - 2, sx - bw / 2));
        overlayCtx.fillStyle = hexToRgba(shiftHex(col, -75), 0.92);
        overlayCtx.fillRect(bx, by, bw, bh);
        overlayCtx.strokeStyle = col;
        overlayCtx.lineWidth = 1;
        overlayCtx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
        overlayCtx.fillStyle = "#ffffff";
        overlayCtx.textAlign = "center";
        overlayCtx.textBaseline = "middle";
        overlayCtx.fillText(lbl, bx + bw / 2, by + bh / 2);
      }
      overlayCtx.restore();
    }

    // 4b. ProInvest v2 Advanced Overlays (VPVR, FVG+Sweeps, PDH/PWL, Smart Flow, ProAI Quant & Smart SL/TP)
    drawAdvancedProOverlays(overlayCtx, plotW, plotH);

    // 5. Interactive Past News/Event Pins & Future Catalysts Timeline
    drawNewsAndEventsOverlay(overlayCtx, plotW, plotH);

    // 6. User Drawings & Alert Lines
    drawUserDrawings("btc", overlayCtx, 0, plotW, plotH);
    drawAlertLines("btc", overlayCtx, 0, plotW, plotH);

    overlayCtx.restore();
  }

  // Hover & Click handlers for Chart Event Pins
  chartWrap.addEventListener("pointermove", (e) => {
    if (state.drawTool !== "cursor" || draggingHandle) {
      if (hoveredEventId) {
        hoveredEventId = null;
        hideEventTooltip();
      }
      return;
    }
    const r = chartWrap.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const hit = hitTestEventPin(mx, my);
    if (hit) {
      chartWrap.style.cursor = "pointer";
      const plotW = Math.max(100, r.width - (chart.priceScale("right").width() || 60));
      const plotH = Math.max(100, r.height - (chart.timeScale().height() || 28));
      if (hoveredEventId !== hit.event.id) {
        hoveredEventId = hit.event.id;
        scheduleOverlayDraw();
      }
      showEventTooltip(hit, hit.x, hit.y, plotW, plotH);
    } else {
      chartWrap.style.cursor = "";
      if (hoveredEventId) {
        hoveredEventId = null;
        hideEventTooltip();
        scheduleOverlayDraw();
      }
    }
  });

  chartWrap.addEventListener("pointerleave", () => {
    chartWrap.style.cursor = "";
    if (hoveredEventId) {
      hoveredEventId = null;
      hideEventTooltip();
      scheduleOverlayDraw();
    }
  });

  chartWrap.addEventListener("click", (e) => {
    if (state.drawTool !== "cursor" || draggingHandle) return;
    const r = chartWrap.getBoundingClientRect();
    const hit = hitTestEventPin(e.clientX - r.left, e.clientY - r.top);
    if (!hit) return;
    state.focusedEventId = hit.event.id;
    scheduleOverlayDraw();
    focusNewsCardInList(hit.event.id);
    const plotW = Math.max(100, r.width - (chart.priceScale("right").width() || 60));
    const plotH = Math.max(100, r.height - (chart.timeScale().height() || 28));
    showEventTooltip(hit, hit.x, hit.y, plotW, plotH);
  });

  function jumpToEventOnChart(ev) {
    if (!ev || !state.candles.length) return;
    state.focusedEventId = ev.id;
    const combined = getCombinedTimes();
    const nCandles = state.candles.length;
    const lastCandleTs = state.candles[nCandles - 1].time;
    const stepSec = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;

    let targetIdx = 0;
    if (ev.time <= lastCandleTs) {
      targetIdx = findCandleIndexForTime(ev.time);
    } else {
      // Find inside futureTimes or project ahead
      let foundF = -1;
      for (let i = 0; i < state.futureTimes.length; i++) {
        if (state.futureTimes[i] >= ev.time) {
          foundF = i;
          break;
        }
      }
      if (foundF >= 0) {
        targetIdx = nCandles + foundF;
      } else {
        targetIdx = nCandles + Math.round((ev.time - lastCandleTs) / stepSec);
      }
    }

    const curRange = chart.timeScale().getVisibleLogicalRange();
    const span = curRange ? Math.max(35, curRange.to - curRange.from) : (window.innerWidth <= 768 ? 55 : 120);
    const nextFrom = Math.max(0, targetIdx - span * 0.65);
    const nextTo = targetIdx + span * 0.35;
    syncAllSubRanges({ from: nextFrom, to: nextTo }, null);

    // Switch to Chart tab automatically on mobile when tapping an event in News/Events list
    if (window.innerWidth <= 768 && document.body.dataset.mtab !== "chart") {
      setMobileTab("chart");
    }

    requestAnimationFrame(() => {
      scheduleOverlayDraw();
      requestAnimationFrame(() => {
        const pin = renderedEventPins.find((p) => p.event.id === ev.id || (p.cluster && p.cluster.some((c) => c.id === ev.id)));
        if (pin) {
          const r = chartWrap.getBoundingClientRect();
          showEventTooltip(pin, pin.x, pin.y, r.width - 60, r.height - 28);
        }
      });
    });
  }

  // ------------------------------------------------------------------
  // TradingView-Style Per-Ticker 9-Tool Drawing Engine (localStorage)
  // ------------------------------------------------------------------
  const DRAWINGS_MAP_KEY = "proinvest_drawings_v1";
  const RIBBON_PERIODS = [13, 18, 24, 32, 42, 55];

  function roundIndVal(v) {
    const num = Number(v);
    if (!Number.isFinite(num) || num === 0) return 0;
    const dec = Math.min(8, Math.max(2, getPriceDecimals(num, false) + 2));
    return Number(num.toFixed(dec));
  }

  let draftDrawing = null;
  let draggingHandle = null;
  let copiedDrawing = null;

  function loadAllDrawingsMap() {
    try {
      const m = JSON.parse(localStorage.getItem(DRAWINGS_MAP_KEY) || "null");
      if (m && typeof m === "object" && !Array.isArray(m)) return m;
    } catch (_) {}
    return {};
  }

  function loadDrawings(sym = state.symbol) {
    const map = loadAllDrawingsMap();
    const arr = map[sym];
    return Array.isArray(arr) ? arr : [];
  }

  function saveDrawings() {
    try {
      const map = loadAllDrawingsMap();
      map[state.symbol] = state.drawings;
      localStorage.setItem(DRAWINGS_MAP_KEY, JSON.stringify(map));
    } catch (_) {}
    updateDrawButtons();
  }

  state.drawings = loadDrawings(state.symbol);

  function getTargetMeta(chartKey) {
    if (chartKey === "btc") {
      const rect = chartWrap.getBoundingClientRect();
      const axisTrim = getMobileAxisTrim();
      const rightW = chart.priceScale("right").width() || (window.innerWidth <= 768 ? 50 : 62);
      const botH = chart.timeScale().height() || 28;
      return {
        key: "btc",
        chartObj: chart,
        wrap: chartWrap,
        canvas: overlayCanvas,
        ctx: overlayCtx,
        leftX: 0,
        rightX: Math.max(50, rect.width + axisTrim - rightW),
        plotH: Math.max(50, rect.height - botH),
        getSeries: () => candleSeries,
        fmtVal: (v) => fmtPrice(v),
      };
    }
    return getTargetMeta("btc");
  }

  function getChartTimeAccessor(meta) {
    if (meta.key === "osc" && state.oscTimes.length) {
      return { len: state.oscTimes.length, at: (i) => state.oscTimes[i] };
    }
    const comb = getCombinedTimes();
    return { len: comb.length, at: (i) => comb[i] };
  }

  function xToDataTime(meta, x) {
    const acc = getChartTimeAccessor(meta);
    if (!acc.len) return null;
    const ts = meta.chartObj.timeScale();
    const localX = x - meta.leftX;
    const rawLogical = ts.coordinateToLogical(localX);
    if (rawLogical === null || !Number.isFinite(rawLogical)) return null;

    let logical = Math.round(rawLogical);
    const xCur = ts.logicalToCoordinate(logical);
    const xNext = ts.logicalToCoordinate(logical + 1);
    if (xCur !== null && xNext !== null && Number.isFinite(xCur) && Number.isFinite(xNext) && Math.abs(xNext - xCur) > 0.01) {
      logical = logical + (localX - xCur) / (xNext - xCur);
    }

    const stepSec = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;
    const lastIdx = acc.len - 1;
    if (logical <= 0) return acc.at(0) + logical * stepSec;
    if (logical >= lastIdx) return acc.at(lastIdx) + (logical - lastIdx) * stepSec;
    const i0 = Math.floor(logical);
    const frac = logical - i0;
    return acc.at(i0) + frac * (acc.at(i0 + 1) - acc.at(i0));
  }

  function dataTimeToX(meta, tSec) {
    const acc = getChartTimeAccessor(meta);
    if (!acc.len || !Number.isFinite(tSec)) return null;
    const stepSec = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;
    const first = acc.at(0);
    const last = acc.at(acc.len - 1);
    let logical = null;

    if (tSec <= first) {
      logical = (tSec - first) / stepSec;
    } else if (tSec >= last) {
      logical = (acc.len - 1) + (tSec - last) / stepSec;
    } else {
      let lo = 0, hi = acc.len - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (acc.at(mid) <= tSec) lo = mid;
        else hi = mid;
      }
      const span = acc.at(hi) - acc.at(lo) || stepSec;
      logical = lo + (tSec - acc.at(lo)) / span;
    }

    const ts = meta.chartObj.timeScale();
    const loIdx = Math.floor(logical);
    const frac = logical - loIdx;
    const x0 = ts.logicalToCoordinate(loIdx);
    if (x0 === null || !Number.isFinite(x0)) return null;
    if (frac === 0) return meta.leftX + x0;
    const x1 = ts.logicalToCoordinate(loIdx + 1);
    if (x1 === null || !Number.isFinite(x1)) return meta.leftX + x0;
    return meta.leftX + x0 + frac * (x1 - x0);
  }

  function cloneDrawing(src, offsetPx = -28) {
    if (!src) return null;
    const meta = getTargetMeta(src.chart);
    const series = meta.getSeries(src.oscScale);
    const newId = "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
    let dVal = 0;
    const refVal = src.type === "hline" ? src.value : (src.p1 ? src.p1.value : src.entry || 0);
    const yRef = series.priceToCoordinate(refVal);
    if (yRef !== null && Number.isFinite(yRef)) {
      const shiftedY = Math.max(8, Math.min(meta.plotH - 8, yRef + offsetPx));
      const vShifted = series.coordinateToPrice(shiftedY);
      if (vShifted !== null && Number.isFinite(vShifted)) dVal = vShifted - refVal;
    }

    let copy;
    if (src.type === "hline") {
      copy = { ...src, id: newId, value: roundDrawVal(src.chart, src.value + dVal) };
    } else if (src.type === "brush" && Array.isArray(src.pts)) {
      copy = { ...src, id: newId, pts: src.pts.map((pt) => ({ time: pt.time, value: roundDrawVal(src.chart, pt.value + dVal) })) };
    } else if (src.type === "long" || src.type === "short") {
      copy = { ...src, id: newId, entry: roundDrawVal(src.chart, src.entry + dVal), tp: roundDrawVal(src.chart, src.tp + dVal), sl: roundDrawVal(src.chart, src.sl + dVal) };
    } else {
      copy = { ...src, id: newId, p1: { time: src.p1.time, value: roundDrawVal(src.chart, src.p1.value + dVal) }, p2: { time: src.p2.time, value: roundDrawVal(src.chart, src.p2.value + dVal) } };
    }
    state.drawings.push(copy);
    state.selectedDrawId = copy.id;
    saveDrawings();
    scheduleOverlayDraw();
    return copy;
  }

  function fmtBarsRu(n) {
    const abs = Math.abs(Math.round(n));
    const mod10 = abs % 10, mod100 = abs % 100;
    if (mod10 === 1 && mod100 !== 11) return `${abs} бар`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${abs} бара`;
    return `${abs} баров`;
  }

  function fmtDurationRu(sec) {
    const s = Math.max(0, Math.round(Math.abs(sec)));
    const days = Math.floor(s / 86400);
    const hours = Math.floor((s % 86400) / 3600);
    const mins = Math.floor((s % 3600) / 60);
    if (days >= 14) {
      const weeks = Math.floor(days / 7), remD = days % 7;
      return remD ? `${weeks} нед. ${remD}д` : `${weeks} нед.`;
    }
    if (days >= 1) return hours ? `${days}д ${hours}ч` : `${days}д`;
    if (hours >= 1) return mins ? `${hours}ч ${mins}м` : `${hours}ч`;
    return `${Math.max(1, mins)}м`;
  }

  function fmtSignedDeltaPrice(diff, refPrice) {
    const sign = diff >= 0 ? "+" : "-";
    const absD = Math.abs(diff);
    const dec = getPriceDecimals(refPrice || absD, false);
    const pref = isIndexSym() ? "" : "$";
    return `${sign}${pref}${absD.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
  }

  function getDrawingScreenGeom(meta, d) {
    const series = meta.getSeries(d.oscScale);
    if (d.type === "hline") {
      const y = series.priceToCoordinate(d.value);
      if (y === null || !Number.isFinite(y)) return null;
      return { type: "hline", y, x1: meta.leftX, x2: meta.rightX };
    }
    if (d.type === "text") {
      if (!d.p1) return null;
      const x1 = dataTimeToX(meta, d.p1.time);
      const y1 = series.priceToCoordinate(d.p1.value);
      if (x1 === null || y1 === null || !Number.isFinite(x1) || !Number.isFinite(y1)) return null;
      return { type: "text", x1, y1, text: d.text || "Заметка" };
    }
    if (d.type === "brush") {
      if (!Array.isArray(d.pts) || d.pts.length < 2) return null;
      const pts = [];
      for (const pt of d.pts) {
        const px = dataTimeToX(meta, pt.time);
        const py = series.priceToCoordinate(pt.value);
        if (px !== null && py !== null && Number.isFinite(px) && Number.isFinite(py)) pts.push([px, py]);
      }
      if (pts.length < 2) return null;
      return { type: "brush", pts };
    }
    if (d.type === "long" || d.type === "short") {
      const x1 = dataTimeToX(meta, d.t1), x2 = dataTimeToX(meta, d.t2);
      const yEntry = series.priceToCoordinate(d.entry), yTp = series.priceToCoordinate(d.tp), ySl = series.priceToCoordinate(d.sl);
      if (x1 === null || x2 === null || yEntry === null || yTp === null || ySl === null) return null;
      return { type: d.type, x1, x2, yEntry, yTp, ySl };
    }
    if (!d.p1 || !d.p2) return null;
    const x1 = dataTimeToX(meta, d.p1.time), y1 = series.priceToCoordinate(d.p1.value);
    const x2 = dataTimeToX(meta, d.p2.time), y2 = series.priceToCoordinate(d.p2.value);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    return { type: d.type, x1, y1, x2, y2 };
  }

  function drawHandleCircle(ctx, hx, hy, strokeCol, fillBg) {
    ctx.beginPath();
    ctx.arc(hx, hy, 5, 0, Math.PI * 2);
    ctx.fillStyle = fillBg;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = strokeCol;
    ctx.stroke();
  }

  function drawPillCentered(ctx, cx, cy, text, bg, fg, font = "700 10px ui-monospace, Consolas, sans-serif") {
    ctx.save();
    ctx.font = font;
    const tw = ctx.measureText(text).width;
    const w = tw + 12, h = 17, x = cx - w / 2, y = cy - h / 2;
    ctx.fillStyle = bg;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, 4); else ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
  }

  function drawUserDrawings(chartKey, ctx, leftX, rightX, plotH) {
    const meta = getTargetMeta(chartKey);
    const list = state.drawings.filter((d) => d.chart === chartKey);
    if (draftDrawing && draftDrawing.chart === chartKey) list.push(draftDrawing);
    if (!list.length) return;
    const handleBg = isLightHex(theme.btcBg) ? "#ffffff" : "#0c111b";

    for (const d of list) {
      const g = getDrawingScreenGeom(meta, d);
      if (!g) continue;
      const isSel = d.id && d.id === state.selectedDrawId;
      const isDraft = d === draftDrawing;
      const col = d.color || "#facc15";
      const fillCol = d.fillColor || col;
      const baseW = Math.max(1, Math.min(6, Number(d.lineWidth ?? d.width ?? 2)));
      const dStyle = d.lineStyle || d.dash || "solid";
      const dashPat = dStyle === "dashed"
        ? [Math.max(6, baseW * 3.5), Math.max(4, baseW * 2.2)]
        : dStyle === "dotted"
          ? [Math.max(1.8, baseW * 1.05), Math.max(3.6, baseW * 2.0)]
          : [];
      const lineAlpha = Math.max(0.1, Math.min(1, Number(d.lineOpacity ?? d.alpha ?? 100) / 100));
      const fillAlpha = Math.max(0, Math.min(1, Number(d.fillOpacity ?? 16) / 100));
      const showLabels = d.showLabels !== false;

      ctx.save();
      ctx.strokeStyle = hexToRgba(col, lineAlpha);
      ctx.lineWidth = isSel ? Math.max(baseW + 0.5, 2.2) : baseW;
      if (isDraft && g.type !== "brush") ctx.setLineDash([5, 4]);
      else if (dashPat.length) ctx.setLineDash(dashPat);

      if (g.type === "hline") {
        ctx.beginPath(); ctx.moveTo(leftX, g.y); ctx.lineTo(rightX, g.y); ctx.stroke();
        if (showLabels) {
          ctx.setLineDash([]);
          const valTxt = meta.fmtVal(d.value);
          ctx.font = "700 10px ui-monospace, Consolas, monospace";
          const tw = ctx.measureText(valTxt).width;
          const bx = rightX - tw - 12;
          ctx.fillStyle = hexToRgba(col, Math.max(0.75, lineAlpha));
          ctx.fillRect(bx, g.y - 8, tw + 10, 16);
          ctx.fillStyle = isLightHex(col) ? "#0b0f17" : "#ffffff";
          ctx.textAlign = "left"; ctx.textBaseline = "middle";
          ctx.fillText(valTxt, bx + 5, g.y);
        }
      } else if (g.type === "text") {
        ctx.font = "700 11px -apple-system, Segoe UI, sans-serif";
        const txt = String(g.text || "Заметка");
        const tw = ctx.measureText(txt).width + 16;
        const bh = 24;
        const bx = Math.max(leftX + 4, Math.min(rightX - tw - 4, g.x1 - tw / 2));
        const by = Math.max(4, Math.min(plotH - bh - 4, g.y1 - bh - 6));
        ctx.fillStyle = hexToRgba(shiftHex(col, -85), 0.92 * lineAlpha);
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx, by, tw, bh, 7) : ctx.rect(bx, by, tw, bh); ctx.fill();
        ctx.strokeStyle = hexToRgba(col, lineAlpha); ctx.lineWidth = isSel ? 2 : 1.2; ctx.stroke();
        ctx.fillStyle = "#ffffff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(txt, bx + tw / 2, by + bh / 2);
        if (isSel) drawHandleCircle(ctx, g.x1, g.y1, col, handleBg);
      } else if (g.type === "fib") {
        const xL = Math.min(g.x1, g.x2);
        const xR = d.extendRight ? rightX : Math.max(g.x1, g.x2);
        const levelsRaw = Array.isArray(d.fibLevels) && d.fibLevels.length ? d.fibLevels : state.fibLevels;
        const activeLvls = levelsRaw
          .filter((l) => l && l.enabled !== false && Number.isFinite(Number(l.ratio)))
          .map((l) => ({ ratio: Number(l.ratio), color: l.color || "#94a3b8" }))
          .sort((a, b) => a.ratio - b.ratio);
        const vStart = d.fibReverse ? d.p1.value : d.p2.value;
        const vEnd = d.fibReverse ? d.p2.value : d.p1.value;
        const vSpan = vEnd - vStart;
        const series = meta.getSeries(d.oscScale);
        const fibShowBg = Boolean(d.fibShowBg);
        const fibShowPrices = d.fibShowPrices !== false;
        const fibShowTrend = Boolean(d.fibShowTrendline);
        const fibFillA = Math.max(0, Math.min(1, Number(d.fillOpacity ?? state.fibFillOpacity ?? 12) / 100));
        const ptsY = activeLvls
          .map((l) => {
            const pVal = vStart + vSpan * l.ratio;
            const py = series.priceToCoordinate(pVal);
            return py !== null && Number.isFinite(py) ? { ...l, price: pVal, y: py } : null;
          })
          .filter(Boolean);

        if (fibShowBg && fibFillA > 0 && ptsY.length >= 2 && (xR - xL) >= 2) {
          for (let i = 1; i < ptsY.length; i++) {
            const prev = ptsY[i - 1], cur = ptsY[i];
            const topY = Math.min(prev.y, cur.y), bandH = Math.abs(cur.y - prev.y);
            if (bandH < 0.5) continue;
            ctx.fillStyle = hexToRgba(cur.color, fibFillA);
            ctx.fillRect(xL, topY, xR - xL, bandH);
          }
        }
        if (fibShowTrend) {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = hexToRgba("#94a3b8", 0.55 * lineAlpha);
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2); ctx.stroke();
          ctx.restore();
        }
        const fibW = Math.max(1, Math.min(4, d.lineWidth !== undefined ? Number(d.lineWidth) : 1));
        ctx.font = "600 10.5px ui-monospace, SFMono-Regular, Consolas, monospace";
        for (const lv of ptsY) {
          if (lv.y < -12 || lv.y > plotH + 12) continue;
          const drawY = Math.round(lv.y) + 0.5;
          ctx.save();
          ctx.strokeStyle = hexToRgba(lv.color, lineAlpha * (isSel ? 0.96 : 0.82));
          ctx.lineWidth = isSel ? Math.max(1.25, fibW) : fibW;
          if (dashPat.length) ctx.setLineDash(dashPat); else ctx.setLineDash([]);
          ctx.beginPath(); ctx.moveTo(xL, drawY); ctx.lineTo(xR, drawY); ctx.stroke();
          ctx.restore();
          if (showLabels && lv.y > 7 && lv.y < plotH - 7) {
            const ratioTxt = String(Number(lv.ratio.toFixed(4)));
            const txt = fibShowPrices ? `${ratioTxt} (${meta.fmtVal(lv.price)})` : ratioTxt;
            const tw = ctx.measureText(txt).width;
            const fitsOutsideRight = (xR + 8 + tw) <= (rightX - 4);
            ctx.save();
            ctx.fillStyle = hexToRgba(lv.color, Math.min(1, lineAlpha + 0.1));
            ctx.textBaseline = "middle";
            if (fitsOutsideRight) { ctx.textAlign = "left"; ctx.fillText(txt, xR + 7, drawY); }
            else { ctx.textAlign = "right"; ctx.fillText(txt, Math.min(xR, rightX) - 6, drawY - 8); }
            ctx.restore();
          }
        }
        if (isSel || isDraft) {
          ctx.setLineDash([]);
          drawHandleCircle(ctx, g.x1, g.y1, "#3b82f6", handleBg);
          drawHandleCircle(ctx, g.x2, g.y2, "#3b82f6", handleBg);
          const drawAxisTag = (py, priceVal) => {
            if (py < 8 || py > plotH - 8) return;
            const txt = meta.fmtVal(priceVal);
            ctx.save();
            ctx.font = "700 10px ui-monospace, Consolas, monospace";
            const tw = ctx.measureText(txt).width;
            const bx = rightX - tw - 10;
            ctx.fillStyle = "#2563eb";
            ctx.fillRect(bx, py - 8, tw + 10, 16);
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "left"; ctx.textBaseline = "middle";
            ctx.fillText(txt, bx + 5, py);
            ctx.restore();
          };
          drawAxisTag(g.y1, d.p1.value);
          drawAxisTag(g.y2, d.p2.value);
        }
      } else if (g.type === "brush") {
        const pts = g.pts;
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        if (isSel) {
          ctx.save(); ctx.setLineDash([]);
          ctx.strokeStyle = hexToRgba(col, 0.35);
          ctx.lineWidth = Math.max(7, baseW + 5);
          ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.stroke(); ctx.restore();
        }
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length - 1; i++) {
          ctx.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) * 0.5, (pts[i][1] + pts[i + 1][1]) * 0.5);
        }
        ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
        ctx.stroke();
      } else if (g.type === "rect") {
        const rx = Math.min(g.x1, g.x2);
        const rxEnd = d.extendRight ? rightX : Math.max(g.x1, g.x2);
        const ry = Math.min(g.y1, g.y2);
        const rw = Math.max(2, rxEnd - rx);
        const rh = Math.max(2, Math.abs(g.y2 - g.y1));
        if (fillAlpha > 0) {
          ctx.fillStyle = hexToRgba(fillCol, fillAlpha);
          ctx.fillRect(rx, ry, rw, rh);
        }
        ctx.strokeRect(rx, ry, rw, rh);
        if (d.showMidline) {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = hexToRgba(col, Math.min(1, lineAlpha * 0.85));
          ctx.lineWidth = Math.max(1, baseW * 0.75);
          const midY = ry + rh / 2;
          ctx.beginPath(); ctx.moveTo(rx, midY); ctx.lineTo(rx + rw, midY); ctx.stroke();
          ctx.restore();
        }
        if (isSel || isDraft) {
          ctx.setLineDash([]);
          drawHandleCircle(ctx, g.x1, g.y1, col, handleBg); drawHandleCircle(ctx, g.x2, g.y2, col, handleBg);
          drawHandleCircle(ctx, g.x1, g.y2, col, handleBg); drawHandleCircle(ctx, g.x2, g.y1, col, handleBg);
        }
      } else if (g.type === "long" || g.type === "short") {
        const xL = Math.min(g.x1, g.x2), xR = Math.max(g.x1, g.x2), w = Math.max(26, xR - xL), cx = xL + w / 2;
        const posFillA = d.fillOpacity !== undefined ? fillAlpha : 0.22;
        const posLineW = Math.max(1, baseW * 0.8);
        const tpCol = d.tpColor || "#10b981";
        const slCol = d.slColor || "#ef4444";

        const tpTop = Math.min(g.yEntry, g.yTp), tpH = Math.abs(g.yTp - g.yEntry);
        if (posFillA > 0) { ctx.fillStyle = hexToRgba(tpCol, posFillA); ctx.fillRect(xL, tpTop, w, tpH); }
        ctx.strokeStyle = hexToRgba(tpCol, Math.min(1, lineAlpha * 0.9)); ctx.lineWidth = isSel ? posLineW + 0.5 : posLineW; ctx.strokeRect(xL, tpTop, w, tpH);
        const slTop = Math.min(g.yEntry, g.ySl), slH = Math.abs(g.ySl - g.yEntry);
        if (posFillA > 0) { ctx.fillStyle = hexToRgba(slCol, posFillA); ctx.fillRect(xL, slTop, w, slH); }
        ctx.strokeStyle = hexToRgba(slCol, Math.min(1, lineAlpha * 0.9)); ctx.strokeRect(xL, slTop, w, slH);
        ctx.strokeStyle = isLightHex(theme.btcBg) ? "#334155" : "#e2e8f0"; ctx.lineWidth = Math.max(1.2, baseW * 0.85);
        ctx.beginPath(); ctx.moveTo(xL, g.yEntry); ctx.lineTo(xL + w, g.yEntry); ctx.stroke();

        if (showLabels) {
          ctx.setLineDash([]);
          const isLong = g.type === "long";
          const rewDiff = isLong ? (d.tp - d.entry) : (d.entry - d.tp);
          const riskDiff = isLong ? (d.entry - d.sl) : (d.sl - d.entry);
          const rewPct = d.entry > 0 ? (rewDiff / d.entry) * 100 : 0;
          const riskPct = d.entry > 0 ? (riskDiff / d.entry) * 100 : 0;
          const rr = riskDiff > 1e-12 ? (rewDiff / riskDiff) : 0;
          const tpTxt = `Цель: ${fmtSignedDeltaPrice(Math.abs(rewDiff), d.entry)} (+${Math.abs(rewPct).toFixed(2)}%)`;
          const slTxt = `Стоп: -${fmtSignedDeltaPrice(Math.abs(riskDiff), d.entry).slice(1)} (-${Math.abs(riskPct).toFixed(2)}%)`;
          const rrTxt = `R/R: ${rr > 0 ? rr.toFixed(2) : "—"} • ${meta.fmtVal(d.entry)}`;
          const tpLabelY = isLong ? Math.max(11, g.yTp - 11) : Math.min(plotH - 11, g.yTp + 11);
          const slLabelY = isLong ? Math.min(plotH - 11, g.ySl + 11) : Math.max(11, g.ySl - 11);
          drawPillCentered(ctx, cx, tpLabelY, tpTxt, hexToRgba(tpCol, 0.92), isLightHex(tpCol) ? "#0b0f17" : "#ffffff", "700 9.5px ui-monospace, Consolas, sans-serif");
          drawPillCentered(ctx, cx, slLabelY, slTxt, hexToRgba(slCol, 0.92), isLightHex(slCol) ? "#0b0f17" : "#ffffff", "700 9.5px ui-monospace, Consolas, sans-serif");
          drawPillCentered(ctx, cx, g.yEntry, rrTxt, "rgba(15, 23, 42, 0.92)", "#f8fafc", "700 9.5px ui-monospace, Consolas, sans-serif");
        }
        if (isSel) {
          ctx.setLineDash([]);
          drawHandleCircle(ctx, xL, g.yTp, tpCol, handleBg);
          drawHandleCircle(ctx, xL, g.ySl, slCol, handleBg);
          drawHandleCircle(ctx, xL, g.yEntry, "#38bdf8", handleBg);
          drawHandleCircle(ctx, xL + w, g.yEntry, "#38bdf8", handleBg);
        }
      } else if (g.type === "prange") {
        const xL = Math.min(g.x1, g.x2), xR = Math.max(g.x1, g.x2), w = Math.max(16, xR - xL), cx = xL + w / 2;
        const diff = d.p2.value - d.p1.value, isUp = diff >= 0;
        const rCol = d.customColor && d.color ? d.color : (isUp ? "#10b981" : "#ef4444");
        const rFill = d.customFillColor && d.fillColor ? d.fillColor : rCol;
        if (fillAlpha > 0) { ctx.fillStyle = hexToRgba(rFill, fillAlpha); ctx.fillRect(xL, Math.min(g.y1, g.y2), w, Math.abs(g.y2 - g.y1)); }
        ctx.strokeStyle = hexToRgba(rCol, lineAlpha); ctx.lineWidth = isSel ? Math.max(baseW + 0.4, 2) : baseW;
        ctx.beginPath();
        ctx.moveTo(xL, g.y1); ctx.lineTo(xL + w, g.y1);
        ctx.moveTo(xL, g.y2); ctx.lineTo(xL + w, g.y2);
        ctx.moveTo(cx, g.y1); ctx.lineTo(cx, g.y2);
        ctx.stroke();
        const dirY = g.y2 >= g.y1 ? 1 : -1;
        ctx.beginPath(); ctx.moveTo(cx - 5, g.y2 - dirY * 7); ctx.lineTo(cx, g.y2); ctx.lineTo(cx + 5, g.y2 - dirY * 7); ctx.stroke();
        if (showLabels) {
          const pct = d.p1.value !== 0 ? (diff / d.p1.value) * 100 : 0;
          const pTxt = `${fmtSignedDeltaPrice(diff, d.p1.value)} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`;
          drawPillCentered(ctx, cx, g.y2 >= g.y1 ? Math.min(plotH - 12, g.y2 + 13) : Math.max(12, g.y2 - 13), pTxt, rCol, "#ffffff");
        }
        if (isSel || isDraft) { ctx.setLineDash([]); drawHandleCircle(ctx, g.x1, g.y1, rCol, handleBg); drawHandleCircle(ctx, g.x2, g.y2, rCol, handleBg); }
      } else if (g.type === "trange") {
        const yT = Math.min(g.y1, g.y2), yB = Math.max(g.y1, g.y2), h = Math.max(18, yB - yT), cy = yT + h / 2;
        const tCol = d.customColor && d.color ? d.color : "#3b82f6";
        const tFill = d.customFillColor && d.fillColor ? d.fillColor : tCol;
        if (fillAlpha > 0) { ctx.fillStyle = hexToRgba(tFill, fillAlpha); ctx.fillRect(Math.min(g.x1, g.x2), yT, Math.abs(g.x2 - g.x1), h); }
        ctx.strokeStyle = hexToRgba(tCol, lineAlpha); ctx.lineWidth = isSel ? Math.max(baseW + 0.4, 2) : baseW;
        ctx.beginPath();
        ctx.moveTo(g.x1, yT); ctx.lineTo(g.x1, yT + h);
        ctx.moveTo(g.x2, yT); ctx.lineTo(g.x2, yT + h);
        ctx.moveTo(g.x1, cy); ctx.lineTo(g.x2, cy);
        ctx.stroke();
        const dirX = g.x2 >= g.x1 ? 1 : -1;
        ctx.beginPath(); ctx.moveTo(g.x2 - dirX * 7, cy - 5); ctx.lineTo(g.x2, cy); ctx.lineTo(g.x2 - dirX * 7, cy + 5); ctx.stroke();
        if (showLabels) {
          const stepSec = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;
          const dtSec = Math.abs(d.p2.time - d.p1.time);
          const bars = Math.max(1, Math.round(dtSec / stepSec));
          drawPillCentered(ctx, (g.x1 + g.x2) / 2, Math.min(plotH - 12, yT + h + 13), `${fmtBarsRu(bars)}, ${fmtDurationRu(dtSec)}`, tCol, "#ffffff");
        }
        if (isSel || isDraft) { ctx.setLineDash([]); drawHandleCircle(ctx, g.x1, g.y1, tCol, handleBg); drawHandleCircle(ctx, g.x2, g.y2, tCol, handleBg); }
      } else {
        let ex = g.x2, ey = g.y2;
        if (g.type === "ray" || (g.type === "trend" && d.extendRight)) {
          const dx = g.x2 - g.x1, dy = g.y2 - g.y1, len = Math.hypot(dx, dy);
          if (len > 1) { ex = g.x1 + (dx / len) * 3000; ey = g.y1 + (dy / len) * 3000; }
        }
        ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(ex, ey); ctx.stroke();
        if (isSel || isDraft) { ctx.setLineDash([]); drawHandleCircle(ctx, g.x1, g.y1, col, handleBg); drawHandleCircle(ctx, g.x2, g.y2, col, handleBg); }
      }
      ctx.restore();
    }
  }

  function drawOscOverlay() {
    // Removed RSI/CCI pane in curated v98 ProInvest layout
  }

  function drawRinSigOverlay() {
    if (!rinsigOverlayCanvas || !rinsigOverlayCtx || !rinsigWrap) return;
    const card = $("rinsig-card");
    if (!card || card.classList.contains("ind-pane-hidden")) return;
    const rect = rinsigWrap.getBoundingClientRect();
    const fullW = rect.width, fullH = rect.height;
    if (fullW < 50 || fullH < 30) return;
    rinsigOverlayCtx.clearRect(0, 0, fullW, fullH);

    const data = state.rinSigData;
    if (!data || !data.series || data.series.length < 2) return;
    const rightW = rinsigChart.priceScale("right").width() || 48;
    const botH = rinsigChart.timeScale().height() || 24;
    const plotW = Math.max(40, fullW - rightW);
    const plotH = Math.max(30, fullH - botH);
    const y70 = rinsigSeries.priceToCoordinate(70);
    const y30 = rinsigSeries.priceToCoordinate(30);
    if (y70 === null || y30 === null) return;

    const ts = rinsigChart.timeScale();
    const seriesPts = data.series;
    const timeToX = (idx) => {
      const x = ts.logicalToCoordinate(idx);
      return x !== null && Number.isFinite(x) ? x : null;
    };

    const visPts = [];
    for (let i = 0; i < seriesPts.length; i++) {
      if (seriesPts[i].value === undefined) continue;
      const x = timeToX(i);
      if (x === null || x < -30 || x > plotW + 30) continue;
      const y = rinsigSeries.priceToCoordinate(seriesPts[i].value);
      if (y === null || !Number.isFinite(y)) continue;
      visPts.push({ idx: i, x, y, v: seriesPts[i].value });
    }
    if (visPts.length < 2) return;

    rinsigOverlayCtx.save();
    rinsigOverlayCtx.beginPath();
    rinsigOverlayCtx.rect(0, 0, plotW, plotH);
    rinsigOverlayCtx.clip();

    const rsFillAlpha = Math.max(0, Math.min(0.8, Number(theme.rinsigFillAlpha ?? 36) / 100));
    rinsigOverlayCtx.save();
    rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.rect(0, 0, plotW, Math.max(0, y70)); rinsigOverlayCtx.clip();
    rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.moveTo(visPts[0].x, y70);
    for (const p of visPts) rinsigOverlayCtx.lineTo(p.x, p.y);
    rinsigOverlayCtx.lineTo(visPts[visPts.length - 1].x, y70); rinsigOverlayCtx.closePath();
    rinsigOverlayCtx.fillStyle = hexToRgba(theme.rinsigFillHigh || "#dc2626", rsFillAlpha); rinsigOverlayCtx.fill();
    rinsigOverlayCtx.restore();

    rinsigOverlayCtx.save();
    rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.rect(0, Math.max(0, y30), plotW, Math.max(0, plotH - y30)); rinsigOverlayCtx.clip();
    rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.moveTo(visPts[0].x, y30);
    for (const p of visPts) rinsigOverlayCtx.lineTo(p.x, p.y);
    rinsigOverlayCtx.lineTo(visPts[visPts.length - 1].x, y30); rinsigOverlayCtx.closePath();
    rinsigOverlayCtx.fillStyle = hexToRgba(theme.rinsigFillLow || "#22c55e", Math.max(0, rsFillAlpha * 0.94)); rinsigOverlayCtx.fill();
    rinsigOverlayCtx.restore();

    const rsLongCol = theme.rinsigLong || "#22c55e";
    const rsShortCol = theme.rinsigShort || "#ef4444";

    for (const s of (data.softSignals || [])) {
      const sx = timeToX(s.sIdx);
      if (sx === null || sx < -15 || sx > plotW + 15) continue;
      const sy = rinsigSeries.priceToCoordinate(s.oscVal);
      if (sy === null || !Number.isFinite(sy)) continue;
      const col = s.side === "long" ? rsLongCol : rsShortCol;
      if (s.isDiv && s.divPrevIdx !== null) {
        const px = timeToX(s.divPrevIdx), py = rinsigSeries.priceToCoordinate(s.divPrevVal);
        if (px !== null && py !== null) {
          rinsigOverlayCtx.save();
          rinsigOverlayCtx.strokeStyle = hexToRgba(col, 0.42); rinsigOverlayCtx.lineWidth = 1.05;
          rinsigOverlayCtx.setLineDash([2, 3]);
          rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.moveTo(px, py); rinsigOverlayCtx.lineTo(sx, sy); rinsigOverlayCtx.stroke();
          rinsigOverlayCtx.restore();
        }
      }
      rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.arc(sx, sy, 4.8, 0, Math.PI * 2); rinsigOverlayCtx.fillStyle = hexToRgba(col, 0.17); rinsigOverlayCtx.fill();
      rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.arc(sx, sy, 2.6, 0, Math.PI * 2); rinsigOverlayCtx.fillStyle = hexToRgba(col, 0.82); rinsigOverlayCtx.fill();
      rinsigOverlayCtx.lineWidth = 0.85; rinsigOverlayCtx.strokeStyle = "rgba(255, 255, 255, 0.72)"; rinsigOverlayCtx.stroke();
    }

    for (const sig of data.signals) {
      const sx = timeToX(sig.sIdx);
      if (sx === null || sx < -15 || sx > plotW + 15) continue;
      const sy = rinsigSeries.priceToCoordinate(sig.oscVal);
      if (sy === null || !Number.isFinite(sy)) continue;
      const isLong = sig.side === "long";
      const col = isLong ? rsLongCol : rsShortCol;
      if (sig.isDiv && sig.divPrevIdx !== null) {
        const px = timeToX(sig.divPrevIdx), py = rinsigSeries.priceToCoordinate(sig.divPrevVal);
        if (px !== null && py !== null) {
          rinsigOverlayCtx.save();
          rinsigOverlayCtx.strokeStyle = hexToRgba(col, 0.82); rinsigOverlayCtx.lineWidth = 1.6;
          rinsigOverlayCtx.setLineDash([4, 2]);
          rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.moveTo(px, py); rinsigOverlayCtx.lineTo(sx, sy); rinsigOverlayCtx.stroke();
          rinsigOverlayCtx.restore();
        }
      }
      rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.arc(sx, sy, 8.2, 0, Math.PI * 2); rinsigOverlayCtx.fillStyle = hexToRgba(col, 0.30); rinsigOverlayCtx.fill();
      rinsigOverlayCtx.beginPath(); rinsigOverlayCtx.arc(sx, sy, 4.5, 0, Math.PI * 2); rinsigOverlayCtx.fillStyle = col; rinsigOverlayCtx.fill();
      rinsigOverlayCtx.lineWidth = 1.4; rinsigOverlayCtx.strokeStyle = "#ffffff"; rinsigOverlayCtx.stroke();
      if (sig.isDiv) {
        rinsigOverlayCtx.font = "800 8.5px ui-monospace, Consolas, sans-serif";
        rinsigOverlayCtx.fillStyle = col;
        rinsigOverlayCtx.textAlign = "center"; rinsigOverlayCtx.textBaseline = "middle";
        rinsigOverlayCtx.fillText(isLong ? "D▲" : "D▼", sx, isLong ? Math.min(plotH - 8, sy + 14) : Math.max(8, sy - 14));
      }
    }
    rinsigOverlayCtx.restore();
  }

  function distPointToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1, lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function hitTestDrawings(chartKey, x, y, isTouch = false) {
    const meta = getTargetMeta(chartKey);
    const list = state.drawings.filter((d) => d.chart === chartKey);
    const handleRad = isTouch ? 20 : 10;
    const lineRad = isTouch ? 16 : 8;
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      if (chartKey === "osc") {
        if (state.oscMode === "rsi" && d.oscScale === "cci") continue;
        if (state.oscMode === "cci" && d.oscScale === "rsi") continue;
      }
      const g = getDrawingScreenGeom(meta, d);
      if (!g) continue;
      if (g.type === "hline") {
        if (Math.abs(y - g.y) <= lineRad) return { d, part: "hline" };
      } else if (g.type === "brush") {
        for (let k = 1; k < g.pts.length; k++) {
          if (distPointToSeg(x, y, g.pts[k - 1][0], g.pts[k - 1][1], g.pts[k][0], g.pts[k][1]) <= lineRad) return { d, part: "body" };
        }
      } else if (g.type === "long" || g.type === "short") {
        const xL = Math.min(g.x1, g.x2), xR = Math.max(g.x1, g.x2), w = Math.max(26, xR - xL);
        if (Math.hypot(x - xL, y - g.yTp) <= handleRad) return { d, part: "tp" };
        if (Math.hypot(x - xL, y - g.ySl) <= handleRad) return { d, part: "sl" };
        if (Math.hypot(x - xL, y - g.yEntry) <= handleRad) return { d, part: "entry" };
        if (Math.hypot(x - (xL + w), y - g.yEntry) <= handleRad) return { d, part: "width" };
        if (x >= xL - 4 && x <= xL + w + 4) {
          if (Math.abs(y - g.yTp) <= lineRad) return { d, part: "tp" };
          if (Math.abs(y - g.ySl) <= lineRad) return { d, part: "sl" };
          if (y >= Math.min(g.yTp, g.ySl, g.yEntry) && y <= Math.max(g.yTp, g.ySl, g.yEntry)) return { d, part: "body" };
        }
      } else if (g.type === "rect" || g.type === "prange" || g.type === "trange") {
        if (Math.hypot(x - g.x1, y - g.y1) <= handleRad) return { d, part: "p1" };
        if (Math.hypot(x - g.x2, y - g.y2) <= handleRad) return { d, part: "p2" };
        if (x >= Math.min(g.x1, g.x2) - 6 && x <= Math.max(g.x1, g.x2) + 6 && y >= Math.min(g.y1, g.y2) - 6 && y <= Math.max(g.y1, g.y2) + 6) return { d, part: "body" };
      } else {
        if (Math.hypot(x - g.x1, y - g.y1) <= handleRad) return { d, part: "p1" };
        if (Math.hypot(x - g.x2, y - g.y2) <= handleRad) return { d, part: "p2" };
        let ex = g.x2, ey = g.y2;
        if (g.type === "ray") {
          const dx = g.x2 - g.x1, dy = g.y2 - g.y1, len = Math.hypot(dx, dy);
          if (len > 1) { ex = g.x1 + (dx / len) * 2000; ey = g.y1 + (dy / len) * 2000; }
        }
        if (distPointToSeg(x, y, g.x1, g.y1, ex, ey) <= lineRad) return { d, part: "body" };
      }
    }
    return null;
  }

  function setChartInteractionLocked(locked) {
    const opts = locked ? { handleScroll: false, handleScale: false } : getUnlockedChartOpts();
    chart.applyOptions(opts);
  }

  function showLockBadge(visible, text = "🔒 График зафиксирован — рисуйте") {
    const lockBadge = $("draw-lock-badge");
    if (!lockBadge) return;
    const span = lockBadge.querySelector("span");
    if (span) span.textContent = text;
    lockBadge.classList.toggle("hidden", !visible);
  }

  function setDrawTool(tool) {
    state.drawTool = tool;
    draftDrawing = null;
    if (tool !== "cursor") {
      state.selectedDrawId = null;
      hideEventTooltip();
      updateDrawButtons();
    }
    $("draw-tool-group")?.querySelectorAll("button[data-tool]").forEach((b) => {
      b.classList.toggle("active", b.dataset.tool === tool);
    });
    const PENCIL_SVG = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
    const labels = { cursor: PENCIL_SVG, trend: "╱ Тренд", ray: "↗ Луч", hline: "― Уровень", brush: "✎ Кисть", rect: "▭ Прям.", fib: "≡ Фибо", long: "⫴ Лонг", short: "⫵ Шорт", prange: "↕ Цена", trange: "↔ Время", text: "💬 Заметка" };
    const lblEl = $("draw-tool-label");
    if (lblEl) { if (tool === "cursor") lblEl.innerHTML = PENCIL_SVG; else lblEl.textContent = labels[tool] || "✏️"; }
    $("btn-draw-trigger")?.classList.toggle("active-tool", tool !== "cursor");
    const isDrawing = tool !== "cursor";
    overlayCanvas.classList.toggle("drawing-active", isDrawing);
    setChartInteractionLocked(isDrawing);
    showLockBadge(isDrawing, "🔒 График зафиксирован — рисуйте");
    const hints = {
      cursor: "", trend: "Тренд: протяните или 2 клика", ray: "Луч: протяните или 2 клика вправо",
      hline: "Уровень: 1 клик по графику", brush: "Кисть: зажмите и рисуйте свободно", rect: "Прямоугольник: протяните по углам",
      fib: "Фибоначчи: протяните от минимума к максимуму",
      long: "Длинная позиция: 1 клик по входу", short: "Короткая позиция: 1 клик по входу", prange: "Диапазон цены: от точки до точки",
      trange: "Диапазон времени: слева направо", text: "Заметка: 1 клик по графику",
    };
    if ($("draw-hint")) $("draw-hint").textContent = hints[tool] || "";
    scheduleOverlayDraw();
  }

  const DRAW_STYLE_KEY = "proinvest_draw_style_v2";
  const DRAW_FIB_KEY = "proinvest_draw_fib_v2";
  const DRAW_FILL_TYPES = new Set(["rect", "prange", "trange", "long", "short", "fib"]);
  const DRAW_STYLE_SYM = { solid: "───", dashed: "---", dotted: "···" };
  const DEFAULT_FIB_LEVELS = [
    { ratio: 0, color: "#94a3b8", enabled: true },
    { ratio: 0.236, color: "#94a3b8", enabled: true },
    { ratio: 0.382, color: "#94a3b8", enabled: true },
    { ratio: 0.5, color: "#94a3b8", enabled: true },
    { ratio: 0.618, color: "#94a3b8", enabled: true },
    { ratio: 0.786, color: "#94a3b8", enabled: true },
    { ratio: 1, color: "#94a3b8", enabled: true },
    { ratio: 1.272, color: "#94a3b8", enabled: true },
    { ratio: 1.618, color: "#94a3b8", enabled: true },
  ];
  const DRAW_TYPE_NAMES = {
    trend: "Линия тренда", ray: "Луч", hline: "Уровень", brush: "Кисть", rect: "Прямоугольник",
    fib: "Фибоначчи", long: "Длинная позиция", short: "Короткая позиция", prange: "Диапазон цены", trange: "Диапазон времени", text: "Заметка",
  };

  function cloneFibLevels(arr) {
    return (Array.isArray(arr) ? arr : DEFAULT_FIB_LEVELS).map((l) => ({
      ratio: Number(l.ratio), color: l.color || "#38bdf8", enabled: l.enabled !== false,
    }));
  }

  function saveDrawStylePrefs() {
    try {
      localStorage.setItem(DRAW_STYLE_KEY, JSON.stringify({
        width: state.drawWidth, style: state.drawLineStyle, opacity: state.drawFillOpacity, lineOpacity: state.drawLineOpacity,
        fillColor: state.drawFillColor, fillSynced: state.drawFillSynced, midline: state.drawMidline,
        extendRight: state.drawExtendRight, showLabels: state.drawShowLabels, tpColor: state.drawPosTpColor, slColor: state.drawPosSlColor,
      }));
      localStorage.setItem(DRAW_FIB_KEY, JSON.stringify({
        levels: state.fibLevels, showBg: state.fibShowBg, showPrices: state.fibShowPrices,
        showTrendline: state.fibShowTrendline, reverse: state.fibReverse, fillOpacity: state.fibFillOpacity,
      }));
    } catch (_) {}
  }

  function getActiveFibTarget() {
    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    return sel && sel.type === "fib" ? sel : null;
  }

  function renderFibLevelsEditor() {
    const listEl = $("fib-levels-list");
    if (!listEl) return;
    const fibObj = getActiveFibTarget();
    const levels = fibObj ? (fibObj.fibLevels || state.fibLevels) : state.fibLevels;
    if ($("draw-fib-bg")) $("draw-fib-bg").checked = fibObj ? Boolean(fibObj.fibShowBg) : Boolean(state.fibShowBg);
    if ($("draw-fib-prices")) $("draw-fib-prices").checked = fibObj ? (fibObj.fibShowPrices !== false) : state.fibShowPrices;
    if ($("draw-fib-trendline")) $("draw-fib-trendline").checked = fibObj ? Boolean(fibObj.fibShowTrendline) : Boolean(state.fibShowTrendline);

    listEl.innerHTML = "";
    levels.forEach((lv, idx) => {
      const row = document.createElement("div");
      row.className = "fib-lvl-row";
      row.dataset.fibIdx = String(idx);
      row.innerHTML = `
        <input type="checkbox" class="fib-lvl-chk" ${lv.enabled !== false ? "checked" : ""} title="Включить / выключить уровень" />
        <input type="number" class="fib-lvl-val" step="0.001" value="${Number(lv.ratio)}" title="Значение уровня (напр. 0.618)" />
        <input type="color" class="fib-lvl-color" value="${/^#[0-9a-f]{6}$/i.test(lv.color || "") ? lv.color.toLowerCase() : "#38bdf8"}" title="Цвет уровня" />
        <button type="button" class="fib-lvl-del" title="Удалить уровень">✕</button>
      `;
      listEl.appendChild(row);
    });
  }

  function commitFibLevelsUpdate(mutator) {
    const fibObj = getActiveFibTarget();
    if (fibObj) {
      if (!Array.isArray(fibObj.fibLevels)) fibObj.fibLevels = cloneFibLevels(state.fibLevels);
      mutator(fibObj.fibLevels, fibObj);
      state.fibLevels = cloneFibLevels(fibObj.fibLevels);
      state.fibShowBg = Boolean(fibObj.fibShowBg);
      state.fibShowPrices = fibObj.fibShowPrices !== false;
      state.fibShowTrendline = Boolean(fibObj.fibShowTrendline);
      state.fibReverse = Boolean(fibObj.fibReverse);
      saveDrawings();
    } else {
      mutator(state.fibLevels, null);
    }
    saveDrawStylePrefs();
    renderFibLevelsEditor();
    scheduleOverlayDraw();
  }

  function syncFloatingDrawBar(sel) {
    const bar = $("draw-floating-bar");
    if (!bar) return;
    if (!sel) { bar.classList.add("hidden"); return; }
    bar.classList.remove("hidden");
    bar.classList.toggle("has-fill", DRAW_FILL_TYPES.has(sel.type));
    const col = sel.color || state.drawColor;
    const fCol = sel.fillColor || col;
    const w = Number(sel.lineWidth ?? sel.width ?? state.drawWidth ?? 2);
    const st = sel.lineStyle || sel.dash || state.drawLineStyle || "solid";
    const op = Number(sel.fillOpacity ?? state.drawFillOpacity ?? 16);
    if ($("dfb-color-dot")) $("dfb-color-dot").style.background = col;
    if ($("dfb-color-input") && /^#[0-9a-f]{6}$/i.test(col)) $("dfb-color-input").value = col.toLowerCase();
    if ($("dfb-fill-dot")) $("dfb-fill-dot").style.background = fCol;
    if ($("dfb-fill-input") && /^#[0-9a-f]{6}$/i.test(fCol)) $("dfb-fill-input").value = fCol.toLowerCase();
    $("dfb-width-group")?.querySelectorAll("[data-dwidth]").forEach((b) => b.classList.toggle("active", Number(b.dataset.dwidth) === w));
    $("dfb-lstyle-group")?.querySelectorAll("[data-dstyle]").forEach((b) => b.classList.toggle("active", b.dataset.dstyle === st));
    if ($("dfb-opacity-range")) $("dfb-opacity-range").value = String(op);
    if ($("dfb-opacity-val")) $("dfb-opacity-val").textContent = `${op}%`;
  }

  function syncDrawStyleUi(widthVal, styleVal, opacityVal, lineOpacityVal = state.drawLineOpacity) {
    const w = Math.max(1, Math.min(6, Number(widthVal || 2)));
    const st = ["solid", "dashed", "dotted"].includes(styleVal) ? styleVal : "solid";
    const op = Math.max(0, Math.min(100, Number(opacityVal ?? 16)));
    const lop = Math.max(10, Math.min(100, Number(lineOpacityVal ?? 100)));
    if ($("draw-style-preview-txt")) $("draw-style-preview-txt").textContent = `${w}px`;
    $("draw-width-group")?.querySelectorAll("[data-dwidth]").forEach((b) => b.classList.toggle("active", Number(b.dataset.dwidth) === w));
    $("draw-lstyle-group")?.querySelectorAll("[data-dstyle]").forEach((b) => b.classList.toggle("active", b.dataset.dstyle === st));
    if ($("draw-fill-opacity-range")) $("draw-fill-opacity-range").value = String(op);
    if ($("draw-fill-opacity-val")) $("draw-fill-opacity-val").textContent = `${op}%`;
    if ($("draw-line-opacity")) $("draw-line-opacity").value = String(lop);
    if ($("draw-line-opacity-val")) $("draw-line-opacity-val").textContent = `${lop}%`;
    if ($("mdb-width-cycle")) $("mdb-width-cycle").textContent = `${w}px`;
    if ($("mdb-lstyle-cycle")) $("mdb-lstyle-cycle").textContent = DRAW_STYLE_SYM[st] || "───";
  }

  function syncDrawColorUi(colorHex) {
    const customInp = $("draw-custom-color");
    if (customInp && /^#[0-9a-f]{6}$/i.test(colorHex)) customInp.value = colorHex.toLowerCase();
    if ($("draw-color-preview")) $("draw-color-preview").style.background = colorHex;
    $("draw-stroke-dots")?.querySelectorAll(".color-dot").forEach((b) => b.classList.toggle("active", b.dataset.color.toLowerCase() === colorHex.toLowerCase()));
  }

  function syncDrawFillColorUi(fillHex) {
    const customInp = $("draw-custom-fill-color");
    if (customInp && /^#[0-9a-f]{6}$/i.test(fillHex)) customInp.value = fillHex.toLowerCase();
    $("draw-fill-dots")?.querySelectorAll(".color-dot").forEach((b) => b.classList.toggle("active", b.dataset.fillcolor.toLowerCase() === fillHex.toLowerCase()));
  }

  let updateDrawButtons = function () {
    if ($("btn-draw-clone")) $("btn-draw-clone").disabled = !state.selectedDrawId;
    if ($("btn-draw-undo")) $("btn-draw-undo").disabled = state.drawings.length === 0;
    if ($("btn-draw-del")) $("btn-draw-del").disabled = !state.selectedDrawId;

    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    const activeType = sel ? sel.type : state.drawTool;
    const targetLbl = $("draw-pop-target-lbl");
    if (targetLbl) {
      targetLbl.textContent = sel
        ? `Настройки: ${DRAW_TYPE_NAMES[sel.type] || sel.type}`
        : state.drawTool !== "cursor"
          ? `Настройки: ${DRAW_TYPE_NAMES[state.drawTool] || state.drawTool}`
          : "Базовый стиль линий";
    }

    const isPos = activeType === "long" || activeType === "short";
    const isFib = activeType === "fib";
    const isRect = activeType === "rect";
    const isRange = activeType === "prange" || activeType === "trange";
    const showStrokePicker = !isPos && !isFib;
    const showFillSec = isRect || isRange || isPos || isFib;
    const showFillColorPicker = isRect || isRange;
    const showMidline = isRect;
    const showExtend = isRect || activeType === "trend" || isFib;
    const showLabels = activeType === "hline" || isPos || isRange;
    const showExtraSec = showMidline || showExtend || showLabels || isPos;

    $("draw-stroke-sec")?.classList.toggle("hidden", !showStrokePicker);
    $("draw-fill-sec")?.classList.toggle("hidden", !showFillSec);
    $("draw-fill-color-wrap")?.classList.toggle("hidden", !showFillColorPicker);
    $("draw-extra-opts-sec")?.classList.toggle("hidden", !showExtraSec);
    $("draw-opt-midline-wrap")?.classList.toggle("hidden", !showMidline);
    $("draw-opt-extend-wrap")?.classList.toggle("hidden", !showExtend);
    $("draw-opt-labels-wrap")?.classList.toggle("hidden", !showLabels);
    $("draw-pos-colors")?.classList.toggle("hidden", !isPos);
    $("draw-fib-sec")?.classList.toggle("hidden", !isFib);
    if ($("draw-stroke-lbl")) $("draw-stroke-lbl").textContent = isRect ? "Цвет обводки прямоугольника" : "Цвет линии";

    if (sel) {
      if (sel.color) syncDrawColorUi(sel.color);
      syncDrawFillColorUi(sel.fillColor || sel.color || state.drawFillColor);
      syncDrawStyleUi(sel.lineWidth ?? sel.width ?? state.drawWidth, sel.lineStyle || sel.dash || state.drawLineStyle, sel.fillOpacity ?? state.drawFillOpacity, sel.lineOpacity ?? sel.alpha ?? state.drawLineOpacity);
      if ($("draw-opt-midline")) $("draw-opt-midline").checked = Boolean(sel.showMidline);
      if ($("draw-opt-extend")) $("draw-opt-extend").checked = Boolean(sel.extendRight);
      if ($("draw-opt-labels")) $("draw-opt-labels").checked = sel.showLabels !== false;
      if ($("draw-pos-tp-color")) $("draw-pos-tp-color").value = (sel.tpColor || state.drawPosTpColor || "#10b981").toLowerCase();
      if ($("draw-pos-sl-color")) $("draw-pos-sl-color").value = (sel.slColor || state.drawPosSlColor || "#ef4444").toLowerCase();
    } else {
      syncDrawColorUi(state.drawColor);
      syncDrawFillColorUi(state.drawFillSynced ? state.drawColor : state.drawFillColor);
      syncDrawStyleUi(state.drawWidth, state.drawLineStyle, state.drawFillOpacity, state.drawLineOpacity);
      if ($("draw-opt-midline")) $("draw-opt-midline").checked = Boolean(state.drawMidline);
      if ($("draw-opt-extend")) $("draw-opt-extend").checked = Boolean(state.drawExtendRight);
      if ($("draw-opt-labels")) $("draw-opt-labels").checked = state.drawShowLabels !== false;
      if ($("draw-pos-tp-color")) $("draw-pos-tp-color").value = state.drawPosTpColor;
      if ($("draw-pos-sl-color")) $("draw-pos-sl-color").value = state.drawPosSlColor;
    }
    renderFibLevelsEditor();
    syncFloatingDrawBar(sel);
  };

  function applyDrawColor(colorHex) {
    state.drawColor = colorHex;
    syncDrawColorUi(colorHex);
    if (state.drawFillSynced) { state.drawFillColor = colorHex; syncDrawFillColorUi(colorHex); }
    try { localStorage.setItem("proinvest_draw_color_v1", colorHex); } catch (_) {}
    saveDrawStylePrefs();
    if (state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
      if (sel) {
        sel.color = colorHex; sel.customColor = true;
        if (!sel.customFillColor) { sel.fillColor = colorHex; syncDrawFillColorUi(colorHex); }
        saveDrawings(); syncFloatingDrawBar(sel); scheduleOverlayDraw();
      }
    }
  }

  function applyDrawFillColor(fillHex, syncedToLine = false) {
    state.drawFillColor = fillHex;
    state.drawFillSynced = Boolean(syncedToLine);
    syncDrawFillColorUi(fillHex);
    saveDrawStylePrefs();
    if (state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
      if (sel) {
        sel.fillColor = syncedToLine ? (sel.color || fillHex) : fillHex;
        sel.customFillColor = !syncedToLine;
        saveDrawings(); syncFloatingDrawBar(sel); scheduleOverlayDraw();
      }
    }
  }

  function applyDrawLineOpacity(opVal) {
    const lop = Math.max(10, Math.min(100, Number(opVal ?? 100)));
    state.drawLineOpacity = lop;
    saveDrawStylePrefs();
    syncDrawStyleUi(state.drawWidth, state.drawLineStyle, state.drawFillOpacity, lop);
    if (state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
      if (sel) { sel.lineOpacity = lop; saveDrawings(); scheduleOverlayDraw(); }
    }
  }

  function applyDrawWidth(wVal) {
    const w = Math.max(1, Math.min(6, Number(wVal || 2)));
    state.drawWidth = w;
    saveDrawStylePrefs();
    syncDrawStyleUi(w, state.drawLineStyle, state.drawFillOpacity, state.drawLineOpacity);
    if (state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
      if (sel) { sel.lineWidth = w; saveDrawings(); syncFloatingDrawBar(sel); scheduleOverlayDraw(); }
    }
  }

  function applyDrawLineStyle(styleVal) {
    const st = ["solid", "dashed", "dotted"].includes(styleVal) ? styleVal : "solid";
    state.drawLineStyle = st;
    saveDrawStylePrefs();
    syncDrawStyleUi(state.drawWidth, st, state.drawFillOpacity, state.drawLineOpacity);
    if (state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
      if (sel) { sel.lineStyle = st; saveDrawings(); syncFloatingDrawBar(sel); scheduleOverlayDraw(); }
    }
  }

  function applyDrawFillOpacity(opVal) {
    const op = Math.max(0, Math.min(100, Number(opVal ?? 16)));
    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    const isFibCtx = (sel && sel.type === "fib") || (!sel && state.drawTool === "fib");
    if (isFibCtx) {
      state.fibFillOpacity = op; state.fibShowBg = op > 0;
      if ($("draw-fib-bg")) $("draw-fib-bg").checked = op > 0;
      if (sel) { sel.fillOpacity = op; sel.fibShowBg = op > 0; saveDrawings(); syncFloatingDrawBar(sel); }
      saveDrawStylePrefs();
      syncDrawStyleUi(sel?.lineWidth ?? state.drawWidth, sel?.lineStyle || state.drawLineStyle, op, sel?.lineOpacity ?? state.drawLineOpacity);
      scheduleOverlayDraw();
      return;
    }
    state.drawFillOpacity = op;
    saveDrawStylePrefs();
    syncDrawStyleUi(state.drawWidth, state.drawLineStyle, op, state.drawLineOpacity);
    if (sel) { sel.fillOpacity = op; saveDrawings(); syncFloatingDrawBar(sel); scheduleOverlayDraw(); }
  }

  try {
    const savedDrawCol = localStorage.getItem("proinvest_draw_color_v1");
    if (savedDrawCol && /^#[0-9a-f]{6}$/i.test(savedDrawCol)) { state.drawColor = savedDrawCol; state.drawFillColor = savedDrawCol; syncDrawColorUi(savedDrawCol); }
    const savedStyle = JSON.parse(localStorage.getItem(DRAW_STYLE_KEY) || "null");
    if (savedStyle && typeof savedStyle === "object") {
      if (savedStyle.width) state.drawWidth = Math.max(1, Math.min(6, Number(savedStyle.width)));
      if (["solid", "dashed", "dotted"].includes(savedStyle.style)) state.drawLineStyle = savedStyle.style;
      if (savedStyle.opacity !== undefined) state.drawFillOpacity = Math.max(0, Math.min(100, Number(savedStyle.opacity)));
      if (savedStyle.lineOpacity !== undefined) state.drawLineOpacity = Math.max(10, Math.min(100, Number(savedStyle.lineOpacity)));
      if (savedStyle.fillColor && /^#[0-9a-f]{6}$/i.test(savedStyle.fillColor)) state.drawFillColor = savedStyle.fillColor;
      if (savedStyle.fillSynced !== undefined) state.drawFillSynced = Boolean(savedStyle.fillSynced);
      if (savedStyle.midline !== undefined) state.drawMidline = Boolean(savedStyle.midline);
      if (savedStyle.extendRight !== undefined) state.drawExtendRight = Boolean(savedStyle.extendRight);
      if (savedStyle.showLabels !== undefined) state.drawShowLabels = Boolean(savedStyle.showLabels);
      if (savedStyle.tpColor) state.drawPosTpColor = savedStyle.tpColor;
      if (savedStyle.slColor) state.drawPosSlColor = savedStyle.slColor;
    }
    const savedFib = JSON.parse(localStorage.getItem(DRAW_FIB_KEY) || "null");
    if (savedFib && typeof savedFib === "object") {
      if (Array.isArray(savedFib.levels) && savedFib.levels.length) state.fibLevels = cloneFibLevels(savedFib.levels);
      if (savedFib.showBg !== undefined) state.fibShowBg = Boolean(savedFib.showBg);
      if (savedFib.showPrices !== undefined) state.fibShowPrices = Boolean(savedFib.showPrices);
      if (savedFib.showTrendline !== undefined) state.fibShowTrendline = Boolean(savedFib.showTrendline);
      if (savedFib.reverse !== undefined) state.fibReverse = Boolean(savedFib.reverse);
      if (savedFib.fillOpacity !== undefined) state.fibFillOpacity = Math.max(0, Math.min(100, Number(savedFib.fillOpacity)));
    }
    syncDrawFillColorUi(state.drawFillSynced ? state.drawColor : state.drawFillColor);
    syncDrawStyleUi(state.drawWidth, state.drawLineStyle, state.drawFillOpacity, state.drawLineOpacity);
    renderFibLevelsEditor();
  } catch (_) {}

  function attachDrawingHandlers(chartKey) {
    const wrap = chartWrap;
    const canvas = overlayCanvas;
    let draftDownScreen = null;
    let touchHoldTimer = null;

    canvas.addEventListener("pointerdown", (e) => {
      if (state.drawTool === "cursor") return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const meta = getTargetMeta(chartKey);
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      if (x < meta.leftX || x > meta.rightX || y < 0 || y > meta.plotH) return;
      const oscScale = chartKey === "osc" ? (state.oscMode === "cci" ? "cci" : "rsi") : undefined;
      const val = meta.getSeries(oscScale).coordinateToPrice(y);
      const tSec = xToDataTime(meta, x);
      if (val === null || !Number.isFinite(val)) return;

      e.preventDefault(); e.stopPropagation();
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}

      if (state.drawTool === "hline") {
        const newLine = { id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: "hline", color: state.drawColor, lineOpacity: state.drawLineOpacity, lineWidth: state.drawWidth, lineStyle: state.drawLineStyle, showLabels: state.drawShowLabels, value: roundDrawVal(chartKey, val), oscScale };
        state.drawings.push(newLine); state.selectedDrawId = newLine.id; saveDrawings(); setDrawTool("cursor");
        return;
      }
      if (tSec === null) return;
      if (state.drawTool === "text") {
        const txt = window.prompt("Текст заметки на графике:", `${state.symbol} уровень`);
        if (txt && txt.trim()) {
          const noteObj = { id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: "text", color: state.drawColor, lineWidth: state.drawWidth, lineOpacity: state.drawLineOpacity, text: txt.trim().slice(0, 60), p1: { time: tSec, value: roundDrawVal(chartKey, val) }, oscScale };
          state.drawings.push(noteObj); state.selectedDrawId = noteObj.id; saveDrawings();
        }
        setDrawTool("cursor");
        return;
      }
      if (state.drawTool === "long" || state.drawTool === "short") {
        const isLong = state.drawTool === "long";
        const stepSec = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;
        const atr = chartKey === "btc" ? Number(state.snapshot?.structure?.atr || (val * 0.02)) : 6.0;
        const risk = Math.max(atr * 1.15, Math.abs(val) * 0.012);
        const reward = risk * 2.0;
        const posObj = {
          id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: state.drawTool,
          color: isLong ? state.drawPosTpColor : state.drawPosSlColor, tpColor: state.drawPosTpColor, slColor: state.drawPosSlColor,
          lineOpacity: state.drawLineOpacity, lineWidth: state.drawWidth, lineStyle: state.drawLineStyle, fillOpacity: state.drawFillOpacity, showLabels: state.drawShowLabels,
          oscScale, t1: tSec, t2: tSec + stepSec * 14,
          entry: roundDrawVal(chartKey, val), tp: roundDrawVal(chartKey, isLong ? val + reward : val - reward), sl: roundDrawVal(chartKey, isLong ? val - risk : val + risk),
        };
        state.drawings.push(posObj); state.selectedDrawId = posObj.id; saveDrawings(); setDrawTool("cursor");
        return;
      }
      if (state.drawTool === "brush") {
        draftDownScreen = { x, y, lastX: x, lastY: y };
        draftDrawing = { id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: "brush", color: state.drawColor, lineOpacity: state.drawLineOpacity, lineWidth: state.drawWidth, lineStyle: state.drawLineStyle, oscScale, pts: [{ time: tSec, value: roundDrawVal(chartKey, val) }] };
        scheduleOverlayDraw();
        return;
      }
      if (!draftDrawing) {
        draftDownScreen = { x, y };
        const fillCol = state.drawFillSynced ? state.drawColor : state.drawFillColor;
        draftDrawing = {
          id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: state.drawTool,
          color: state.drawColor, fillColor: fillCol, customFillColor: !state.drawFillSynced,
          lineOpacity: state.drawLineOpacity, lineWidth: state.drawWidth, lineStyle: state.drawLineStyle, fillOpacity: state.drawFillOpacity,
          showMidline: state.drawMidline, extendRight: state.drawExtendRight, showLabels: state.drawShowLabels,
          ...(state.drawTool === "fib" ? {
            lineWidth: 1, fillOpacity: state.fibFillOpacity, fibLevels: cloneFibLevels(state.fibLevels),
            fibShowBg: state.fibShowBg, fibShowPrices: state.fibShowPrices, fibShowTrendline: state.fibShowTrendline, fibReverse: state.fibReverse,
          } : {}),
          oscScale, p1: { time: tSec, value: roundDrawVal(chartKey, val) }, p2: { time: tSec, value: roundDrawVal(chartKey, val) },
        };
      } else if (draftDrawing.chart === chartKey) {
        draftDrawing.p2 = { time: tSec, value: roundDrawVal(chartKey, val) };
        state.drawings.push(draftDrawing); state.selectedDrawId = draftDrawing.id; draftDrawing = null; draftDownScreen = null;
        saveDrawings(); setDrawTool("cursor");
      }
      scheduleOverlayDraw();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!draftDrawing || draftDrawing.chart !== chartKey) return;
      e.preventDefault();
      const meta = getTargetMeta(chartKey);
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(meta.leftX, Math.min(meta.rightX, e.clientX - rect.left));
      const y = Math.max(0, Math.min(meta.plotH, e.clientY - rect.top));
      const val = meta.getSeries(draftDrawing.oscScale).coordinateToPrice(y);
      const tSec = xToDataTime(meta, x);
      if (val !== null && tSec !== null) {
        if (draftDrawing.type === "brush") {
          if (draftDownScreen && Math.hypot(x - draftDownScreen.lastX, y - draftDownScreen.lastY) < 3.5) return;
          if (draftDownScreen) { draftDownScreen.lastX = x; draftDownScreen.lastY = y; }
          if (draftDrawing.pts.length < 400) draftDrawing.pts.push({ time: tSec, value: roundDrawVal(chartKey, val) });
        } else {
          draftDrawing.p2 = { time: tSec, value: roundDrawVal(chartKey, val) };
        }
        scheduleOverlayDraw();
      }
    });

    canvas.addEventListener("pointerup", (e) => {
      if (!draftDrawing || draftDrawing.chart !== chartKey || !draftDownScreen) return;
      const rect = canvas.getBoundingClientRect();
      const dist = Math.hypot((e.clientX - rect.left) - draftDownScreen.x, (e.clientY - rect.top) - draftDownScreen.y);
      draftDownScreen = null;
      if (draftDrawing.type === "brush") {
        if (draftDrawing.pts.length >= 2) { state.drawings.push(draftDrawing); state.selectedDrawId = draftDrawing.id; saveDrawings(); }
        draftDrawing = null; setDrawTool("cursor"); return;
      }
      if (dist >= 18) {
        state.drawings.push(draftDrawing); state.selectedDrawId = draftDrawing.id; draftDrawing = null; saveDrawings(); setDrawTool("cursor");
      }
    });

    function beginLineDrag(targetDrawing, dragPart, startClientX, startClientY, activePointerId, isTouchDrag) {
      setChartInteractionLocked(true);
      wrap.classList.add("line-dragging");
      if (isTouchDrag) { try { navigator.vibrate?.(25); } catch (_) {} showLockBadge(true, "✏️ Двигайте линию (отпустите для сохранения)"); }
      const rect0 = wrap.getBoundingClientRect();
      const meta0 = getTargetMeta(chartKey);
      const startVal = meta0.getSeries(targetDrawing.oscScale).coordinateToPrice(startClientY - rect0.top);
      const startTime = xToDataTime(meta0, startClientX - rect0.left);
      draggingHandle = {
        id: targetDrawing.id, chartKey, part: dragPart, pointerId: activePointerId, startVal, startTime,
        origP1: targetDrawing.p1 ? { ...targetDrawing.p1 } : null,
        origP2: targetDrawing.p2 ? { ...targetDrawing.p2 } : null,
        origPts: Array.isArray(targetDrawing.pts) ? targetDrawing.pts.map((pt) => ({ ...pt })) : null,
        origPos: (targetDrawing.type === "long" || targetDrawing.type === "short") ? { t1: targetDrawing.t1, t2: targetDrawing.t2, entry: targetDrawing.entry, tp: targetDrawing.tp, sl: targetDrawing.sl } : null,
      };

      const onDragMove = (ev) => {
        if (!draggingHandle || (ev.pointerId !== undefined && ev.pointerId !== draggingHandle.pointerId)) return;
        ev.preventDefault();
        const dObj = state.drawings.find((it) => it.id === draggingHandle.id);
        if (!dObj) return;
        const meta = getTargetMeta(draggingHandle.chartKey);
        const r = wrap.getBoundingClientRect();
        const v = meta.getSeries(dObj.oscScale).coordinateToPrice(ev.clientY - r.top);
        if (v === null || !Number.isFinite(v)) return;
        const t = xToDataTime(meta, ev.clientX - r.left);
        if (draggingHandle.part === "hline") {
          dObj.value = roundDrawVal(draggingHandle.chartKey, v);
        } else if (dObj.type === "brush" && draggingHandle.origPts) {
          const dVal = draggingHandle.startVal !== null ? (v - draggingHandle.startVal) : 0;
          const dTime = (t !== null && draggingHandle.startTime !== null) ? (t - draggingHandle.startTime) : 0;
          dObj.pts = draggingHandle.origPts.map((pt) => ({ time: pt.time + dTime, value: roundDrawVal(draggingHandle.chartKey, pt.value + dVal) }));
        } else if ((dObj.type === "long" || dObj.type === "short") && draggingHandle.origPos) {
          const op = draggingHandle.origPos, isLong = dObj.type === "long";
          if (draggingHandle.part === "tp") dObj.tp = roundDrawVal(draggingHandle.chartKey, isLong ? Math.max(dObj.entry, v) : Math.min(dObj.entry, v));
          else if (draggingHandle.part === "sl") dObj.sl = roundDrawVal(draggingHandle.chartKey, isLong ? Math.min(dObj.entry, v) : Math.max(dObj.entry, v));
          else if (draggingHandle.part === "entry") dObj.entry = roundDrawVal(draggingHandle.chartKey, isLong ? Math.max(dObj.sl, Math.min(dObj.tp, v)) : Math.max(dObj.tp, Math.min(dObj.sl, v)));
          else if (draggingHandle.part === "width" && t !== null) dObj.t2 = Math.max(dObj.t1 + (TF_SEC_MAP[state.loadedTf || state.tf] || 86400) * 2, t);
          else if (draggingHandle.part === "body") {
            const dVal = draggingHandle.startVal !== null ? (v - draggingHandle.startVal) : 0;
            const dTime = (t !== null && draggingHandle.startTime !== null) ? (t - draggingHandle.startTime) : 0;
            dObj.t1 = op.t1 + dTime; dObj.t2 = op.t2 + dTime;
            dObj.entry = roundDrawVal(draggingHandle.chartKey, op.entry + dVal); dObj.tp = roundDrawVal(draggingHandle.chartKey, op.tp + dVal); dObj.sl = roundDrawVal(draggingHandle.chartKey, op.sl + dVal);
          }
        } else if (draggingHandle.part === "body" && draggingHandle.origP1 && draggingHandle.origP2) {
          const dVal = draggingHandle.startVal !== null ? (v - draggingHandle.startVal) : 0;
          const dTime = (t !== null && draggingHandle.startTime !== null) ? (t - draggingHandle.startTime) : 0;
          dObj.p1 = { time: draggingHandle.origP1.time + dTime, value: roundDrawVal(draggingHandle.chartKey, draggingHandle.origP1.value + dVal) };
          dObj.p2 = { time: draggingHandle.origP2.time + dTime, value: roundDrawVal(draggingHandle.chartKey, draggingHandle.origP2.value + dVal) };
        } else if (t !== null) {
          dObj[draggingHandle.part] = { time: t, value: roundDrawVal(draggingHandle.chartKey, v) };
        }
        scheduleOverlayDraw();
      };
      const onDragUp = (ev) => {
        if (draggingHandle && ev && ev.pointerId !== undefined && ev.pointerId !== draggingHandle.pointerId) return;
        draggingHandle = null;
        wrap.classList.remove("line-dragging");
        setChartInteractionLocked(state.drawTool !== "cursor");
        if (state.drawTool === "cursor") showLockBadge(false);
        window.removeEventListener("pointermove", onDragMove);
        window.removeEventListener("pointerup", onDragUp);
        window.removeEventListener("pointercancel", onDragUp);
        saveDrawings(); scheduleOverlayDraw();
      };
      window.addEventListener("pointermove", onDragMove, { passive: false });
      window.addEventListener("pointerup", onDragUp);
      window.addEventListener("pointercancel", onDragUp);
    }

    wrap.addEventListener("touchmove", (e) => {
      if (draggingHandle && draggingHandle.chartKey === chartKey) { e.preventDefault(); e.stopPropagation(); }
    }, { passive: false, capture: true });
    wrap.addEventListener("contextmenu", (e) => {
      if (draggingHandle || touchHoldTimer || state.drawTool !== "cursor") e.preventDefault();
    });

    wrap.addEventListener("pointerdown", (e) => {
      if (e.target && e.target.closest("#draw-floating-bar, #draw-lock-badge, #chart-next-event-pill, #chart-regime-pill, #chart-magnets-pill, #event-tooltip")) return;
      if (state.drawTool !== "cursor") return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (touchHoldTimer) { clearTimeout(touchHoldTimer); touchHoldTimer = null; }
      const rect = wrap.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const isTouch = e.pointerType === "touch" || e.pointerType === "pen";
      const hit = hitTestDrawings(chartKey, x, y, isTouch);
      if (!hit) {
        if (state.selectedDrawId) { state.selectedDrawId = null; updateDrawButtons(); scheduleOverlayDraw(); }
        return;
      }
      let targetDrawing = hit.d, dragPart = hit.part;
      if (isTouch) {
        const downX = e.clientX, downY = e.clientY, pid = e.pointerId;
        let latestX = downX, latestY = downY;
        const cancelHold = () => {
          if (touchHoldTimer) { clearTimeout(touchHoldTimer); touchHoldTimer = null; }
          window.removeEventListener("pointermove", onWaitMove); window.removeEventListener("pointerup", cancelHold); window.removeEventListener("pointercancel", cancelHold);
        };
        const onWaitMove = (mv) => {
          if (mv.pointerId !== pid) return;
          latestX = mv.clientX; latestY = mv.clientY;
          if (Math.hypot(mv.clientX - downX, mv.clientY - downY) > 10) cancelHold();
        };
        window.addEventListener("pointermove", onWaitMove, { passive: true });
        window.addEventListener("pointerup", cancelHold);
        window.addEventListener("pointercancel", cancelHold);
        touchHoldTimer = setTimeout(() => {
          touchHoldTimer = null; cancelHold();
          state.selectedDrawId = targetDrawing.id; updateDrawButtons(); scheduleOverlayDraw();
          beginLineDrag(targetDrawing, dragPart, latestX, latestY, pid, true);
        }, 350);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (hit.part === "body" || hit.part === "hline")) {
        const cloned = cloneDrawing(hit.d, 0);
        if (cloned) targetDrawing = cloned;
      } else {
        state.selectedDrawId = targetDrawing.id; updateDrawButtons(); scheduleOverlayDraw();
      }
      if (["p1", "p2", "hline", "body", "tp", "sl", "entry", "width"].includes(dragPart)) {
        e.preventDefault(); e.stopPropagation();
        beginLineDrag(targetDrawing, dragPart, e.clientX, e.clientY, e.pointerId, false);
      }
    }, true);
  }

  attachDrawingHandlers("btc");
  updateDrawButtons();

  // ------------------------------------------------------------------
  // Renderers: Topbar, Subcharts, Bottom Grid, Catalysts & News Feed
  // ------------------------------------------------------------------
  function flashPrice(el, newVal, prevVal) {
    if (!newVal || !prevVal || newVal === prevVal) return;
    el.style.color = newVal > prevVal ? "#34d399" : "#f87171";
    clearTimeout(el._flashTimer);
    el._flashTimer = setTimeout(() => { el.style.color = ""; }, 300);
  }

  function renderZonesList(zones) {
    $("zones-count").textContent = `${zones.length} зон`;
    const list = $("zones-list");
    if (!zones.length) {
      list.innerHTML = `<div class="empty-msg">Определяем зоны поддержки и сопротивления...</div>`;
      return;
    }
    const hash = zones.map((z) => `${z.id}:${z.dist_pct}:${z.in_zone}:${z.strength}`).join("|");
    if (hash === state.lastZonesHash) return;
    state.lastZonesHash = hash;

    list.innerHTML = zones.map((z) => {
      const distTxt = `${z.dist_pct >= 0 ? "+" : ""}${z.dist_pct.toFixed(2)}%`;
      return `
        <div class="zone-item ${z.type} ${z.in_zone ? "active-now" : ""}">
          <div class="zone-top">
            <span class="zone-range">${fmtPrice(z.low)} — ${fmtPrice(z.high)}</span>
            <div class="zone-badges">
              ${z.in_zone ? `<span class="z-pill now">ЦЕНА ЗДЕСЬ</span>` : ""}
              <span class="z-pill ${z.type}">${escapeHtml(z.type_ru)}</span>
              <span class="z-pill strength">Сила ${z.strength}%</span>
            </div>
          </div>
          <div class="zone-meta">
            <span>${escapeHtml(z.source)} • До зоны: ${distTxt}</span>
            <span>Объём VP: ${z.vp_pct || 0}%</span>
          </div>
          <div class="zone-flow-line ${z.type === "support" ? "bullish" : "bearish"}">${escapeHtml(z.status_label || "")}</div>
        </div>
      `;
    }).join("");
  }

  function renderEpsAndRatings(profile) {
    const el = $("eps-ratings-list");
    const badge = $("eps-count-badge");
    if (!el) return;
    if (!profile || profile.is_index) {
      if (badge) badge.textContent = "Индекс";
      el.innerHTML = `<div class="empty-msg">Для рыночного индекса квартальные отчёты EPS и рейтинги банков не применяются. Выберите любую акцию (например NVDA, AAPL, MSFT).</div>`;
      return;
    }

    const eh = profile.earnings_history || [];
    const ra = profile.rating_actions || [];
    if (badge) badge.textContent = `${eh.length} отч. / ${ra.length} рейт.`;

    if (!eh.length && !ra.length) {
      el.innerHTML = `<div class="empty-msg">Нет данных EPS и пересмотров рейтингов для ${escapeHtml(state.symbol)}.</div>`;
      return;
    }

    const cards = [];
    for (const q of eh.slice(0, 4)) {
      const beat = q.beat;
      const surpStr = `${q.surprise_pct >= 0 ? "+" : ""}${q.surprise_pct.toFixed(1)}%`;
      cards.push(`
        <div class="eps-item ${beat ? "beat" : "miss"}">
          <div class="eps-top">
            <span>Отчёт ${escapeHtml(q.date)}</span>
            <span class="${beat ? "bull-text" : "bear-text"}">EPS $${q.eps_actual.toFixed(2)} (${surpStr})</span>
          </div>
          <div class="eps-sub">
            <span>Прогноз Уолл-Стрит: ${q.eps_estimate !== null ? `$${q.eps_estimate.toFixed(2)}` : "—"}</span>
            <span>${beat ? "Выше прогноза ↑" : "Ниже прогноза ↓"}</span>
          </div>
        </div>
      `);
    }
    for (const r of ra.slice(0, 6)) {
      const ptStr = r.pt_current ? `Цель $${r.pt_current}${r.pt_prior ? ` (было $${r.pt_prior})` : ""}` : "";
      cards.push(`
        <div class="eps-item rating">
          <div class="eps-top">
            <span>★ ${escapeHtml(r.firm)}</span>
            <span>${escapeHtml(r.to_grade || r.pt_action || "Рейтинг")}</span>
          </div>
          <div class="eps-sub">
            <span>${escapeHtml(r.pt_action || r.action || "")} ${escapeHtml(ptStr)}</span>
            <span class="mono">${fmtDateFull(r.time)}</span>
          </div>
        </div>
      `);
    }
    el.innerHTML = cards.join("");
  }

  function renderRsChart(rs) {
    if (!rs) return;
    state.rsBench = rs.bench_symbol || state.rsBench;
    if ($("rs-stock-lbl")) $("rs-stock-lbl").textContent = `${state.symbol} (%)`;
    if ($("rs-bench-lbl")) $("rs-bench-lbl").textContent = `${rs.bench_name || "Индекс"} (%)`;
    const pill = $("rs-div-pill");
    if (pill) {
      pill.textContent = rs.label || "—";
      pill.className = `oi-div-pill ${rs.status === "leader" || rs.status === "outperform" ? "confirm_bull" : (rs.status === "laggard" || rs.status === "underperform" ? "div_bear_squeeze" : "neutral")}`;
    }
    $("rs-bench-group")?.querySelectorAll("button[data-rsb]").forEach((b) => {
      b.classList.toggle("active", b.dataset.rsb === state.rsBench);
    });
    $("rs-range-group")?.querySelectorAll("button[data-rsr]").forEach((b) => {
      b.classList.toggle("active", b.dataset.rsr === state.rsRange);
    });
    const pts = rs.points || [];
    rsTimesArr = pts.map((p) => Number(p.time)).filter((t) => Number.isFinite(t));
    if (pts.length) {
      rsStockSeries.setData(pts.map((p) => ({ time: p.time, value: p.stock_pct })));
      rsBenchSeries.setData(pts.map((p) => ({ time: p.time, value: p.bench_pct })));
      rsChart.timeScale().fitContent();
      const curMain = chart.timeScale().getVisibleLogicalRange();
      if (curMain) syncAllExtraChartsFromMain(curMain, null);
    } else {
      rsStockSeries.setData([]);
      rsBenchSeries.setData([]);
    }
  }

  function renderVixChart(vixData) {
    if (!vixData) return;
    const vLast = Number(vixData.vix_last || 0);
    const vChg = Number(vixData.vix_chg_pct || 0);
    const vp = $("vix-pill");
    if (vp) {
      vp.textContent = vLast > 0 ? `VIX: ${vLast.toFixed(2)} (${vChg >= 0 ? "+" : ""}${vChg.toFixed(1)}%) • ${vixData.vix_regime}` : "VIX: —";
      vp.className = `liq-pill ${vLast >= 25 ? "short" : vLast > 0 && vLast < 16 ? "long" : "neutral"}`;
    }

    const fg = vixData.fear_greed || {};
    const fgp = $("fg-pill");
    if (fgp) {
      fgp.textContent = fg.score ? `Fear & Greed: ${Math.round(fg.score)} (${fg.rating_ru || fg.rating_en})` : "Fear & Greed: —";
      fgp.className = `liq-pill ${fg.score <= 35 ? "short" : fg.score >= 60 ? "long" : "neutral"}`;
    }

    const subEl = $("fg-sub-pills");
    if (subEl) {
      const chips = [];
      if (fg.put_call) chips.push(`<span class="fg-sub-chip">Put/Call: ${fg.put_call.score}</span>`);
      if (fg.momentum) chips.push(`<span class="fg-sub-chip">Импульс: ${fg.momentum.score}</span>`);
      if (fg.junk_bond) chips.push(`<span class="fg-sub-chip">Junk Bonds: ${fg.junk_bond.score}</span>`);
      subEl.innerHTML = chips.join("");
    }

    const isFg = state.vixMode === "fg";
    vixAreaSeries.applyOptions({ visible: !isFg });
    vixPriceSeries.applyOptions({ visible: !isFg });
    fgSeries.applyOptions({ visible: isFg });
    vixChart.applyOptions({ leftPriceScale: { visible: false } });

    if (isFg) {
      const hist = fg.history || [];
      vixTimesArr = hist.map((p) => Number(p.time)).filter((t) => Number.isFinite(t));
      if (hist.length) {
        fgSeries.setData(hist.map((p) => ({ time: p.time, value: p.value })));
        vixChart.timeScale().fitContent();
        const curMain = chart.timeScale().getVisibleLogicalRange();
        if (curMain) syncAllExtraChartsFromMain(curMain, null);
      } else {
        fgSeries.setData([]);
      }
    } else {
      const pts = vixData.vix_points || [];
      vixTimesArr = pts.map((p) => Number(p.time)).filter((t) => Number.isFinite(t));
      if (pts.length) {
        vixAreaSeries.setData(pts.map((p) => ({ time: p.time, value: p.vix })));
        vixPriceSeries.setData(pts.filter((p) => p.price > 0).map((p) => ({ time: p.time, value: p.price })));
        vixChart.timeScale().fitContent();
        const curMain = chart.timeScale().getVisibleLogicalRange();
        if (curMain) syncAllExtraChartsFromMain(curMain, null);
      } else {
        vixAreaSeries.setData([]);
        vixPriceSeries.setData([]);
      }
    }
  }

  function renderInstAndVolChart(profile, volFlow) {
    const p = profile || {};
    const vf = volFlow || {};
    if ($("vol-flow-pill")) {
      $("vol-flow-pill").textContent = vf.label || "—";
      $("vol-flow-pill").className = `fr-live-pill ${vf.status === "acc" ? "pos" : vf.status === "dist" ? "neg" : ""}`;
    }
    if ($("inst-own-pill")) {
      $("inst-own-pill").textContent = p.institutions_pct ? `Фонды: ${p.institutions_pct}%${p.institutions_count ? ` (${p.institutions_count})` : ""}` : "Фонды: —";
    }
    if ($("short-int-pill")) {
      $("short-int-pill").textContent = p.short_pct_float ? `Short Float: ${p.short_pct_float}%` : "Short Float: —";
    }
    if ($("target-px-pill")) {
      const cur = state.lastPrice || 0;
      const up = p.target_mean && cur > 0 ? ((p.target_mean - cur) / cur) * 100 : null;
      $("target-px-pill").textContent = p.target_mean ? `Цель Уолл-Стрит: $${p.target_mean}${up !== null ? ` (${up >= 0 ? "+" : ""}${up.toFixed(0)}%)` : ""}` : "Цель: —";
    }

    const rc = p.rec_counts || {};
    const buyC = (rc.strongBuy || 0) + (rc.buy || 0);
    const holdC = rc.hold || 0;
    const sellC = (rc.sell || 0) + (rc.strongSell || 0);
    const tot = buyC + holdC + sellC;
    if ($("cons-total")) $("cons-total").textContent = String(tot);
    if (tot > 0) {
      if ($("cons-buy-bar")) $("cons-buy-bar").style.width = `${(buyC / tot) * 100}%`;
      if ($("cons-hold-bar")) $("cons-hold-bar").style.width = `${(holdC / tot) * 100}%`;
      if ($("cons-sell-bar")) $("cons-sell-bar").style.width = `${(sellC / tot) * 100}%`;
    }
    if ($("cons-buy-txt")) $("cons-buy-txt").textContent = `Buy: ${buyC}`;
    if ($("cons-hold-txt")) $("cons-hold-txt").textContent = `Hold: ${holdC}`;
    if ($("cons-sell-txt")) $("cons-sell-txt").textContent = `Sell: ${sellC}`;

    if ($("insiders-val")) $("insiders-val").textContent = p.insiders_pct ? `${p.insiders_pct}%` : "—";
    if ($("short-ratio-val")) $("short-ratio-val").textContent = p.short_ratio ? `${p.short_ratio} дн.` : "—";
    if ($("beta-val")) $("beta-val").textContent = p.beta !== null && p.beta !== undefined ? String(p.beta) : "—";
    if ($("sector-val")) $("sector-val").textContent = p.sector || "—";

    const pts = vf.points || [];
    volTimesArr = pts.map((pt) => Number(pt.time)).filter((t) => Number.isFinite(t));
    if (pts.length) {
      volFlowHistSeries.setData(pts.map((pt) => ({
        time: pt.time,
        value: pt.volume,
        color: pt.up ? hexToRgba(theme.bull, pt.ratio >= 1.25 ? 0.88 : 0.45) : hexToRgba(theme.bear, pt.ratio >= 1.25 ? 0.88 : 0.45),
      })));
      volPriceSeries.setData(pts.map((pt) => ({ time: pt.time, value: pt.price })));
      volChart.timeScale().fitContent();
      const curMain = chart.timeScale().getVisibleLogicalRange();
      if (curMain) syncAllExtraChartsFromMain(curMain, null);
    } else {
      volFlowHistSeries.setData([]);
      volPriceSeries.setData([]);
    }
  }

  function renderCatalysts(timeline) {
    const listEl = $("catalysts-list");
    const cntEl = $("catalysts-count");
    const badgeEl = $("news-upcoming-badge");
    if (!listEl) return;
    const upcoming = timeline?.upcoming || [];
    if (cntEl) cntEl.textContent = String(upcoming.length);
    if (badgeEl) { badgeEl.textContent = String(upcoming.length); badgeEl.classList.toggle("hidden", upcoming.length === 0); }

    if (!upcoming.length) {
      listEl.innerHTML = `<div class="empty-msg">Предстоящих событий пока нет.</div>`;
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    // Update floating top-right Next Event countdown pill on main chart
    const nextPill = $("chart-next-event-pill");
    if (nextPill) {
      const nextEv = upcoming.find((e) => e.time >= nowSec - 3600) || upcoming[0];
      if (nextEv) {
        const diffSec = Math.max(0, nextEv.time - nowSec);
        const d = Math.floor(diffSec / 86400);
        const h = Math.floor((diffSec % 86400) / 3600);
        const cdTxt = d > 0 ? `через ${d}д ${h}ч` : h > 0 ? `через ${h}ч` : "сегодня";
        const shortNm = nextEv.short_label || nextEv.title.slice(0, 22);
        nextPill.textContent = `⏱ ${cdTxt} · ${shortNm}`;
        nextPill.dataset.evid = nextEv.id;
        nextPill.classList.remove("hidden");
      } else {
        nextPill.classList.add("hidden");
      }
    }

    listEl.innerHTML = upcoming.slice(0, 6).map((ev) => {
      const days = Math.max(0, Math.ceil((ev.time - nowSec) / 86400));
      const dayTxt = days === 0 ? "Сегодня" : days === 1 ? "Завтра" : `Через ${days}д`;
      return `
        <button type="button" class="cat-tile" data-evid="${escapeHtml(ev.id)}">
          <div class="cat-tile-top">
            <span>${escapeHtml(ev.impact_ru)}</span>
            <span class="cat-days">${dayTxt}</span>
          </div>
          <div class="cat-tile-title">${escapeHtml(ev.title)}</div>
          <div class="cat-tile-sub">${escapeHtml(ev.date_str)} • ${escapeHtml(ev.summary || ev.source)}</div>
        </button>
      `;
    }).join("");
  }

  function openNewsDrawer(open) {
    $("news-backdrop")?.classList.toggle("is-open", open);
    $("news-drawer")?.classList.toggle("is-open", open);
    if (open) {
      openThemeDrawer(false); openAlertsDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openCoinDrawer(false);
      renderNewsList(state.snapshot?.timeline);
    }
  }

  function renderNewsList(timeline) {
    const listEl = $("news-list");
    const drawerListEl = $("news-drawer-list");
    if (!listEl && !drawerListEl) return;
    if ($("news-drawer-sub")) $("news-drawer-sub").textContent = `События, отчёты, ФРС и геополитика по ${state.symbol}`;
    if ($("news-drawer-stock-tab")) $("news-drawer-stock-tab").textContent = state.symbol;
    if ($("news-on-chart-drawer")) $("news-on-chart-drawer").checked = Boolean(state.layers.newsMarkers || state.layers.futureEvents);

    const allItems = timeline?.items || [];
    let filtered = allItems;
    if (state.newsFilter === "stock") {
      filtered = allItems.filter((it) => !it.is_future && it.scope === "stock");
    } else if (state.newsFilter === "macro") {
      filtered = allItems.filter((it) => !it.is_future && (it.scope === "macro" || it.category === "macro" || it.category === "geopolitics"));
    } else if (state.newsFilter === "upcoming") {
      filtered = (timeline?.upcoming || []);
    }

    const htmlStr = !filtered.length
      ? `<div class="empty-msg">Нет событий в этом фильтре.</div>`
      : filtered.slice(0, 80).map((it) => {
          const cls = eventBadgeClass(it);
          const isFocus = it.id === state.focusedEventId;
          const linkHtml = it.url ? `<a class="news-link" href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">Читать ↗</a>` : `<span>Нажмите → на график</span>`;
          return `
            <div class="news-item ${cls} ${isFocus ? "focused" : ""}" data-evid="${escapeHtml(it.id)}">
              <div class="news-item-top">
                <span class="news-badge ${cls}">${escapeHtml(it.impact_ru || "Новость")}${it.is_future ? " • Впереди" : ""}</span>
                <span class="news-date mono">${escapeHtml(it.date_str || fmtDateFull(it.time))}</span>
              </div>
              <div class="news-title">${escapeHtml(it.title)}</div>
              ${it.summary ? `<div class="news-summary">${escapeHtml(it.summary)}</div>` : ""}
              <div class="news-foot">
                <span>${escapeHtml(it.source || "")}</span>
                ${linkHtml}
              </div>
            </div>
          `;
        }).join("");

    if (listEl) listEl.innerHTML = htmlStr;
    if (drawerListEl) drawerListEl.innerHTML = htmlStr;
  }

  function setNewsFilterSync(filt) {
    state.newsFilter = filt || "all";
    for (const gid of ["news-filter-group", "news-drawer-filters"]) {
      $(gid)?.querySelectorAll("button[data-nfilt]").forEach((b) => b.classList.toggle("active", b.dataset.nfilt === state.newsFilter));
    }
    renderNewsList(state.snapshot?.timeline);
    scheduleOverlayDraw();
  }

  $("btn-news-close")?.addEventListener("click", () => openNewsDrawer(false));
  $("news-backdrop")?.addEventListener("click", () => openNewsDrawer(false));
  $("news-drawer-filters")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-nfilt]");
    if (btn) setNewsFilterSync(btn.dataset.nfilt);
  });
  $("news-on-chart-drawer")?.addEventListener("change", (e) => {
    const on = Boolean(e.target.checked);
    state.layers.newsMarkers = on;
    state.layers.futureEvents = on;
    saveLayersState(); syncLayerCheckboxes(); scheduleOverlayDraw();
  });
  $("btn-news-refresh-drawer")?.addEventListener("click", () => $("btn-news-refresh")?.click());
  $("news-drawer-list")?.addEventListener("click", (e) => {
    if (e.target.closest("a.news-link")) return;
    const card = e.target.closest(".news-item[data-evid]");
    if (!card) return;
    const all = state.snapshot?.timeline?.items || [];
    const ev = all.find((x) => x.id === card.dataset.evid);
    if (ev) {
      openNewsDrawer(false);
      jumpToEventOnChart(ev);
      renderNewsList(state.snapshot?.timeline);
    }
  });

  function focusNewsCardInList(evId) {
    const allItems = state.snapshot?.timeline?.items || [];
    const found = allItems.find((x) => x.id === evId);
    if (found && state.newsFilter !== "all") {
      // Ensure the right tab is active so the card is visible
      const targetTab = found.is_future ? "upcoming" : (found.scope === "macro" ? "macro" : "stock");
      if (state.newsFilter !== targetTab) {
        state.newsFilter = "all";
        $("news-filter-group")?.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.nfilt === "all"));
      }
    }
    renderNewsList(state.snapshot?.timeline);
    const el = document.querySelector(`#news-list .news-item[data-evid="${CSS.escape(evId)}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  $("catalysts-list")?.addEventListener("click", (e) => {
    const tile = e.target.closest(".cat-tile[data-evid]");
    if (!tile) return;
    const ev = (state.snapshot?.timeline?.upcoming || []).find((x) => x.id === tile.dataset.evid);
    if (ev) {
      jumpToEventOnChart(ev);
      focusNewsCardInList(ev.id);
    }
  });

  $("news-list")?.addEventListener("click", (e) => {
    if (e.target.closest("a.news-link")) return;
    const card = e.target.closest(".news-item[data-evid]");
    if (!card) return;
    const all = state.snapshot?.timeline?.items || [];
    const ev = all.find((x) => x.id === card.dataset.evid);
    if (ev) {
      jumpToEventOnChart(ev);
      renderNewsList(state.snapshot?.timeline);
    }
  });

  $("news-filter-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-nfilt]");
    if (btn) setNewsFilterSync(btn.dataset.nfilt);
  });

  $("btn-news-refresh")?.addEventListener("click", async () => {
    const btn = $("btn-news-refresh");
    if (btn) btn.disabled = true;
    try {
      const resp = await fetch(`/api/news?market=${encodeURIComponent(state.market)}&symbol=${encodeURIComponent(state.symbol)}&force=1`);
      if (resp.ok && state.snapshot) {
        state.snapshot.timeline = await resp.json();
        renderCatalysts(state.snapshot.timeline);
        renderNewsList(state.snapshot.timeline);
        scheduleOverlayDraw();
        showPwaToast("Лента новостей и календарь обновлены");
      }
    } catch (_) {
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // ------------------------------------------------------------------
  // Shared Live UI Updater (Snapshot + Tick)
  // ------------------------------------------------------------------
  function renderTelemetryAndPanels(snap) {
    const st = snap.status || {};
    const connEl = $("conn-status");
    const connTxt = $("conn-text");
    if (connEl && connTxt) {
      connEl.className = "conn-status live";
      connTxt.textContent = st.latency_ms > 0 ? `${st.latency_ms} мс` : "LIVE";
    }

    const q = snap.quote || {};
    if ($("brand-co-name")) $("brand-co-name").textContent = q.name || state.symbol;

    const pxEl = $("stock-price");
    if (pxEl) {
      pxEl.textContent = fmtPrice(q.price);
      flashPrice(pxEl, q.price, state.lastPrice);
      state.lastPrice = q.price || state.lastPrice;
    }

    const chgEl = $("stock-change");
    if (chgEl) {
      const chg = Number(q.change_pct || 0);
      chgEl.textContent = `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`;
      chgEl.className = `change-pill ${chg >= 0 ? "up" : "down"}`;
    }

    const sessEl = $("session-pill");
    if (sessEl) {
      const ms = String(q.market_state || "REGULAR").toUpperCase();
      if (ms === "REGULAR") { sessEl.textContent = "Торги США"; sessEl.className = "meta-pill session-pill reg"; }
      else if (ms.includes("PRE") && q.pre_price > 0) { sessEl.textContent = `Pre: ${fmtPrice(q.pre_price)} (${q.pre_chg_pct >= 0 ? "+" : ""}${q.pre_chg_pct}%)`; sessEl.className = "meta-pill session-pill ext"; }
      else if (ms.includes("POST") && q.post_price > 0) { sessEl.textContent = `Post: ${fmtPrice(q.post_price)} (${q.post_chg_pct >= 0 ? "+" : ""}${q.post_chg_pct}%)`; sessEl.className = "meta-pill session-pill ext"; }
      else { sessEl.textContent = "Биржа закрыта"; sessEl.className = "meta-pill session-pill"; }
    }

    if ($("mcap-val")) $("mcap-val").textContent = q.market_cap_fmt || "—";
    if ($("pe-val")) {
      const pt = q.pe_ttm ? q.pe_ttm.toFixed(1) : "—";
      const pf = q.pe_fwd ? q.pe_fwd.toFixed(1) : "—";
      $("pe-val").textContent = q.is_index ? "Индекс" : `${pt} / ${pf}`;
    }
    if ($("w52-val")) {
      $("w52-val").textContent = (q.week52_low > 0 && q.week52_high > 0)
        ? `${fmtPrice(q.week52_low)} — ${fmtPrice(q.week52_high)}`
        : "—";
    }
    if ($("w52-dot")) $("w52-dot").style.left = `${Math.max(4, Math.min(96, Number(q.week52_pos ?? 50)))}%`;
    if ($("div-val")) $("div-val").textContent = q.div_yield_pct ? `${q.div_yield_pct.toFixed(2)}%` : "—";

    const struct = snap.structure || {};
    const stVal = $("structure-val");
    if (stVal) {
      stVal.textContent = struct.structure === "bullish" ? "Вверх (Bullish)" : struct.structure === "bearish" ? "Вниз (Bearish)" : "Боковик";
      stVal.style.color = struct.structure === "bullish" ? "#10b981" : struct.structure === "bearish" ? "#ef4444" : "#f59e0b";
    }

    renderZonesList(struct.zones || []);
    scheduleOverlayDraw();
  }

  function applyPriceFormat(refPrice) {
    const isMob = window.innerWidth <= 768;
    const dec = getPriceDecimals(refPrice, isMob);
    const minMove = Number((1 / Math.pow(10, dec)).toFixed(dec));
    candleSeries.applyOptions({
      priceFormat: { type: "custom", minMove, formatter: (v) => fmtAxisPrice(v, isMob) },
    });
  }

  function renderSnapshot(snap) {
    if (snap.market && snap.market !== state.market) return;
    if (snap.symbol && snap.symbol !== state.symbol) return;
    if (snap.timeframe && snap.timeframe !== state.tf) return;
    if (state.cfgFallbackTimer) { clearTimeout(state.cfgFallbackTimer); state.cfgFallbackTimer = null; }
    const badge = $("hist-loading-badge");
    if (badge && !state.loadingHistory) badge.classList.add("hidden");

    state.snapshot = snap;
    state.loadedMarket = snap.market || state.market;
    state.loadedSymbol = snap.symbol || state.symbol;
    state.loadedTf = snap.timeframe || state.tf;
    syncStockLabelsUi();

    const candles = snap.candles || [];
    state.candles = candles;
    state.futureTimes = buildFutureTimeline(candles, state.tf);

    if (candles.length) {
      const refPrice = snap.quote?.price || candles[candles.length - 1].close;
      applyPriceFormat(refPrice);

      const setKey = `${state.loadedMarket}-${state.loadedSymbol}-${state.loadedTf}`;
      const isSwitch = !state.chartInitialized || state.lastCandleSetKey !== setKey;
      const prevRange = !isSwitch ? chart.timeScale().getVisibleLogicalRange() : null;

      withRangeSyncPaused(() => {
        if (isSwitch) clearOverlaySeries(true);
        candleSeries.setData(candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
        volumeSeries.setData(candles.map((c) => ({
          time: c.time, value: c.volume,
          color: c.close >= c.open ? hexToRgba(theme.candleUp, 0.35) : hexToRgba(theme.candleDown, 0.35),
        })));
        // Project future timeline natively on X-axis via whitespace ticks
        const wsPoints = candles.map((c) => ({ time: c.time })).concat(state.futureTimes.map((t) => ({ time: t })));
        futureGridSeries.setData(wsPoints);
        state.oscTimes = candles.map((c) => c.time);
        recomputeAllIndicators(true);
      });

      if (isSwitch) {
        state.hasMoreHistory = true;
        state.loadingHistory = false;
        resetAllPriceScalesAuto();
        const totalBars = candles.length;
        const isMob = window.innerWidth <= 768;
        const defaultBars = isMob ? 60 : 120;
        const padRight = isMob ? 12 : 22;
        const targetRange = totalBars > defaultBars + 5
          ? { from: totalBars - defaultBars, to: totalBars + padRight }
          : { from: 0, to: totalBars + padRight };
        syncAllSubRanges(targetRange, null);
        state.chartInitialized = true;
        state.lastCandleSetKey = setKey;
        requestAnimationFrame(() => {
          layoutMobileChartPanes();
          resizeChart();
          syncAllSubRanges(targetRange, null);
          scheduleOverlayDraw();
        });
      } else if (prevRange) {
        syncAllSubRanges(prevRange, null);
      }
    }

    state.lastZonesHash = "";
    renderTelemetryAndPanels(snap);
    renderRsChart(snap.rs_chart);
    renderVixChart(snap.vix_sentiment);
    renderInstAndVolChart(snap.profile, snap.volume_flow);
    renderEpsAndRatings(snap.profile);
    renderCatalysts(snap.timeline);
    renderNewsList(snap.timeline);
  }

  function applyDeltaTick(tick) {
    if (!state.snapshot || !state.candles.length) { fetchStateFallback(); return; }
    if (tick.market && tick.market !== state.market) return;
    if (tick.symbol && tick.symbol !== state.symbol) return;
    if (tick.timeframe && tick.timeframe !== state.tf) return;

    state.snapshot.status = tick.status;
    state.snapshot.quote = tick.quote;
    if (tick.vix_last && state.snapshot.vix_sentiment) {
      state.snapshot.vix_sentiment.vix_last = tick.vix_last;
    }

    const bar = tick.last_candle;
    if (bar && bar.time) {
      const prev = state.candles[state.candles.length - 1];
      if (!prev || bar.time >= prev.time) {
        if (prev && bar.time === prev.time) state.candles[state.candles.length - 1] = bar;
        else { state.candles.push(bar); state.oscTimes.push(bar.time); }
        try {
          candleSeries.update({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
          volumeSeries.update({ time: bar.time, value: bar.volume, color: bar.close >= bar.open ? hexToRgba(theme.candleUp, 0.35) : hexToRgba(theme.candleDown, 0.35) });
        } catch (_) {}
      }
    }

    renderTelemetryAndPanels(state.snapshot);
    scheduleIndicatorsLiveRefresh();
  }

  // ------------------------------------------------------------------
  // WebSocket Connection + REST Fallbacks
  // ------------------------------------------------------------------
  function sendConfig() {
    if (state.cfgFallbackTimer) { clearTimeout(state.cfgFallbackTimer); state.cfgFallbackTimer = null; }
    const wantKey = `${state.market}-${state.symbol}-${state.tf}`;
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({
        action: "config",
        market: state.market,
        symbol: state.symbol,
        tf: state.tf,
        rs_bench: state.rsBench,
        rs_range: state.rsRange,
      }));
      state.cfgFallbackTimer = setTimeout(() => {
        if (`${state.market}-${state.symbol}-${state.tf}` === wantKey && state.lastCandleSetKey !== wantKey) {
          fetchStateFallback();
        }
      }, 4000);
    } else {
      fetchStateFallback();
    }
  }

  async function fetchStateFallback() {
    try {
      const resp = await fetch(`/api/state?market=${encodeURIComponent(state.market)}&symbol=${encodeURIComponent(state.symbol)}&tf=${state.tf}&rs_bench=${encodeURIComponent(state.rsBench)}&rs_range=${state.rsRange}`);
      if (resp.ok) renderSnapshot(await resp.json());
    } catch (_) {}
  }

  async function fetchRsOnly() {
    try {
      const resp = await fetch(`/api/rs?market=${encodeURIComponent(state.market)}&symbol=${encodeURIComponent(state.symbol)}&rs_bench=${encodeURIComponent(state.rsBench)}&rs_range=${state.rsRange}`);
      if (resp.ok) {
        const rs = await resp.json();
        if (state.snapshot) state.snapshot.rs_chart = rs;
        renderRsChart(rs);
      }
    } catch (_) {}
  }

  function connectWs() {
    if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const cid = encodeURIComponent(getAlertClientId());
    const url = `${proto}//${location.host}/ws?market=${encodeURIComponent(state.market)}&symbol=${encodeURIComponent(state.symbol)}&tf=${state.tf}&rs_bench=${encodeURIComponent(state.rsBench)}&rs_range=${state.rsRange}&cid=${cid}`;
    const ws = new WebSocket(url);
    state.ws = ws;

    ws.onopen = () => {
      if ($("conn-status")) $("conn-status").className = "conn-status live";
      if ($("conn-text")) $("conn-text").textContent = "LIVE";
      syncAlertsToServer();
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "snapshot") { renderSnapshot(msg); refreshAlertsLiveUi(); }
        else if (msg.type === "tick") { applyDeltaTick(msg); refreshAlertsLiveUi(); }
        else if (msg.type === "alert_triggered" && msg.data) handleServerAlertTriggered(msg.data);
      } catch (_) {}
    };
    ws.onclose = () => {
      if ($("conn-status")) $("conn-status").className = "conn-status error";
      if ($("conn-text")) $("conn-text").textContent = "Переподключение...";
      state.reconnectTimer = setTimeout(connectWs, 2500);
    };
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  }

  // ------------------------------------------------------------------
  // Dropdowns, Toolbar & Subchart Controls
  // ------------------------------------------------------------------
  function closeAllDropdowns(exceptWrap = null) {
    document.querySelectorAll(".dd-wrap").forEach((wrap) => {
      if (wrap === exceptWrap) return;
      const menu = wrap.querySelector(".dd-menu");
      if (menu) { menu.classList.add("hidden"); menu.style.top = ""; menu.style.bottom = ""; }
      wrap.querySelector(".dd-trigger")?.classList.remove("open");
    });
  }

  document.querySelectorAll(".dd-wrap .dd-trigger").forEach((trig) => {
    trig.addEventListener("click", (e) => {
      e.stopPropagation();
      const wrap = trig.closest(".dd-wrap");
      const menu = wrap.querySelector(".dd-menu");
      const willOpen = menu.classList.contains("hidden");
      closeAllDropdowns(wrap);
      menu.classList.toggle("hidden", !willOpen);
      trig.classList.toggle("open", willOpen);
    });
  });

  document.addEventListener("click", (e) => { if (!e.target.closest(".dd-wrap")) closeAllDropdowns(); });

  $("tf-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tf]");
    if (!btn) return;
    state.tf = btn.dataset.tf;
    if ($("tf-current-label")) $("tf-current-label").textContent = state.tf;
    $("tf-group").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    closeAllDropdowns();
    sendConfig();
  });

  $("btn-news-open")?.addEventListener("click", () => {
    openNewsDrawer(true);
  });

  // v98 Pro Drawing Popover, Fib Levels Customizer & Floating Selection Toolbar bindings
  $("draw-color-group")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const dot = e.target.closest("button[data-color]");
    if (dot) { applyDrawColor(dot.dataset.color); return; }
    const fDot = e.target.closest("button[data-fillcolor]");
    if (fDot) { applyDrawFillColor(fDot.dataset.fillcolor, false); return; }
    if (e.target.closest("#btn-draw-fill-sync")) { applyDrawFillColor(state.drawColor, true); return; }
    const wBtn = e.target.closest("button[data-dwidth]");
    if (wBtn) { applyDrawWidth(Number(wBtn.dataset.dwidth)); return; }
    const sBtn = e.target.closest("button[data-dstyle]");
    if (sBtn) { applyDrawLineStyle(sBtn.dataset.dstyle); return; }
    if (e.target.closest("#btn-fib-reverse")) {
      commitFibLevelsUpdate((_lvls, fibObj) => {
        if (fibObj) fibObj.fibReverse = !fibObj.fibReverse; else state.fibReverse = !state.fibReverse;
      });
      return;
    }
    if (e.target.closest("#btn-fib-reset")) {
      commitFibLevelsUpdate((lvls, fibObj) => {
        lvls.length = 0;
        DEFAULT_FIB_LEVELS.forEach((d) => lvls.push({ ...d }));
        if (fibObj) { fibObj.fibReverse = false; fibObj.fibShowBg = false; fibObj.fibShowPrices = true; fibObj.fibShowTrendline = false; }
        else { state.fibReverse = false; state.fibShowBg = false; state.fibShowPrices = true; state.fibShowTrendline = false; }
      });
      return;
    }
    const delFib = e.target.closest(".fib-lvl-del");
    if (delFib) {
      const idx = Number(delFib.closest(".fib-lvl-row")?.dataset.fibIdx);
      if (Number.isInteger(idx)) commitFibLevelsUpdate((lvls) => { if (lvls.length > 2) lvls.splice(idx, 1); });
      return;
    }
    if (e.target.closest("#btn-fib-add")) {
      const inp = $("fib-add-val");
      const raw = parseFloat(String(inp?.value || "").replace(",", "."));
      const col = $("fib-add-color")?.value || "#38bdf8";
      if (Number.isFinite(raw)) {
        commitFibLevelsUpdate((lvls) => {
          lvls.push({ ratio: Number(raw.toFixed(4)), color: col, enabled: true });
          lvls.sort((a, b) => a.ratio - b.ratio);
        });
        if (inp) inp.value = "";
      }
    }
  });
  $("draw-custom-color")?.addEventListener("input", (e) => applyDrawColor(e.target.value));
  $("draw-custom-fill-color")?.addEventListener("input", (e) => applyDrawFillColor(e.target.value, false));
  $("draw-line-opacity")?.addEventListener("input", (e) => applyDrawLineOpacity(Number(e.target.value)));
  $("draw-fill-opacity-range")?.addEventListener("input", (e) => applyDrawFillOpacity(Number(e.target.value)));
  $("draw-opt-midline")?.addEventListener("change", (e) => {
    state.drawMidline = Boolean(e.target.checked); saveDrawStylePrefs();
    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    if (sel) { sel.showMidline = state.drawMidline; saveDrawings(); scheduleOverlayDraw(); }
  });
  $("draw-opt-extend")?.addEventListener("change", (e) => {
    state.drawExtendRight = Boolean(e.target.checked); saveDrawStylePrefs();
    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    if (sel) { sel.extendRight = state.drawExtendRight; saveDrawings(); scheduleOverlayDraw(); }
  });
  $("draw-opt-labels")?.addEventListener("change", (e) => {
    state.drawShowLabels = Boolean(e.target.checked); saveDrawStylePrefs();
    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    if (sel) { sel.showLabels = state.drawShowLabels; saveDrawings(); scheduleOverlayDraw(); }
  });
  $("draw-pos-tp-color")?.addEventListener("input", (e) => {
    state.drawPosTpColor = e.target.value; saveDrawStylePrefs();
    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    if (sel && (sel.type === "long" || sel.type === "short")) { sel.tpColor = e.target.value; saveDrawings(); scheduleOverlayDraw(); }
  });
  $("draw-pos-sl-color")?.addEventListener("input", (e) => {
    state.drawPosSlColor = e.target.value; saveDrawStylePrefs();
    const sel = state.selectedDrawId ? state.drawings.find((d) => d.id === state.selectedDrawId) : null;
    if (sel && (sel.type === "long" || sel.type === "short")) { sel.slColor = e.target.value; saveDrawings(); scheduleOverlayDraw(); }
  });
  $("draw-fib-bg")?.addEventListener("change", (e) => {
    commitFibLevelsUpdate((_lvls, fibObj) => { if (fibObj) fibObj.fibShowBg = Boolean(e.target.checked); else state.fibShowBg = Boolean(e.target.checked); });
  });
  $("draw-fib-prices")?.addEventListener("change", (e) => {
    commitFibLevelsUpdate((_lvls, fibObj) => { if (fibObj) fibObj.fibShowPrices = Boolean(e.target.checked); else state.fibShowPrices = Boolean(e.target.checked); });
  });
  $("draw-fib-trendline")?.addEventListener("change", (e) => {
    commitFibLevelsUpdate((_lvls, fibObj) => { if (fibObj) fibObj.fibShowTrendline = Boolean(e.target.checked); else state.fibShowTrendline = Boolean(e.target.checked); });
  });
  $("fib-levels-list")?.addEventListener("change", (e) => {
    const idx = Number(e.target.closest(".fib-lvl-row")?.dataset.fibIdx);
    if (!Number.isInteger(idx)) return;
    if (e.target.classList.contains("fib-lvl-chk")) {
      commitFibLevelsUpdate((lvls) => { if (lvls[idx]) lvls[idx].enabled = Boolean(e.target.checked); });
    } else if (e.target.classList.contains("fib-lvl-val")) {
      const v = parseFloat(String(e.target.value).replace(",", "."));
      if (Number.isFinite(v)) commitFibLevelsUpdate((lvls) => { if (lvls[idx]) lvls[idx].ratio = Number(v.toFixed(4)); lvls.sort((a, b) => a.ratio - b.ratio); });
    }
  });
  $("fib-levels-list")?.addEventListener("input", (e) => {
    if (!e.target.classList.contains("fib-lvl-color")) return;
    const idx = Number(e.target.closest(".fib-lvl-row")?.dataset.fibIdx);
    if (!Number.isInteger(idx)) return;
    const fibObj = getActiveFibTarget();
    const lvls = fibObj ? (fibObj.fibLevels || state.fibLevels) : state.fibLevels;
    if (lvls[idx]) {
      lvls[idx].color = e.target.value; state.fibLevels = cloneFibLevels(lvls);
      if (fibObj) saveDrawings(); saveDrawStylePrefs(); scheduleOverlayDraw();
    }
  });
  $("fib-add-val")?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("btn-fib-add")?.click(); } });

  const floatingDrawBar = $("draw-floating-bar");
  if (floatingDrawBar) {
    floatingDrawBar.addEventListener("pointerdown", (e) => e.stopPropagation());
    floatingDrawBar.addEventListener("click", (e) => {
      e.stopPropagation();
      const wBtn = e.target.closest("button[data-dwidth]");
      if (wBtn) { applyDrawWidth(Number(wBtn.dataset.dwidth)); return; }
      const sBtn = e.target.closest("button[data-dstyle]");
      if (sBtn) { applyDrawLineStyle(sBtn.dataset.dstyle); return; }
      if (e.target.closest("#dfb-settings")) {
        const menu = $("draw-color-group");
        if (menu) {
          const wasHidden = menu.classList.contains("hidden");
          closeAllDropdowns();
          if (wasHidden) { updateDrawButtons(); menu.classList.remove("hidden"); }
        }
        return;
      }
      if (e.target.closest("#dfb-clone")) { $("btn-draw-clone")?.click(); return; }
      if (e.target.closest("#dfb-del")) { $("btn-draw-del")?.click(); }
    });
    $("dfb-color-input")?.addEventListener("input", (e) => applyDrawColor(e.target.value));
    $("dfb-fill-input")?.addEventListener("input", (e) => applyDrawFillColor(e.target.value, false));
    $("dfb-opacity-range")?.addEventListener("input", (e) => applyDrawFillOpacity(Number(e.target.value)));
  }

  $("rs-bench-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-rsb]");
    if (!btn) return;
    state.rsBench = btn.dataset.rsb;
    fetchRsOnly();
  });

  $("rs-range-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-rsr]");
    if (!btn) return;
    state.rsRange = btn.dataset.rsr;
    fetchRsOnly();
  });

  $("vix-mode-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-vmode]");
    if (!btn) return;
    state.vixMode = btn.dataset.vmode;
    $("vix-mode-group").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    if (state.snapshot?.vix_sentiment) renderVixChart(state.snapshot.vix_sentiment);
  });

  $("draw-tool-group")?.addEventListener("click", (e) => {
    if (e.target.closest("#menu-draw-clear")) {
      state.drawings = []; state.selectedDrawId = null; draftDrawing = null; saveDrawings(); scheduleOverlayDraw(); closeAllDropdowns(); return;
    }
    const btn = e.target.closest("button[data-tool]");
    if (!btn) return;
    setDrawTool(btn.dataset.tool);
    closeAllDropdowns();
  });

  $("btn-draw-unlock")?.addEventListener("click", () => setDrawTool("cursor"));
  $("btn-draw-clone")?.addEventListener("click", () => {
    const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
    if (sel) cloneDrawing(sel, -28);
  });
  $("btn-draw-undo")?.addEventListener("click", () => {
    if (!state.drawings.length) return;
    const popped = state.drawings.pop();
    if (popped && popped.id === state.selectedDrawId) state.selectedDrawId = null;
    saveDrawings(); scheduleOverlayDraw();
  });
  $("btn-draw-del")?.addEventListener("click", () => {
    if (!state.selectedDrawId) return;
    state.drawings = state.drawings.filter((d) => d.id !== state.selectedDrawId);
    state.selectedDrawId = null; saveDrawings(); scheduleOverlayDraw();
  });

  window.addEventListener("keydown", (e) => {
    if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
    if (e.key === "Escape") {
      openThemeDrawer(false); openAlertsDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openCoinDrawer(false); openNewsDrawer(false);
      setDrawTool("cursor");
    } else if ((e.key === "Delete" || e.key === "Backspace") && state.selectedDrawId) {
      e.preventDefault(); state.drawings = state.drawings.filter((d) => d.id !== state.selectedDrawId); state.selectedDrawId = null; saveDrawings(); scheduleOverlayDraw();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && state.selectedDrawId) {
      e.preventDefault(); const sel = state.drawings.find((d) => d.id === state.selectedDrawId); if (sel) cloneDrawing(sel, -28);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId); if (sel) { e.preventDefault(); copiedDrawing = JSON.parse(JSON.stringify(sel)); }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
      const src = copiedDrawing || state.drawings.find((d) => d.id === state.selectedDrawId);
      if (src) { e.preventDefault(); const created = cloneDrawing(src, -28); if (created) copiedDrawing = JSON.parse(JSON.stringify(created)); }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && state.drawings.length) {
      e.preventDefault(); const popped = state.drawings.pop(); if (popped && popped.id === state.selectedDrawId) state.selectedDrawId = null; saveDrawings(); scheduleOverlayDraw();
    } else if (e.altKey && e.shiftKey && e.key.toLowerCase() === "r") {
      e.preventDefault(); setDrawTool("rect");
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const map = { t: "trend", r: "ray", h: "hline", b: "brush", f: "fib", l: "long", s: "short", p: "prange", d: "trange", n: "text" };
      if (map[e.key.toLowerCase()]) setDrawTool(map[e.key.toLowerCase()]);
    }
  });

  const LAYERS_STORAGE_KEY = "proinvest_layers_v1";
  try {
    const savedLayers = JSON.parse(localStorage.getItem(LAYERS_STORAGE_KEY) || "null");
    if (savedLayers && typeof savedLayers === "object") {
      Object.keys(state.layers).forEach((k) => { if (k in savedLayers) state.layers[k] = Boolean(savedLayers[k]); });
    }
  } catch (_) {}

  function saveLayersState() {
    try { localStorage.setItem(LAYERS_STORAGE_KEY, JSON.stringify(state.layers)); } catch (_) {}
  }
  function syncLayerCheckboxes() {
    Object.keys(state.layers).forEach((k) => {
      const fx = document.querySelector(`#indicators-drawer input[data-layer-ind="${k}"]`);
      if (fx) fx.checked = Boolean(state.layers[k]);
    });
  }
  syncLayerCheckboxes();

  // ------------------------------------------------------------------
  // Live Theme & Color Application Engine
  // ------------------------------------------------------------------
  function applyTheme(t, persist = true, changedKey = null) {
    theme = { ...IND_COLOR_DEFAULTS, ...THEME_PRESETS.dark, ...t };
    const root = document.documentElement;
    const panelIsLight = isLightHex(theme.panelBg);
    root.classList.toggle("theme-light", panelIsLight);
    const panel2 = shiftHex(theme.panelBg, panelIsLight ? -10 : 9);
    const muted = panelIsLight ? "#475569" : "#8a9bb5";

    root.style.setProperty("--bg", theme.appBg);
    root.style.setProperty("--panel", theme.panelBg);
    root.style.setProperty("--panel-2", panel2);
    root.style.setProperty("--border", theme.border);
    root.style.setProperty("--text", theme.text);
    root.style.setProperty("--muted", muted);
    root.style.setProperty("--accent", theme.accent);
    root.style.setProperty("--bull", theme.bull);
    root.style.setProperty("--bull-soft", hexToRgba(theme.bull, 0.16));
    root.style.setProperty("--bear", theme.bear);
    root.style.setProperty("--bear-soft", hexToRgba(theme.bear, 0.16));
    root.style.setProperty("--btc-bg", theme.btcBg);
    root.style.setProperty("--osc-bg", theme.oscBg);
    root.style.setProperty("--oi-bg", theme.oiBg);
    root.style.setProperty("--liq-bg", theme.liqBg || theme.oiBg);
    root.style.setProperty("--fr-bg", theme.frBg || theme.oiBg);

    chart.applyOptions({
      layout: { background: { type: "solid", color: theme.btcBg }, textColor: theme.axisText },
      grid: { vertLines: { color: hexToRgba(theme.grid, 0.45) }, horzLines: { color: hexToRgba(theme.grid, 0.45) } },
      rightPriceScale: { borderColor: theme.border },
      timeScale: { borderColor: theme.border },
    });
    candleSeries.applyOptions({
      upColor: theme.candleUp, downColor: theme.candleDown,
      borderUpColor: theme.candleUp, borderDownColor: theme.candleDown,
      wickUpColor: theme.candleUp, wickDownColor: theme.candleDown,
    });
    const rbW = Number(theme.ribbonW || 1.5);
    ribbonSeriesList.forEach((rs, idx) => rs.applyOptions({ lineWidth: idx === 0 || idx === ribbonSeriesList.length - 1 ? rbW : Math.max(1, rbW * 0.7) }));

    if (state.candles.length) {
      withRangeSyncPaused(() => {
        volumeSeries.setData(state.candles.map((c) => ({ time: c.time, value: c.volume, color: c.close >= c.open ? hexToRgba(theme.candleUp, 0.35) : hexToRgba(theme.candleDown, 0.35) })));
      });
    }

    const mkSubOpts = (bgCol) => ({
      layout: { background: { type: "solid", color: bgCol }, textColor: theme.axisText },
      grid: { vertLines: { color: hexToRgba(theme.grid, 0.28) }, horzLines: { color: hexToRgba(theme.grid, 0.28) } },
      leftPriceScale: { borderColor: theme.border },
      rightPriceScale: { borderColor: theme.border },
      timeScale: { borderColor: theme.border },
    });

    rinsigChart.applyOptions(mkSubOpts(theme.rinsigBg || theme.oscBg));
    smartflowChart.applyOptions(mkSubOpts(theme.sfBg || theme.oscBg));
    adxChart.applyOptions(mkSubOpts(theme.adxBg || theme.oscBg));
    rsChart.applyOptions(mkSubOpts(theme.oiBg));
    vixChart.applyOptions(mkSubOpts(theme.liqBg || theme.oiBg));
    volChart.applyOptions(mkSubOpts(theme.frBg || theme.oiBg));

    if (chartWrap) chartWrap.style.background = theme.btcBg;
    if (rinsigWrap) rinsigWrap.style.background = theme.rinsigBg || theme.oscBg;
    if (smartflowWrap) smartflowWrap.style.background = theme.sfBg || theme.oscBg;
    if (adxWrap) adxWrap.style.background = theme.adxBg || theme.oscBg;
    if (rsWrap) rsWrap.style.background = theme.oiBg;
    if (vixWrap) vixWrap.style.background = theme.liqBg || theme.oiBg;
    if (volWrap) volWrap.style.background = theme.frBg || theme.oiBg;

    rinsigSeries.applyOptions({ color: theme.rinsigLine, lineWidth: Number(theme.rinsigW || 2) });
    rinsigPriceLine70.applyOptions({ color: theme.rinsigLine70, lineStyle: Number(theme.rinsigLine70Style ?? 0) });
    rinsigPriceLine30.applyOptions({ color: theme.rinsigLine30, lineStyle: Number(theme.rinsigLine30Style ?? 0) });
    adxSeries.applyOptions({ color: theme.adxColor || "#f59e0b", lineWidth: Number(theme.adxW || 2) });
    diPlusSeries.applyOptions({ color: theme.diPlusColor || "#10b981" });
    diMinusSeries.applyOptions({ color: theme.diMinusColor || "#ef4444" });

    rsStockSeries.applyOptions({ color: theme.oiPriceColor });
    rsBenchSeries.applyOptions({ color: theme.oiAreaColor });
    vixPriceSeries.applyOptions({ color: theme.oiPriceColor });
    volPriceSeries.applyOptions({ color: theme.oiPriceColor });

    const swPrice = document.querySelector(".line-swatch.price");
    const swOi = document.querySelector(".line-swatch.oi");
    if (swPrice) swPrice.style.background = theme.oiPriceColor;
    if (swOi) swOi.style.background = theme.oiAreaColor;

    document.querySelectorAll('#theme-drawer input[type="color"][data-ckey]').forEach((inp) => {
      if (theme[inp.dataset.ckey]) inp.value = theme[inp.dataset.ckey];
    });
    if (typeof syncIndCfgInputs === "function") syncIndCfgInputs();

    if (persist) {
      try { localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme)); } catch (_) {}
    }
    if ((changedKey === "__all__" || (changedKey && IND_RECOMPUTE_KEYS.has(changedKey))) && state.candles.length >= 15) {
      recomputeAllIndicators(false);
    }
    scheduleOverlayDraw();
  }

  function openThemeDrawer(open, focusAcc = null) {
    if (open) { openAlertsDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openCoinDrawer(false); openNewsDrawer(false); }
    $("theme-backdrop")?.classList.toggle("is-open", open);
    $("theme-drawer")?.classList.toggle("is-open", open);
    if (open && focusAcc) {
      document.querySelectorAll("#theme-drawer .ind-color-acc").forEach((det) => { det.open = det.dataset.indAcc === focusAcc; });
    }
  }

  $("btn-theme-open")?.addEventListener("click", () => openThemeDrawer(true));
  $("btn-theme-close")?.addEventListener("click", () => openThemeDrawer(false));
  $("btn-theme-done")?.addEventListener("click", () => openThemeDrawer(false));
  $("theme-backdrop")?.addEventListener("click", () => openThemeDrawer(false));

  document.querySelectorAll("[data-open-ind-color]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const indMap = { ribbon: "ribbon", rinsignal: "rinsignal", smartflow: "smartflow", adx: "adx" };
      if (indMap[btn.dataset.openIndColor]) openIndicatorsDrawer(true, indMap[btn.dataset.openIndColor]);
    });
  });

  $("theme-presets")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-preset]");
    if (!btn) return;
    const p = THEME_PRESETS[btn.dataset.preset];
    if (p) {
      applyTheme({
        ...theme, ...p,
        rinsigBg: p.oscBg, macdBg: p.oscBg, stochBg: p.oscBg, squeezeBg: p.oscBg,
        zoneSupColor: p.bull, zoneResColor: p.bear, msbBullColor: p.bull, msbBearColor: p.bear,
      }, true, "__all__");
    }
  });

  $("theme-drawer")?.addEventListener("click", (e) => {
    const rst = e.target.closest("button[data-reset-acc]");
    if (!rst) return;
    e.preventDefault(); e.stopPropagation();
    const keys = IND_ACC_KEYS[rst.dataset.resetAcc];
    if (!keys) return;
    const basePreset = isLightHex(theme.panelBg) ? THEME_PRESETS.light : THEME_PRESETS.dark;
    const patch = {};
    for (const k of keys) {
      if (k === "oscBg") patch[k] = theme.btcBg || basePreset.oscBg;
      else if (["rinsigBg", "macdBg", "stochBg", "squeezeBg"].includes(k)) patch[k] = theme.oscBg || theme.btcBg || basePreset.oscBg;
      else if (k in basePreset) patch[k] = basePreset[k];
      else if (k in IND_COLOR_DEFAULTS) patch[k] = IND_COLOR_DEFAULTS[k];
    }
    applyTheme({ ...theme, ...patch }, true, "__all__");
  });

  $("theme-drawer")?.addEventListener("input", (e) => {
    const inp = e.target.closest('input[type="color"][data-ckey]');
    if (!inp) return;
    const ckey = inp.dataset.ckey;
    theme[ckey] = inp.value;
    if (ckey === "bbOuterColor") { theme.bbUpperColor = inp.value; theme.bbLowerColor = inp.value; }
    else if (ckey === "ribbonBull") theme.ribbonBullCloud = inp.value;
    else if (ckey === "ribbonBear") theme.ribbonBearCloud = inp.value;
    else if (ckey === "bull") { theme.zoneSupColor = inp.value; theme.msbBullColor = inp.value; }
    else if (ckey === "bear") { theme.zoneResColor = inp.value; theme.msbBearColor = inp.value; }
    applyTheme(theme, true, ckey);
  });

  $("btn-theme-reset")?.addEventListener("click", () => {
    applyTheme({ ...IND_COLOR_DEFAULTS, ...THEME_PRESETS.dark }, true, "__all__");
  });

  const sidebarBtn = $("btn-toggle-sidebar");
  if (sidebarBtn) {
    try {
      if (localStorage.getItem("proinvest_sidebar_hidden_v1") === "1") {
        document.body.classList.add("sidebar-collapsed");
        sidebarBtn.classList.add("active-tool");
      }
    } catch (_) {}
    sidebarBtn.addEventListener("click", () => {
      const collapsed = document.body.classList.toggle("sidebar-collapsed");
      sidebarBtn.classList.toggle("active-tool", collapsed);
      try { localStorage.setItem("proinvest_sidebar_hidden_v1", collapsed ? "1" : "0"); } catch (_) {}
      requestAnimationFrame(resizeChart);
    });
  }

  // Mobile 4-Tab Navigation
  function setMobileTab(tab) {
    document.body.dataset.mtab = tab;
    $("mobile-nav")?.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.mtab === tab));
    window.scrollTo({ top: 0, behavior: "instant" });
    applyResponsiveChartScales(true);
    requestAnimationFrame(() => {
      layoutMobileChartPanes();
      resizeChart();
    });
  }

  $("mobile-nav")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-mtab]");
    if (btn) setMobileTab(btn.dataset.mtab);
  });

  let swRegPromise = null;
  if ("serviceWorker" in navigator) {
    swRegPromise = navigator.serviceWorker.register("/sw.js").catch(() => null);
  }

  // ------------------------------------------------------------------
  // Multi-Stock Alerts & Web Push Engine
  // ------------------------------------------------------------------
  const ALERTS_STORAGE_KEY = "proinvest_alerts_v1";
  const ALERT_CID_KEY = "proinvest_client_id_v1";
  const ALERT_SOUND_KEY = "proinvest_alert_sound_v1";
  const ALERT_VAPID_KEY = "proinvest_vapid_pub_v1";
  const MAX_ALERTS = 100;

  const ALERT_CHART_SHORT = { rinsignal: "★ RinSignal", ribbon: "Trend Ribbon", smartflow: "🏛 Юрлица", adx: "ADX", price: "Цена", vix: "VIX" };
  const ADX_COND_LABELS = { di_both: "🟢/🔴 Любой +DI/-DI", di_bull: "🟢 +DI > -DI (Бычий)", di_bear: "🔴 -DI > +DI (Медвежий)" };
  const RIBBON_COND_LABELS = { trend_flip: "🔄 Смена режима тренда", trend_strong_bull: "🔵 Сильный восходящий (≥62%)", trend_strong_bear: "🔴 Сильный нисходящий (≤-62%)" };
  const FLOW_COND_LABELS = { flow_both: "🏛 Любой всплеск юрлиц", flow_buy: "🟢 Набор юрлиц (BUY)", flow_sell: "🔴 Сброс юрлиц (SELL)" };
  const RINSIG_COND_LABELS = { signal_both: "🟢/🔴 ЛОНГ / ШОРТ", signal_long: "🟢 Только ЛОНГ", signal_short: "🔴 Только ШОРТ", signal_div: "★ Только дивергенция" };

  function getAlertClientId() {
    try {
      let cid = localStorage.getItem(ALERT_CID_KEY);
      if (!cid) {
        cid = "pi_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
        localStorage.setItem(ALERT_CID_KEY, cid);
      }
      return cid;
    } catch (_) { return "pi_local"; }
  }

  let userAlerts = [];
  try {
    const arr = JSON.parse(localStorage.getItem(ALERTS_STORAGE_KEY) || "[]");
    if (Array.isArray(arr)) userAlerts = arr.slice(0, MAX_ALERTS);
  } catch (_) {}
  let alertFilter = "all";
  let currentPushSub = null;
  let alertSoundOn = true;
  try { const s = localStorage.getItem(ALERT_SOUND_KEY); if (s !== null) alertSoundOn = s === "1"; } catch (_) {}

  function saveAlertsLocal() {
    try { localStorage.setItem(ALERTS_STORAGE_KEY, JSON.stringify(userAlerts.slice(0, MAX_ALERTS))); } catch (_) {}
    updateAlertsBadge(); renderAlertsList(); scheduleOverlayDraw();
  }

  function fmtAlertVal(chartKey, v, sym = state.symbol) {
    const num = Number(v);
    if (!Number.isFinite(num)) return "—";
    if (chartKey === "price") return fmtPrice(num, isIndexSym(sym));
    if (chartKey === "vix") return num.toFixed(2);
    return num.toFixed(1);
  }

  function getLiveMetricForAlertChart(chartKey) {
    const snap = state.snapshot;
    if (chartKey === "price") return state.lastPrice || Number(snap?.quote?.price || 0) || null;
    if (chartKey === "vix") return Number(snap?.vix_sentiment?.vix_last || 0) || null;
    if (chartKey === "rsi") { const a = snap?.oscillators?.rsi; return a && a.length ? Number(a[a.length - 1].value) : null; }
    if (chartKey === "cci") { const a = snap?.oscillators?.cci; return a && a.length ? Number(a[a.length - 1].value) : null; }
    if (chartKey === "rinsignal") { const s = state.rinSigData?.series; return s && s.length && s[s.length - 1]?.value !== undefined ? Number(s[s.length - 1].value) : null; }
    return null;
  }

  function drawAlertLines(targetChartKey, ctx, leftX, rightX, plotH) {
    const active = userAlerts.filter((a) => a.active);
    if (!active.length) return;
    const matching = active.filter((a) => {
      if ((a.symbol || "NVDA").toUpperCase() !== state.symbol) return false;
      if (targetChartKey === "btc") return a.chart === "price";
      if (targetChartKey === "osc") {
        if (a.chart !== "rsi" && a.chart !== "cci") return false;
        if (a.tf && a.tf !== state.tf) return false;
        if (state.oscMode === "rsi" && a.chart === "cci") return false;
        if (state.oscMode === "cci" && a.chart === "rsi") return false;
        return true;
      }
      return false;
    });
    if (!matching.length) return;

    const isLight = isLightHex(theme.btcBg);
    for (const al of matching) {
      if (targetChartKey !== "btc") continue;
      const series = candleSeries;
      const y = series.priceToCoordinate(al.target);
      if (y === null || !Number.isFinite(y) || y < 2 || y > plotH - 2) continue;
      const lineCol = al.condition === "above" ? "#10b981" : al.condition === "below" ? "#ef4444" : "#f59e0b";
      ctx.save();
      ctx.strokeStyle = hexToRgba(lineCol, 0.85); ctx.lineWidth = 1.3; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(leftX, y); ctx.lineTo(rightX, y); ctx.stroke(); ctx.setLineDash([]);
      const condSym = al.condition === "above" ? "≥" : al.condition === "below" ? "≤" : "↕";
      const valLabel = targetChartKey === "btc" ? `🔔 ${condSym} ${fmtAlertVal(al.chart, al.target)}` : `🔔 ${al.chart.toUpperCase()} ${condSym} ${fmtAlertVal(al.chart, al.target)}`;
      const fullTxt = al.note ? `${valLabel} • ${al.note.slice(0, 18)}` : valLabel;
      ctx.font = "700 9.5px ui-monospace, Consolas, sans-serif";
      const pillW = ctx.measureText(fullTxt).width + 10;
      const bx = Math.max(leftX + 4, rightX - pillW - 6);
      ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.9)" : hexToRgba(lineCol, 0.92);
      ctx.fillRect(bx, y - 8, pillW, 16);
      ctx.fillStyle = isLight ? "#ffffff" : "#0b0f17";
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText(fullTxt, bx + 5, y);
      ctx.restore();
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = atob(base64);
    const out = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) out[i] = rawData.charCodeAt(i);
    return out;
  }

  function playAlertChime() {
    if (!alertSoundOn) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC(), now = ctx.currentTime;
      [880, 1174.66].forEach((freq, idx) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = "sine"; osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.12 + 0.28);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(now + idx * 0.12); osc.stop(now + idx * 0.12 + 0.3);
      });
      setTimeout(() => ctx.close().catch(() => {}), 700);
    } catch (_) {}
  }

  function showAlertToast(title, body) {
    const stack = $("alert-toast-stack");
    if (!stack) return;
    const el = document.createElement("div");
    el.className = "alert-toast";
    el.innerHTML = `<div class="alert-toast-title">${escapeHtml(title)}</div><div class="alert-toast-body">${escapeHtml(body)}</div>`;
    el.addEventListener("click", () => el.remove());
    stack.appendChild(el);
    while (stack.children.length > 4) stack.firstChild.remove();
    setTimeout(() => el.remove(), 8000);
  }

  function handleServerAlertTriggered(ev) {
    const idx = userAlerts.findIndex((a) => a.id === ev.alert_id);
    if (idx !== -1) {
      userAlerts[idx].active = Boolean(ev.active);
      userAlerts[idx].triggered_count = Number(ev.triggered_count || (userAlerts[idx].triggered_count || 0) + 1);
      userAlerts[idx].last_triggered_ts = Number(ev.triggered_at || Date.now() / 1000);
      saveAlertsLocal();
    }
    playAlertChime();
    showAlertToast(ev.title || "🔔 Уведомление ProInvest", ev.body || "");
  }

  async function syncAlertsToServer() {
    try {
      const body = { client_id: getAlertClientId(), alerts: userAlerts.slice(0, MAX_ALERTS) };
      if (currentPushSub) body.subscription = currentPushSub.toJSON ? currentPushSub.toJSON() : currentPushSub;
      await fetch("/api/alerts/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch (_) {}
  }

  function updatePushStatusUi() {
    const card = $("push-status-card"), txt = $("push-status-text"), btnEn = $("btn-push-enable"), btnTest = $("btn-push-test"), iosHint = $("push-ios-hint");
    if (!card || !txt || !btnEn) return;
    const isIosBrowser = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandaloneApp = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    if (iosHint) iosHint.classList.toggle("hidden", !(isIosBrowser && !isStandaloneApp));
    const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    if (currentPushSub) {
      card.classList.add("enabled"); txt.textContent = "✅ Пуш на телефон подключён"; btnEn.textContent = "Переподключить пуш"; btnEn.classList.remove("primary"); if (btnTest) btnTest.classList.remove("hidden");
    } else if (!pushSupported) {
      card.classList.remove("enabled"); txt.textContent = "ℹ️ Пуш доступен после установки PWA"; btnEn.textContent = "Проверить разрешения"; if (btnTest) btnTest.classList.add("hidden");
    } else if (Notification.permission === "denied") {
      card.classList.remove("enabled"); txt.textContent = "⛔ Уведомления заблокированы в браузере"; btnEn.textContent = "Как включить?"; if (btnTest) btnTest.classList.add("hidden");
    } else {
      card.classList.remove("enabled"); txt.textContent = "🔕 Пуш на телефон не подключён"; btnEn.textContent = "Включить пуш на телефон"; btnEn.classList.add("primary"); if (btnTest) btnTest.classList.add("hidden");
    }
  }

  async function initExistingPushSubscription() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) { updatePushStatusUi(); return; }
    try {
      const reg = (await swRegPromise) || (await navigator.serviceWorker.ready);
      if (reg && reg.pushManager) {
        currentPushSub = await reg.pushManager.getSubscription();
        if (currentPushSub && Notification.permission === "granted") {
          const kr = await fetch("/api/push/vapid-key");
          if (kr.ok) {
            const kd = await kr.json();
            const prevKey = localStorage.getItem(ALERT_VAPID_KEY) || "";
            if (kd.publicKey && prevKey && prevKey !== kd.publicKey) {
              await currentPushSub.unsubscribe().catch(() => {});
              currentPushSub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(kd.publicKey) });
              localStorage.setItem(ALERT_VAPID_KEY, kd.publicKey);
            } else if (kd.publicKey && !prevKey) localStorage.setItem(ALERT_VAPID_KEY, kd.publicKey);
          }
        }
      }
    } catch (_) {}
    updatePushStatusUi(); syncAlertsToServer();
  }

  async function enablePhonePush() {
    if (!("Notification" in window)) { showPwaToast("Уведомления не поддерживаются в этом браузере."); return; }
    if (Notification.permission === "denied") { showPwaToast("Разрешите уведомления в настройках браузера."); return; }
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { updatePushStatusUi(); showPwaToast("Без разрешения пуш не будет приходить."); return; }
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) { updatePushStatusUi(); showPwaToast("Разрешение получено."); return; }
    try {
      const reg = (await swRegPromise) || (await navigator.serviceWorker.ready);
      const kd = await (await fetch("/api/push/vapid-key")).json();
      if (!kd.publicKey) throw new Error("VAPID key missing");
      const existing = await reg.pushManager.getSubscription();
      const prevKey = localStorage.getItem(ALERT_VAPID_KEY) || "";
      if (existing && (!prevKey || prevKey === kd.publicKey)) currentPushSub = existing;
      else {
        if (existing) await existing.unsubscribe().catch(() => {});
        currentPushSub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(kd.publicKey) });
      }
      localStorage.setItem(ALERT_VAPID_KEY, kd.publicKey);
      await fetch("/api/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: getAlertClientId(), subscription: currentPushSub.toJSON() }) });
      await syncAlertsToServer(); updatePushStatusUi(); showPwaToast("✅ Пуш-уведомления подключены!");
    } catch (_) { updatePushStatusUi(); showPwaToast("Не удалось подключить Push (требуется HTTPS)."); }
  }

  function updateAlertsBadge() {
    const activeCount = userAlerts.filter((a) => a.active).length;
    for (const bid of ["alerts-badge", "tvb-alerts-badge"]) {
      const b = $(bid);
      if (b) { b.textContent = String(activeCount); b.classList.toggle("hidden", activeCount === 0); }
    }
    if ($("alerts-list-counter")) $("alerts-list-counter").textContent = `Уведомления (${activeCount} / ${userAlerts.length})`;
  }

  let lastAlertFormMode = "";
  function updateAlertFormHelpers() {
    const chartSel = $("alert-chart");
    if (!chartSel) return;
    const ck = chartSel.value;
    const isRinSig = ck === "rinsignal";
    const isRibbon = ck === "ribbon";
    const isFlow = ck === "smartflow";
    const isAdx = ck === "adx";
    const isSigChart = isRinSig || isRibbon || isFlow || isAdx;
    const needsTf = isSigChart;
    $("alert-tf-field")?.classList.toggle("hidden-field", !needsTf);
    $("alert-target-field")?.classList.toggle("hidden-field", isSigChart);
    $("alert-proai-grade-field")?.classList.add("hidden");
    if ($("alert-target")) $("alert-target").required = !isSigChart;
    $("alert-cond-target-row")?.classList.toggle("single-col", isSigChart);
    $("alert-rinsig-hint")?.classList.toggle("hidden", !isSigChart);
    if ($("alert-rinsig-hint")) {
      $("alert-rinsig-hint").innerHTML = isRibbon
        ? "✓ <strong>Trend Ribbon Pro</strong> проверяет все 6 факторов (Веер EMA + ADX + Структура + Импульс + Дельта + RS/Поток) по закрытию свечи."
        : isFlow
          ? "✓ <strong>Сделки юрлиц / Китов</strong> сработает при аномальном всплеске объёма фондов (RVOL ≥ 1.8×) по закрытию бара."
          : isAdx
            ? "✓ Пуш придёт по закрытию свечи при пересечении линий <strong>+DI и -DI</strong> (фильтр тренда ADX)."
            : "✓ Пуш придёт на телефон сразу по <strong>закрытию бара</strong> (без перерисовки). Работает на любых таймфреймах (15m, 1h, 1d).";
    }
    if ($("alert-cond-label")) $("alert-cond-label").textContent = isSigChart ? "Какие сигналы присылать" : "Условие";
    if ($("alert-repeat-label")) $("alert-repeat-label").textContent = isSigChart ? "Повторять на каждом новом сигнале" : "Повторять (раз в 60 сек)";

    const formMode = isRibbon ? "ribbon" : isFlow ? "smartflow" : isAdx ? "adx" : isRinSig ? "rinsignal" : "numeric";
    if ($("alert-condition") && lastAlertFormMode !== formMode) {
      lastAlertFormMode = formMode;
      if (isRibbon) {
        $("alert-condition").innerHTML = `<option value="trend_flip">🔄 Смена режима тренда</option><option value="trend_strong_bull">🔵 Сильный рост (синий, ≥62%)</option><option value="trend_strong_bear">🔴 Сильное падение (красный, ≤-62%)</option>`;
        if ($("alert-repeat")) $("alert-repeat").checked = true;
      } else if (isFlow) {
        $("alert-condition").innerHTML = `<option value="flow_both">🏛 Любой всплеск юрлиц</option><option value="flow_buy">🟢 Набор юрлиц (BUY)</option><option value="flow_sell">🔴 Сброс юрлиц (SELL)</option>`;
        if ($("alert-repeat")) $("alert-repeat").checked = true;
      } else if (isAdx) {
        $("alert-condition").innerHTML = `<option value="di_both">🟢/🔴 Любое пересечение +DI/-DI</option><option value="di_bull">🟢 Бычье (+DI выше -DI)</option><option value="di_bear">🔴 Медвежье (-DI выше +DI)</option>`;
        if ($("alert-repeat")) $("alert-repeat").checked = true;
      } else if (isRinSig) {
        $("alert-condition").innerHTML = `<option value="signal_both">🟢/🔴 Любой сигнал</option><option value="signal_long">🟢 Только ЛОНГ</option><option value="signal_short">🔴 Только ШОРТ</option><option value="signal_div">★ Только дивергенция</option>`;
        if ($("alert-repeat")) $("alert-repeat").checked = true;
      } else {
        $("alert-condition").innerHTML = `<option value="cross">Пересечение (↕)</option><option value="above">Выше или равно (≥)</option><option value="below">Ниже или равно (≤)</option>`;
      }
    }

    const cur = getLiveMetricForAlertChart(ck);
    if ($("alert-live-hint")) $("alert-live-hint").textContent = cur !== null ? `(сейчас ${fmtAlertVal(ck, cur)})` : "";
    if ($("alert-target") && !isSigChart) $("alert-target").placeholder = cur !== null ? `Сейчас ${fmtAlertVal(ck, cur)}` : "Укажите значение";

    const chipsEl = $("alert-quick-chips");
    if (chipsEl) {
      let chips = [];
      if (isRibbon) {
        chips = [
          { lbl: "1h Сильный рост", tf: "1h", cond: "trend_strong_bull" },
          { lbl: "1d Сильный рост", tf: "1d", cond: "trend_strong_bull" },
          { lbl: "1d Сильное падение", tf: "1d", cond: "trend_strong_bear" },
          { lbl: "1d Смена тренда", tf: "1d", cond: "trend_flip" },
        ];
      } else if (isFlow) {
        chips = [
          { lbl: "1h Любой всплеск", tf: "1h", cond: "flow_both" },
          { lbl: "1d Набор юрлиц", tf: "1d", cond: "flow_buy" },
          { lbl: "1d Сброс юрлиц", tf: "1d", cond: "flow_sell" },
        ];
      } else if (isAdx) {
        chips = [
          { lbl: "1h +DI/-DI", tf: "1h", cond: "di_both" },
          { lbl: "1d +DI > -DI", tf: "1d", cond: "di_bull" },
          { lbl: "1d -DI > +DI", tf: "1d", cond: "di_bear" },
        ];
      } else if (isRinSig) {
        chips = [{ lbl: "1h ЛОНГ/ШОРТ", tf: "1h", cond: "signal_both" }, { lbl: "1d ЛОНГ/ШОРТ", tf: "1d", cond: "signal_both" }, { lbl: "1d ★ Только ДИВ", tf: "1d", cond: "signal_div" }];
      } else if (ck === "price" && cur) {
        const dec = getPriceDecimals(cur, false);
        chips = [
          { lbl: "-5%", val: (cur * 0.95).toFixed(dec), cond: "below" },
          { lbl: "-3%", val: (cur * 0.97).toFixed(dec), cond: "below" },
          { lbl: "-1%", val: (cur * 0.99).toFixed(dec), cond: "below" },
          { lbl: "+1%", val: (cur * 1.01).toFixed(dec), cond: "above" },
          { lbl: "+3%", val: (cur * 1.03).toFixed(dec), cond: "above" },
          { lbl: "+5%", val: (cur * 1.05).toFixed(dec), cond: "above" },
        ];
      } else if (ck === "vix") {
        chips = [{ lbl: "VIX ≤ 15", val: 15, cond: "below" }, { lbl: "VIX ≥ 20", val: 20, cond: "above" }, { lbl: "VIX ≥ 25", val: 25, cond: "above" }, { lbl: "VIX ≥ 30", val: 30, cond: "above" }];
      }
      chipsEl.innerHTML = chips.map((c) => `<button type="button" class="alert-chip" data-cval="${c.val ?? ""}" data-ctf="${c.tf ?? ""}" data-ccond="${c.cond}">${escapeHtml(c.lbl)}</button>`).join("");
    }
  }

  function renderAlertsList() {
    const listEl = $("alerts-list");
    if (!listEl) return;
    const filtered = userAlerts.filter((a) => {
      if (alertFilter === "price") return a.chart === "price" || a.chart === "vix";
      if (alertFilter === "osc") return a.chart === "rinsignal" || a.chart === "ribbon" || a.chart === "smartflow" || a.chart === "adx";
      return true;
    });
    if (!filtered.length) { listEl.innerHTML = `<div class="empty-msg">Уведомлений пока нет — добавьте отметку выше.</div>`; return; }

    listEl.innerHTML = filtered.map((al) => {
      const isSig = al.chart === "rinsignal" || al.chart === "ribbon" || al.chart === "smartflow" || al.chart === "adx";
      const alSym = (al.symbol || "NVDA").toUpperCase();
      const tag = `${alSym} ${ALERT_CHART_SHORT[al.chart] || al.chart}${isSig ? ` ${al.tf}` : ""}`;
      const condSym = al.condition === "above" ? "≥" : al.condition === "below" ? "≤" : "↕";
      const cur = alSym === state.symbol ? getLiveMetricForAlertChart(al.chart) : null;
      const distHtml = (!isSig && cur !== null && cur !== 0 && al.chart === "price")
        ? `<span class="alert-dist-pill">${((al.target - cur) / cur * 100) >= 0 ? "+" : ""}${((al.target - cur) / cur * 100).toFixed(2)}%</span>` : "";
      const mainText = al.chart === "ribbon"
        ? (RIBBON_COND_LABELS[al.condition] || RIBBON_COND_LABELS.trend_flip)
        : al.chart === "smartflow"
          ? (FLOW_COND_LABELS[al.condition] || FLOW_COND_LABELS.flow_both)
          : al.chart === "adx"
            ? (ADX_COND_LABELS[al.condition] || ADX_COND_LABELS.di_both)
            : al.chart === "rinsignal"
              ? (RINSIG_COND_LABELS[al.condition] || RINSIG_COND_LABELS.signal_both)
              : `${condSym} ${fmtAlertVal(al.chart, al.target, alSym)}`;
      const statusTxt = al.active ? (al.repeat ? `Активно ↻ (${al.triggered_count || 0})` : "Активно") : (al.triggered_count > 0 ? `Сработало (${al.triggered_count})` : "Пауза");
      return `
        <div class="alert-item ${isSig ? "rinsig" : ""} ${al.active ? "" : "paused"}" data-aid="${escapeHtml(al.id)}">
          <div class="alert-item-top">
            <div class="alert-item-main"><span class="alert-chart-tag">${escapeHtml(tag)}</span><span class="alert-target-txt">${escapeHtml(mainText)}</span>${distHtml}</div>
            <div class="alert-item-actions">
              <button type="button" class="btn-mini-icon sm" data-aact="toggle">${al.active ? "⏸" : "▶"}</button>
              <button type="button" class="btn-mini-icon sm danger" data-aact="del">✕</button>
            </div>
          </div>
          <div class="alert-item-sub">
            <span class="alert-item-note">${al.note ? escapeHtml(al.note) : (isSig ? "По закрытию бара" : "Без заметки")}</span>
            <span class="alert-status-tag ${al.active ? "active" : "done"}">${escapeHtml(statusTxt)}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  let lastAlertsUiRefresh = 0;
  function refreshAlertsLiveUi() {
    if (!$("alerts-drawer")?.classList.contains("is-open")) return;
    if (Date.now() - lastAlertsUiRefresh < 1200) return;
    lastAlertsUiRefresh = Date.now();
    updateAlertFormHelpers(); renderAlertsList();
  }

  function openAlertsDrawer(open, presetChart = null) {
    $("alerts-backdrop")?.classList.toggle("is-open", open);
    $("alerts-drawer")?.classList.toggle("is-open", open);
    if (open) {
      openThemeDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openCoinDrawer(false); openNewsDrawer(false);
      syncStockLabelsUi();
      if (presetChart && $("alert-chart")) $("alert-chart").value = presetChart;
      if ($("alert-tf")) $("alert-tf").value = state.tf;
      updatePushStatusUi(); updateAlertFormHelpers(); renderAlertsList();
    }
  }

  $("btn-alerts-open")?.addEventListener("click", () => openAlertsDrawer(true));
  $("btn-toolbar-add-alert")?.addEventListener("click", () => openAlertsDrawer(true, "price"));
  $("btn-alerts-close")?.addEventListener("click", () => openAlertsDrawer(false));
  $("btn-alerts-done")?.addEventListener("click", () => openAlertsDrawer(false));
  $("alerts-backdrop")?.addEventListener("click", () => openAlertsDrawer(false));
  document.querySelectorAll("[data-quick-alert]").forEach((btn) => btn.addEventListener("click", () => openAlertsDrawer(true, btn.dataset.quickAlert)));
  $("alert-chart")?.addEventListener("change", () => { if ($("alert-target")) $("alert-target").value = ""; updateAlertFormHelpers(); });
  $("btn-alert-fill-cur")?.addEventListener("click", () => {
    const ck = $("alert-chart").value, cur = getLiveMetricForAlertChart(ck);
    if (cur !== null && $("alert-target")) $("alert-target").value = ck === "price" ? cur.toFixed(getPriceDecimals(cur, false)) : Number(cur.toFixed(2));
  });
  $("alert-quick-chips")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".alert-chip");
    if (!chip) return;
    if (chip.dataset.ctf && $("alert-tf")) $("alert-tf").value = chip.dataset.ctf;
    if (chip.dataset.cscore && $("alert-proai-score")) $("alert-proai-score").value = chip.dataset.cscore;
    if (chip.dataset.cval !== "" && $("alert-target")) $("alert-target").value = chip.dataset.cval;
    if ($("alert-condition") && chip.dataset.ccond) $("alert-condition").value = chip.dataset.ccond;
  });
  if ($("alert-sound-toggle")) {
    $("alert-sound-toggle").checked = alertSoundOn;
    $("alert-sound-toggle").addEventListener("change", (e) => {
      alertSoundOn = e.target.checked;
      try { localStorage.setItem(ALERT_SOUND_KEY, alertSoundOn ? "1" : "0"); } catch (_) {}
      if (alertSoundOn) playAlertChime();
    });
  }
  $("btn-push-enable")?.addEventListener("click", enablePhonePush);
  $("btn-push-test")?.addEventListener("click", async () => {
    try {
      const data = await (await fetch("/api/push/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: getAlertClientId() }) })).json();
      if (data.ok) { playAlertChime(); showPwaToast("✅ Тестовый пуш отправлен!"); }
      else showPwaToast(data.error || "Ошибка теста Push.");
    } catch (_) { showPwaToast("Ошибка соединения."); }
  });
  $("alert-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (userAlerts.length >= MAX_ALERTS) { showPwaToast(`Лимит ${MAX_ALERTS} уведомлений.`); return; }
    const chartKey = $("alert-chart").value;
    const isSigChart = chartKey === "rinsignal" || chartKey === "ribbon" || chartKey === "smartflow" || chartKey === "adx";
    const targetNum = isSigChart ? 0 : Number($("alert-target").value);
    if (!isSigChart && !Number.isFinite(targetNum)) { showPwaToast("Укажите корректное число."); return; }
    userAlerts.unshift({
      id: "al_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
      market: state.market, symbol: state.symbol, chart: chartKey, tf: $("alert-tf")?.value || state.tf,
      condition: $("alert-condition").value, target: targetNum, repeat: Boolean($("alert-repeat")?.checked),
      note: ($("alert-note")?.value || "").trim().slice(0, 60), active: true, triggered_count: 0, last_triggered_ts: 0, created_at: Math.floor(Date.now() / 1000),
    });
    saveAlertsLocal(); syncAlertsToServer();
    if ($("alert-target")) $("alert-target").value = "";
    if ($("alert-note")) $("alert-note").value = "";
    showPwaToast(`🔔 Уведомление по ${state.symbol} добавлено`);
  });
  $("alerts-filter-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-afilt]");
    if (!btn) return;
    alertFilter = btn.dataset.afilt;
    $("alerts-filter-group").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    renderAlertsList();
  });
  $("alerts-list")?.addEventListener("click", (e) => {
    const actBtn = e.target.closest("button[data-aact]");
    if (!actBtn) return;
    const aid = actBtn.closest(".alert-item")?.dataset.aid;
    if (!aid) return;
    if (actBtn.dataset.aact === "del") userAlerts = userAlerts.filter((a) => a.id !== aid);
    else { const f = userAlerts.find((a) => a.id === aid); if (f) f.active = !f.active; }
    saveAlertsLocal(); syncAlertsToServer();
  });
  $("btn-alerts-clear-done")?.addEventListener("click", () => { userAlerts = userAlerts.filter((a) => a.active); saveAlertsLocal(); syncAlertsToServer(); });
  $("btn-alerts-clear-all")?.addEventListener("click", () => { userAlerts = []; saveAlertsLocal(); syncAlertsToServer(); });

  updateAlertsBadge();
  initExistingPushSubscription();

  // ------------------------------------------------------------------
  // Curated v98 Indicators Engine: Trend Ribbon Pro (6 factors), ★ RinSignal Pro, 🏛 Smart Flow, ADX (14)
  // ------------------------------------------------------------------
  const IND_STORAGE_KEY = "proinvest_indicators_v3";
  const DEFAULT_INDICATORS = {
    ribbon: true,
    rinsignal: true,
    smartflow: true,
    adx: true,
  };
  let activeInds = (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(IND_STORAGE_KEY) || "null");
      if (raw && typeof raw === "object") {
        return {
          ribbon: Boolean(raw.ribbon ?? true),
          rinsignal: Boolean(raw.rinsignal ?? true),
          smartflow: Boolean(raw.smartflow ?? true),
          adx: Boolean(raw.adx ?? true),
        };
      }
      return { ...DEFAULT_INDICATORS };
    } catch (_) { return { ...DEFAULT_INDICATORS }; }
  })();
  function saveIndicatorsState() { try { localStorage.setItem(IND_STORAGE_KEY, JSON.stringify(activeInds)); } catch (_) {} }

  function calcEma(candles, period) {
    if (candles.length < period) return [];
    const k = 2 / (period + 1);
    let ema = 0;
    for (let i = 0; i < period; i++) ema += candles[i].close;
    ema /= period;
    const out = [{ time: candles[period - 1].time, value: roundIndVal(ema) }];
    for (let i = period; i < candles.length; i++) { ema = candles[i].close * k + ema * (1 - k); out.push({ time: candles[i].time, value: roundIndVal(ema) }); }
    return out;
  }

  function calcBollinger(candles, period = 20, mult = 2) {
    const upper = [], mid = [], lower = [];
    if (candles.length < period) return { upper, mid, lower };
    for (let i = period - 1; i < candles.length; i++) {
      let sum = 0; for (let j = i - period + 1; j <= i; j++) sum += candles[j].close;
      const mean = sum / period;
      let sq = 0; for (let j = i - period + 1; j <= i; j++) { const d = candles[j].close - mean; sq += d * d; }
      const sd = Math.sqrt(sq / period), t = candles[i].time;
      mid.push({ time: t, value: roundIndVal(mean) });
      upper.push({ time: t, value: roundIndVal(mean + mult * sd) });
      lower.push({ time: t, value: roundIndVal(mean - mult * sd) });
    }
    return { upper, mid, lower };
  }

  function calcRollingVwap(candles, win = 24) {
    const out = [], pvArr = [], vArr = [];
    let pvSum = 0, vSum = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i], tp = (c.high + c.low + c.close) / 3, v = Math.max(1e-6, c.volume || 1), pv = tp * v;
      pvArr.push(pv); vArr.push(v); pvSum += pv; vSum += v;
      if (i >= win) { pvSum -= pvArr[i - win]; vSum -= vArr[i - win]; }
      out.push({ time: c.time, value: roundIndVal(pvSum / Math.max(1e-6, vSum)) });
    }
    return out;
  }

  function calcSuperTrend(candles, period = 10, mult = 3) {
    const n = candles.length;
    if (n < period + 2) return [];
    const tr = new Array(n).fill(0);
    for (let i = 1; i < n; i++) tr[i] = Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close));
    const atr = new Array(n).fill(0);
    let sum = 0; for (let i = 1; i <= period; i++) sum += tr[i];
    atr[period] = sum / period;
    for (let i = period + 1; i < n; i++) atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
    const out = [];
    let finalUpper = 0, finalLower = 0, dir = 1;
    for (let i = period; i < n; i++) {
      const hl2 = (candles[i].high + candles[i].low) * 0.5, bu = hl2 + mult * atr[i], bl = hl2 - mult * atr[i];
      if (i === period) { finalUpper = bu; finalLower = bl; dir = candles[i].close >= hl2 ? 1 : -1; }
      else {
        const pc = candles[i - 1].close;
        finalUpper = (bu < finalUpper || pc > finalUpper) ? bu : finalUpper;
        finalLower = (bl > finalLower || pc < finalLower) ? bl : finalLower;
        if (dir === 1 && candles[i].close < finalLower) dir = -1;
        else if (dir === -1 && candles[i].close > finalUpper) dir = 1;
      }
      out.push({ time: candles[i].time, value: roundIndVal(dir === 1 ? finalLower : finalUpper), color: dir === 1 ? (theme.stUpColor || "#10b981") : (theme.stDownColor || "#ef4444") });
    }
    return out;
  }

  function calcMacd(candles, fast = 12, slow = 26, sigP = 9) {
    if (candles.length < slow + sigP) return { macd: [], signal: [], hist: [] };
    const kF = 2 / (fast + 1), kS = 2 / (slow + 1), kG = 2 / (sigP + 1);
    let eF = candles[0].close, eS = candles[0].close, sig = 0, prevH = 0;
    const macd = [], signal = [], hist = [];
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i].close;
      eF = i === 0 ? c : c * kF + eF * (1 - kF);
      eS = i === 0 ? c : c * kS + eS * (1 - kS);
      const m = eF - eS;
      if (i === slow - 1) sig = m; else if (i >= slow) sig = m * kG + sig * (1 - kG);
      if (i >= slow + sigP - 2) {
        const h = m - sig, t = candles[i].time;
        const hCol = h >= 0 ? hexToRgba(theme.macdHistUp || "#10b981", h >= prevH ? 0.85 : 0.42) : hexToRgba(theme.macdHistDown || "#ef4444", h <= prevH ? 0.85 : 0.42);
        prevH = h;
        macd.push({ time: t, value: roundIndVal(m) }); signal.push({ time: t, value: roundIndVal(sig) }); hist.push({ time: t, value: roundIndVal(h), color: hCol });
      }
    }
    return { macd, signal, hist };
  }

  function calcStochRsi(candles, rsiP = 14, stochP = 14, kP = 3, dP = 3) {
    const rsi = computeOscillatorsClient(candles).rsi;
    if (rsi.length < stochP + kP + dP) return { k: [], d: [] };
    const rawK = [];
    for (let i = stochP - 1; i < rsi.length; i++) {
      let lo = Infinity, hi = -Infinity;
      for (let j = i - stochP + 1; j <= i; j++) { if (rsi[j].value < lo) lo = rsi[j].value; if (rsi[j].value > hi) hi = rsi[j].value; }
      rawK.push({ time: rsi[i].time, value: hi - lo > 1e-6 ? ((rsi[i].value - lo) / (hi - lo)) * 100 : 50 });
    }
    const kArr = []; for (let i = kP - 1; i < rawK.length; i++) { let s = 0; for (let j = i - kP + 1; j <= i; j++) s += rawK[j].value; kArr.push({ time: rawK[i].time, value: Number((s / kP).toFixed(1)) }); }
    const dArr = []; for (let i = dP - 1; i < kArr.length; i++) { let s = 0; for (let j = i - dP + 1; j <= i; j++) s += kArr[j].value; dArr.push({ time: kArr[i].time, value: Number((s / dP).toFixed(1)) }); }
    return { k: kArr, d: dArr };
  }

  function calcSqueezeMomentum(candles, len = 20, multBB = 2.0, multKC = 1.5) {
    const n = candles.length;
    if (n < len + 4) return { hist: [], dots: [], lastSqueeze: false };
    const hist = [], dots = [];
    let prevMom = 0, lastSqueeze = false;
    for (let i = len; i < n; i++) {
      let sumC = 0, sumTR = 0, hiMax = -Infinity, loMin = Infinity;
      for (let j = i - len + 1; j <= i; j++) {
        const c = candles[j], pc = candles[j - 1].close;
        sumC += c.close; sumTR += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
        if (c.high > hiMax) hiMax = c.high; if (c.low < loMin) loMin = c.low;
      }
      const sma = sumC / len;
      let sq = 0; for (let j = i - len + 1; j <= i; j++) { const d = candles[j].close - sma; sq += d * d; }
      const sd = Math.sqrt(sq / len), atr = sumTR / len;
      const sqzOn = (sma - multBB * sd) > (sma - multKC * atr) && (sma + multBB * sd) < (sma + multKC * atr);
      lastSqueeze = sqzOn;
      const mom = candles[i].close - ((hiMax + loMin) * 0.5 + sma) * 0.5;
      const sqUp = theme.sqzUpColor || "#22c55e", sqDn = theme.sqzDownColor || "#ef4444";
      const col = mom >= 0 ? (mom >= prevMom ? sqUp : shiftHex(sqUp, -38)) : (mom <= prevMom ? sqDn : shiftHex(sqDn, -38));
      prevMom = mom;
      hist.push({ time: candles[i].time, value: roundIndVal(mom), color: col });
      dots.push({ time: candles[i].time, value: 0, color: sqzOn ? (theme.sqzOnColor || "#ef4444") : (theme.sqzOffColor || "#22c55e") });
    }
    return { hist, dots, lastSqueeze };
  }

  function computeRsiDivergences(candles, rsiArr) {
    if (!candles.length || !rsiArr || rsiArr.length < 30) return [];
    const cMap = new Map(); candles.forEach((c) => cMap.set(c.time, c));
    const L = 4, R = 3, pivotLows = [], pivotHighs = [];
    for (let i = L; i < rsiArr.length - R; i++) {
      const rv = rsiArr[i].value, cd = cMap.get(rsiArr[i].time); if (!cd) continue;
      let isLow = true, isHigh = true;
      for (let j = i - L; j <= i + R; j++) { if (j === i) continue; if (rsiArr[j].value <= rv) isLow = false; if (rsiArr[j].value >= rv) isHigh = false; }
      if (isLow) pivotLows.push({ idx: i, t: rsiArr[i].time, r: rv, p: cd.low });
      if (isHigh) pivotHighs.push({ idx: i, t: rsiArr[i].time, r: rv, p: cd.high });
    }
    const divs = [];
    for (let k = 1; k < pivotLows.length; k++) {
      const a = pivotLows[k - 1], b = pivotLows[k], gap = b.idx - a.idx;
      if (gap < 5 || gap > 55) continue;
      if (b.p < a.p && b.r > a.r + 1.5) divs.push({ kind: "bull", hidden: false, label: "Bull", t1: a.t, r1: a.r, t2: b.t, r2: b.r });
      else if (b.p > a.p && b.r < a.r - 1.5) divs.push({ kind: "hbull", hidden: true, label: "H Bull", t1: a.t, r1: a.r, t2: b.t, r2: b.r });
    }
    for (let k = 1; k < pivotHighs.length; k++) {
      const a = pivotHighs[k - 1], b = pivotHighs[k], gap = b.idx - a.idx;
      if (gap < 5 || gap > 55) continue;
      if (b.p > a.p && b.r < a.r - 1.5) divs.push({ kind: "bear", hidden: false, label: "Bear", t1: a.t, r1: a.r, t2: b.t, r2: b.r });
      else if (b.p < a.p && b.r > a.r + 1.5) divs.push({ kind: "hbear", hidden: true, label: "H Bear", t1: a.t, r1: a.r, t2: b.t, r2: b.r });
    }
    return divs.slice(-24);
  }

  function trendScoreToColor(score) {
    const s = Math.max(-1, Math.min(1, Number(score) / 100));
    const mag = Math.abs(s);
    const cBullStrong = theme.ribbonBullStrong || "#1d4ed8";
    const cBullWeak = theme.ribbonBullWeak || "#38bdf8";
    const cBearWeak = theme.ribbonBearWeak || "#f472b6";
    const cBearStrong = theme.ribbonBearStrong || "#dc2626";
    if (s >= 0) {
      if (mag < 0.25) return lerpHex("#bae6fd", cBullWeak, mag / 0.25);
      if (mag < 0.58) return lerpHex(cBullWeak, "#2563eb", (mag - 0.25) / 0.33);
      return lerpHex("#2563eb", cBullStrong, (mag - 0.58) / 0.42);
    }
    if (mag < 0.25) return lerpHex("#fbcfe8", cBearWeak, mag / 0.25);
    if (mag < 0.58) return lerpHex(cBearWeak, "#ff1744", (mag - 0.25) / 0.33);
    return lerpHex("#ff1744", cBearStrong, (mag - 0.58) / 0.42);
  }

  function calcTrendRibbon(candles) {
    const n = candles ? candles.length : 0;
    if (n < 60) return { bands: [], cloud: [], lastRegime: null };
    const periods = RIBBON_PERIODS; // [13, 18, 24, 32, 42, 55] — exact v89/v98!
    const closes = candles.map((c) => c.close);
    const highs = candles.map((c) => c.high);
    const lows = candles.map((c) => c.low);
    const vols = candles.map((c) => Math.max(0, c.volume || 0));

    const emaArr = (vals, p) => {
      const k = 2 / (p + 1), out = new Array(vals.length);
      out[0] = vals[0];
      for (let i = 1; i < vals.length; i++) out[i] = vals[i] * k + out[i - 1] * (1 - k);
      return out;
    };

    const emas = periods.map((p) => emaArr(closes, p));

    // Wilder ATR(14) + ADX(14) + DI+/DI- (exact v89)
    const tr = new Array(n).fill(0), pdm = new Array(n).fill(0), mdm = new Array(n).fill(0);
    const atr = new Array(n).fill(0), dipArr = new Array(n).fill(0), dimArr = new Array(n).fill(0), adx = new Array(n).fill(0);
    tr[0] = highs[0] - lows[0];
    for (let i = 1; i < n; i++) {
      const up = highs[i] - highs[i - 1], dn = lows[i - 1] - lows[i];
      pdm[i] = up > dn && up > 0 ? up : 0;
      mdm[i] = dn > up && dn > 0 ? dn : 0;
      tr[i] = Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
      atr[i] = i <= 14 ? tr[i] : (atr[i - 1] * 13 + tr[i]) / 14;
    }
    let sTr = 0, sP = 0, sM = 0;
    for (let i = 1; i <= 14; i++) { sTr += tr[i]; sP += pdm[i]; sM += mdm[i]; }
    const dxL = new Array(n).fill(0);
    for (let i = 14; i < n; i++) {
      if (i > 14) { sTr = sTr - sTr / 14 + tr[i]; sP = sP - sP / 14 + pdm[i]; sM = sM - sM / 14 + mdm[i]; }
      dipArr[i] = sTr > 1e-12 ? (100 * sP) / sTr : 0;
      dimArr[i] = sTr > 1e-12 ? (100 * sM) / sTr : 0;
      dxL[i] = (dipArr[i] + dimArr[i]) > 1e-12 ? (100 * Math.abs(dipArr[i] - dimArr[i])) / (dipArr[i] + dimArr[i]) : 0;
    }
    if (n > 27) {
      let adxSum = 0;
      for (let i = 14; i < 28; i++) adxSum += dxL[i];
      let adxV = adxSum / 14;
      adx[27] = adxV;
      for (let i = 28; i < n; i++) { adxV = (adxV * 13 + dxL[i]) / 14; adx[i] = adxV; }
    }

    // Squeeze Momentum (20-bar)
    const sqzMom = new Array(n).fill(0);
    for (let i = 20; i < n; i++) {
      let sumC = 0, hi20 = -Infinity, lo20 = Infinity;
      for (let k = i - 19; k <= i; k++) { sumC += closes[k]; if (highs[k] > hi20) hi20 = highs[k]; if (lows[k] < lo20) lo20 = lows[k]; }
      sqzMom[i] = closes[i] - (((hi20 + lo20) * 0.5 + sumC / 20) * 0.5);
    }

    const rsSpread = Number(state.snapshot?.rs_chart?.spread_pct || 0);
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    const bands = periods.map(() => []);
    const cloud = [];
    let smoothScore = 0;
    let lastBreakdown = null;

    for (let i = 34; i < n; i++) {
      const a = Math.max(atr[i], closes[i] * 0.004);
      // Factor 1: EMA fan order + ATR-normalized spread + slope (±28)
      let ord = 0;
      for (let k = 0; k < periods.length - 1; k++) ord += emas[k][i] > emas[k + 1][i] ? 1 : -1;
      ord /= (periods.length - 1);
      const spreadN = clamp((emas[0][i] - emas[periods.length - 1][i]) / (a * 2.5), -1, 1);
      const slopeN = clamp((emas[2][i] - emas[2][Math.max(0, i - 4)]) / (a * 1.2), -1, 1);
      const fEma = (ord * 0.55 + spreadN * 0.25 + slopeN * 0.20) * 28;

      // Factor 2: Wilder ADX(14) + DI+/DI- directional conviction (±22)
      const diSum = dipArr[i] + dimArr[i];
      const diBias = diSum > 1e-9 ? (dipArr[i] - dimArr[i]) / diSum : 0;
      const fAdx = diBias * Math.min(1, adx[i] / 28) * 22;

      // Factor 3: Price structure HH/HL vs LH/LL (±16)
      let fStruct = 0;
      if (i >= 24) {
        let hCur = -Infinity, lCur = Infinity, hPrv = -Infinity, lPrv = Infinity;
        for (let j = i - 11; j <= i; j++) { if (highs[j] > hCur) hCur = highs[j]; if (lows[j] < lCur) lCur = lows[j]; }
        for (let j = i - 23; j < i - 11; j++) { if (highs[j] > hPrv) hPrv = highs[j]; if (lows[j] < lPrv) lPrv = lows[j]; }
        fStruct = (((hCur > hPrv ? 1 : -1) + (lCur > lPrv ? 1 : -1)) / 2) * 16;
      }

      // Factor 4: Squeeze Momentum + Acceleration (±14)
      const sqzN = clamp(sqzMom[i] / (a * 2.4), -1, 1);
      const sqzAcc = clamp((sqzMom[i] - sqzMom[i - 2]) / (a * 1.1), -1, 1);
      const fMom = (sqzN * 0.65 + sqzAcc * 0.35) * 14;

      // Factor 5: 5-bar Volume Delta pressure (±10)
      let vNum = 0, vDen = 0;
      for (let j = Math.max(0, i - 4); j <= i; j++) {
        const rng = Math.max(highs[j] - lows[j], 1e-9);
        const clv = (2 * closes[j] - highs[j] - lows[j]) / rng;
        vNum += clv * vols[j]; vDen += vols[j];
      }
      const fVol = (vDen > 0 ? clamp(vNum / vDen, -1, 1) : 0) * 10;

      // Factor 6: Institutional Accumulation (20-bar) + RS vs Benchmark Index (±10)
      let fFlowNum = 0, fFlowDen = 0;
      for (let j = Math.max(0, i - 19); j <= i; j++) {
        const rng = Math.max(highs[j] - lows[j], 1e-9);
        fFlowNum += ((2 * closes[j] - highs[j] - lows[j]) / rng) * vols[j];
        fFlowDen += vols[j];
      }
      const flowS = fFlowDen > 0 ? clamp((fFlowNum / fFlowDen) * 2.2, -1, 1) : 0;
      const rsS = clamp(rsSpread / 12, -1, 1);
      const fRs = (flowS * 0.6 + rsS * 0.4) * 10;

      let raw = fEma + fAdx + fStruct + fMom + fVol + fRs;
      // Critical v89 anti-chop ADX gate: flat market forces weak pale tint instead of false strong blue/red
      if (adx[i] < 18) raw *= (0.45 + 0.55 * (adx[i] / 18));
      else if (adx[i] >= 28) raw *= 1.12;
      raw = clamp(raw, -100, 100);
      smoothScore = i === 34 ? raw : (smoothScore * 0.5 + raw * 0.5);

      const col = trendScoreToColor(smoothScore);
      const t = candles[i].time;
      cloud.push({ time: t, fast: roundIndVal(emas[0][i]), slow: roundIndVal(emas[periods.length - 1][i]), score: smoothScore, color: col });

      const mag = Math.abs(smoothScore) / 100;
      for (let b = 0; b < periods.length; b++) {
        const isEdge = b === 0 || b === periods.length - 1;
        const alpha = isEdge ? (0.58 + mag * 0.40) : (0.28 + mag * 0.36);
        bands[b].push({ time: t, value: roundIndVal(emas[b][i]), color: hexToRgba(col, Math.min(0.98, alpha)) });
      }
      if (i === n - 1) {
        lastBreakdown = {
          score: Math.round(smoothScore),
          adx: Number(adx[i].toFixed(1)),
          fEma: Math.round(fEma),
          fAdx: Math.round(fAdx),
          fStruct: Math.round(fStruct),
          fMom: Math.round(fMom),
          fVol: Math.round(fVol),
          fRs: Math.round(fRs),
        };
      }
    }
    return { bands, cloud, lastRegime: lastBreakdown };
  }

  // ------------------------------------------------------------------
  // v98: Institutional / Legal-Entity Whale Deals Indicator (Smart Flow)
  // Exact v98 visual & algorithmic engine adapted for US Equities (RVOL + Dollar Flow + Absorption)
  // ------------------------------------------------------------------
  function fmtUsdCompact(v) {
    const a = Math.abs(Number(v) || 0);
    if (a >= 1e9) return `$${(a / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `$${(a / 1e6).toFixed(1)}M`;
    if (a >= 1e3) return `$${(a / 1e3).toFixed(0)}K`;
    return `$${Math.round(a)}`;
  }

  function calcInstitutionalDeals(candles) {
    const n = candles ? candles.length : 0;
    if (n < 24) {
      return { hist: [], deals: [], absorptions: [], supLevel: null, resLevel: null, netUsd: 0, longCount: 0, shortCount: 0 };
    }
    const vols = new Float64Array(n);
    const usdVols = new Float64Array(n);
    const barDelta = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const v = Math.max(Number(c.volume) || 0, 0);
      vols[i] = v;
      usdVols[i] = v * Math.max(Number(c.close) || 1, 1);
      const rng = Math.max(c.high - c.low, 1e-12);
      const dRatio = (2 * c.close - c.high - c.low) / rng;
      barDelta[i] = dRatio * usdVols[i];
    }

    const hist = new Array(n);
    const deals = [];
    const absorptions = [];
    let longCount = 0, shortCount = 0, netUsd = 0;
    const recentStart = Math.max(0, n - 120);
    const longCol = theme.sfBuyColor || "#00e5ff";
    const shortCol = theme.sfSellColor || "#ff2e55";

    for (let i = 0; i < n; i++) {
      const c = candles[i];
      if (i < 20) { hist[i] = { time: c.time, value: 0, color: "rgba(0,0,0,0)" }; continue; }
      let sumV = 0;
      for (let k = i - 20; k < i; k++) sumV += vols[k];
      const avgV = sumV / 20;
      const volRatio = avgV > 1e-9 ? vols[i] / avgV : 1;

      const rng = Math.max(c.high - c.low, 1e-12);
      const lowerWickR = (Math.min(c.open, c.close) - c.low) / rng;
      const upperWickR = (c.high - Math.max(c.open, c.close)) / rng;
      const dRatio = (2 * c.close - c.high - c.low) / rng;

      let lo14 = Infinity, hi14 = -Infinity;
      for (let k = Math.max(0, i - 14); k <= i; k++) {
        if (candles[k].low < lo14) lo14 = candles[k].low;
        if (candles[k].high > hi14) hi14 = candles[k].high;
      }

      const isBullAbsorb = volRatio >= 1.75 && c.low <= lo14 * 1.003 && (lowerWickR >= 0.36 || (c.close > c.open && dRatio >= 0.32 && volRatio >= 2.1));
      const isBearAbsorb = volRatio >= 1.85 && c.high >= hi14 * 0.997 && upperWickR >= 0.40 && c.close < c.open;
      if (isBullAbsorb) absorptions.push({ time: c.time, barIdx: i, price: c.low, side: "long", usd: usdVols[i] });
      else if (isBearAbsorb) absorptions.push({ time: c.time, barIdx: i, price: c.high, side: "short", usd: usdVols[i] });

      const isVolLongWhale = volRatio >= 1.55 && dRatio >= 0.22 && c.close >= c.open;
      const isVolShortWhale = volRatio >= 1.55 && dRatio <= -0.22 && c.close < c.open;

      if (isVolLongWhale) {
        const instUsd = Math.max(Math.abs(barDelta[i]), usdVols[i] * 0.45);
        const strength = Math.min(3, Math.max(1, (volRatio - 1.0) * 0.85));
        hist[i] = { time: c.time, value: Math.round(instUsd), color: volRatio >= 2.1 ? longCol : hexToRgba(longCol, 0.78) };
        deals.push({ time: c.time, barIdx: i, side: "long", price: c.close, high: c.high, low: c.low, usd: instUsd, label: `+${fmtUsdCompact(instUsd).replace("$", "")}`, strength, isStrong: volRatio >= 2.1 });
        if (i >= recentStart) { longCount++; netUsd += instUsd; }
      } else if (isVolShortWhale) {
        const instUsd = Math.max(Math.abs(barDelta[i]), usdVols[i] * 0.45);
        const strength = Math.min(3, Math.max(1, (volRatio - 1.0) * 0.85));
        hist[i] = { time: c.time, value: -Math.round(instUsd), color: volRatio >= 2.1 ? shortCol : hexToRgba(shortCol, 0.78) };
        deals.push({ time: c.time, barIdx: i, side: "short", price: c.close, high: c.high, low: c.low, usd: instUsd, label: `-${fmtUsdCompact(instUsd).replace("$", "")}`, strength, isStrong: volRatio >= 2.1 });
        if (i >= recentStart) { shortCount++; netUsd -= instUsd; }
      } else {
        hist[i] = { time: c.time, value: 0, color: "rgba(0,0,0,0)" };
      }
    }

    const lvlWindowStart = Math.max(0, n - 200);
    let supBest = null, resBest = null;
    for (const d of deals) {
      if (d.barIdx < lvlWindowStart) continue;
      if (d.side === "long") { if (!supBest || d.usd > supBest.usd) supBest = { price: d.low, usd: d.usd }; }
      else { if (!resBest || d.usd > resBest.usd) resBest = { price: d.high, usd: d.usd }; }
    }
    for (const a of absorptions) {
      if (a.barIdx < lvlWindowStart) continue;
      if (a.side === "long" && (!supBest || a.usd * 1.15 > supBest.usd)) supBest = { price: a.price, usd: a.usd };
      else if (a.side === "short" && (!resBest || a.usd * 1.15 > resBest.usd)) resBest = { price: a.price, usd: a.usd };
    }
    return { hist, deals, absorptions, supLevel: supBest, resLevel: resBest, netUsd, longCount, shortCount };
  }

  function updateChartTopLeftPills(regimeInfo) {
    // 1. Key S/R Magnets pill
    const magEl = $("chart-magnets-pill");
    if (magEl) {
      const zones = state.snapshot?.structure?.zones || [];
      const curPx = state.lastPrice || state.candles[state.candles.length - 1]?.close || 0;
      const resAbove = zones.filter((z) => z.type !== "support" && (z.low || z.mid) >= curPx * 0.995).sort((a, b) => (a.low - curPx) - (b.low - curPx))[0];
      const supBelow = zones.filter((z) => z.type === "support" && (z.high || z.mid) <= curPx * 1.005).sort((a, b) => (curPx - a.high) - (curPx - b.high))[0];
      if (state.layers.zones && (resAbove || supBelow)) {
        const upTxt = resAbove ? `↑ ${fmtPrice(resAbove.mid || resAbove.low)} (${resAbove.strength}%)` : "↑ —";
        const dnTxt = supBelow ? `↓ ${fmtPrice(supBelow.mid || supBelow.high)} (${supBelow.strength}%)` : "↓ —";
        magEl.textContent = `Магниты S/R: ${upTxt}  |  ${dnTxt}`;
        magEl.classList.remove("hidden");
      } else {
        magEl.classList.add("hidden");
      }
    }

    // 2. Trend Ribbon Pro 6-Factor Regime pill
    const regEl = $("chart-regime-pill");
    if (!regEl) return;
    if (!activeInds.ribbon || !regimeInfo) {
      regEl.classList.add("hidden");
      return;
    }
    const sc = regimeInfo.score;
    let cls = "flat", lbl = "Флэт / переход";
    if (sc >= 62) { cls = "strong-bull"; lbl = "Сильный рост"; }
    else if (sc >= 22) { cls = "weak-bull"; lbl = "Умеренный рост"; }
    else if (sc <= -62) { cls = "strong-bear"; lbl = "Сильное падение"; }
    else if (sc <= -22) { cls = "weak-bear"; lbl = "Слабое падение"; }
    regEl.textContent = `${lbl} (${sc >= 0 ? "+" : ""}${sc}%) • ADX ${regimeInfo.adx}`;
    regEl.className = `chart-float-pill regime ${cls}`;
    regEl.title = `Trend Ribbon Pro (6 факторов):\nВеер EMA: ${regimeInfo.fEma >= 0 ? "+" : ""}${regimeInfo.fEma} | ADX/DI: ${regimeInfo.fAdx >= 0 ? "+" : ""}${regimeInfo.fAdx} | Структура: ${regimeInfo.fStruct >= 0 ? "+" : ""}${regimeInfo.fStruct}\nИмпульс: ${regimeInfo.fMom >= 0 ? "+" : ""}${regimeInfo.fMom} | Дельта объёма: ${regimeInfo.fVol >= 0 ? "+" : ""}${regimeInfo.fVol} | Поток/RS: ${regimeInfo.fRs >= 0 ? "+" : ""}${regimeInfo.fRs}`;
  }

  function calcRinSignalPro(candles) {
    const n = candles.length;
    if (n < 60) return { series: [], signals: [], softSignals: [], winrate: null, wins: 0, total: 0 };
    const closes = candles.map((c) => c.close);
    const emaArr = (vals, p) => {
      const k = 2 / (p + 1), out = new Array(vals.length); out[0] = vals[0];
      for (let i = 1; i < vals.length; i++) out[i] = vals[i] * k + out[i - 1] * (1 - k);
      return out;
    };
    const ema8 = emaArr(closes, 8), ema13 = emaArr(closes, 13), ema50 = emaArr(closes, 50);
    const rsiFull = new Array(n).fill(50);
    let ag = 0, al = 0;
    for (let i = 1; i <= 14; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) ag += d; else al -= d; }
    ag /= 14; al /= 14;
    for (let i = 14; i < n; i++) {
      if (i > 14) { const d = closes[i] - closes[i - 1]; ag = (ag * 13 + (d > 0 ? d : 0)) / 14; al = (al * 13 + (d < 0 ? -d : 0)) / 14; }
      rsiFull[i] = al <= 1e-12 ? (ag > 0 ? 100 : 50) : 100 - 100 / (1 + ag / al);
    }
    const rsiS = new Array(n).fill(50);
    for (let i = 14; i < n; i++) rsiS[i] = i === 14 ? rsiFull[i] : rsiFull[i] * 0.5 + rsiS[i - 1] * 0.5;
    const eF = emaArr(closes, 12), eS = emaArr(closes, 26);
    const macdL = closes.map((_, i) => eF[i] - eS[i]), sigL = emaArr(macdL, 9), macdH = macdL.map((m, i) => m - sigL[i]);
    const atr = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
      const tr = Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - closes[i - 1]), Math.abs(candles[i].low - closes[i - 1]));
      atr[i] = i <= 14 ? tr : (atr[i - 1] * 13 + tr) / 14;
    }
    const osc = new Array(n).fill(50);
    for (let i = 34; i < n; i++) {
      let maxAbs = 1e-12;
      for (let j = Math.max(26, i - 49); j <= i; j++) { const a = Math.abs(macdH[j]); if (a > maxAbs) maxAbs = a; }
      const macdNorm = 50 + Math.max(-50, Math.min(50, (macdH[i] / maxAbs) * 48));
      const raw = Math.max(2, Math.min(98, 0.72 * rsiS[i] + 0.28 * macdNorm));
      osc[i] = i === 34 ? raw : raw * 0.62 + osc[i - 1] * 0.38;
    }
    const startOffset = 34, series = [];
    for (let i = 0; i < startOffset; i++) series.push({ time: candles[i].time });
    for (let i = startOffset; i < n; i++) series.push({ time: candles[i].time, value: Number(osc[i].toFixed(2)) });

    const pLows = [], pHighs = [];
    for (let i = startOffset + 4; i < n - 2; i++) {
      let isL = true, isH = true;
      for (let j = i - 4; j <= i + 2; j++) { if (j === i) continue; if (osc[j] <= osc[i]) isL = false; if (osc[j] >= osc[i]) isH = false; }
      if (isL) pLows.push({ i, v: osc[i], m: macdH[i], price: candles[i].low });
      if (isH) pHighs.push({ i, v: osc[i], m: macdH[i], price: candles[i].high });
    }
    const signals = []; let lastLongBar = -999, lastShortBar = -999;
    for (let i = 55; i < n; i++) {
      const c = candles[i];
      const bullRegime = ema50[i] > ema50[i - 5] && c.close >= ema50[i] * 0.985;
      const bearRegime = ema50[i] < ema50[i - 5] && c.close <= ema50[i] * 1.015;
      const oscHookUp = osc[i] > osc[i - 1] && (osc[i - 1] <= osc[i - 2] || osc[i - 2] <= osc[i - 3]);
      const oscHookDn = osc[i] < osc[i - 1] && (osc[i - 1] >= osc[i - 2] || osc[i - 2] >= osc[i - 3]);
      if (oscHookUp && macdH[i] > macdH[i - 1] && c.close > c.open && (i - lastLongBar) >= 14 && osc[i] <= 48) {
        let minRec = 100, curLow = Infinity, curOscL = 100, curMacdL = Infinity;
        for (let k = i - 5; k <= i; k++) if (osc[k] < minRec) minRec = osc[k];
        for (let k = i - 4; k <= i; k++) { if (candles[k].low < curLow) curLow = candles[k].low; if (osc[k] < curOscL) curOscL = osc[k]; if (macdH[k] < curMacdL) curMacdL = macdH[k]; }
        let divPrev = null;
        for (let p = pLows.length - 1; p >= 0; p--) {
          const pv = pLows[p], gap = i - pv.i; if (gap < 10) continue; if (gap > 75) break;
          if (curLow <= pv.price * 1.003 && curOscL > pv.v + 2.5 && curMacdL > pv.m && pv.v <= 38) { divPrev = pv; break; }
        }
        if ((bullRegime && c.close > ema8[i] && (minRec <= 40 || divPrev)) || (!bullRegime && ((divPrev && minRec <= 32 && c.close > ema13[i]) || (minRec <= 22 && c.close > ema8[i])))) {
          lastLongBar = i;
          signals.push({ side: "long", barIdx: i, sIdx: i, time: c.time, oscVal: osc[i], price: c.close, low: c.low, high: c.high, isDiv: Boolean(divPrev), divPrevIdx: divPrev?.i ?? null, divPrevVal: divPrev?.v ?? null });
        }
      }
      if (oscHookDn && macdH[i] < macdH[i - 1] && c.close < c.open && (i - lastShortBar) >= 14 && osc[i] >= 52) {
        let maxRec = 0, curHigh = -Infinity, curOscH = 0, curMacdH = -Infinity;
        for (let k = i - 5; k <= i; k++) if (osc[k] > maxRec) maxRec = osc[k];
        for (let k = i - 4; k <= i; k++) { if (candles[k].high > curHigh) curHigh = candles[k].high; if (osc[k] > curOscH) curOscH = osc[k]; if (macdH[k] > curMacdH) curMacdH = macdH[k]; }
        let divPrev = null;
        for (let p = pHighs.length - 1; p >= 0; p--) {
          const pv = pHighs[p], gap = i - pv.i; if (gap < 10) continue; if (gap > 75) break;
          if (curHigh >= pv.price * 0.997 && curOscH < pv.v - 2.5 && curMacdH < pv.m && pv.v >= 62) { divPrev = pv; break; }
        }
        if ((bearRegime && c.close < ema8[i] && (maxRec >= 60 || divPrev)) || (!bearRegime && ((divPrev && maxRec >= 68 && c.close < ema13[i]) || (maxRec >= 78 && c.close < ema8[i])))) {
          lastShortBar = i;
          signals.push({ side: "short", barIdx: i, sIdx: i, time: c.time, oscVal: osc[i], price: c.close, low: c.low, high: c.high, isDiv: Boolean(divPrev), divPrevIdx: divPrev?.i ?? null, divPrevVal: divPrev?.v ?? null });
        }
      }
    }
    let wins = 0, evalTotal = 0;
    for (const sig of signals) {
      if (sig.barIdx >= n - 4) continue;
      const a = atr[sig.barIdx] || (sig.price * 0.01), tpDist = a * 1.4, slDist = a * 1.6;
      let resolved = false; const endBar = Math.min(n - 1, sig.barIdx + 30);
      for (let j = sig.barIdx + 1; j <= endBar; j++) {
        if (sig.side === "long") { if (candles[j].high >= sig.price + tpDist) { wins++; evalTotal++; resolved = true; break; } if (candles[j].low <= sig.price - slDist) { evalTotal++; resolved = true; break; } }
        else { if (candles[j].low <= sig.price - tpDist) { wins++; evalTotal++; resolved = true; break; } if (candles[j].high >= sig.price + slDist) { evalTotal++; resolved = true; break; } }
      }
      if (!resolved && endBar > sig.barIdx + 6) {
        const move = sig.side === "long" ? (candles[endBar].close - sig.price) : (sig.price - candles[endBar].close);
        evalTotal++; if (move > 0) wins++;
      }
    }
    return { series, signals, softSignals: [], wins, total: evalTotal, winrate: evalTotal >= 2 ? Math.round((wins / evalTotal) * 100) : null };
  }

  function applyIndicatorVisibility() {
    ribbonSeriesList.forEach((rs) => rs.applyOptions({ visible: Boolean(activeInds.ribbon) }));
    withRangeSyncPaused(() => clearOverlaySeries(false));

    $("rinsig-card")?.classList.toggle("ind-pane-hidden", !activeInds.rinsignal);
    $("smartflow-card")?.classList.toggle("ind-pane-hidden", !activeInds.smartflow);
    $("adx-card")?.classList.toggle("ind-pane-hidden", !activeInds.adx);
    if (typeof applyPaneOrder === "function") applyPaneOrder();

    let cnt = 0;
    document.querySelectorAll("#indicators-drawer input[data-ind]").forEach((chk) => {
      chk.checked = Boolean(activeInds[chk.dataset.ind]);
      if (activeInds[chk.dataset.ind]) cnt++;
    });
    for (const bid of ["ind-count-badge", "tvb-ind-badge"]) {
      const el = $(bid);
      if (el) { el.textContent = String(cnt); el.classList.toggle("hidden", cnt === 0); }
    }
    requestAnimationFrame(() => {
      layoutMobileChartPanes(); resizeChart();
      const curRange = chart.timeScale().getVisibleLogicalRange();
      if (curRange) syncAllSubRanges(curRange, chart);
    });
  }

  function recomputeAllIndicators(skipRangeSync = false) {
    const candles = state.candles;
    if (!candles || candles.length < 15) {
      withRangeSyncPaused(() => {
        clearOverlaySeries(true); rinsigSeries.setData([]); smartflowSeries.setData([]);
        adxSeries.setData([]); diPlusSeries.setData([]); diMinusSeries.setData([]);
      });
      updateChartTopLeftPills(null);
      return;
    }
    const prevRange = !skipRangeSync ? chart.timeScale().getVisibleLogicalRange() : null;
    withRangeSyncPaused(() => {
      clearOverlaySeries(false);
      let lastRegime = null;
      if (activeInds.ribbon) {
        const rb = calcTrendRibbon(candles);
        state.ribbonData = rb.cloud;
        lastRegime = rb.lastRegime;
        const wEdge = Number(theme.ribbonW || 1.5);
        ribbonSeriesList.forEach((rs, idx) => {
          rs.applyOptions({ lineWidth: idx === 0 || idx === 5 ? wEdge : Math.max(1, wEdge * 0.7) });
          rs.setData(Array.isArray(rb.bands[idx]) ? rb.bands[idx] : []);
        });
      } else {
        state.ribbonData = null;
      }

      if (activeInds.rinsignal) {
        const rs = calcRinSignalPro(candles); state.rinSigData = rs;
        if (rs.series.length) {
          rinsigSeries.setData(rs.series);
          const lastPt = rs.series[rs.series.length - 1];
          const lastSig = rs.signals.length ? rs.signals[rs.signals.length - 1] : null;
          const barsAgo = lastSig ? (candles.length - 1 - lastSig.barIdx) : 999;
          const stPill = $("rinsig-state-pill");
          if (stPill) {
            if (lastSig && barsAgo <= 5) {
              stPill.textContent = lastSig.side === "long" ? (lastSig.isDiv ? "🟢 ЛОНГ ★" : "🟢 ЛОНГ") : (lastSig.isDiv ? "🔴 ШОРТ ★" : "🔴 ШОРТ");
              stPill.className = `osc-pill ${lastSig.side === "long" ? "oversold" : "overbought"}`;
            } else {
              const v = lastPt.value;
              stPill.textContent = v >= 70 ? `Перекуп. (${v.toFixed(0)})` : v <= 30 ? `Перепрод. (${v.toFixed(0)})` : `Ожидание (${v.toFixed(0)})`;
              stPill.className = `osc-pill ${v >= 70 ? "overbought" : v <= 30 ? "oversold" : "rsi"}`;
            }
          }
          if ($("rinsig-wr-pill")) $("rinsig-wr-pill").textContent = rs.winrate !== null ? `Отработка: ${rs.winrate}% (${rs.wins}/${rs.total})` : `Сигналов: ${rs.signals.length}`;
        } else rinsigSeries.setData([]);
      } else { state.rinSigData = null; rinsigSeries.setData([]); }

      // 🏛 Сделки юрлиц / Китов (Smart Flow — Exact v98 Zero-Noise Spike Histogram + On-Chart Clusters)
      if (activeInds.smartflow) {
        const inst = calcInstitutionalDeals(candles);
        state.instFlowData = inst;
        if (inst.hist.length) {
          smartflowSeries.setData(inst.hist);
          const net = inst.netUsd || 0;
          if ($("sf-bias-pill")) {
            $("sf-bias-pill").textContent = net >= 0 ? `Юрлица +${fmtUsdCompact(net).replace("$", "")}` : `Юрлица -${fmtUsdCompact(net).replace("$", "")}`;
            $("sf-bias-pill").className = `osc-pill ${net >= 0 ? "oversold" : "overbought"}`;
          }
          if ($("sf-clusters-pill")) $("sf-clusters-pill").textContent = `${inst.longCount}L / ${inst.shortCount}S`;
        } else smartflowSeries.setData([]);
      } else {
        state.instFlowData = { hist: [], deals: [], absorptions: [], supLevel: null, resLevel: null, netUsd: 0, longCount: 0, shortCount: 0 };
        smartflowSeries.setData([]);
      }

      // ADX (14) + DI+ / DI-
      if (activeInds.adx) {
        const adx = calcAdxDiClient(candles, 14);
        if (adx.adx.length) {
          adxSeries.setData(padSeriesToCandles(candles, adx.adx));
          diPlusSeries.setData(padSeriesToCandles(candles, adx.diPlus));
          diMinusSeries.setData(padSeriesToCandles(candles, adx.diMinus));
          const la = adx.adx[adx.adx.length - 1].value;
          const lp = adx.diPlus[adx.diPlus.length - 1].value;
          const lm = adx.diMinus[adx.diMinus.length - 1].value;
          if ($("adx-val")) { $("adx-val").textContent = `ADX: ${la.toFixed(1)}${la >= 25 ? " (Тренд)" : " (Флэт)"}`; $("adx-val").className = `osc-pill ${la >= 25 ? "oversold" : ""}`; }
          if ($("adx-dip-val")) { $("adx-dip-val").textContent = `+DI: ${lp.toFixed(1)}`; $("adx-dip-val").className = "osc-pill oversold"; }
          if ($("adx-dim-val")) { $("adx-dim-val").textContent = `-DI: ${lm.toFixed(1)}`; $("adx-dim-val").className = "osc-pill overbought"; }
        }
      } else { adxSeries.setData([]); diPlusSeries.setData([]); diMinusSeries.setData([]); }

      updateChartTopLeftPills(lastRegime);
    });
    if (!skipRangeSync && prevRange) syncAllSubRanges(prevRange, chart);
    scheduleOverlayDraw();
  }

  let lastIndLiveTs = 0;
  function scheduleIndicatorsLiveRefresh() {
    if (Date.now() - lastIndLiveTs < 1800) return;
    lastIndLiveTs = Date.now();
    recomputeAllIndicators();
  }

  // Per-Indicator Config Panels (⚙) — Exact v98 Unified Alert Button + Inline Toggles
  const IND_CFG_SCHEMA = {
    newsMarkers: { dotKey: "evPosColor", alertKey: "price", alertLabel: "Уведомление на цену", fields: [{ type: "color", key: "evPosColor", label: "Позитив" }, { type: "color", key: "evNegColor", label: "Негатив" }, { type: "color", key: "evMacroColor", label: "Макро / ФРС" }, { type: "color", key: "evGeoColor", label: "Геополитика" }] },
    futureEvents: { dotKey: "evFutureColor", alertKey: "price", alertLabel: "Уведомление на цену", fields: [{ type: "color", key: "evFutureColor", label: "Отчёты (Earnings)" }, { type: "color", key: "evMacroColor", label: "Макро-календарь" }] },
    zones: { dotKey: "zoneSupColor", alertKey: "price", alertLabel: "Уведомление на уровень S/R", fields: [{ type: "color", key: "zoneSupColor", label: "Поддержка" }, { type: "color", key: "zoneResColor", label: "Сопротивление" }, { type: "alpha", key: "zoneAlpha", label: "Прозрачность", min: 5, max: 60 }, { type: "style", key: "zoneBorderStyle", label: "Границы" }, { type: "width", key: "zoneBorderW", label: "Толщина", opts: [1, 1.5, 2, 3] }] },
    poc: { dotKey: "pocColor", alertKey: "price", alertLabel: "Уведомление на уровень POC", fields: [{ type: "color", key: "pocColor", label: "Цвет POC" }, { type: "width", key: "pocW", label: "Толщина", opts: [1, 1.5, 2, 3, 4] }, { type: "style", key: "pocStyle", label: "Стиль" }] },
    msb: { dotKey: "msbBullColor", alertKey: "price", alertLabel: "Уведомление на пробой", fields: [{ type: "color", key: "msbBullColor", label: "Бычий MSB ↑" }, { type: "color", key: "msbBearColor", label: "Медвежий MSB ↓" }, { type: "width", key: "msbW", label: "Толщина", opts: [1, 1.5, 2, 3] }] },
    ribbon: { dotKey: null, alertKey: "ribbon", alertLabel: "Уведомление на смену тренда", fields: [{ type: "color", key: "ribbonBullStrong", label: "Сильный рост (синий)" }, { type: "color", key: "ribbonBullWeak", label: "Умеренный рост (голубой)" }, { type: "color", key: "ribbonBearWeak", label: "Слабое падение (розовый)" }, { type: "color", key: "ribbonBearStrong", label: "Сильное падение (красный)" }, { type: "alpha", key: "ribbonAlpha", label: "Прозрачность облака", min: 0, max: 65 }, { type: "width", key: "ribbonW", label: "Толщина границ", opts: [1, 1.5, 2, 3] }] },
    rinsignal: { dotKey: null, alertKey: "rinsignal", alertLabel: "Уведомление RinSignal Pro", fields: [{ type: "bool", stateKey: "rinSigShowBtcArrows", label: "Точки LONG / SHORT на графике" }, { type: "color", key: "rinsigBg", label: "Фон" }, { type: "color", key: "rinsigLine", label: "Линия" }, { type: "width", key: "rinsigW", label: "Толщина", opts: [1, 2, 3, 4] }, { type: "color", key: "rinsigLong", label: "LONG" }, { type: "color", key: "rinsigShort", label: "SHORT" }] },
    smartflow: { dotKey: "sfBuyColor", alertKey: "smartflow", alertLabel: "Уведомление на сделки юрлиц", fields: [{ type: "bool", stateKey: "instFlowShowChart", label: "Кластеры юрлиц на графике" }, { type: "bool", stateKey: "instFlowShowLevels", label: "Горизонтальные уровни юрлиц" }, { type: "color", key: "sfBg", label: "Фон" }, { type: "color", key: "sfBuyColor", label: "Набор юрлиц (BUY)" }, { type: "color", key: "sfSellColor", label: "Сброс юрлиц (SELL)" }, { type: "color", key: "sfAbsorbColor", label: "Поглощение" }] },
    adx: { dotKey: "adxColor", alertKey: "adx", alertLabel: "Уведомление ADX (+DI / -DI)", fields: [{ type: "color", key: "adxBg", label: "Фон" }, { type: "color", key: "adxColor", label: "Линия ADX" }, { type: "color", key: "diPlusColor", label: "+DI (быки)" }, { type: "color", key: "diMinusColor", label: "-DI (медведи)" }, { type: "width", key: "adxW", label: "Толщина", opts: [1, 2, 3] }] },
  };

  function syncIndCfgInputs() {
    document.querySelectorAll('#indicators-drawer input[type="color"][data-cfg-key]').forEach((inp) => { if (theme[inp.dataset.cfgKey]) inp.value = theme[inp.dataset.cfgKey]; });
    document.querySelectorAll('#indicators-drawer input[type="checkbox"][data-state-key]').forEach((chk) => { chk.checked = Boolean(state[chk.dataset.stateKey]); });
    document.querySelectorAll('#indicators-drawer input[type="range"][data-cfg-key]').forEach((rng) => {
      const v = theme[rng.dataset.cfgKey] ?? IND_COLOR_DEFAULTS[rng.dataset.cfgKey] ?? 30;
      rng.value = String(v);
      const valEl = rng.parentElement?.querySelector(".ind-cfg-range-val");
      if (valEl) valEl.textContent = `${v}%`;
    });
    document.querySelectorAll('#indicators-drawer .ind-cfg-pill[data-cfg-key]').forEach((btn) => {
      const cur = Number(theme[btn.dataset.cfgKey] ?? IND_COLOR_DEFAULTS[btn.dataset.cfgKey] ?? 0);
      btn.classList.toggle("active", Math.abs(cur - Number(btn.dataset.cfgVal)) < 0.05);
    });
  }

  function initIndicatorConfigPanels() {
    const drawer = $("indicators-drawer");
    if (!drawer || drawer.dataset.cfgInit === "1") return;
    drawer.dataset.cfgInit = "1";
    const STYLE_OPTS = [{ v: 0, txt: "───", title: "Сплошная" }, { v: 2, txt: "---", title: "Пунктир" }, { v: 1, txt: "···", title: "Точки" }];

    drawer.querySelectorAll(".ind-row").forEach((row) => {
      const sw = row.querySelector("input[data-ind], input[data-layer-ind]");
      if (!sw) return;
      const indId = sw.dataset.ind || sw.dataset.layerInd;
      const schema = IND_CFG_SCHEMA[indId];
      if (!schema) return;

      const wrap = document.createElement("div");
      wrap.className = "ind-item-wrap"; wrap.dataset.cfgId = indId; wrap.dataset.indName = row.dataset.indName || "";
      row.parentNode.insertBefore(wrap, row); wrap.appendChild(row);

      const actions = document.createElement("div"); actions.className = "ind-row-actions";
      const cfgBtn = document.createElement("button"); cfgBtn.type = "button"; cfgBtn.className = "btn-ind-cfg"; cfgBtn.dataset.toggleCfg = indId; cfgBtn.textContent = "⚙";
      sw.parentNode.insertBefore(actions, sw); actions.appendChild(cfgBtn); actions.appendChild(sw);

      const panel = document.createElement("div"); panel.className = "ind-cfg-panel"; panel.dataset.cfgPanel = indId;
      panel.innerHTML = `<div class="ind-cfg-head"><span class="ind-cfg-title">Параметры и дизайн</span><button type="button" class="ind-cfg-reset" data-reset-ind-cfg="${indId}">↺ Сбросить</button></div>`;

      // v98: Unified Alert shortcut button right inside indicator's ⚙ parameters panel!
      const alertBtn = document.createElement("button");
      alertBtn.type = "button";
      alertBtn.className = "ind-cfg-alert-btn";
      alertBtn.dataset.cfgAlertKey = schema.alertKey || "price";
      alertBtn.innerHTML = `<svg class="ui-ico" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg><span>${schema.alertLabel || "Добавить уведомление"}</span>`;
      panel.appendChild(alertBtn);

      for (const f of schema.fields) {
        const r = document.createElement("div"); r.className = "ind-cfg-row";
        const lbl = document.createElement("span"); lbl.textContent = f.label; r.appendChild(lbl);
        if (f.type === "bool") {
          const chk = document.createElement("input"); chk.type = "checkbox"; chk.className = "tv-switch"; chk.dataset.stateKey = f.stateKey; chk.checked = Boolean(state[f.stateKey]); r.appendChild(chk);
        } else if (f.type === "color") {
          const inp = document.createElement("input"); inp.type = "color"; inp.dataset.cfgKey = f.key; inp.value = theme[f.key] || IND_COLOR_DEFAULTS[f.key] || "#38bdf8"; r.appendChild(inp);
        } else if (f.type === "width") {
          const pills = document.createElement("div"); pills.className = "ind-cfg-pills";
          f.opts.forEach((wv) => { const b = document.createElement("button"); b.type = "button"; b.className = "ind-cfg-pill"; b.dataset.cfgKey = f.key; b.dataset.cfgVal = String(wv); b.textContent = `${wv}px`; pills.appendChild(b); });
          r.appendChild(pills);
        } else if (f.type === "style") {
          const pills = document.createElement("div"); pills.className = "ind-cfg-pills";
          STYLE_OPTS.forEach((st) => { const b = document.createElement("button"); b.type = "button"; b.className = "ind-cfg-pill"; b.dataset.cfgKey = f.key; b.dataset.cfgVal = String(st.v); b.textContent = st.txt; pills.appendChild(b); });
          r.appendChild(pills);
        } else if (f.type === "alpha") {
          const rw = document.createElement("div"); rw.className = "ind-cfg-range-wrap";
          const rng = document.createElement("input"); rng.type = "range"; rng.className = "ind-cfg-range"; rng.min = String(f.min); rng.max = String(f.max); rng.dataset.cfgKey = f.key; rng.value = String(theme[f.key] ?? 30);
          const vs = document.createElement("span"); vs.className = "ind-cfg-range-val"; vs.textContent = `${rng.value}%`;
          rw.appendChild(rng); rw.appendChild(vs); r.appendChild(rw);
        }
        panel.appendChild(r);
      }
      wrap.appendChild(panel);
    });

    drawer.addEventListener("click", (e) => {
      const cfgToggle = e.target.closest("button[data-toggle-cfg]");
      if (cfgToggle) {
        e.preventDefault(); e.stopPropagation();
        const wrap = cfgToggle.closest(".ind-item-wrap");
        const willOpen = !wrap.classList.contains("cfg-open");
        drawer.querySelectorAll(".ind-item-wrap.cfg-open").forEach((w) => { if (w !== wrap) w.classList.remove("cfg-open"); });
        wrap.classList.toggle("cfg-open", willOpen);
        return;
      }
      const alertCfgBtn = e.target.closest("button.ind-cfg-alert-btn[data-cfg-alert-key]");
      if (alertCfgBtn) {
        e.preventDefault(); e.stopPropagation();
        const aKey = alertCfgBtn.dataset.cfgAlertKey;
        openIndicatorsDrawer(false);
        openAlertsDrawer(true, aKey);
        return;
      }
      const pill = e.target.closest("button.ind-cfg-pill[data-cfg-key]");
      if (pill) { e.preventDefault(); e.stopPropagation(); theme[pill.dataset.cfgKey] = Number(pill.dataset.cfgVal); applyTheme(theme, true, pill.dataset.cfgKey); return; }
      const rstBtn = e.target.closest("button[data-reset-ind-cfg]");
      if (rstBtn) {
        e.preventDefault(); e.stopPropagation();
        const schema = IND_CFG_SCHEMA[rstBtn.dataset.resetIndCfg]; if (!schema) return;
        const basePreset = isLightHex(theme.panelBg) ? THEME_PRESETS.light : THEME_PRESETS.dark;
        const patch = {};
        for (const f of schema.fields) if (f.key) patch[f.key] = (f.key in basePreset) ? basePreset[f.key] : (IND_COLOR_DEFAULTS[f.key] ?? theme[f.key]);
        applyTheme({ ...theme, ...patch }, true, "__all__");
      }
    });
    drawer.addEventListener("change", (e) => {
      const stateChk = e.target.closest("input[data-state-key]");
      if (stateChk) {
        state[stateChk.dataset.stateKey] = Boolean(stateChk.checked);
        scheduleOverlayDraw();
      }
    });
    drawer.addEventListener("input", (e) => {
      const inp = e.target.closest("input[data-cfg-key]");
      if (!inp) return;
      theme[inp.dataset.cfgKey] = inp.type === "range" ? Number(inp.value) : inp.value;
      applyTheme(theme, true, inp.dataset.cfgKey);
    });
    syncIndCfgInputs();
  }

  function openIndicatorsDrawer(open, focusCfgId = null) {
    $("indicators-backdrop")?.classList.toggle("is-open", open);
    $("indicators-drawer")?.classList.toggle("is-open", open);
    if (open) {
      openThemeDrawer(false); openAlertsDrawer(false); openInstallDrawer(false); openCoinDrawer(false); openNewsDrawer(false);
      if ($("ind-search")) $("ind-search").value = "";
      document.querySelectorAll(".ind-row, .ind-item-wrap").forEach((r) => r.classList.remove("search-hidden"));
      syncIndCfgInputs();
      if (focusCfgId) {
        document.querySelectorAll("#indicators-drawer .ind-item-wrap").forEach((w) => w.classList.toggle("cfg-open", w.dataset.cfgId === focusCfgId));
      }
    }
  }

  $("btn-indicators-open")?.addEventListener("click", () => openIndicatorsDrawer(true));
  $("btn-indicators-close")?.addEventListener("click", () => openIndicatorsDrawer(false));
  $("btn-indicators-done")?.addEventListener("click", () => openIndicatorsDrawer(false));
  $("indicators-backdrop")?.addEventListener("click", () => openIndicatorsDrawer(false));
  $("ind-search")?.addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll("#indicators-drawer .ind-item-wrap").forEach((w) => {
      const txt = (w.dataset.indName || "") + " " + (w.querySelector(".ind-row")?.textContent.toLowerCase() || "");
      w.classList.toggle("search-hidden", Boolean(q) && !txt.includes(q));
    });
  });

  initIndicatorConfigPanels();

  function layoutMobileChartPanes() {
    if (window.innerWidth > 768 || document.body.dataset.mtab !== "chart") return;
    const panes = [
      { card: $("rinsig-card"), wrap: rinsigWrap },
      { card: $("smartflow-card"), wrap: smartflowWrap },
      { card: $("adx-card"), wrap: adxWrap },
    ];
    const primary = document.querySelector(".primary-column");
    const availH = primary ? primary.getBoundingClientRect().height : (window.innerHeight - 190);
    if (availH < 220) return;
    const vis = panes.filter((p) => p.card && p.wrap && !p.card.classList.contains("ind-pane-hidden"));
    if (!vis.length) return;
    const maxSub = Math.max(100, Math.min(availH * 0.48, availH - 210));
    const perH = Math.max(64, Math.min(145, Math.floor(maxSub / vis.length) - 46));
    vis.forEach((p) => { p.wrap.style.height = `${perH}px`; });
  }

  $("indicators-drawer")?.addEventListener("change", (e) => {
    const layerChk = e.target.closest("input[data-layer-ind]");
    if (layerChk) {
      state.layers[layerChk.dataset.layerInd] = layerChk.checked;
      saveLayersState(); syncLayerCheckboxes(); scheduleOverlayDraw();
      return;
    }
    const chk = e.target.closest("input[data-ind]");
    if (!chk) return;
    activeInds[chk.dataset.ind] = chk.checked;
    saveIndicatorsState(); applyIndicatorVisibility(); recomputeAllIndicators();
  });

  $("ind-quick-sets")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-indset]");
    if (!btn) return;
    const s = btn.dataset.indset;
    Object.keys(activeInds).forEach((k) => { activeInds[k] = false; });
    if (s === "empty") {
      Object.keys(state.layers).forEach((k) => { state.layers[k] = false; });
    } else if (s === "trend") {
      state.layers.newsMarkers = true; state.layers.futureEvents = true; state.layers.zones = true; state.layers.poc = true;
      activeInds.ribbon = true; activeInds.adx = true;
    } else if (s === "signal") {
      state.layers.newsMarkers = true; state.layers.futureEvents = true; state.layers.zones = true;
      activeInds.ribbon = true; activeInds.rinsignal = true;
    } else if (s === "smartflow") {
      state.layers.newsMarkers = true; state.layers.futureEvents = true; state.layers.zones = true; state.layers.poc = true; state.layers.msb = true;
      activeInds.smartflow = true; activeInds.adx = true;
    } else if (s === "full") {
      state.layers.newsMarkers = true; state.layers.futureEvents = true; state.layers.corpEvents = true; state.layers.zones = true; state.layers.poc = true; state.layers.msb = true;
      activeInds.ribbon = true; activeInds.rinsignal = true; activeInds.smartflow = true; activeInds.adx = true;
    }
    saveLayersState(); syncLayerCheckboxes(); saveIndicatorsState(); applyIndicatorVisibility(); recomputeAllIndicators();
  });

  $("btn-ind-clear-all")?.addEventListener("click", () => {
    Object.keys(activeInds).forEach((k) => { activeInds[k] = false; });
    Object.keys(state.layers).forEach((k) => { state.layers[k] = false; });
    saveLayersState(); syncLayerCheckboxes(); saveIndicatorsState(); applyIndicatorVisibility(); recomputeAllIndicators();
  });

  // Floating chart pills clicks
  $("chart-next-event-pill")?.addEventListener("click", () => {
    const eid = $("chart-next-event-pill")?.dataset?.evid;
    const ev = (state.snapshot?.timeline?.upcoming || []).find((x) => x.id === eid);
    if (ev) {
      jumpToEventOnChart(ev);
      focusNewsCardInList(ev.id);
    }
  });
  $("chart-regime-pill")?.addEventListener("click", () => {
    openIndicatorsDrawer(true, "ribbon");
  });

  // v98: Flicker-Free Persistent Subchart Pane Reordering (CSS flex order + localStorage)
  const PANE_ORDER_KEY = "proinvest_pane_order_v1";
  const DEFAULT_PANE_ORDER = ["rinsignal", "smartflow", "adx"];
  let paneOrder = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PANE_ORDER_KEY) || "null");
      if (Array.isArray(saved) && saved.length) {
        const clean = saved.filter((id) => DEFAULT_PANE_ORDER.includes(id));
        for (const id of DEFAULT_PANE_ORDER) if (!clean.includes(id)) clean.push(id);
        return clean;
      }
    } catch (_) {}
    return [...DEFAULT_PANE_ORDER];
  })();

  function savePaneOrder() { try { localStorage.setItem(PANE_ORDER_KEY, JSON.stringify(paneOrder)); } catch (_) {} }

  function applyPaneOrder() {
    const stack = $("subcharts-stack");
    if (!stack) return;
    const visibleIds = [];
    paneOrder.forEach((id, idx) => {
      const card = stack.querySelector(`.subchart-card[data-pane-id="${id}"]`);
      if (!card) return;
      card.style.order = String(idx);
      if (!card.classList.contains("ind-pane-hidden")) visibleIds.push(id);
    });
    const firstVis = visibleIds[0] || null;
    const lastVis = visibleIds[visibleIds.length - 1] || null;
    paneOrder.forEach((id) => {
      const card = stack.querySelector(`.subchart-card[data-pane-id="${id}"]`);
      if (!card) return;
      const upBtn = card.querySelector('button[data-move-pane="up"]');
      const dnBtn = card.querySelector('button[data-move-pane="down"]');
      if (upBtn) upBtn.disabled = id === firstVis;
      if (dnBtn) dnBtn.disabled = id === lastVis;
    });
  }

  $("subcharts-stack")?.addEventListener("click", (e) => {
    const moveBtn = e.target.closest("button[data-move-pane]");
    if (!moveBtn || moveBtn.disabled) return;
    e.stopPropagation();
    const card = moveBtn.closest(".subchart-card[data-pane-id]");
    if (!card) return;
    const paneId = card.dataset.paneId;
    const dir = moveBtn.dataset.movePane === "up" ? -1 : 1;
    const stack = $("subcharts-stack");
    const visOrder = paneOrder.filter((id) => {
      const c = stack?.querySelector(`.subchart-card[data-pane-id="${id}"]`);
      return c && !c.classList.contains("ind-pane-hidden");
    });
    const visIdx = visOrder.indexOf(paneId);
    const targetVisIdx = visIdx + dir;
    if (visIdx < 0 || targetVisIdx < 0 || targetVisIdx >= visOrder.length) return;
    const iA = paneOrder.indexOf(paneId);
    const iB = paneOrder.indexOf(visOrder[targetVisIdx]);
    if (iA < 0 || iB < 0) return;
    [paneOrder[iA], paneOrder[iB]] = [paneOrder[iB], paneOrder[iA]];
    savePaneOrder(); applyPaneOrder();
    requestAnimationFrame(() => { resizeChart(); scheduleOverlayDraw(); });
  });
  applyPaneOrder();

  function fmtCompactNum(v) {
    const a = Math.abs(v);
    if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return v.toFixed(0);
  }

  function calcAtrTrailingStop(candles, period = 22, mult = 3.0) {
    const n = candles.length;
    if (n < period + 2) return [];
    const tr = new Array(n).fill(0);
    tr[0] = candles[0].high - candles[0].low;
    for (let i = 1; i < n; i++) {
      tr[i] = Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close)
      );
    }
    const atr = new Array(n).fill(0);
    let s = 0;
    for (let i = 0; i < period; i++) s += tr[i];
    atr[period - 1] = s / period;
    for (let i = period; i < n; i++) atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;

    let dir = 1, stop = candles[period - 1].low;
    const out = [];
    for (let i = period; i < n; i++) {
      let hh = -Infinity, ll = Infinity;
      for (let j = i - period + 1; j <= i; j++) {
        if (candles[j].high > hh) hh = candles[j].high;
        if (candles[j].low < ll) ll = candles[j].low;
      }
      const longStop = hh - mult * atr[i];
      const shortStop = ll + mult * atr[i];
      if (dir === 1) {
        stop = Math.max(stop, longStop);
        if (candles[i].close < stop) { dir = -1; stop = shortStop; }
      } else {
        stop = Math.min(stop, shortStop);
        if (candles[i].close > stop) { dir = 1; stop = longStop; }
      }
      out.push({
        time: candles[i].time,
        value: roundIndVal(stop),
        color: dir === 1 ? (theme.atrStopUp || "#10b981") : (theme.atrStopDown || "#ec4899"),
      });
    }
    return out;
  }

  function calcAdxDiClient(candles, period = 14) {
    const n = candles.length;
    if (n < period * 2 + 2) return { adx: [], diPlus: [], diMinus: [] };
    const tr = new Array(n).fill(0), dmP = new Array(n).fill(0), dmM = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
      const up = candles[i].high - candles[i - 1].high;
      const dn = candles[i - 1].low - candles[i].low;
      dmP[i] = up > dn && up > 0 ? up : 0;
      dmM[i] = dn > up && dn > 0 ? dn : 0;
      tr[i] = Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close));
    }
    let atrS = 0, pS = 0, mS = 0;
    for (let i = 1; i <= period; i++) { atrS += tr[i]; pS += dmP[i]; mS += dmM[i]; }
    const diP = [], diM = [], dxArr = [];
    for (let i = period; i < n; i++) {
      if (i > period) {
        atrS = atrS - atrS / period + tr[i];
        pS = pS - pS / period + dmP[i];
        mS = mS - mS / period + dmM[i];
      }
      const pVal = atrS > 1e-12 ? (100 * pS) / atrS : 0;
      const mVal = atrS > 1e-12 ? (100 * mS) / atrS : 0;
      const sum = pVal + mVal;
      const dx = sum > 1e-12 ? (100 * Math.abs(pVal - mVal)) / sum : 0;
      diP.push({ time: candles[i].time, value: Number(pVal.toFixed(2)) });
      diM.push({ time: candles[i].time, value: Number(mVal.toFixed(2)) });
      dxArr.push({ time: candles[i].time, value: dx });
    }
    const adx = [];
    if (dxArr.length >= period) {
      let cur = 0;
      for (let i = 0; i < period; i++) cur += dxArr[i].value;
      cur /= period;
      adx.push({ time: dxArr[period - 1].time, value: Number(cur.toFixed(2)) });
      for (let i = period; i < dxArr.length; i++) {
        cur = (cur * (period - 1) + dxArr[i].value) / period;
        adx.push({ time: dxArr[i].time, value: Number(cur.toFixed(2)) });
      }
    }
    return { adx, diPlus: diP, diMinus: diM };
  }

  function calcVolumeDeltaClient(candles) {
    const bars = [];
    let cum20 = 0;
    const start20 = Math.max(0, candles.length - 20);
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const rng = Math.max(c.high - c.low, 1e-9);
      const clv = ((c.close - c.low) - (c.high - c.close)) / rng;
      const delta = (c.volume || 0) * clv;
      if (i >= start20) cum20 += delta;
      bars.push({
        time: c.time,
        value: Number(delta.toFixed(0)),
        color: delta >= 0 ? hexToRgba(theme.bull, 0.78) : hexToRgba(theme.bear, 0.78),
      });
    }
    return { bars, lastVal: bars.length ? bars[bars.length - 1].value : 0, cum20 };
  }

  function calcFvgAndSweeps(candles) {
    const fvgs = [];
    const sweeps = [];
    const n = candles.length;
    const start = Math.max(2, n - 180);
    for (let i = start; i < n; i++) {
      const c0 = candles[i - 2], c2 = candles[i];
      if (c2.low > c0.high) {
        let filled = false;
        for (let j = i + 1; j < n; j++) { if (candles[j].low <= c0.high) { filled = true; break; } }
        if (!filled) fvgs.push({ side: "bull", startTime: c0.time, low: c0.high, high: c2.low });
      } else if (c2.high < c0.low) {
        let filled = false;
        for (let j = i + 1; j < n; j++) { if (candles[j].high >= c0.low) { filled = true; break; } }
        if (!filled) fvgs.push({ side: "bear", startTime: c0.time, low: c2.high, high: c0.low });
      }
      if (i >= 12) {
        let prevHi = -Infinity, prevLo = Infinity;
        for (let k = i - 10; k < i; k++) {
          if (candles[k].high > prevHi) prevHi = candles[k].high;
          if (candles[k].low < prevLo) prevLo = candles[k].low;
        }
        if (c2.high > prevHi && c2.close < prevHi) sweeps.push({ side: "bear", time: c2.time, price: c2.high });
        else if (c2.low < prevLo && c2.close > prevLo) sweeps.push({ side: "bull", time: c2.time, price: c2.low });
      }
    }
    return { fvgs: fvgs.slice(-8), sweeps: sweeps.slice(-10) };
  }

  function calcPeriodLevels(candles) {
    if (!candles || candles.length < 10) return [];
    const dayKey = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
    const weekKey = (ts) => {
      const d = new Date(ts * 1000);
      const day = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() - day + 1);
      return d.toISOString().slice(0, 10);
    };
    const lastDay = dayKey(candles[candles.length - 1].time);
    const lastWeek = weekKey(candles[candles.length - 1].time);
    let prevDayKey = "", prevWeekKey = "";
    let pdh = -Infinity, pdl = Infinity, pwh = -Infinity, pwl = Infinity;
    for (let i = candles.length - 1; i >= 0; i--) {
      const dk = dayKey(candles[i].time);
      if (dk !== lastDay) {
        if (!prevDayKey) prevDayKey = dk;
        if (dk === prevDayKey) { pdh = Math.max(pdh, candles[i].high); pdl = Math.min(pdl, candles[i].low); }
      }
      const wk = weekKey(candles[i].time);
      if (wk !== lastWeek) {
        if (!prevWeekKey) prevWeekKey = wk;
        if (wk === prevWeekKey) { pwh = Math.max(pwh, candles[i].high); pwl = Math.min(pwl, candles[i].low); }
      }
    }
    const out = [];
    if (Number.isFinite(pdh)) out.push({ label: "PDH", price: pdh, col: "#f59e0b" });
    if (Number.isFinite(pdl)) out.push({ label: "PDL", price: pdl, col: "#f59e0b" });
    if (Number.isFinite(pwh)) out.push({ label: "PWH", price: pwh, col: "#38bdf8" });
    if (Number.isFinite(pwl)) out.push({ label: "PWL", price: pwl, col: "#38bdf8" });
    return out;
  }

  function drawAdvancedProOverlays(ctx, plotW, plotH) {
    const btcMeta = getTargetMeta("btc");
    const candles = state.candles;
    if (!candles || !candles.length) return;

    // 🏛 Exact v98 Institutional / Legal-Entity Whale Deals Overlay
    // (Yellow BUY / Pink-Red SELL horizontal lines + Glowing Cyan/Red Arrows + Non-Colliding $ Labels + Neon Absorption Circles)
    if (activeInds.smartflow && state.instFlowData) {
      const data = state.instFlowData;
      const longCol = theme.sfBuyColor || "#00e5ff";
      const shortCol = theme.sfSellColor || "#ff2e55";
      const absorbCol = theme.sfAbsorbColor || "#00ff88";

      ctx.save();

      // 1. Key Institutional Horizontal Levels (Yellow BUY Support / Pink-Red SELL Resistance)
      if (state.instFlowShowLevels) {
        const drawInstLevel = (lvl, colorHex, labelText) => {
          if (!lvl || !Number.isFinite(lvl.price)) return;
          const y = candleSeries.priceToCoordinate(lvl.price);
          if (y === null || y < 8 || y > plotH - 8) return;
          const dy = Math.round(y) + 0.5;
          ctx.save();
          ctx.strokeStyle = hexToRgba(colorHex, 0.85);
          ctx.lineWidth = 1.6;
          ctx.setLineDash([7, 4]);
          ctx.beginPath(); ctx.moveTo(0, dy); ctx.lineTo(plotW, dy); ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = "700 10px ui-monospace, SFMono-Regular, Consolas, monospace";
          const txt = `${labelText} ${fmtUsdCompact(lvl.usd)}`;
          const tw = ctx.measureText(txt).width;
          const bw = tw + 12, bh = 16;
          const bx = Math.max(6, plotW - bw - 8);
          const by = Math.max(4, Math.min(plotH - bh - 4, dy - bh / 2));
          ctx.fillStyle = "rgba(10, 14, 22, 0.92)";
          ctx.fillRect(bx, by, bw, bh);
          ctx.strokeStyle = colorHex; ctx.lineWidth = 1; ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
          ctx.fillStyle = colorHex; ctx.textAlign = "left"; ctx.textBaseline = "middle";
          ctx.fillText(txt, bx + 6, by + bh / 2 + 0.5);
          ctx.restore();
        };
        drawInstLevel(data.supLevel, "#facc15", "Юрлица BUY");
        drawInstLevel(data.resLevel, "#ff2e55", "Юрлица SELL");
      }

      if (state.instFlowShowChart) {
        const isCompact = plotW < 520;

        // 2. Institutional Directional Arrows & Non-Colliding Dollar Labels (Largest Whales First!)
        const placedBoxes = [];
        const sortedDeals = (data.deals || []).slice().sort((a, b) => b.usd - a.usd);
        ctx.font = isCompact ? "800 9px ui-monospace, Consolas, monospace" : "800 10px ui-monospace, Consolas, monospace";

        for (const d of sortedDeals) {
          const sx = dataTimeToX(btcMeta, d.time);
          if (sx === null || sx < 10 || sx > plotW - 10) continue;
          const isLong = d.side === "long";
          const anchorY = candleSeries.priceToCoordinate(isLong ? d.low : d.high);
          if (anchorY === null || anchorY < -10 || anchorY > plotH + 10) continue;

          const col = isLong ? longCol : shortCol;
          const sz = isCompact ? (3.5 + d.strength * 0.8) : (4.5 + d.strength * 1.1);
          const ay = isLong ? Math.min(plotH - 14, anchorY + 9) : Math.max(14, anchorY - 9);

          ctx.save();
          ctx.fillStyle = col;
          ctx.shadowColor = col;
          ctx.shadowBlur = d.isStrong ? 9 : 4;
          ctx.beginPath();
          if (isLong) { ctx.moveTo(sx, ay - sz); ctx.lineTo(sx - sz * 0.85, ay + sz * 0.8); ctx.lineTo(sx + sz * 0.85, ay + sz * 0.8); }
          else { ctx.moveTo(sx, ay + sz); ctx.lineTo(sx - sz * 0.85, ay - sz * 0.8); ctx.lineTo(sx + sz * 0.85, ay - sz * 0.8); }
          ctx.closePath(); ctx.fill(); ctx.restore();

          const tw = ctx.measureText(d.label).width;
          const lx = Math.max(4, Math.min(plotW - tw - 4, sx - tw / 2));
          const ly = isLong ? Math.min(plotH - 8, ay + sz + 11) : Math.max(10, ay - sz - 8);
          const box = { x1: lx - 3, x2: lx + tw + 3, y1: ly - 7, y2: ly + 7 };
          const overlaps = placedBoxes.some((b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2));
          if (!overlaps) {
            placedBoxes.push(box);
            ctx.save();
            ctx.fillStyle = "rgba(8, 12, 20, 0.78)";
            ctx.fillRect(lx - 3, ly - 6, tw + 6, 12);
            ctx.fillStyle = col;
            ctx.textAlign = "left"; ctx.textBaseline = "middle";
            ctx.fillText(d.label, lx, ly);
            ctx.restore();
          }
        }

        // 3. Glowing Neon Institutional Absorption Circles at Turning Points
        for (const a of (data.absorptions || [])) {
          const sx = dataTimeToX(btcMeta, a.time);
          if (sx === null || sx < 8 || sx > plotW - 8) continue;
          const sy = candleSeries.priceToCoordinate(a.price);
          if (sy === null || sy < 8 || sy > plotH - 8) continue;
          const col = a.side === "long" ? absorbCol : shortCol;
          const rad = isCompact ? 7.5 : 10.5;
          ctx.save();
          ctx.strokeStyle = col;
          ctx.lineWidth = isCompact ? 1.8 : 2.3;
          ctx.shadowColor = col;
          ctx.shadowBlur = 12;
          ctx.beginPath(); ctx.arc(sx, sy, rad, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = hexToRgba(col, 0.14);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();
    }
  }
  document.querySelectorAll("[data-close-pane]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.closePane;
      if (p === "osc") { activeInds.rsi = false; activeInds.cci = false; }
      else if (p in activeInds) activeInds[p] = false;
      saveIndicatorsState(); applyIndicatorVisibility(); recomputeAllIndicators();
    });
  });

  // ------------------------------------------------------------------
  // TradingView-Style Smartphone Bar & Floating Draw Strip
  // ------------------------------------------------------------------
  function syncTvMobileBar() {
    const mktLbl = state.market === "sp500" ? "S&P" : "NDX";
    if ($("tvb-market-label")) $("tvb-market-label").textContent = `${mktLbl} • ${state.symbol}`;
    if ($("tvb-tf-label")) $("tvb-tf-label").textContent = state.tf;
    const mdb = $("mobile-draw-bar");
    if (mdb) {
      mdb.querySelectorAll("[data-mtool]").forEach((b) => b.classList.toggle("active", b.dataset.mtool === state.drawTool));
      if ($("mdb-color-dot")) $("mdb-color-dot").style.background = state.drawColor;
      if ($("mdb-clone")) $("mdb-clone").disabled = !state.selectedDrawId;
      if ($("mdb-undo")) $("mdb-undo").disabled = state.drawings.length === 0;
      if ($("mdb-del")) $("mdb-del").disabled = !state.selectedDrawId;
    }
    $("tvb-draw")?.classList.toggle("active", state.drawTool !== "cursor" || $("mobile-draw-bar")?.classList.contains("is-open"));
  }

  function openMobileMenuAboveTvBar(menuEl) {
    if (!menuEl) return;
    const wasHidden = menuEl.classList.contains("hidden");
    closeAllDropdowns();
    if (!wasHidden) return;
    menuEl.classList.remove("hidden");
    menuEl.style.top = "auto";
    menuEl.style.bottom = "calc(108px + env(safe-area-inset-bottom, 0px))";
  }

  $("tvb-market")?.addEventListener("click", () => openCoinDrawer(true));
  $("tvb-tf")?.addEventListener("click", (e) => { e.stopPropagation(); openMobileMenuAboveTvBar($("tf-group")); });
  $("tvb-draw")?.addEventListener("click", () => {
    const mdb = $("mobile-draw-bar");
    if (!mdb) return;
    const nextOpen = !mdb.classList.contains("is-open");
    mdb.classList.toggle("is-open", nextOpen);
    if (!nextOpen && state.drawTool !== "cursor") setDrawTool("cursor");
    syncTvMobileBar();
  });
  $("tvb-ind")?.addEventListener("click", () => openIndicatorsDrawer(true));
  $("tvb-alerts")?.addEventListener("click", () => openAlertsDrawer(true, "price"));

  $("mobile-draw-bar")?.addEventListener("click", (e) => {
    const tBtn = e.target.closest("button[data-mtool]");
    if (tBtn) { setDrawTool(state.drawTool === tBtn.dataset.mtool ? "cursor" : tBtn.dataset.mtool); syncTvMobileBar(); return; }
    if (e.target.closest("#mdb-width-cycle")) {
      const ws = [1, 2, 3, 4, 6];
      const nextW = ws[(ws.indexOf(state.drawWidth) + 1) % ws.length];
      applyDrawWidth(nextW);
    } else if (e.target.closest("#mdb-lstyle-cycle")) {
      const ss = ["solid", "dashed", "dotted"];
      const nextS = ss[(ss.indexOf(state.drawLineStyle) + 1) % ss.length];
      applyDrawLineStyle(nextS);
    } else if (e.target.closest("#mdb-settings")) {
      const menu = $("draw-color-group");
      if (menu) {
        const wasHidden = menu.classList.contains("hidden");
        closeAllDropdowns();
        if (wasHidden) { updateDrawButtons(); menu.classList.remove("hidden"); }
      }
    } else if (e.target.closest("#mdb-clone")) $("btn-draw-clone")?.click();
    else if (e.target.closest("#mdb-undo")) $("btn-draw-undo")?.click();
    else if (e.target.closest("#mdb-del")) $("btn-draw-del")?.click();
    else if (e.target.closest("#mdb-close")) { setDrawTool("cursor"); $("mobile-draw-bar").classList.remove("is-open"); }
    syncTvMobileBar();
  });
  $("mdb-color-input")?.addEventListener("input", (e) => { applyDrawColor(e.target.value); syncTvMobileBar(); });

  const origUpdateDrawButtons = updateDrawButtons;
  updateDrawButtons = function () {
    origUpdateDrawButtons(); syncTvMobileBar();
    if (window.innerWidth <= 768 && state.selectedDrawId) $("mobile-draw-bar")?.classList.add("is-open");
  };

  // ------------------------------------------------------------------
  // NASDAQ / S&P 500 Stock & Index Selector Drawer + Live Search
  // ------------------------------------------------------------------
  const stockCatalogs = { nasdaq: [], sp500: [] };
  let browseMarket = state.market;
  let coinTab = "top";
  let remoteSearchItems = null;
  let searchTimer = null;
  let favStocks = new Set(["^NDX", "^GSPC", "NVDA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "TSLA", "AMD", "AVGO", "NFLX", "JPM", "XOM"]);
  try {
    const sf = JSON.parse(localStorage.getItem(FAV_STOCKS_KEY) || "null");
    if (Array.isArray(sf) && sf.length) favStocks = new Set(sf);
  } catch (_) {}

  function saveFavStocks() { try { localStorage.setItem(FAV_STOCKS_KEY, JSON.stringify(Array.from(favStocks))); } catch (_) {} }

  function syncStockLabelsUi() {
    const sym = state.symbol;
    const mktName = state.market === "sp500" ? "S&P 500" : "NASDAQ";
    if ($("coin-current-label")) $("coin-current-label").textContent = sym;
    if ($("stock-ticker-label")) $("stock-ticker-label").textContent = `${mktName} • ${sym}`;
    $("market-switch-group")?.querySelectorAll("button[data-mkt]").forEach((b) => b.classList.toggle("active", b.dataset.mkt === state.market));
    document.title = `${sym} • ${mktName} • ProInvest`;

    const aSel = $("alert-chart");
    if (aSel) {
      const optMap = {
        rinsignal: `★ ${sym} RinSignal Pro (Точки входа)`,
        ribbon: `${sym} Trend Ribbon Pro (Сила тренда)`,
        smartflow: `🏛 ${sym} Сделки юрлиц / Китов`,
        adx: `${sym} ADX (14) — Пересечение +DI / -DI`,
        price: `${sym} Цена акции`,
        vix: "Индекс страха VIX",
      };
      Array.from(aSel.options).forEach((opt) => { if (optMap[opt.value]) opt.textContent = optMap[opt.value]; });
    }
    syncTvMobileBar();
  }

  function renderStockList() {
    const listEl = $("coin-list");
    if (!listEl) return;
    const mkt = browseMarket || state.market;
    const mktName = mkt === "sp500" ? "S&P 500" : "NASDAQ-100";
    const curCat = stockCatalogs[mkt] || [];

    if ($("coin-drawer-title")) $("coin-drawer-title").textContent = mkt === "sp500" ? "S&P 500 и индексы" : "NASDAQ-100 и индексы";
    $("coin-ex-group")?.querySelectorAll("button[data-cmkt]").forEach((b) => b.classList.toggle("active", b.dataset.cmkt === mkt));
    if ($("coin-catalog-sub")) $("coin-catalog-sub").textContent = curCat.length ? `${curCat.length} бумаг и индексов (${mktName})` : "Загрузка каталога...";

    const q = ($("coin-search")?.value || "").trim().toUpperCase();
    let items = q && remoteSearchItems ? remoteSearchItems : curCat;
    if (q && !remoteSearchItems) {
      items = curCat.filter((c) => c.symbol.toUpperCase().includes(q) || (c.name || "").toUpperCase().includes(q) || (c.sector || "").toUpperCase().includes(q));
    } else if (!q && coinTab === "fav") {
      const combined = [...(stockCatalogs.nasdaq || []), ...(stockCatalogs.sp500 || [])];
      const byS = new Map(); combined.forEach((c) => { if (!byS.has(c.symbol)) byS.set(c.symbol, c); });
      items = Array.from(byS.values()).filter((c) => favStocks.has(c.symbol));
    } else if (!q && coinTab === "gainers") {
      items = [...curCat].filter((c) => c.price > 0).sort((a, b) => b.change_pct - a.change_pct);
    } else if (!q && coinTab === "losers") {
      items = [...curCat].filter((c) => c.price > 0).sort((a, b) => a.change_pct - b.change_pct);
    }

    if (!items.length) {
      listEl.innerHTML = `<div class="empty-msg">${coinTab === "fav" && !q ? "Добавьте акции звёздочкой ★ в избранное." : "Акции не найдены — попробуйте другой тикер."}</div>`;
      return;
    }

    listEl.innerHTML = items.slice(0, 140).map((c) => {
      const isFav = favStocks.has(c.symbol);
      const isActive = c.symbol === state.symbol && (c.market || mkt) === state.market;
      const chgCls = c.change_pct >= 0 ? "up" : "down";
      const chgStr = c.price > 0 ? `${c.change_pct >= 0 ? "+" : ""}${Number(c.change_pct || 0).toFixed(2)}%` : "—";
      const pxStr = c.price > 0 ? fmtPrice(c.price, Boolean(c.is_index || String(c.symbol).startsWith("^"))) : "—";
      const rowMkt = c.market || mkt;
      return `
        <div class="coin-row ${isActive ? "active" : ""}" data-csym="${escapeHtml(c.symbol)}" data-cmkt="${escapeHtml(rowMkt)}">
          <div class="coin-row-left">
            <button type="button" class="coin-fav-btn ${isFav ? "fav" : ""}" data-cfav="${escapeHtml(c.symbol)}" title="В избранное">${isFav ? "★" : "☆"}</button>
            <div class="coin-name-col">
              <div class="coin-pair-line">
                <span>${escapeHtml(c.symbol)}</span>
                <span class="coin-fut-badge">${c.is_index ? "INDEX" : (rowMkt === "sp500" ? "S&P" : "NDX")}</span>
              </div>
              <div class="coin-vol-sub">${escapeHtml((c.name || "").slice(0, 26))} • ${escapeHtml(c.market_cap_fmt || "—")}</div>
            </div>
          </div>
          <div class="coin-row-right">
            <span class="coin-row-price">${escapeHtml(pxStr)}</span>
            <span class="coin-row-chg ${chgCls}">${chgStr}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  async function fetchStocksCatalog(targetMkt = "nasdaq") {
    try {
      const resp = await fetch(`/api/symbols?market=${encodeURIComponent(targetMkt)}`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (Array.isArray(data.symbols)) {
        stockCatalogs[targetMkt] = data.symbols;
        renderStockList();
      }
    } catch (_) {}
  }

  function openCoinDrawer(open) {
    $("coin-backdrop")?.classList.toggle("is-open", open);
    $("coin-drawer")?.classList.toggle("is-open", open);
    if (open) {
      openThemeDrawer(false); openAlertsDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openNewsDrawer(false);
      browseMarket = state.market;
      if (!stockCatalogs[browseMarket]?.length) fetchStocksCatalog(browseMarket);
      else renderStockList();
      const s = $("coin-search");
      if (s && window.innerWidth > 768) setTimeout(() => s.focus(), 120);
    }
  }

  function selectSymbol(sym, targetMkt = null) {
    const clean = String(sym || "NVDA").trim().toUpperCase();
    const nextMkt = targetMkt === "sp500" || targetMkt === "nasdaq" ? targetMkt : state.market;
    openCoinDrawer(false);
    if (clean === state.symbol && nextMkt === state.market && state.chartInitialized) return;

    state.market = nextMkt;
    state.symbol = clean;
    state.rsBench = nextMkt === "nasdaq" ? "^NDX" : "^GSPC";
    state.focusedEventId = null;
    hideEventTooltip();
    try {
      localStorage.setItem(SYMBOL_STORAGE_KEY, state.symbol);
      localStorage.setItem(MARKET_STORAGE_KEY, state.market);
    } catch (_) {}

    state.drawings = loadDrawings(state.symbol);
    state.selectedDrawId = null;
    draftDrawing = null;
    state.lastPrice = 0;
    state.lastCandleSetKey = "";
    state.lastZonesHash = "";
    updateDrawButtons();
    syncStockLabelsUi();

    const badge = $("hist-loading-badge");
    if (badge) { badge.textContent = `⏳ Загрузка ${state.symbol}...`; badge.classList.remove("hidden"); }
    sendConfig();
    renderStockList();
  }

  async function selectMarket(mkt) {
    const nextMkt = mkt === "sp500" ? "sp500" : "nasdaq";
    if (nextMkt === state.market) return;
    if (!stockCatalogs[nextMkt]?.length) await fetchStocksCatalog(nextMkt);
    const cat = stockCatalogs[nextMkt] || [];
    const hasCur = cat.some((c) => c.symbol === state.symbol);
    const nextSym = hasCur ? state.symbol : (nextMkt === "sp500" ? "^GSPC" : "^NDX");
    selectSymbol(nextSym, nextMkt);
  }

  $("market-switch-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-mkt]");
    if (btn) selectMarket(btn.dataset.mkt);
  });
  $("coin-ex-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-cmkt]");
    if (!btn) return;
    browseMarket = btn.dataset.cmkt;
    renderStockList();
    if (!stockCatalogs[browseMarket]?.length) fetchStocksCatalog(browseMarket);
  });
  $("btn-coin-open")?.addEventListener("click", () => openCoinDrawer(true));
  $("btn-coin-close")?.addEventListener("click", () => openCoinDrawer(false));
  $("coin-backdrop")?.addEventListener("click", () => openCoinDrawer(false));
  $("coin-search")?.addEventListener("input", (e) => {
    const q = e.target.value.trim();
    clearTimeout(searchTimer);
    if (!q) { remoteSearchItems = null; renderStockList(); return; }
    renderStockList();
    searchTimer = setTimeout(async () => {
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}&market=${encodeURIComponent(browseMarket)}`);
        if (resp.ok) {
          const d = await resp.json();
          if (($("coin-search")?.value || "").trim() === q) {
            remoteSearchItems = d.symbols || [];
            renderStockList();
          }
        }
      } catch (_) {}
    }, 240);
  });
  $("coin-tab-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-ctab]");
    if (!btn) return;
    coinTab = btn.dataset.ctab;
    $("coin-tab-group").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    renderStockList();
  });
  $("coin-list")?.addEventListener("click", (e) => {
    const favBtn = e.target.closest("button[data-cfav]");
    if (favBtn) {
      e.stopPropagation();
      const s = favBtn.dataset.cfav;
      if (favStocks.has(s)) favStocks.delete(s); else favStocks.add(s);
      saveFavStocks(); renderStockList();
      return;
    }
    const row = e.target.closest(".coin-row[data-csym]");
    if (row) selectSymbol(row.dataset.csym, row.dataset.cmkt);
  });

  // ------------------------------------------------------------------
  // PWA Install Drawer & App Boot
  // ------------------------------------------------------------------
  let deferredInstallPrompt = null;
  const installBtn = $("btn-pwa-install");
  const pwaToast = $("pwa-toast");

  function showPwaToast(text) {
    if (!pwaToast) return;
    pwaToast.textContent = text;
    pwaToast.classList.remove("hidden");
    clearTimeout(pwaToast._t);
    pwaToast._t = setTimeout(() => pwaToast.classList.add("hidden"), 5000);
  }

  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const detectedPlatform = /iphone|ipad|ipod/i.test(navigator.userAgent) ? "ios" : /android/i.test(navigator.userAgent) ? "android" : "desktop";

  function openInstallDrawer(open) {
    $("install-backdrop")?.classList.toggle("is-open", open);
    $("install-drawer")?.classList.toggle("is-open", open);
    if (open) {
      openThemeDrawer(false); openAlertsDrawer(false); openIndicatorsDrawer(false); openCoinDrawer(false); openNewsDrawer(false);
      $("install-native-box")?.classList.toggle("hidden", !deferredInstallPrompt);
      document.querySelectorAll(".install-platform-card").forEach((c) => c.classList.toggle("recommended", c.dataset.platform === detectedPlatform));
    }
  }
  $("btn-install-close")?.addEventListener("click", () => openInstallDrawer(false));
  $("btn-install-done")?.addEventListener("click", () => openInstallDrawer(false));
  $("install-backdrop")?.addEventListener("click", () => openInstallDrawer(false));
  if (installBtn) installBtn.classList.toggle("hidden", isStandalone);

  async function triggerNativeInstall() {
    if (!deferredInstallPrompt) return false;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $("install-native-box")?.classList.add("hidden");
    if (choice.outcome === "accepted") { if (installBtn) installBtn.classList.add("hidden"); openInstallDrawer(false); }
    return true;
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); deferredInstallPrompt = e;
    if (installBtn && !isStandalone) installBtn.classList.remove("hidden");
    $("install-native-box")?.classList.remove("hidden");
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null; if (installBtn) installBtn.classList.add("hidden"); openInstallDrawer(false);
    showPwaToast("Приложение ProInvest установлено!");
  });
  $("btn-install-native")?.addEventListener("click", triggerNativeInstall);
  installBtn?.addEventListener("click", async () => { if (deferredInstallPrompt) await triggerNativeInstall(); else openInstallDrawer(true); });

  // ------------------------------------------------------------------
  // v98: Native-Feeling Swipe-to-Dismiss for ALL Drawers
  // ------------------------------------------------------------------
  function initDrawerSwipeDismiss() {
    const configs = [
      { id: "alerts-drawer", backdropId: "alerts-backdrop", close: () => openAlertsDrawer(false) },
      { id: "theme-drawer", backdropId: "theme-backdrop", close: () => openThemeDrawer(false) },
      { id: "install-drawer", backdropId: "install-backdrop", close: () => openInstallDrawer(false) },
      { id: "indicators-drawer", backdropId: "indicators-backdrop", close: () => openIndicatorsDrawer(false) },
      { id: "coin-drawer", backdropId: "coin-backdrop", close: () => openCoinDrawer(false) },
      { id: "news-drawer", backdropId: "news-backdrop", close: () => openNewsDrawer(false) },
    ];
    const isInteractive = (el) => Boolean(el?.closest?.('input, textarea, select, option, button, a, label.tv-switch, .ind-cfg-range-wrap'));
    const isBottomSheet = (drawer) => {
      try { const cs = getComputedStyle(drawer); return cs.bottom === "0px" && (cs.top === "auto" || window.innerWidth <= 768); }
      catch (_) { return window.innerWidth <= 768; }
    };
    const findScrollParent = (el, stopAt) => {
      let cur = el;
      while (cur && cur !== stopAt && cur !== document.body) {
        try { const cs = getComputedStyle(cur); if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && cur.scrollHeight > cur.clientHeight + 2) return cur; } catch (_) {}
        cur = cur.parentElement;
      }
      return null;
    };
    configs.forEach(({ id, backdropId, close }) => {
      const drawer = $(id);
      if (!drawer || drawer.dataset.swipeInit === "1") return;
      drawer.dataset.swipeInit = "1";
      const backdrop = $(backdropId);
      let tracking = false, dragging = false, bottomMode = false, fromHandle = false, scrollEl = null;
      let startX = 0, startY = 0, lastDelta = 0, lastTime = 0, velocity = 0;

      const clearStyles = () => {
        drawer.style.transition = ""; drawer.style.transform = ""; drawer.classList.remove("is-swiping");
        if (backdrop) { backdrop.style.transition = ""; backdrop.style.opacity = ""; }
      };
      const startTrack = (cx, cy, target, allowBody) => {
        if (!drawer.classList.contains("is-open")) return false;
        const onPill = Boolean(target?.closest?.(".drawer-sheet-pill"));
        const onHead = Boolean(target?.closest?.(".theme-drawer-head"));
        if (!onPill && isInteractive(target)) return false;
        if (!allowBody && !onPill && !onHead) return false;
        bottomMode = isBottomSheet(drawer);
        fromHandle = onPill || onHead;
        scrollEl = fromHandle ? null : findScrollParent(target, drawer);
        if (bottomMode && !fromHandle && scrollEl && scrollEl.scrollTop > 3) return false;
        tracking = true; dragging = false; startX = cx; startY = cy; lastDelta = 0; lastTime = performance.now(); velocity = 0;
        return true;
      };
      const moveTrack = (cx, cy, ev) => {
        if (!tracking) return;
        const dx = cx - startX, dy = cy - startY;
        if (!dragging) {
          if (bottomMode) {
            if (dy < -6 || (Math.abs(dx) > 12 && Math.abs(dx) > dy * 1.15 && !fromHandle)) { tracking = false; return; }
            if (dy > 7 && (fromHandle || !scrollEl || scrollEl.scrollTop <= 2)) {
              dragging = true; drawer.classList.add("is-swiping"); drawer.style.transition = "none";
              if (backdrop) backdrop.style.transition = "none";
            } else return;
          } else {
            if (dx < -6 || (Math.abs(dy) > 12 && Math.abs(dy) > dx * 1.15)) { tracking = false; return; }
            if (dx > 8) {
              dragging = true; drawer.classList.add("is-swiping"); drawer.style.transition = "none";
              if (backdrop) backdrop.style.transition = "none";
            } else return;
          }
        }
        if (dragging) {
          if (ev?.cancelable) ev.preventDefault();
          const now = performance.now(), delta = Math.max(0, bottomMode ? dy : dx), dt = Math.max(1, now - lastTime);
          velocity = (delta - lastDelta) / dt; lastDelta = delta; lastTime = now;
          const size = Math.max(180, bottomMode ? drawer.offsetHeight : drawer.offsetWidth);
          const prog = Math.min(1, delta / size);
          drawer.style.transform = bottomMode ? `translate3d(0, ${Math.round(delta)}px, 0)` : `translate3d(${Math.round(delta)}px, 0, 0)`;
          if (backdrop) backdrop.style.opacity = String(Math.max(0, 1 - prog * 0.92).toFixed(3));
        }
      };
      const endTrack = () => {
        if (!tracking) return;
        tracking = false;
        if (!dragging) return;
        dragging = false;
        const size = Math.max(180, bottomMode ? drawer.offsetHeight : drawer.offsetWidth);
        const shouldClose = lastDelta >= Math.min(110, size * 0.24) || (velocity > 0.35 && lastDelta > 28);
        drawer.style.transition = "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)";
        if (backdrop) backdrop.style.transition = "opacity 220ms ease";
        if (shouldClose) {
          drawer.style.transform = bottomMode ? "translate3d(0, 105%, 0)" : "translate3d(105%, 0, 0)";
          if (backdrop) backdrop.style.opacity = "0";
          setTimeout(() => { close(); requestAnimationFrame(clearStyles); }, 200);
        } else {
          drawer.style.transform = "translate3d(0, 0, 0)";
          if (backdrop) backdrop.style.opacity = "";
          setTimeout(clearStyles, 230);
        }
      };
      drawer.addEventListener("touchstart", (e) => { if (e.touches.length === 1) startTrack(e.touches[0].clientX, e.touches[0].clientY, e.target, true); }, { passive: true });
      drawer.addEventListener("touchmove", (e) => { if (tracking && e.touches.length === 1) moveTrack(e.touches[0].clientX, e.touches[0].clientY, e); }, { passive: false });
      drawer.addEventListener("touchend", endTrack, { passive: true });
      drawer.addEventListener("touchcancel", endTrack, { passive: true });
      drawer.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || !startTrack(e.clientX, e.clientY, e.target, false)) return;
        const onMove = (me) => moveTrack(me.clientX, me.clientY, me);
        const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); endTrack(); };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });
  }

  initDrawerSwipeDismiss();
  applyIndicatorVisibility();
  applyPaneOrder();
  syncStockLabelsUi();
  applyTheme(theme, false);
  resizeChart();
  fetchStocksCatalog("nasdaq");
  fetchStocksCatalog("sp500");
  setInterval(() => { fetchStocksCatalog("nasdaq"); fetchStocksCatalog("sp500"); }, 180000);
  fetchStateFallback();
  connectWs();
})();
