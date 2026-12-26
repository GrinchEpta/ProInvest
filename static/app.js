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
    ema20Color: "#38bdf8", ema20W: 1.5, ema20Style: 0,
    ema50Color: "#f59e0b", ema50W: 1.6, ema50Style: 0,
    ema200Color: "#a855f7", ema200W: 1.8, ema200Style: 0,
    bbOuterColor: "#0ea5e9", bbUpperColor: "#0ea5e9", bbMidColor: "#38bdf8", bbLowerColor: "#0ea5e9", bbW: 1.2, bbMidStyle: 2,
    vwapColor: "#ec4899", vwapW: 1.6, vwapStyle: 0,
    ribbonBull: "#22d3ee", ribbonBullCloud: "#22d3ee", ribbonBear: "#ec4899", ribbonBearCloud: "#ec4899", ribbonAlpha: 22, ribbonW: 1.4,
    stUpColor: "#10b981", stDownColor: "#ef4444", stW: 2,
    rinsigBg: "#0c111b", rinsigLine: "#9333ea", rinsigW: 2, rinsigLine70: "#e11d48", rinsigLine70Style: 0,
    rinsigLine30: "#22c55e", rinsigLine30Style: 0, rinsigFillHigh: "#dc2626", rinsigFillLow: "#22c55e", rinsigFillAlpha: 36,
    rinsigLong: "#22c55e", rinsigShort: "#ef4444",
    rsiW: 2, rsiLine70: "#ef4444", rsiLine70Style: 2, rsiLine30: "#10b981", rsiLine30Style: 2, rsiDivBull: "#22c55e", rsiDivBear: "#ef4444",
    cciW: 1.6, cciLine100: "#ef4444", cciLine100Style: 2, cciLineM100: "#10b981", cciLineM100Style: 2,
    macdBg: "#0c111b", macdLineColor: "#38bdf8", macdLineW: 1.6, macdSigColor: "#f97316", macdSigW: 1.4, macdHistUp: "#10b981", macdHistDown: "#ef4444",
    stochBg: "#0c111b", stochKColor: "#38bdf8", stochKW: 1.7, stochDColor: "#f97316", stochDW: 1.4, stochLine80: "#ef4444", stochLine80Style: 2, stochLine20: "#10b981", stochLine20Style: 2,
    proaiLong: "#22c55e", proaiShort: "#ef4444", proaiTp: "#10b981", proaiSl: "#ef4444",
    fvgBull: "#14b8a6", fvgBear: "#f43f5e", vpvrColor: "#38bdf8", levelsColor: "#f59e0b",
    atrStopUp: "#10b981", atrStopDown: "#ec4899", adxColor: "#f59e0b", diPlusColor: "#10b981", diMinusColor: "#ef4444",
    squeezeBg: "#0c111b", sqzUpColor: "#22c55e", sqzDownColor: "#ef4444", sqzOnColor: "#ef4444", sqzOffColor: "#22c55e",
  };

  function canvasDash(styleVal) {
    const s = Number(styleVal);
    if (s === 1) return [2, 2];
    if (s === 2) return [5, 3];
    return [];
  }

  const IND_ACC_KEYS = {
    rinsignal: ["rinsigBg", "rinsigLine", "rinsigW", "rinsigLine70", "rinsigLine70Style", "rinsigLine30", "rinsigLine30Style", "rinsigFillHigh", "rinsigFillLow", "rinsigFillAlpha", "rinsigLong", "rinsigShort"],
    osc: ["oscBg", "rsiColor", "rsiW", "rsiLine70", "rsiLine70Style", "rsiLine30", "rsiLine30Style", "rsiDivBull", "rsiDivBear", "cciColor", "cciW", "cciLine100", "cciLine100Style", "cciLineM100", "cciLineM100Style"],
    overlays: ["ribbonBull", "ribbonBullCloud", "ribbonBear", "ribbonBearCloud", "ribbonAlpha", "ribbonW", "ema20Color", "ema20W", "ema20Style", "ema50Color", "ema50W", "ema50Style", "ema200Color", "ema200W", "ema200Style", "bbOuterColor", "bbUpperColor", "bbLowerColor", "bbMidColor", "bbW", "bbMidStyle", "vwapColor", "vwapW", "vwapStyle", "stUpColor", "stDownColor", "stW"],
    macd: ["macdBg", "macdLineColor", "macdLineW", "macdSigColor", "macdSigW", "macdHistUp", "macdHistDown"],
    stoch: ["stochBg", "stochKColor", "stochKW", "stochDColor", "stochDW", "stochLine80", "stochLine80Style", "stochLine20", "stochLine20Style"],
    squeeze: ["squeezeBg", "sqzUpColor", "sqzDownColor", "sqzOnColor", "sqzOffColor"],
    layers: ["pocColor", "pocW", "pocStyle", "evPosColor", "evNegColor", "evMacroColor", "evFutureColor", "evGeoColor", "zoneSupColor", "zoneResColor", "zoneAlpha", "zoneBorderStyle", "zoneBorderW", "msbBullColor", "msbBearColor", "msbW", "msbStyle"],
  };

  const IND_RECOMPUTE_KEYS = new Set([
    "ribbonBull", "ribbonBear", "stUpColor", "stDownColor",
    "macdHistUp", "macdHistDown", "sqzUpColor", "sqzDownColor", "sqzOnColor", "sqzOffColor",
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
  const oscOverlayCanvas = $("osc-overlay-canvas");
  const oscOverlayCtx = oscOverlayCanvas.getContext("2d");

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

  const ema20Series = mkOverlayLine("#38bdf8", 1.5);
  const ema50Series = mkOverlayLine("#f59e0b", 1.6);
  const ema200Series = mkOverlayLine("#a855f7", 1.8);
  const bbUpperSeries = mkOverlayLine("rgba(14, 165, 233, 0.78)", 1.2);
  const bbMidSeries = mkOverlayLine("rgba(56, 189, 248, 0.72)", 1.0, 2);
  const bbLowerSeries = mkOverlayLine("rgba(14, 165, 233, 0.78)", 1.2);
  const vwapSeries = mkOverlayLine("#ec4899", 1.6);
  const supertrendSeries = mkOverlayLine("#10b981", 2.0);
  const atrStopSeries = mkOverlayLine("#ec4899", 1.8);
  const ribbonSeriesList = Array.from({ length: 6 }, (_, idx) =>
    mkOverlayLine("#22d3ee", idx === 0 || idx === 5 ? 1.4 : 1.0)
  );

  // Sub-Panes Helper
  const oscWrap = $("osc-wrap");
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
      rightPriceScale: { borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
      timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 16 },
    });
  }

  // 1. RSI & CCI
  const oscChart = LightweightCharts.createChart($("osc-chart"), {
    layout: {
      background: { type: "solid", color: "#0c111b" },
      textColor: "#94a3b8",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 10.5,
    },
    grid: {
      vertLines: { color: "rgba(34, 46, 68, 0.3)" },
      horzLines: { color: "rgba(34, 46, 68, 0.3)" },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
      vertLine: { color: "rgba(148, 163, 184, 0.35)", width: 1, style: 2 },
      horzLine: { color: "rgba(148, 163, 184, 0.35)", width: 1, style: 2 },
    },
    leftPriceScale: { visible: true, borderColor: "#222e44", scaleMargins: { top: 0.12, bottom: 0.12 } },
    rightPriceScale: { visible: true, borderColor: "#222e44", scaleMargins: { top: 0.12, bottom: 0.12 } },
    timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 16 },
  });

  const rsiSeries = oscChart.addLineSeries({
    priceScaleId: "left",
    color: "#c084fc",
    lineWidth: 2,
    lastValueVisible: true,
    priceLineVisible: false,
  });
  const rsiPriceLine70 = rsiSeries.createPriceLine({ price: 70, color: "rgba(239, 68, 68, 0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
  const rsiPriceLine30 = rsiSeries.createPriceLine({ price: 30, color: "rgba(16, 185, 129, 0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

  const cciSeries = oscChart.addLineSeries({
    priceScaleId: "right",
    color: "#38bdf8",
    lineWidth: 1.6,
    lastValueVisible: true,
    priceLineVisible: false,
  });
  const cciPriceLine100 = cciSeries.createPriceLine({ price: 100, color: "rgba(239, 68, 68, 0.45)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
  const cciPriceLineM100 = cciSeries.createPriceLine({ price: -100, color: "rgba(16, 185, 129, 0.45)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

  // 2. ★ RinSignal Pro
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

  // 3. MACD
  const macdWrap = $("macd-wrap");
  const macdChart = createIndicatorSubChart($("macd-chart"));
  const macdHistSeries = macdChart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
  const macdLineSeries = macdChart.addLineSeries({ color: "#38bdf8", lineWidth: 1.6, priceLineVisible: false });
  const macdSigSeries = macdChart.addLineSeries({ color: "#f97316", lineWidth: 1.4, priceLineVisible: false });

  // 4. Stochastic RSI
  const stochWrap = $("stoch-wrap");
  const stochChart = createIndicatorSubChart($("stoch-chart"));
  const stochKSeries = stochChart.addLineSeries({ color: "#38bdf8", lineWidth: 1.7, priceLineVisible: false });
  const stochDSeries = stochChart.addLineSeries({ color: "#f97316", lineWidth: 1.4, priceLineVisible: false });
  const stochPriceLine80 = stochKSeries.createPriceLine({ price: 80, color: "rgba(239, 68, 68, 0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
  const stochPriceLine20 = stochKSeries.createPriceLine({ price: 20, color: "rgba(16, 185, 129, 0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

  // 5. Squeeze Momentum
  const squeezeWrap = $("squeeze-wrap");
  const squeezeChart = createIndicatorSubChart($("squeeze-chart"));
  const squeezeHistSeries = squeezeChart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: true });
  const squeezeZeroSeries = squeezeChart.addLineSeries({
    color: "#22c55e", lineWidth: 1, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2.5, priceLineVisible: false, lastValueVisible: false,
  });

  // 5b. 🏛 Smart Flow (Institutional Flow)
  const smartflowWrap = $("smartflow-wrap");
  const smartflowChart = createIndicatorSubChart($("smartflow-chart"));
  const smartflowSeries = smartflowChart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: true });

  // 5c. ADX (14) + DI+ / DI-
  const adxWrap = $("adx-wrap");
  const adxChart = createIndicatorSubChart($("adx-chart"));
  const adxSeries = adxChart.addLineSeries({ color: "#f59e0b", lineWidth: 2, priceLineVisible: false });
  const diPlusSeries = adxChart.addLineSeries({ color: "#10b981", lineWidth: 1.4, priceLineVisible: false });
  const diMinusSeries = adxChart.addLineSeries({ color: "#ef4444", lineWidth: 1.4, priceLineVisible: false });
  const adxLine25 = adxSeries.createPriceLine({ price: 25, color: "rgba(245, 158, 11, 0.45)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

  // 5d. Volume Delta
  const vdeltaWrap = $("vdelta-wrap");
  const vdeltaChart = createIndicatorSubChart($("vdelta-chart"));
  const vdeltaSeries = vdeltaChart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: true });

  // 6. Investment Subchart 1: Relative Strength (RS) vs Index
  const rsWrap = $("rs-wrap");
  const rsChart = LightweightCharts.createChart($("rs-chart"), {
    layout: { background: { type: "solid", color: "#0c111b" }, textColor: "#94a3b8", fontFamily: "ui-monospace, Consolas, monospace", fontSize: 10.5 },
    grid: { vertLines: { visible: false }, horzLines: { color: "rgba(34, 46, 68, 0.28)" } },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: { visible: true, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 4 },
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
    leftPriceScale: { visible: true, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    rightPriceScale: { visible: true, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 4 },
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
    priceScaleId: "left",
    color: "#e2e8f0",
    lineWidth: 1.6,
    priceLineVisible: false,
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
    leftPriceScale: { visible: true, borderColor: "#222e44", scaleMargins: { top: 0.14, bottom: 0.14 } },
    rightPriceScale: { visible: true, borderColor: "#222e44", scaleMargins: { top: 0.25, bottom: 0.05 } },
    timeScale: { borderColor: "#222e44", timeVisible: true, secondsVisible: false, rightOffset: 4 },
  });
  const volFlowHistSeries = volChart.addHistogramSeries({
    priceScaleId: "right",
    priceFormat: { type: "volume" },
    priceLineVisible: false,
  });
  const volPriceSeries = volChart.addLineSeries({
    priceScaleId: "left",
    color: "#e2e8f0",
    lineWidth: 1.7,
    priceLineVisible: false,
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
    const pairs = [
      ["ema20", ema20Series], ["ema50", ema50Series], ["ema200", ema200Series],
      ["bb", bbUpperSeries], ["bb", bbMidSeries], ["bb", bbLowerSeries],
      ["vwap", vwapSeries], ["supertrend", supertrendSeries], ["atrstop", atrStopSeries],
      ...ribbonSeriesList.map((rs) => ["ribbon", rs]),
    ];
    for (const [key, ser] of pairs) {
      if (forceAll || !activeInds[key]) {
        try { ser.setData([]); } catch (_) {}
      }
    }
  }

  function resetAllPriceScalesAuto() {
    for (const c of [chart, oscChart, rinsigChart, macdChart, stochChart, squeezeChart, smartflowChart, adxChart, vdeltaChart, rsChart, vixChart, volChart]) {
      try { c.priceScale("right").applyOptions({ autoScale: true }); } catch (_) {}
      try { c.priceScale("left").applyOptions({ autoScale: true }); } catch (_) {}
    }
  }

  const ALL_SYNC_CHARTS = [chart, oscChart, rinsigChart, macdChart, stochChart, squeezeChart, smartflowChart, adxChart, vdeltaChart];

  function syncAllSubRanges(range, exceptChart = null) {
    if (!range) return;
    syncingRange = true;
    try {
      for (const c of ALL_SYNC_CHARTS) {
        if (c !== exceptChart) {
          try { c.timeScale().setVisibleLogicalRange(range); } catch (_) {}
        }
      }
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
        const osc = computeOscillatorsClient(state.candles);
        rsiSeries.setData(padSeriesToCandles(state.candles, osc.rsi));
        cciSeries.setData(padSeriesToCandles(state.candles, osc.cci));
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
  attachSmartMobileAxisTouch(oscWrap, oscChart, false);
  attachSmartMobileAxisTouch(rinsigWrap, rinsigChart, false);
  attachSmartMobileAxisTouch(macdWrap, macdChart, false);
  attachSmartMobileAxisTouch(stochWrap, stochChart, false);
  attachSmartMobileAxisTouch(squeezeWrap, squeezeChart, false);
  attachSmartMobileAxisTouch(rsWrap, rsChart, false);
  attachSmartMobileAxisTouch(vixWrap, vixChart, false);
  attachSmartMobileAxisTouch(volWrap, volChart, false);

  function applyResponsiveChartScales(force = false) {
    const isMob = window.innerWidth <= 768;
    chart.applyOptions({
      layout: { fontSize: isMob ? 9.5 : 11 },
      rightPriceScale: { borderColor: theme.border, minimumWidth: isMob ? 48 : 60, entireTextOnly: true, scaleMargins: { top: 0.08, bottom: 0.22 } },
      timeScale: { borderColor: theme.border, rightOffset: isMob ? 10 : 16 },
      ...(state.drawTool === "cursor" ? getUnlockedChartOpts(false) : {}),
    });
    for (const c of [oscChart, rinsigChart, macdChart, stochChart, squeezeChart, rsChart, vixChart, volChart]) {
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

    const oscRect = oscWrap.getBoundingClientRect();
    if (oscRect.width > 50 && oscRect.height > 30) {
      const ow = Math.max(200, Math.min(Math.floor(oscRect.width), vpMaxW));
      const oh = Math.max(60, Math.floor(oscRect.height));
      oscChart.applyOptions({ width: ow, height: oh });
      const dpr = window.devicePixelRatio || 1;
      oscOverlayCanvas.width = Math.floor(ow * dpr);
      oscOverlayCanvas.height = Math.floor(oh * dpr);
      oscOverlayCanvas.style.width = ow + "px";
      oscOverlayCanvas.style.height = oh + "px";
      oscOverlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
      [macdWrap, macdChart], [stochWrap, stochChart], [squeezeWrap, squeezeChart],
      [smartflowWrap, smartflowChart], [adxWrap, adxChart], [vdeltaWrap, vdeltaChart],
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
  [chartWrap, oscWrap, rinsigWrap, macdWrap, stochWrap, squeezeWrap, smartflowWrap, adxWrap, vdeltaWrap, rsWrap, vixWrap, volWrap].forEach((el) => {
    if (el) ro.observe(el);
  });
  chart.timeScale().subscribeVisibleTimeRangeChange(scheduleOverlayDraw);
  chart.subscribeCrosshairMove(scheduleOverlayDraw);
  oscChart.subscribeCrosshairMove(scheduleOverlayDraw);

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

    // 0. Trend Ribbon Cloud
    if (activeInds.ribbon && state.ribbonData && state.ribbonData.length > 1) {
      const btcMeta0 = getTargetMeta("btc");
      const rb = state.ribbonData;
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
        const rbAlpha = Math.max(0, Math.min(0.75, Number(theme.ribbonAlpha ?? 22) / 100));
        overlayCtx.fillStyle = b.bull
          ? hexToRgba(theme.ribbonBullCloud || theme.ribbonBull || "#22d3ee", rbAlpha)
          : hexToRgba(theme.ribbonBearCloud || theme.ribbonBear || "#ec4899", Math.min(0.8, rbAlpha * 1.08));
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
    const rect = oscWrap.getBoundingClientRect();
    const leftW = state.oscMode === "cci" ? 0 : (oscChart.priceScale("left").width() || 46);
    const rightW = state.oscMode === "rsi" ? 0 : (oscChart.priceScale("right").width() || 46);
    const botH = oscChart.timeScale().height() || 26;
    return {
      key: "osc",
      chartObj: oscChart,
      wrap: oscWrap,
      canvas: oscOverlayCanvas,
      ctx: oscOverlayCtx,
      leftX: leftW,
      rightX: Math.max(leftW + 50, rect.width - rightW),
      plotH: Math.max(40, rect.height - botH),
      getSeries: (oscScale) => {
        const sc = oscScale || (state.oscMode === "cci" ? "cci" : "rsi");
        return sc === "cci" ? cciSeries : rsiSeries;
      },
      fmtVal: (v) => Number(v).toFixed(1),
    };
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
      if (chartKey === "osc") {
        if (state.oscMode === "rsi" && d.oscScale === "cci") continue;
        if (state.oscMode === "cci" && d.oscScale === "rsi") continue;
      }
      const g = getDrawingScreenGeom(meta, d);
      if (!g) continue;
      const isSel = d.id && d.id === state.selectedDrawId;
      const isDraft = d === draftDrawing;
      const col = d.color || "#facc15";

      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = isSel ? 2.6 : 1.9;
      if (isDraft && g.type !== "brush") ctx.setLineDash([5, 4]);

      if (g.type === "hline") {
        ctx.beginPath(); ctx.moveTo(leftX, g.y); ctx.lineTo(rightX, g.y); ctx.stroke();
        const valTxt = meta.fmtVal(d.value);
        ctx.font = "700 10px ui-monospace, Consolas, monospace";
        const tw = ctx.measureText(valTxt).width;
        const bx = rightX - tw - 12;
        ctx.fillStyle = col;
        ctx.fillRect(bx, g.y - 8, tw + 10, 16);
        ctx.fillStyle = isLightHex(col) ? "#0b0f17" : "#ffffff";
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillText(valTxt, bx + 5, g.y);
      } else if (g.type === "brush") {
        const pts = g.pts;
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length - 1; i++) {
          ctx.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) * 0.5, (pts[i][1] + pts[i + 1][1]) * 0.5);
        }
        ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
        ctx.stroke();
      } else if (g.type === "rect") {
        const rx = Math.min(g.x1, g.x2), ry = Math.min(g.y1, g.y2), rw = Math.max(2, Math.abs(g.x2 - g.x1)), rh = Math.max(2, Math.abs(g.y2 - g.y1));
        ctx.fillStyle = hexToRgba(col, 0.16);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        if (isSel || isDraft) {
          ctx.setLineDash([]);
          drawHandleCircle(ctx, g.x1, g.y1, col, handleBg); drawHandleCircle(ctx, g.x2, g.y2, col, handleBg);
          drawHandleCircle(ctx, g.x1, g.y2, col, handleBg); drawHandleCircle(ctx, g.x2, g.y1, col, handleBg);
        }
      } else if (g.type === "long" || g.type === "short") {
        const xL = Math.min(g.x1, g.x2), xR = Math.max(g.x1, g.x2), w = Math.max(26, xR - xL), cx = xL + w / 2;
        const tpTop = Math.min(g.yEntry, g.yTp), tpH = Math.abs(g.yTp - g.yEntry);
        ctx.fillStyle = "rgba(16, 185, 129, 0.22)"; ctx.fillRect(xL, tpTop, w, tpH);
        ctx.strokeStyle = "rgba(16, 185, 129, 0.85)"; ctx.lineWidth = isSel ? 1.8 : 1.2; ctx.strokeRect(xL, tpTop, w, tpH);
        const slTop = Math.min(g.yEntry, g.ySl), slH = Math.abs(g.ySl - g.yEntry);
        ctx.fillStyle = "rgba(239, 68, 68, 0.22)"; ctx.fillRect(xL, slTop, w, slH);
        ctx.strokeStyle = "rgba(239, 68, 68, 0.85)"; ctx.strokeRect(xL, slTop, w, slH);
        ctx.strokeStyle = isLightHex(theme.btcBg) ? "#334155" : "#e2e8f0"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(xL, g.yEntry); ctx.lineTo(xL + w, g.yEntry); ctx.stroke();

        const isLong = g.type === "long";
        const rewDiff = isLong ? (d.tp - d.entry) : (d.entry - d.tp);
        const riskDiff = isLong ? (d.entry - d.sl) : (d.sl - d.entry);
        const rewPct = d.entry > 0 ? (rewDiff / d.entry) * 100 : 0;
        const riskPct = d.entry > 0 ? (riskDiff / d.entry) * 100 : 0;
        const rr = riskDiff > 1e-12 ? (rewDiff / riskDiff) : 0;
        const tpTxt = chartKey === "btc" ? `Цель: ${fmtSignedDeltaPrice(Math.abs(rewDiff), d.entry)} (+${Math.abs(rewPct).toFixed(2)}%)` : `Цель: +${Math.abs(rewDiff).toFixed(1)}`;
        const slTxt = chartKey === "btc" ? `Стоп: -${fmtSignedDeltaPrice(Math.abs(riskDiff), d.entry).slice(1)} (-${Math.abs(riskPct).toFixed(2)}%)` : `Стоп: -${Math.abs(riskDiff).toFixed(1)}`;
        const rrTxt = `R/R: ${rr > 0 ? rr.toFixed(2) : "—"} • ${meta.fmtVal(d.entry)}`;
        const tpLabelY = isLong ? Math.max(11, g.yTp - 11) : Math.min(plotH - 11, g.yTp + 11);
        const slLabelY = isLong ? Math.min(plotH - 11, g.ySl + 11) : Math.max(11, g.ySl - 11);
        drawPillCentered(ctx, cx, tpLabelY, tpTxt, "rgba(16, 185, 129, 0.92)", "#ffffff", "700 9.5px ui-monospace, Consolas, sans-serif");
        drawPillCentered(ctx, cx, slLabelY, slTxt, "rgba(239, 68, 68, 0.92)", "#ffffff", "700 9.5px ui-monospace, Consolas, sans-serif");
        drawPillCentered(ctx, cx, g.yEntry, rrTxt, "rgba(15, 23, 42, 0.92)", "#f8fafc", "700 9.5px ui-monospace, Consolas, sans-serif");
        if (isSel) {
          ctx.setLineDash([]);
          drawHandleCircle(ctx, xL, g.yTp, "#10b981", handleBg);
          drawHandleCircle(ctx, xL, g.ySl, "#ef4444", handleBg);
          drawHandleCircle(ctx, xL, g.yEntry, "#38bdf8", handleBg);
          drawHandleCircle(ctx, xL + w, g.yEntry, "#38bdf8", handleBg);
        }
      } else if (g.type === "prange") {
        const xL = Math.min(g.x1, g.x2), xR = Math.max(g.x1, g.x2), w = Math.max(16, xR - xL), cx = xL + w / 2;
        const diff = d.p2.value - d.p1.value, isUp = diff >= 0, rCol = isUp ? "#10b981" : "#ef4444";
        ctx.fillStyle = isUp ? "rgba(16, 185, 129, 0.16)" : "rgba(239, 68, 68, 0.16)";
        ctx.fillRect(xL, Math.min(g.y1, g.y2), w, Math.abs(g.y2 - g.y1));
        ctx.strokeStyle = rCol; ctx.lineWidth = isSel ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(xL, g.y1); ctx.lineTo(xL + w, g.y1);
        ctx.moveTo(xL, g.y2); ctx.lineTo(xL + w, g.y2);
        ctx.moveTo(cx, g.y1); ctx.lineTo(cx, g.y2);
        ctx.stroke();
        const dirY = g.y2 >= g.y1 ? 1 : -1;
        ctx.beginPath(); ctx.moveTo(cx - 5, g.y2 - dirY * 7); ctx.lineTo(cx, g.y2); ctx.lineTo(cx + 5, g.y2 - dirY * 7); ctx.stroke();
        const pct = d.p1.value !== 0 ? (diff / d.p1.value) * 100 : 0;
        const pTxt = chartKey === "btc" ? `${fmtSignedDeltaPrice(diff, d.p1.value)} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)` : `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}`;
        drawPillCentered(ctx, cx, g.y2 >= g.y1 ? Math.min(plotH - 12, g.y2 + 13) : Math.max(12, g.y2 - 13), pTxt, rCol, "#ffffff");
        if (isSel || isDraft) { ctx.setLineDash([]); drawHandleCircle(ctx, g.x1, g.y1, rCol, handleBg); drawHandleCircle(ctx, g.x2, g.y2, rCol, handleBg); }
      } else if (g.type === "trange") {
        const yT = Math.min(g.y1, g.y2), yB = Math.max(g.y1, g.y2), h = Math.max(18, yB - yT), cy = yT + h / 2, tCol = "#3b82f6";
        ctx.fillStyle = "rgba(59, 130, 246, 0.16)";
        ctx.fillRect(Math.min(g.x1, g.x2), yT, Math.abs(g.x2 - g.x1), h);
        ctx.strokeStyle = tCol; ctx.lineWidth = isSel ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(g.x1, yT); ctx.lineTo(g.x1, yT + h);
        ctx.moveTo(g.x2, yT); ctx.lineTo(g.x2, yT + h);
        ctx.moveTo(g.x1, cy); ctx.lineTo(g.x2, cy);
        ctx.stroke();
        const dirX = g.x2 >= g.x1 ? 1 : -1;
        ctx.beginPath(); ctx.moveTo(g.x2 - dirX * 7, cy - 5); ctx.lineTo(g.x2, cy); ctx.lineTo(g.x2 - dirX * 7, cy + 5); ctx.stroke();
        const stepSec = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;
        const dtSec = Math.abs(d.p2.time - d.p1.time);
        const bars = Math.max(1, Math.round(dtSec / stepSec));
        drawPillCentered(ctx, (g.x1 + g.x2) / 2, Math.min(plotH - 12, yT + h + 13), `${fmtBarsRu(bars)}, ${fmtDurationRu(dtSec)}`, tCol, "#ffffff");
        if (isSel || isDraft) { ctx.setLineDash([]); drawHandleCircle(ctx, g.x1, g.y1, tCol, handleBg); drawHandleCircle(ctx, g.x2, g.y2, tCol, handleBg); }
      } else {
        let ex = g.x2, ey = g.y2;
        if (g.type === "ray") {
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
    const rect = oscWrap.getBoundingClientRect();
    oscOverlayCtx.clearRect(0, 0, rect.width, rect.height);
    const meta = getTargetMeta("osc");
    oscOverlayCtx.save();
    oscOverlayCtx.beginPath();
    oscOverlayCtx.rect(meta.leftX, 0, Math.max(10, meta.rightX - meta.leftX), meta.plotH);
    oscOverlayCtx.clip();

    if (state.oscMode !== "cci" && Array.isArray(state.rsiDivergences) && state.rsiDivergences.length) {
      oscOverlayCtx.font = "700 9.5px -apple-system, Segoe UI, sans-serif";
      for (const dv of state.rsiDivergences) {
        const x1 = dataTimeToX(meta, dv.t1), x2 = dataTimeToX(meta, dv.t2);
        const y1 = rsiSeries.priceToCoordinate(dv.r1), y2 = rsiSeries.priceToCoordinate(dv.r2);
        if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
        if (x2 < meta.leftX - 30 || x1 > meta.rightX + 30) continue;
        const isBull = dv.kind === "bull" || dv.kind === "hbull";
        const col = isBull ? (theme.rsiDivBull || "#22c55e") : (theme.rsiDivBear || "#ef4444");
        oscOverlayCtx.save();
        oscOverlayCtx.strokeStyle = hexToRgba(col, dv.hidden ? 0.55 : 0.85);
        oscOverlayCtx.lineWidth = dv.hidden ? 1.2 : 1.7;
        if (dv.hidden) oscOverlayCtx.setLineDash([3, 2]);
        oscOverlayCtx.beginPath(); oscOverlayCtx.moveTo(x1, y1); oscOverlayCtx.lineTo(x2, y2); oscOverlayCtx.stroke();
        oscOverlayCtx.setLineDash([]);
        const tw = oscOverlayCtx.measureText(dv.label).width;
        const bw = tw + 8, bh = 14;
        const by = isBull ? Math.min(meta.plotH - bh - 2, y2 + 4) : Math.max(2, y2 - bh - 4);
        const bx = Math.max(meta.leftX + 2, Math.min(meta.rightX - bw - 2, x2 - bw / 2));
        oscOverlayCtx.fillStyle = col;
        oscOverlayCtx.fillRect(bx, by, bw, bh);
        oscOverlayCtx.fillStyle = "#ffffff";
        oscOverlayCtx.textAlign = "center"; oscOverlayCtx.textBaseline = "middle";
        oscOverlayCtx.fillText(dv.label, bx + bw / 2, by + bh / 2);
        oscOverlayCtx.restore();
      }
    }

    drawUserDrawings("osc", oscOverlayCtx, meta.leftX, meta.rightX, meta.plotH);
    drawAlertLines("osc", oscOverlayCtx, meta.leftX, meta.rightX, meta.plotH);
    oscOverlayCtx.restore();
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
    oscChart.applyOptions(opts);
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
    const labels = { cursor: PENCIL_SVG, trend: "╱ Тренд", ray: "↗ Луч", hline: "― Уровень", brush: "✎ Кисть", rect: "▭ Прям.", long: "⫴ Лонг", short: "⫵ Шорт", prange: "↕ Цена", trange: "↔ Время" };
    const lblEl = $("draw-tool-label");
    if (lblEl) { if (tool === "cursor") lblEl.innerHTML = PENCIL_SVG; else lblEl.textContent = labels[tool] || "✏️"; }
    $("btn-draw-trigger")?.classList.toggle("active-tool", tool !== "cursor");
    const isDrawing = tool !== "cursor";
    overlayCanvas.classList.toggle("drawing-active", isDrawing);
    oscOverlayCanvas.classList.toggle("drawing-active", isDrawing);
    setChartInteractionLocked(isDrawing);
    showLockBadge(isDrawing, "🔒 График зафиксирован — рисуйте");
    const hints = {
      cursor: "", trend: "Тренд: протяните или 2 клика", ray: "Луч: протяните или 2 клика вправо",
      hline: "Уровень: 1 клик по графику", brush: "Кисть: зажмите и рисуйте свободно", rect: "Прямоугольник: протяните по углам",
      long: "Длинная позиция: 1 клик по входу", short: "Короткая позиция: 1 клик по входу", prange: "Диапазон цены: от точки до точки", trange: "Диапазон времени: слева направо",
    };
    if ($("draw-hint")) $("draw-hint").textContent = hints[tool] || "";
    scheduleOverlayDraw();
  }

  let updateDrawButtons = function () {
    if ($("btn-draw-clone")) $("btn-draw-clone").disabled = !state.selectedDrawId;
    if ($("btn-draw-undo")) $("btn-draw-undo").disabled = state.drawings.length === 0;
    if ($("btn-draw-del")) $("btn-draw-del").disabled = !state.selectedDrawId;
    if (state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
      if (sel && sel.color) syncDrawColorUi(sel.color);
    }
  };

  function syncDrawColorUi(colorHex) {
    const customInp = $("draw-custom-color");
    if (customInp && /^#[0-9a-f]{6}$/i.test(colorHex)) customInp.value = colorHex.toLowerCase();
    if ($("draw-color-preview")) $("draw-color-preview").style.background = colorHex;
    $("draw-color-group")?.querySelectorAll(".color-dot").forEach((b) => {
      b.classList.toggle("active", b.dataset.color.toLowerCase() === colorHex.toLowerCase());
    });
  }

  function applyDrawColor(colorHex) {
    state.drawColor = colorHex;
    syncDrawColorUi(colorHex);
    try { localStorage.setItem("proinvest_draw_color_v1", colorHex); } catch (_) {}
    if (state.selectedDrawId) {
      const sel = state.drawings.find((d) => d.id === state.selectedDrawId);
      if (sel) { sel.color = colorHex; saveDrawings(); scheduleOverlayDraw(); }
    }
  }

  try {
    const savedDrawCol = localStorage.getItem("proinvest_draw_color_v1");
    if (savedDrawCol && /^#[0-9a-f]{6}$/i.test(savedDrawCol)) { state.drawColor = savedDrawCol; syncDrawColorUi(savedDrawCol); }
  } catch (_) {}

  function attachDrawingHandlers(chartKey) {
    const wrap = chartKey === "btc" ? chartWrap : oscWrap;
    const canvas = chartKey === "btc" ? overlayCanvas : oscOverlayCanvas;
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
        const newLine = { id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: "hline", color: state.drawColor, value: roundDrawVal(chartKey, val), oscScale };
        state.drawings.push(newLine); state.selectedDrawId = newLine.id; saveDrawings(); setDrawTool("cursor");
        return;
      }
      if (tSec === null) return;
      if (state.drawTool === "long" || state.drawTool === "short") {
        const isLong = state.drawTool === "long";
        const stepSec = TF_SEC_MAP[state.loadedTf || state.tf] || 86400;
        const atr = chartKey === "btc" ? Number(state.snapshot?.structure?.atr || (val * 0.02)) : 6.0;
        const risk = Math.max(atr * 1.15, Math.abs(val) * 0.012);
        const reward = risk * 2.0;
        const posObj = {
          id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: state.drawTool,
          color: isLong ? "#10b981" : "#ef4444", oscScale, t1: tSec, t2: tSec + stepSec * 14,
          entry: roundDrawVal(chartKey, val), tp: roundDrawVal(chartKey, isLong ? val + reward : val - reward), sl: roundDrawVal(chartKey, isLong ? val - risk : val + risk),
        };
        state.drawings.push(posObj); state.selectedDrawId = posObj.id; saveDrawings(); setDrawTool("cursor");
        return;
      }
      if (state.drawTool === "brush") {
        draftDownScreen = { x, y, lastX: x, lastY: y };
        draftDrawing = { id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: "brush", color: state.drawColor, oscScale, pts: [{ time: tSec, value: roundDrawVal(chartKey, val) }] };
        scheduleOverlayDraw();
        return;
      }
      if (!draftDrawing) {
        draftDownScreen = { x, y };
        draftDrawing = { id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), chart: chartKey, type: state.drawTool, color: state.drawColor, oscScale, p1: { time: tSec, value: roundDrawVal(chartKey, val) }, p2: { time: tSec, value: roundDrawVal(chartKey, val) } };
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
  attachDrawingHandlers("osc");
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
    if (pts.length) {
      rsStockSeries.setData(pts.map((p) => ({ time: p.time, value: p.stock_pct })));
      rsBenchSeries.setData(pts.map((p) => ({ time: p.time, value: p.bench_pct })));
      rsChart.timeScale().fitContent();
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
    vixChart.applyOptions({ leftPriceScale: { visible: !isFg } });

    if (isFg) {
      const hist = fg.history || [];
      if (hist.length) {
        fgSeries.setData(hist.map((p) => ({ time: p.time, value: p.value })));
        vixChart.timeScale().fitContent();
      } else {
        fgSeries.setData([]);
      }
    } else {
      const pts = vixData.vix_points || [];
      if (pts.length) {
        vixAreaSeries.setData(pts.map((p) => ({ time: p.time, value: p.vix })));
        vixPriceSeries.setData(pts.filter((p) => p.price > 0).map((p) => ({ time: p.time, value: p.price })));
        vixChart.timeScale().fitContent();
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
    if (pts.length) {
      volFlowHistSeries.setData(pts.map((pt) => ({
        time: pt.time,
        value: pt.volume,
        color: pt.up ? hexToRgba(theme.bull, pt.ratio >= 1.25 ? 0.88 : 0.45) : hexToRgba(theme.bear, pt.ratio >= 1.25 ? 0.88 : 0.45),
      })));
      volPriceSeries.setData(pts.map((pt) => ({ time: pt.time, value: pt.price })));
      volChart.timeScale().fitContent();
    } else {
      volFlowHistSeries.setData([]);
      volPriceSeries.setData([]);
    }
  }

  function renderCatalysts(timeline) {
    const listEl = $("catalysts-list");
    const cntEl = $("catalysts-count");
    if (!listEl) return;
    const upcoming = timeline?.upcoming || [];
    if (cntEl) cntEl.textContent = String(upcoming.length);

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

  function renderNewsList(timeline) {
    const listEl = $("news-list");
    if (!listEl) return;
    const allItems = timeline?.items || [];
    let filtered = allItems;
    if (state.newsFilter === "stock") {
      filtered = allItems.filter((it) => !it.is_future && it.scope === "stock");
    } else if (state.newsFilter === "macro") {
      filtered = allItems.filter((it) => !it.is_future && (it.scope === "macro" || it.category === "macro" || it.category === "geopolitics"));
    } else if (state.newsFilter === "upcoming") {
      filtered = (timeline?.upcoming || []);
    }

    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-msg">Нет событий в этом фильтре.</div>`;
      return;
    }

    listEl.innerHTML = filtered.slice(0, 80).map((it) => {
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
  }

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
    if (!btn) return;
    state.newsFilter = btn.dataset.nfilt;
    $("news-filter-group").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    renderNewsList(state.snapshot?.timeline);
    scheduleOverlayDraw();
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

  function updateOscBadges(rsiVal, cciVal) {
    const rsiEl = $("rsi-val");
    if (rsiEl && rsiVal !== null && rsiVal !== undefined) {
      rsiEl.textContent = `RSI: ${Number(rsiVal).toFixed(1)}`;
      rsiEl.className = "osc-pill rsi" + (rsiVal >= 70 ? " overbought" : rsiVal <= 30 ? " oversold" : "");
    }
    const cciEl = $("cci-val");
    if (cciEl && cciVal !== null && cciVal !== undefined) {
      cciEl.textContent = `CCI: ${Number(cciVal).toFixed(0)}`;
      cciEl.className = "osc-pill cci" + (cciVal >= 100 ? " overbought" : cciVal <= -100 ? " oversold" : "");
    }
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

        const osc = snap.oscillators || {};
        rsiSeries.setData(osc.rsi?.length ? padSeriesToCandles(candles, osc.rsi) : candles.map((c) => ({ time: c.time })));
        cciSeries.setData(osc.cci?.length ? padSeriesToCandles(candles, osc.cci) : candles.map((c) => ({ time: c.time })));
        state.oscTimes = candles.map((c) => c.time);
        updateOscBadges(osc.rsi_last, osc.cci_last);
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

    if (tick.osc_tick) {
      const lastT = state.candles[state.candles.length - 1].time;
      if (tick.osc_tick.rsi && tick.osc_tick.rsi.time >= lastT) try { rsiSeries.update(tick.osc_tick.rsi); } catch (_) {}
      if (tick.osc_tick.cci && tick.osc_tick.cci.time >= lastT) try { cciSeries.update(tick.osc_tick.cci); } catch (_) {}
      updateOscBadges(tick.osc_tick.rsi?.value, tick.osc_tick.cci?.value);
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

  $("osc-mode-group")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-omode]");
    if (!btn) return;
    state.oscMode = btn.dataset.omode;
    $("osc-mode-group").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
    const showRsi = state.oscMode === "both" || state.oscMode === "rsi";
    const showCci = state.oscMode === "both" || state.oscMode === "cci";
    rsiSeries.applyOptions({ visible: showRsi });
    cciSeries.applyOptions({ visible: showCci });
    oscChart.applyOptions({ leftPriceScale: { visible: showRsi }, rightPriceScale: { visible: showCci } });
    scheduleOverlayDraw();
  });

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

  $("draw-color-group")?.addEventListener("click", (e) => {
    const dot = e.target.closest("button[data-color]");
    if (!dot) return;
    applyDrawColor(dot.dataset.color);
    closeAllDropdowns();
  });
  $("draw-custom-color")?.addEventListener("input", (e) => applyDrawColor(e.target.value));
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
      openThemeDrawer(false); openAlertsDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openCoinDrawer(false);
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
      const map = { t: "trend", r: "ray", h: "hline", b: "brush", l: "long", s: "short", p: "prange", d: "trange" };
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
    ema20Series.applyOptions({ color: theme.ema20Color, lineWidth: Number(theme.ema20W || 1.5), lineStyle: Number(theme.ema20Style ?? 0) });
    ema50Series.applyOptions({ color: theme.ema50Color, lineWidth: Number(theme.ema50W || 1.6), lineStyle: Number(theme.ema50Style ?? 0) });
    ema200Series.applyOptions({ color: theme.ema200Color, lineWidth: Number(theme.ema200W || 1.8), lineStyle: Number(theme.ema200Style ?? 0) });
    const bbUpCol = theme.bbUpperColor || theme.bbOuterColor || "#0ea5e9";
    const bbLoCol = theme.bbLowerColor || theme.bbOuterColor || "#0ea5e9";
    const bbW = Number(theme.bbW || 1.2);
    bbUpperSeries.applyOptions({ color: hexToRgba(bbUpCol, 0.82), lineWidth: bbW });
    bbLowerSeries.applyOptions({ color: hexToRgba(bbLoCol, 0.82), lineWidth: bbW });
    bbMidSeries.applyOptions({ color: hexToRgba(theme.bbMidColor || "#38bdf8", 0.72), lineWidth: Math.max(1, bbW * 0.85), lineStyle: Number(theme.bbMidStyle ?? 2) });
    vwapSeries.applyOptions({ color: theme.vwapColor, lineWidth: Number(theme.vwapW || 1.6), lineStyle: Number(theme.vwapStyle ?? 0) });
    supertrendSeries.applyOptions({ color: theme.stUpColor, lineWidth: Number(theme.stW || 2) });
    const rbW = Number(theme.ribbonW || 1.4);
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

    oscChart.applyOptions(mkSubOpts(theme.oscBg));
    rinsigChart.applyOptions(mkSubOpts(theme.rinsigBg || theme.oscBg));
    macdChart.applyOptions(mkSubOpts(theme.macdBg || theme.oscBg));
    stochChart.applyOptions(mkSubOpts(theme.stochBg || theme.oscBg));
    squeezeChart.applyOptions(mkSubOpts(theme.squeezeBg || theme.oscBg));
    smartflowChart.applyOptions(mkSubOpts(theme.oscBg));
    adxChart.applyOptions(mkSubOpts(theme.oscBg));
    vdeltaChart.applyOptions(mkSubOpts(theme.oscBg));
    rsChart.applyOptions(mkSubOpts(theme.oiBg));
    vixChart.applyOptions(mkSubOpts(theme.liqBg || theme.oiBg));
    volChart.applyOptions(mkSubOpts(theme.frBg || theme.oiBg));

    if (chartWrap) chartWrap.style.background = theme.btcBg;
    if (oscWrap) oscWrap.style.background = theme.oscBg;
    if (rinsigWrap) rinsigWrap.style.background = theme.rinsigBg || theme.oscBg;
    if (macdWrap) macdWrap.style.background = theme.macdBg || theme.oscBg;
    if (stochWrap) stochWrap.style.background = theme.stochBg || theme.oscBg;
    if (squeezeWrap) squeezeWrap.style.background = theme.squeezeBg || theme.oscBg;
    if (smartflowWrap) smartflowWrap.style.background = theme.oscBg;
    if (adxWrap) adxWrap.style.background = theme.oscBg;
    if (vdeltaWrap) vdeltaWrap.style.background = theme.oscBg;
    if (rsWrap) rsWrap.style.background = theme.oiBg;
    if (vixWrap) vixWrap.style.background = theme.liqBg || theme.oiBg;
    if (volWrap) volWrap.style.background = theme.frBg || theme.oiBg;
    adxSeries.applyOptions({ color: theme.adxColor || "#f59e0b" });
    diPlusSeries.applyOptions({ color: theme.diPlusColor || "#10b981" });
    diMinusSeries.applyOptions({ color: theme.diMinusColor || "#ef4444" });

    rsiSeries.applyOptions({ color: theme.rsiColor, lineWidth: Number(theme.rsiW || 2) });
    rsiPriceLine70.applyOptions({ color: hexToRgba(theme.rsiLine70, 0.65), lineStyle: Number(theme.rsiLine70Style ?? 2) });
    rsiPriceLine30.applyOptions({ color: hexToRgba(theme.rsiLine30, 0.65), lineStyle: Number(theme.rsiLine30Style ?? 2) });
    cciSeries.applyOptions({ color: theme.cciColor, lineWidth: Number(theme.cciW || 1.6) });
    cciPriceLine100.applyOptions({ color: hexToRgba(theme.cciLine100, 0.55), lineStyle: Number(theme.cciLine100Style ?? 2) });
    cciPriceLineM100.applyOptions({ color: hexToRgba(theme.cciLineM100, 0.55), lineStyle: Number(theme.cciLineM100Style ?? 2) });
    rinsigSeries.applyOptions({ color: theme.rinsigLine, lineWidth: Number(theme.rinsigW || 2) });
    rinsigPriceLine70.applyOptions({ color: theme.rinsigLine70, lineStyle: Number(theme.rinsigLine70Style ?? 0) });
    rinsigPriceLine30.applyOptions({ color: theme.rinsigLine30, lineStyle: Number(theme.rinsigLine30Style ?? 0) });
    macdLineSeries.applyOptions({ color: theme.macdLineColor, lineWidth: Number(theme.macdLineW || 1.6) });
    macdSigSeries.applyOptions({ color: theme.macdSigColor, lineWidth: Number(theme.macdSigW || 1.4) });
    stochKSeries.applyOptions({ color: theme.stochKColor, lineWidth: Number(theme.stochKW || 1.7) });
    stochDSeries.applyOptions({ color: theme.stochDColor, lineWidth: Number(theme.stochDW || 1.4) });
    stochPriceLine80.applyOptions({ color: hexToRgba(theme.stochLine80, 0.6), lineStyle: Number(theme.stochLine80Style ?? 2) });
    stochPriceLine20.applyOptions({ color: hexToRgba(theme.stochLine20, 0.6), lineStyle: Number(theme.stochLine20Style ?? 2) });
    squeezeZeroSeries.applyOptions({ color: theme.sqzOffColor });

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
    if (open) { openAlertsDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openCoinDrawer(false); }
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
      const indMap = { osc: "rsi", rinsignal: "rinsignal", macd: "macd", stoch: "stoch", squeeze: "squeeze" };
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

  const ALERT_CHART_SHORT = { proai: "✦ ProAI", rinsignal: "★ RinSignal", adx: "ADX", price: "Цена", rsi: "RSI", cci: "CCI", vix: "VIX" };
  const ADX_COND_LABELS = { di_both: "🟢/🔴 Любой +DI/-DI", di_bull: "🟢 +DI > -DI (Бычий)", di_bear: "🔴 -DI > +DI (Медвежий)" };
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

    const isLight = isLightHex(targetChartKey === "btc" ? theme.btcBg : theme.oscBg);
    for (const al of matching) {
      const series = targetChartKey === "btc" ? candleSeries : al.chart === "cci" ? cciSeries : rsiSeries;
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
    const isProAi = ck === "proai";
    const isAdx = ck === "adx";
    const isSigChart = isRinSig || isProAi || isAdx;
    const needsTf = ck === "rsi" || ck === "cci" || isSigChart;
    $("alert-tf-field")?.classList.toggle("hidden-field", !needsTf);
    $("alert-target-field")?.classList.toggle("hidden-field", isSigChart);
    $("alert-proai-grade-field")?.classList.toggle("hidden", !isProAi);
    if ($("alert-target")) $("alert-target").required = !isSigChart;
    $("alert-cond-target-row")?.classList.toggle("single-col", isRinSig || isAdx);
    $("alert-rinsig-hint")?.classList.toggle("hidden", !isSigChart);
    if ($("alert-rinsig-hint")) {
      $("alert-rinsig-hint").innerHTML = isProAi
        ? "✦ <strong>ProAI Quant</strong> проверяет тренд EMA, RSI/MACD, объём RVOL, зоны S/R и RS по закрытию свечи (без перерисовки)."
        : isAdx
          ? "✓ Пуш придёт по закрытию свечи при пересечении линий <strong>+DI и -DI</strong> (фильтр тренда ADX)."
          : "✓ Пуш придёт на телефон сразу по <strong>закрытию бара</strong> (без перерисовки). Работает на любых таймфреймах (15m, 1h, 1d).";
    }
    if ($("alert-cond-label")) $("alert-cond-label").textContent = isSigChart ? "Какие сигналы присылать" : "Условие";
    if ($("alert-repeat-label")) $("alert-repeat-label").textContent = isSigChart ? "Повторять на каждом новом сигнале" : "Повторять (раз в 60 сек)";

    const formMode = isProAi ? "proai" : isAdx ? "adx" : isRinSig ? "rinsignal" : "numeric";
    if ($("alert-condition") && lastAlertFormMode !== formMode) {
      lastAlertFormMode = formMode;
      if (isProAi) {
        $("alert-condition").innerHTML = `<option value="signal_both">🟢/🔴 Любой A+ вход</option><option value="signal_long">🟢 Только A+ ЛОНГ</option><option value="signal_short">🔴 Только A+ ШОРТ</option>`;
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
      if (isProAi) {
        chips = [
          { lbl: "15m ИИ A+", tf: "15m", cond: "signal_both", score: "7.5" },
          { lbl: "1h ИИ A+", tf: "1h", cond: "signal_both", score: "7.5" },
          { lbl: "1d ИИ A+", tf: "1d", cond: "signal_both", score: "7.5" },
          { lbl: "1d Снайпер A++", tf: "1d", cond: "signal_both", score: "8.2" },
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
      } else if (ck === "rsi") {
        chips = [{ lbl: "RSI ≤ 25", val: 25, cond: "below" }, { lbl: "RSI ≤ 30", val: 30, cond: "below" }, { lbl: "RSI 50", val: 50, cond: "cross" }, { lbl: "RSI ≥ 70", val: 70, cond: "above" }, { lbl: "RSI ≥ 80", val: 80, cond: "above" }];
      } else if (ck === "cci") {
        chips = [{ lbl: "CCI ≤ -100", val: -100, cond: "below" }, { lbl: "CCI 0", val: 0, cond: "cross" }, { lbl: "CCI ≥ +100", val: 100, cond: "above" }];
      }
      chipsEl.innerHTML = chips.map((c) => `<button type="button" class="alert-chip" data-cval="${c.val ?? ""}" data-ctf="${c.tf ?? ""}" data-cscore="${c.score ?? ""}" data-ccond="${c.cond}">${escapeHtml(c.lbl)}</button>`).join("");
    }
  }

  function renderAlertsList() {
    const listEl = $("alerts-list");
    if (!listEl) return;
    const filtered = userAlerts.filter((a) => {
      if (alertFilter === "price") return a.chart === "price" || a.chart === "vix";
      if (alertFilter === "osc") return a.chart === "proai" || a.chart === "rinsignal" || a.chart === "adx" || a.chart === "rsi" || a.chart === "cci";
      return true;
    });
    if (!filtered.length) { listEl.innerHTML = `<div class="empty-msg">Уведомлений пока нет — добавьте отметку выше.</div>`; return; }

    listEl.innerHTML = filtered.map((al) => {
      const isRinSig = al.chart === "rinsignal";
      const isProAi = al.chart === "proai";
      const isAdx = al.chart === "adx";
      const isSig = isRinSig || isProAi || isAdx;
      const alSym = (al.symbol || "NVDA").toUpperCase();
      const tag = `${alSym} ${ALERT_CHART_SHORT[al.chart] || al.chart}${(isSig || al.chart === "rsi" || al.chart === "cci") ? ` ${al.tf}` : ""}`;
      const condSym = al.condition === "above" ? "≥" : al.condition === "below" ? "≤" : "↕";
      const cur = alSym === state.symbol ? getLiveMetricForAlertChart(al.chart) : null;
      const distHtml = (!isSig && cur !== null && cur !== 0 && al.chart === "price")
        ? `<span class="alert-dist-pill">${((al.target - cur) / cur * 100) >= 0 ? "+" : ""}${((al.target - cur) / cur * 100).toFixed(2)}%</span>` : "";
      const mainText = isProAi
        ? `${RINSIG_COND_LABELS[al.condition] || "Любой"} (≥${al.target || 7.5}/10)`
        : isAdx
          ? (ADX_COND_LABELS[al.condition] || ADX_COND_LABELS.di_both)
          : isRinSig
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
      openThemeDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false); openCoinDrawer(false);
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
    const isSigChart = chartKey === "rinsignal" || chartKey === "proai" || chartKey === "adx";
    const targetNum = chartKey === "proai"
      ? Number($("alert-proai-score")?.value || 7.5)
      : (isSigChart ? 0 : Number($("alert-target").value));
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
  // TradingView-Style Indicators Engine (18+ Indicators + ★ RinSignal Pro)
  // ------------------------------------------------------------------
  const IND_STORAGE_KEY = "proinvest_indicators_v1";
  const DEFAULT_INDICATORS = {
    ema20: false, ema50: false, ema200: false, bb: false, vwap: false, ribbon: false, supertrend: false,
    fvg: false, vpvr: false, levels: false, atrstop: false, proai: false, smartsl: false,
    rinsignal: false, smartflow: false, adx: false, vdelta: false, rsi: true, cci: true, macd: false, stoch: false, squeeze: false,
  };
  let proAiMode = (() => { try { return localStorage.getItem("proinvest_proai_mode_v1") || "balanced"; } catch (_) { return "balanced"; } })();
  let proAiShowLines = (() => { try { return localStorage.getItem("proinvest_proai_lines_v1") !== "0"; } catch (_) { return true; } })();
  let sfShowOnChart = true;
  let sfShowLevels = true;
  let activeInds = (() => {
    try { return { ...DEFAULT_INDICATORS, ...(JSON.parse(localStorage.getItem(IND_STORAGE_KEY) || "{}") || {}) }; }
    catch (_) { return { ...DEFAULT_INDICATORS }; }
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

  function calcTrendRibbon(candles) {
    if (!candles || candles.length < 60) return { bands: [], cloud: [] };
    const rawBands = RIBBON_PERIODS.map((p) => calcEma(candles, p));
    const mapByTime = rawBands.map((arr) => { const m = new Map(); arr.forEach((pt) => m.set(pt.time, pt.value)); return m; });
    const slowArr = rawBands[rawBands.length - 1], bands = RIBBON_PERIODS.map(() => []), cloud = [];
    for (const pt of slowArr) {
      const t = pt.time, fastV = mapByTime[0].get(t), slowV = pt.value;
      if (fastV === undefined) continue;
      const bull = fastV >= slowV;
      cloud.push({ time: t, fast: fastV, slow: slowV, bull });
      for (let b = 0; b < RIBBON_PERIODS.length; b++) {
        const v = mapByTime[b].get(t);
        if (v !== undefined) {
          const alpha = b === 0 || b === RIBBON_PERIODS.length - 1 ? 0.92 : 0.45;
          bands[b].push({ time: t, value: v, color: bull ? hexToRgba(theme.ribbonBull || "#22d3ee", alpha) : hexToRgba(theme.ribbonBear || "#ec4899", alpha) });
        }
      }
    }
    return { bands, cloud };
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
    ema20Series.applyOptions({ visible: Boolean(activeInds.ema20) });
    ema50Series.applyOptions({ visible: Boolean(activeInds.ema50) });
    ema200Series.applyOptions({ visible: Boolean(activeInds.ema200) });
    bbUpperSeries.applyOptions({ visible: Boolean(activeInds.bb) });
    bbMidSeries.applyOptions({ visible: Boolean(activeInds.bb) });
    bbLowerSeries.applyOptions({ visible: Boolean(activeInds.bb) });
    vwapSeries.applyOptions({ visible: Boolean(activeInds.vwap) });
    supertrendSeries.applyOptions({ visible: Boolean(activeInds.supertrend) });
    atrStopSeries.applyOptions({ visible: Boolean(activeInds.atrstop) });
    ribbonSeriesList.forEach((rs) => rs.applyOptions({ visible: Boolean(activeInds.ribbon) }));
    withRangeSyncPaused(() => clearOverlaySeries(false));

    const showRsi = Boolean(activeInds.rsi), showCci = Boolean(activeInds.cci), showOsc = showRsi || showCci;
    $("osc-card")?.classList.toggle("ind-pane-hidden", !showOsc);
    if (showOsc) {
      state.oscMode = showRsi && showCci ? "both" : showRsi ? "rsi" : "cci";
      rsiSeries.applyOptions({ visible: showRsi }); cciSeries.applyOptions({ visible: showCci });
      oscChart.applyOptions({ leftPriceScale: { visible: showRsi }, rightPriceScale: { visible: showCci } });
      $("rsi-val")?.classList.toggle("hidden", !showRsi); $("cci-val")?.classList.toggle("hidden", !showCci);
      if ($("osc-pane-title")) $("osc-pane-title").textContent = showRsi && showCci ? "RSI (14) + Div & CCI (20)" : showRsi ? "RSI (14) + Дивергенции" : "CCI (20)";
      $("osc-mode-group")?.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.omode === state.oscMode));
    }
    $("rinsig-card")?.classList.toggle("ind-pane-hidden", !activeInds.rinsignal);
    $("macd-card")?.classList.toggle("ind-pane-hidden", !activeInds.macd);
    $("stoch-card")?.classList.toggle("ind-pane-hidden", !activeInds.stoch);
    $("squeeze-card")?.classList.toggle("ind-pane-hidden", !activeInds.squeeze);
    $("smartflow-card")?.classList.toggle("ind-pane-hidden", !activeInds.smartflow);
    $("adx-card")?.classList.toggle("ind-pane-hidden", !activeInds.adx);
    $("vdelta-card")?.classList.toggle("ind-pane-hidden", !activeInds.vdelta);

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
        clearOverlaySeries(true); rinsigSeries.setData([]); macdHistSeries.setData([]); macdLineSeries.setData([]); macdSigSeries.setData([]);
        stochKSeries.setData([]); stochDSeries.setData([]); squeezeHistSeries.setData([]); squeezeZeroSeries.setData([]);
      });
      return;
    }
    const prevRange = !skipRangeSync ? chart.timeScale().getVisibleLogicalRange() : null;
    withRangeSyncPaused(() => {
      clearOverlaySeries(false);
      if (activeInds.ema20) ema20Series.setData(calcEma(candles, 20));
      if (activeInds.ema50) ema50Series.setData(calcEma(candles, 50));
      if (activeInds.ema200) ema200Series.setData(calcEma(candles, 200));
      if (activeInds.bb) { const bb = calcBollinger(candles, 20, 2); bbUpperSeries.setData(bb.upper); bbMidSeries.setData(bb.mid); bbLowerSeries.setData(bb.lower); }
      if (activeInds.vwap) vwapSeries.setData(calcRollingVwap(candles, 24));
      if (activeInds.supertrend) supertrendSeries.setData(calcSuperTrend(candles, 10, 3));
      if (activeInds.atrstop) atrStopSeries.setData(calcAtrTrailingStop(candles, 22, 3.0));
      if (activeInds.ribbon) {
        const rb = calcTrendRibbon(candles); state.ribbonData = rb.cloud;
        ribbonSeriesList.forEach((rs, idx) => rs.setData(Array.isArray(rb.bands[idx]) ? rb.bands[idx] : []));
      } else state.ribbonData = null;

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

      if (activeInds.rsi) {
        const rsiArr = state.snapshot?.oscillators?.rsi?.length >= candles.length - 25 ? state.snapshot.oscillators.rsi : computeOscillatorsClient(candles).rsi;
        state.rsiDivergences = computeRsiDivergences(candles, rsiArr);
      } else state.rsiDivergences = [];

      if (activeInds.macd) {
        const m = calcMacd(candles);
        if (m.macd.length) {
          macdHistSeries.setData(padSeriesToCandles(candles, m.hist)); macdLineSeries.setData(padSeriesToCandles(candles, m.macd)); macdSigSeries.setData(padSeriesToCandles(candles, m.signal));
          if ($("macd-val")) $("macd-val").textContent = `MACD: ${fmtSmallSigned(m.macd[m.macd.length - 1].value)}`;
          if ($("macd-sig-val")) $("macd-sig-val").textContent = `Sig: ${fmtSmallSigned(m.signal[m.signal.length - 1].value)}`;
        }
      } else { macdHistSeries.setData([]); macdLineSeries.setData([]); macdSigSeries.setData([]); }

      if (activeInds.stoch) {
        const st = calcStochRsi(candles);
        if (st.k.length) {
          stochKSeries.setData(padSeriesToCandles(candles, st.k)); stochDSeries.setData(padSeriesToCandles(candles, st.d));
          if ($("stoch-k-val")) $("stoch-k-val").textContent = `%K: ${st.k[st.k.length - 1].value.toFixed(1)}`;
          if ($("stoch-d-val")) $("stoch-d-val").textContent = `%D: ${(st.d[st.d.length - 1]?.value ?? st.k[st.k.length - 1].value).toFixed(1)}`;
        }
      } else { stochKSeries.setData([]); stochDSeries.setData([]); }

      if (activeInds.squeeze) {
        const sq = calcSqueezeMomentum(candles);
        if (sq.hist.length) {
          squeezeHistSeries.setData(padSeriesToCandles(candles, sq.hist)); squeezeZeroSeries.setData(padSeriesToCandles(candles, sq.dots));
          const lastH = sq.hist[sq.hist.length - 1].value;
          if ($("squeeze-val")) { $("squeeze-val").textContent = `Mom: ${fmtSmallSigned(lastH)}`; $("squeeze-val").className = `osc-pill ${lastH >= 0 ? "oversold" : "overbought"}`; }
          if ($("squeeze-state-val")) { $("squeeze-state-val").textContent = sq.lastSqueeze ? "● Сжатие" : "● Импульс"; $("squeeze-state-val").className = `osc-pill ${sq.lastSqueeze ? "overbought" : "oversold"}`; }
        }
      } else { squeezeHistSeries.setData([]); squeezeZeroSeries.setData([]); }

      // 🏛 Smart Flow pane
      if (activeInds.smartflow) {
        const sf = state.snapshot?.smart_flow;
        if (sf?.series?.length) {
          smartflowSeries.setData(padSeriesToCandles(candles, sf.series.map((p) => ({
            time: p.time,
            value: p.value,
            color: p.value >= 0 ? hexToRgba(theme.bull, 0.78) : hexToRgba(theme.bear, 0.78),
          }))));
          if ($("sf-bias-pill")) {
            $("sf-bias-pill").textContent = sf.bias_label || "Поток: —";
            $("sf-bias-pill").className = `osc-pill ${sf.bias === "bull" ? "oversold" : sf.bias === "bear" ? "overbought" : ""}`;
          }
          if ($("sf-clusters-pill")) $("sf-clusters-pill").textContent = `Фонды: ${sf.long_clusters || 0}L / ${sf.short_clusters || 0}S`;
        } else smartflowSeries.setData([]);
      } else smartflowSeries.setData([]);

      // ADX (14) + DI+ / DI- pane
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

      // Volume Delta pane
      if (activeInds.vdelta) {
        const vd = calcVolumeDeltaClient(candles);
        if (vd.bars.length) {
          vdeltaSeries.setData(padSeriesToCandles(candles, vd.bars));
          const lastD = vd.lastVal;
          const cum20 = vd.cum20;
          if ($("vdelta-val")) { $("vdelta-val").textContent = `Бар: ${lastD >= 0 ? "+" : ""}${fmtCompactNum(lastD)}`; $("vdelta-val").className = `osc-pill ${lastD >= 0 ? "oversold" : "overbought"}`; }
          if ($("vdelta-cum-val")) { $("vdelta-cum-val").textContent = `Накопл. (20): ${cum20 >= 0 ? "+" : ""}${fmtCompactNum(cum20)}`; $("vdelta-cum-val").className = `osc-pill ${cum20 >= 0 ? "oversold" : "overbought"}`; }
        }
      } else { vdeltaSeries.setData([]); }

      // Precompute FVG + Sweeps & PDH/PDL/PWH/PWL for canvas overlay
      state.fvgData = activeInds.fvg ? calcFvgAndSweeps(candles) : null;
      state.levelsData = activeInds.levels ? calcPeriodLevels(candles) : null;
      updateProAiPill();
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

  // Per-Indicator Config Panels (⚙)
  const IND_CFG_SCHEMA = {
    newsMarkers: { dotKey: "evPosColor", fields: [{ type: "color", key: "evPosColor", label: "Позитив" }, { type: "color", key: "evNegColor", label: "Негатив" }, { type: "color", key: "evMacroColor", label: "Макро / ФРС" }, { type: "color", key: "evGeoColor", label: "Геополитика" }] },
    futureEvents: { dotKey: "evFutureColor", fields: [{ type: "color", key: "evFutureColor", label: "Отчёты (Earnings)" }, { type: "color", key: "evMacroColor", label: "Макро-календарь" }] },
    zones: { dotKey: "zoneSupColor", fields: [{ type: "color", key: "zoneSupColor", label: "Поддержка" }, { type: "color", key: "zoneResColor", label: "Сопротивление" }, { type: "alpha", key: "zoneAlpha", label: "Прозрачность", min: 5, max: 60 }, { type: "style", key: "zoneBorderStyle", label: "Границы" }, { type: "width", key: "zoneBorderW", label: "Толщина", opts: [1, 1.5, 2, 3] }] },
    poc: { dotKey: "pocColor", fields: [{ type: "color", key: "pocColor", label: "Цвет POC" }, { type: "width", key: "pocW", label: "Толщина", opts: [1, 1.5, 2, 3, 4] }, { type: "style", key: "pocStyle", label: "Стиль" }] },
    msb: { dotKey: "msbBullColor", fields: [{ type: "color", key: "msbBullColor", label: "Бычий MSB ↑" }, { type: "color", key: "msbBearColor", label: "Медвежий MSB ↓" }, { type: "width", key: "msbW", label: "Толщина", opts: [1, 1.5, 2, 3] }] },
    ema20: { dotKey: "ema20Color", fields: [{ type: "color", key: "ema20Color", label: "Цвет" }, { type: "width", key: "ema20W", label: "Толщина", opts: [1, 1.5, 2, 3, 4] }, { type: "style", key: "ema20Style", label: "Стиль" }] },
    ema50: { dotKey: "ema50Color", fields: [{ type: "color", key: "ema50Color", label: "Цвет" }, { type: "width", key: "ema50W", label: "Толщина", opts: [1, 1.6, 2, 3, 4] }, { type: "style", key: "ema50Style", label: "Стиль" }] },
    ema200: { dotKey: "ema200Color", fields: [{ type: "color", key: "ema200Color", label: "Цвет" }, { type: "width", key: "ema200W", label: "Толщина", opts: [1, 1.8, 2.5, 3, 4] }, { type: "style", key: "ema200Style", label: "Стиль" }] },
    bb: { dotKey: "bbUpperColor", fields: [{ type: "color", key: "bbUpperColor", label: "Верх" }, { type: "color", key: "bbMidColor", label: "Средняя" }, { type: "color", key: "bbLowerColor", label: "Низ" }, { type: "width", key: "bbW", label: "Толщина", opts: [1, 1.2, 2, 3] }] },
    vwap: { dotKey: "vwapColor", fields: [{ type: "color", key: "vwapColor", label: "Цвет" }, { type: "width", key: "vwapW", label: "Толщина", opts: [1, 1.6, 2, 3, 4] }, { type: "style", key: "vwapStyle", label: "Стиль" }] },
    ribbon: { dotKey: null, fields: [{ type: "color", key: "ribbonBull", label: "Бычье" }, { type: "color", key: "ribbonBullCloud", label: "Бычье облако" }, { type: "color", key: "ribbonBear", label: "Медвежье" }, { type: "color", key: "ribbonBearCloud", label: "Медвежье облако" }, { type: "alpha", key: "ribbonAlpha", label: "Прозрачность", min: 0, max: 65 }] },
    supertrend: { dotKey: "stUpColor", fields: [{ type: "color", key: "stUpColor", label: "Рост" }, { type: "color", key: "stDownColor", label: "Падение" }, { type: "width", key: "stW", label: "Толщина", opts: [1, 2, 3, 4] }] },
    rinsignal: { dotKey: null, fields: [{ type: "color", key: "rinsigBg", label: "Фон" }, { type: "color", key: "rinsigLine", label: "Линия" }, { type: "width", key: "rinsigW", label: "Толщина", opts: [1, 2, 3, 4] }, { type: "color", key: "rinsigLong", label: "LONG" }, { type: "color", key: "rinsigShort", label: "SHORT" }] },
    rsi: { dotKey: "rsiColor", fields: [{ type: "color", key: "oscBg", label: "Фон" }, { type: "color", key: "rsiColor", label: "Линия RSI" }, { type: "width", key: "rsiW", label: "Толщина", opts: [1, 2, 3, 4] }, { type: "color", key: "rsiDivBull", label: "Бычья див." }, { type: "color", key: "rsiDivBear", label: "Медвежья див." }] },
    cci: { dotKey: "cciColor", fields: [{ type: "color", key: "oscBg", label: "Фон" }, { type: "color", key: "cciColor", label: "Линия CCI" }, { type: "width", key: "cciW", label: "Толщина", opts: [1, 1.6, 2, 3, 4] }] },
    macd: { dotKey: "macdLineColor", fields: [{ type: "color", key: "macdBg", label: "Фон" }, { type: "color", key: "macdLineColor", label: "MACD" }, { type: "color", key: "macdSigColor", label: "Сигнал" }, { type: "color", key: "macdHistUp", label: "Гист. +" }, { type: "color", key: "macdHistDown", label: "Гист. -" }] },
    stoch: { dotKey: "stochKColor", fields: [{ type: "color", key: "stochBg", label: "Фон" }, { type: "color", key: "stochKColor", label: "%K" }, { type: "color", key: "stochDColor", label: "%D" }] },
    squeeze: { dotKey: "sqzUpColor", fields: [{ type: "color", key: "squeezeBg", label: "Фон" }, { type: "color", key: "sqzUpColor", label: "Импульс +" }, { type: "color", key: "sqzDownColor", label: "Импульс -" }] },
  };

  function syncIndCfgInputs() {
    document.querySelectorAll('#indicators-drawer input[type="color"][data-cfg-key]').forEach((inp) => { if (theme[inp.dataset.cfgKey]) inp.value = theme[inp.dataset.cfgKey]; });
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
      panel.innerHTML = `<div class="ind-cfg-head"><span class="ind-cfg-title">Настройка элементов</span><button type="button" class="ind-cfg-reset" data-reset-ind-cfg="${indId}">↺ Сбросить</button></div>`;
      for (const f of schema.fields) {
        const r = document.createElement("div"); r.className = "ind-cfg-row";
        const lbl = document.createElement("span"); lbl.textContent = f.label; r.appendChild(lbl);
        if (f.type === "color") {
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
      const pill = e.target.closest("button.ind-cfg-pill[data-cfg-key]");
      if (pill) { e.preventDefault(); e.stopPropagation(); theme[pill.dataset.cfgKey] = Number(pill.dataset.cfgVal); applyTheme(theme, true, pill.dataset.cfgKey); return; }
      const rstBtn = e.target.closest("button[data-reset-ind-cfg]");
      if (rstBtn) {
        e.preventDefault(); e.stopPropagation();
        const schema = IND_CFG_SCHEMA[rstBtn.dataset.resetIndCfg]; if (!schema) return;
        const basePreset = isLightHex(theme.panelBg) ? THEME_PRESETS.light : THEME_PRESETS.dark;
        const patch = {};
        for (const f of schema.fields) patch[f.key] = (f.key in basePreset) ? basePreset[f.key] : (IND_COLOR_DEFAULTS[f.key] ?? theme[f.key]);
        applyTheme({ ...theme, ...patch }, true, "__all__");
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
      openThemeDrawer(false); openAlertsDrawer(false); openInstallDrawer(false); openCoinDrawer(false);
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
      { card: $("osc-card"), wrap: oscWrap }, { card: $("rinsig-card"), wrap: rinsigWrap },
      { card: $("macd-card"), wrap: macdWrap }, { card: $("stoch-card"), wrap: stochWrap }, { card: $("squeeze-card"), wrap: squeezeWrap },
      { card: $("smartflow-card"), wrap: smartflowWrap }, { card: $("adx-card"), wrap: adxWrap }, { card: $("vdelta-card"), wrap: vdeltaWrap },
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
    } else if (s === "proai") {
      state.layers.newsMarkers = true; state.layers.futureEvents = true; state.layers.zones = true; state.layers.poc = true;
      activeInds.proai = true; activeInds.smartsl = true; activeInds.rsi = true;
    } else if (s === "smartmoney") {
      state.layers.zones = true; state.layers.msb = true; state.layers.poc = true;
      activeInds.fvg = true; activeInds.vpvr = true; activeInds.levels = true; activeInds.adx = true; activeInds.smartflow = true;
    } else if (s === "invest") {
      state.layers.newsMarkers = true; state.layers.futureEvents = true; state.layers.corpEvents = true; state.layers.zones = true; state.layers.poc = true; state.layers.msb = true;
      activeInds.ema50 = true; activeInds.ema200 = true; activeInds.rsi = true;
    } else if (s === "signal") {
      activeInds.ribbon = true; activeInds.rinsignal = true;
    } else if (s === "tv") {
      activeInds.rsi = true; activeInds.squeeze = true;
    } else if (s === "trend") {
      activeInds.ribbon = true; activeInds.ema20 = true; activeInds.ema50 = true; activeInds.vwap = true;
    }
    saveLayersState(); syncLayerCheckboxes(); saveIndicatorsState(); applyIndicatorVisibility(); recomputeAllIndicators();
  });

  $("btn-ind-clear-all")?.addEventListener("click", () => {
    Object.keys(activeInds).forEach((k) => { activeInds[k] = false; });
    Object.keys(state.layers).forEach((k) => { state.layers[k] = false; });
    saveLayersState(); syncLayerCheckboxes(); saveIndicatorsState(); applyIndicatorVisibility(); recomputeAllIndicators();
  });

  $("rinsig-btc-arrows")?.addEventListener("change", (e) => { state.rinSigShowBtcArrows = e.target.checked; scheduleOverlayDraw(); });
  $("sf-on-chart")?.addEventListener("change", (e) => { sfShowOnChart = e.target.checked; scheduleOverlayDraw(); });
  $("sf-levels")?.addEventListener("change", (e) => { sfShowLevels = e.target.checked; scheduleOverlayDraw(); });

  // ProAI Quant inline settings controls
  $("btn-proai-cfg")?.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    $("proai-inline-cfg")?.classList.toggle("hidden");
  });
  $("proai-mode-group")?.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-aimode]");
    if (!b) return;
    proAiMode = b.dataset.aimode;
    try { localStorage.setItem("proinvest_proai_mode_v1", proAiMode); } catch (_) {}
    $("proai-mode-group").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    updateProAiPill(); scheduleOverlayDraw();
  });
  $("proai-lines-group")?.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-ailines]");
    if (!b) return;
    proAiShowLines = b.dataset.ailines === "1";
    try { localStorage.setItem("proinvest_proai_lines_v1", proAiShowLines ? "1" : "0"); } catch (_) {}
    $("proai-lines-group").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    scheduleOverlayDraw();
  });
  $("proai-inline-cfg")?.querySelectorAll('input[type="color"][data-ckey]').forEach((inp) => {
    if (theme[inp.dataset.ckey]) inp.value = theme[inp.dataset.ckey];
    inp.addEventListener("input", () => {
      theme[inp.dataset.ckey] = inp.value;
      applyTheme(theme, true, inp.dataset.ckey);
    });
  });
  $("proai-mode-group")?.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x.dataset.aimode === proAiMode));
  $("proai-lines-group")?.querySelectorAll("button").forEach((x) => x.classList.toggle("active", (x.dataset.ailines === "1") === proAiShowLines));

  // Floating chart pills clicks
  $("chart-next-event-pill")?.addEventListener("click", () => {
    const eid = $("chart-next-event-pill")?.dataset?.evid;
    const ev = (state.snapshot?.timeline?.upcoming || []).find((x) => x.id === eid);
    if (ev) {
      jumpToEventOnChart(ev);
      focusNewsCardInList(ev.id);
    }
  });
  $("chart-ai-pill")?.addEventListener("click", () => {
    const sigs = getFilteredProAiSignals();
    const last = sigs.length ? sigs[sigs.length - 1] : null;
    if (!last || !state.candles.length) return;
    const idx = state.candles.findIndex((c) => c.time >= last.time);
    if (idx >= 0) {
      const span = 55;
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, idx - span * 0.6), to: idx + span * 0.4 });
      scheduleOverlayDraw();
    }
  });

  // Subchart ↑ / ↓ Reorder Controls
  (function initSubchartReorder() {
    const primaryCol = document.querySelector(".primary-column");
    if (!primaryCol) return;
    primaryCol.querySelectorAll(".subchart-card .subchart-right-tools").forEach((tools) => {
      const upBtn = document.createElement("button");
      upBtn.type = "button"; upBtn.className = "btn-pane-move"; upBtn.title = "Переместить панель выше"; upBtn.textContent = "↑";
      const dnBtn = document.createElement("button");
      dnBtn.type = "button"; dnBtn.className = "btn-pane-move"; dnBtn.title = "Переместить панель ниже"; dnBtn.textContent = "↓";
      tools.insertBefore(dnBtn, tools.firstChild);
      tools.insertBefore(upBtn, tools.firstChild);
      const moveCard = (dir) => {
        const card = tools.closest(".subchart-card");
        if (!card) return;
        const visCards = Array.from(primaryCol.querySelectorAll(":scope > .subchart-card")).filter((c) => !c.classList.contains("ind-pane-hidden"));
        const pos = visCards.indexOf(card);
        if (dir < 0 && pos > 0) primaryCol.insertBefore(card, visCards[pos - 1]);
        else if (dir > 0 && pos >= 0 && pos < visCards.length - 1) primaryCol.insertBefore(visCards[pos + 1], card);
        requestAnimationFrame(resizeChart);
      };
      upBtn.addEventListener("click", () => moveCard(-1));
      dnBtn.addEventListener("click", () => moveCard(1));
    });
  })();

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

  function getFilteredProAiSignals() {
    const raw = state.snapshot?.proai?.signals || [];
    const minScore = proAiMode === "strict" ? 8.0 : proAiMode === "more" ? 6.8 : 7.4;
    return raw.filter((s) => Number(s.score || 0) >= minScore);
  }

  function updateProAiPill() {
    const pill = $("chart-ai-pill");
    if (!pill) return;
    if (!activeInds.proai && !activeInds.smartsl) {
      pill.classList.add("hidden");
      return;
    }
    const sigs = getFilteredProAiSignals();
    const last = sigs.length ? sigs[sigs.length - 1] : state.snapshot?.proai?.active;
    if (!last) {
      pill.textContent = "✦ ProAI: ожидание сетапа";
      pill.className = "chart-float-pill ai";
      return;
    }
    const evalSigs = sigs.filter((s) => s.bar_age >= 2);
    const tot = evalSigs.length;
    const t1 = evalSigs.filter((s) => s.tp1_hit).length;
    const t2 = evalSigs.filter((s) => s.tp2_hit).length;
    const r1 = tot ? Math.round((t1 / tot) * 100) : (state.snapshot?.proai?.stats?.tp1_rate || 0);
    const r2 = tot ? Math.round((t2 / tot) * 100) : (state.snapshot?.proai?.stats?.tp2_rate || 0);
    const dirTxt = last.side === "long" ? "ЛОНГ" : "ШОРТ";
    const guard = state.snapshot?.proai?.news_guard ? ` • ⚠ ${state.snapshot.proai.news_guard}` : "";
    pill.textContent = `✦ ProAI: ${dirTxt} ${last.confidence}% (${last.grade}) • TP1: ${r1}% (${t1}/${tot}) • TP2: ${r2}%${guard}`;
    pill.className = `chart-float-pill ai ${last.side === "long" ? "bull" : "bear"}`;
  }

  function drawAdvancedProOverlays(ctx, plotW, plotH) {
    const btcMeta = getTargetMeta("btc");
    const candles = state.candles;
    if (!candles || !candles.length) return;

    // A. VPVR (Visible Range Volume Profile + VAH / VAL)
    if (activeInds.vpvr) {
      const lr = chart.timeScale().getVisibleLogicalRange();
      const i0 = Math.max(0, Math.floor(lr ? lr.from : Math.max(0, candles.length - 120)));
      const i1 = Math.min(candles.length - 1, Math.ceil(lr ? lr.to : candles.length - 1));
      if (i1 - i0 >= 5) {
        let pMin = Infinity, pMax = -Infinity;
        for (let i = i0; i <= i1; i++) {
          if (candles[i].low < pMin) pMin = candles[i].low;
          if (candles[i].high > pMax) pMax = candles[i].high;
        }
        const bins = 34;
        const step = (pMax - pMin) / bins;
        if (step > 0) {
          const buyB = new Array(bins).fill(0), sellB = new Array(bins).fill(0);
          let totalV = 0;
          for (let i = i0; i <= i1; i++) {
            const c = candles[i];
            const idx = Math.max(0, Math.min(bins - 1, Math.floor((((c.high + c.low + c.close) / 3) - pMin) / step)));
            const v = c.volume || 0;
            if (c.close >= c.open) buyB[idx] += v; else sellB[idx] += v;
            totalV += v;
          }
          const totB = buyB.map((b, k) => b + sellB[k]);
          const maxB = Math.max(...totB, 1);
          let pocIdx = 0;
          for (let k = 1; k < bins; k++) if (totB[k] > totB[pocIdx]) pocIdx = k;
          let loIdx = pocIdx, hiIdx = pocIdx, acc = totB[pocIdx];
          while (acc < totalV * 0.7 && (loIdx > 0 || hiIdx < bins - 1)) {
            const lv = loIdx > 0 ? totB[loIdx - 1] : -1;
            const hv = hiIdx < bins - 1 ? totB[hiIdx + 1] : -1;
            if (hv >= lv) { hiIdx++; acc += totB[hiIdx]; } else { loIdx--; acc += totB[loIdx]; }
          }
          const maxW = Math.min(120, plotW * 0.18);
          ctx.save();
          for (let k = 0; k < bins; k++) {
            const yTop = candleSeries.priceToCoordinate(pMin + (k + 1) * step);
            const yBot = candleSeries.priceToCoordinate(pMin + k * step);
            if (yTop === null || yBot === null) continue;
            const bh = Math.max(1.5, Math.abs(yBot - yTop) - 1);
            const bw = (totB[k] / maxB) * maxW;
            const buyFrac = totB[k] > 0 ? buyB[k] / totB[k] : 0.5;
            const inVa = k >= loIdx && k <= hiIdx;
            ctx.fillStyle = hexToRgba(theme.bull, inVa ? 0.34 : 0.16);
            ctx.fillRect(plotW - bw, Math.min(yTop, yBot), bw * buyFrac, bh);
            ctx.fillStyle = hexToRgba(theme.bear, inVa ? 0.34 : 0.16);
            ctx.fillRect(plotW - bw * (1 - buyFrac), Math.min(yTop, yBot), bw * (1 - buyFrac), bh);
          }
          const vahY = candleSeries.priceToCoordinate(pMin + (hiIdx + 1) * step);
          const valY = candleSeries.priceToCoordinate(pMin + loIdx * step);
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1;
          ctx.font = "700 9px ui-monospace, Consolas, monospace";
          for (const [yy, lbl] of [[vahY, "VAH"], [valY, "VAL"]]) {
            if (yy === null || yy < 8 || yy > plotH - 8) continue;
            ctx.strokeStyle = hexToRgba(theme.vpvrColor || "#38bdf8", 0.65);
            ctx.beginPath(); ctx.moveTo(plotW - maxW - 24, yy); ctx.lineTo(plotW, yy); ctx.stroke();
            ctx.fillStyle = theme.vpvrColor || "#38bdf8";
            ctx.textAlign = "right";
            ctx.fillText(lbl, plotW - maxW - 28, yy + 3);
          }
          ctx.restore();
        }
      }
    }

    // B. FVG + Liquidity Sweeps
    if (activeInds.fvg && state.fvgData) {
      ctx.save();
      for (const g of state.fvgData.fvgs) {
        const x0 = dataTimeToX(btcMeta, g.startTime);
        const yHi = candleSeries.priceToCoordinate(g.high);
        const yLo = candleSeries.priceToCoordinate(g.low);
        if (x0 === null || yHi === null || yLo === null) continue;
        const leftX = Math.max(0, x0);
        const col = g.side === "bull" ? (theme.fvgBull || "#14b8a6") : (theme.fvgBear || "#f43f5e");
        ctx.fillStyle = hexToRgba(col, 0.16);
        ctx.fillRect(leftX, Math.min(yHi, yLo), plotW - leftX, Math.max(2, Math.abs(yLo - yHi)));
        ctx.strokeStyle = hexToRgba(col, 0.48);
        ctx.lineWidth = 1;
        ctx.strokeRect(leftX, Math.min(yHi, yLo), plotW - leftX, Math.max(2, Math.abs(yLo - yHi)));
      }
      ctx.font = "700 9px -apple-system, Segoe UI, sans-serif";
      for (const sw of state.fvgData.sweeps) {
        const sx = dataTimeToX(btcMeta, sw.time);
        const sy = candleSeries.priceToCoordinate(sw.price);
        if (sx === null || sy === null || sx < 0 || sx > plotW) continue;
        ctx.fillStyle = sw.side === "bull" ? (theme.fvgBull || "#14b8a6") : (theme.fvgBear || "#f43f5e");
        ctx.textAlign = "center";
        ctx.fillText(sw.side === "bull" ? "⚡SWEEP ↑" : "⚡SWEEP ↓", sx, sw.side === "bull" ? sy + 12 : sy - 6);
      }
      ctx.restore();
    }

    // C. PDH / PDL / PWH / PWL Levels
    if (activeInds.levels && state.levelsData?.length) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.1;
      ctx.font = "700 9.5px ui-monospace, Consolas, monospace";
      for (const lv of state.levelsData) {
        const y = candleSeries.priceToCoordinate(lv.price);
        if (y === null || y < 6 || y > plotH - 6) continue;
        ctx.strokeStyle = hexToRgba(lv.col, 0.65);
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
        const tag = `${lv.label} ${fmtPrice(lv.price)}`;
        const tw = ctx.measureText(tag).width + 8;
        ctx.fillStyle = hexToRgba(lv.col, 0.2);
        ctx.fillRect(plotW - tw - 4, y - 8, tw, 15);
        ctx.fillStyle = lv.col;
        ctx.textAlign = "right";
        ctx.fillText(tag, plotW - 8, y + 3);
      }
      ctx.restore();
    }

    // D. 🏛 Smart Flow On-Chart Institutional Clusters & Levels
    if (activeInds.smartflow && state.snapshot?.smart_flow) {
      const sf = state.snapshot.smart_flow;
      ctx.save();
      if (sfShowLevels && sf.levels?.length) {
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.1;
        ctx.font = "700 9px ui-monospace, Consolas, monospace";
        for (const lv of sf.levels) {
          const y = candleSeries.priceToCoordinate(lv.price);
          if (y === null || y < 8 || y > plotH - 8) continue;
          const col = lv.side === "short" ? theme.bear : lv.side === "absorb" ? "#f59e0b" : theme.bull;
          ctx.strokeStyle = hexToRgba(col, 0.55);
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
          ctx.fillStyle = col;
          ctx.textAlign = "left";
          ctx.fillText(`🏛 ${lv.usd_fmt} (${lv.rvol}×)`, 8, y - 3);
        }
        ctx.setLineDash([]);
      }
      if (sfShowOnChart && sf.clusters?.length) {
        ctx.font = "700 9px -apple-system, Segoe UI, sans-serif";
        for (const clu of sf.clusters) {
          const cx = dataTimeToX(btcMeta, clu.time);
          const cy = candleSeries.priceToCoordinate(clu.side === "long" ? clu.low : clu.high);
          if (cx === null || cy === null || cx < 0 || cx > plotW) continue;
          const col = clu.side === "short" ? theme.bear : clu.side === "absorb" ? "#f59e0b" : theme.bull;
          ctx.fillStyle = hexToRgba(col, 0.22);
          ctx.beginPath(); ctx.arc(cx, cy, 7, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.stroke();
          ctx.fillStyle = col;
          ctx.textAlign = "center";
          ctx.fillText(clu.label, cx, clu.side === "long" ? cy + 16 : cy - 10);
        }
      }
      ctx.restore();
    }

    // E. ✦ ProAI Quant Entry Badges + ★ Smart SL / TP Lines
    if (activeInds.proai || activeInds.smartsl) {
      const sigs = getFilteredProAiSignals();
      ctx.save();
      if (activeInds.proai && sigs.length) {
        ctx.font = "800 9.5px -apple-system, Segoe UI, sans-serif";
        for (const s of sigs) {
          const sx = dataTimeToX(btcMeta, s.time);
          const sy = candleSeries.priceToCoordinate(s.price);
          if (sx === null || sy === null || sx < -30 || sx > plotW + 30) continue;
          const isL = s.side === "long";
          const col = isL ? (theme.proaiLong || "#22c55e") : (theme.proaiShort || "#ef4444");
          const lbl = `✦ AI ${isL ? "ЛОНГ" : "ШОРТ"} ${s.grade} ${fmtPrice(s.price)}`;
          const tw = ctx.measureText(lbl).width + 10;
          const bh = 17;
          const bx = Math.max(4, Math.min(plotW - tw - 4, sx - tw / 2));
          const by = isL ? Math.min(plotH - bh - 26, sy + 10) : Math.max(26, sy - bh - 10);
          ctx.fillStyle = hexToRgba(shiftHex(col, -70), 0.94);
          ctx.fillRect(bx, by, tw, bh);
          ctx.strokeStyle = col; ctx.lineWidth = 1.1; ctx.strokeRect(bx + 0.5, by + 0.5, tw - 1, bh - 1);
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(lbl, bx + tw / 2, by + bh / 2);
        }
      }
      const activeSig = sigs.length ? sigs[sigs.length - 1] : state.snapshot?.proai?.active;
      if (activeSig && (activeInds.smartsl || (activeInds.proai && proAiShowLines))) {
        const startX = Math.max(0, dataTimeToX(btcMeta, activeSig.time) ?? Math.max(0, plotW * 0.55));
        const lines = [
          { px: activeSig.sl, col: theme.proaiSl || "#ef4444", txt: `SL ${activeSig.side === "long" ? "ЛОНГ" : "ШОРТ"} ${fmtPrice(activeSig.sl)} (${activeSig.sl_pct >= 0 ? "+" : ""}${activeSig.sl_pct}%) • ${activeSig.sl_reason}` },
          { px: activeSig.tp1, col: theme.proaiTp || "#10b981", txt: `TP1 ${fmtPrice(activeSig.tp1)} (${activeSig.tp1_pct >= 0 ? "+" : ""}${activeSig.tp1_pct}%)` },
          { px: activeSig.tp2, col: theme.proaiTp || "#10b981", txt: `TP2 ${fmtPrice(activeSig.tp2)} (${activeSig.tp2_pct >= 0 ? "+" : ""}${activeSig.tp2_pct}%)` },
        ];
        ctx.font = "700 9.5px ui-monospace, Consolas, monospace";
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.3;
        for (const ln of lines) {
          const ly = candleSeries.priceToCoordinate(ln.px);
          if (ly === null || ly < 8 || ly > plotH - 8) continue;
          ctx.strokeStyle = hexToRgba(ln.col, 0.85);
          ctx.beginPath(); ctx.moveTo(startX, ly); ctx.lineTo(plotW, ly); ctx.stroke();
          const tw = ctx.measureText(ln.txt).width + 10;
          const bx = Math.max(4, plotW - tw - 6);
          ctx.fillStyle = hexToRgba(shiftHex(ln.col, -80), 0.92);
          ctx.fillRect(bx, ly - 9, tw, 16);
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "right"; ctx.textBaseline = "middle";
          ctx.fillText(ln.txt, plotW - 11, ly - 1);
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
    if (e.target.closest("#mdb-clone")) $("btn-draw-clone")?.click();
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
        proai: `✦ ${sym} ProAI (A+ точки входа)`,
        rinsignal: `★ ${sym} RinSignal Pro`,
        adx: `${sym} ADX (14) +DI / -DI`,
        price: `${sym} Цена`,
        rsi: `${sym} RSI (14)`,
        cci: `${sym} CCI (20)`,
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
      openThemeDrawer(false); openAlertsDrawer(false); openIndicatorsDrawer(false); openInstallDrawer(false);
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
      openThemeDrawer(false); openAlertsDrawer(false); openIndicatorsDrawer(false); openCoinDrawer(false);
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

  applyIndicatorVisibility();
  syncStockLabelsUi();
  applyTheme(theme, false);
  resizeChart();
  fetchStocksCatalog("nasdaq");
  fetchStocksCatalog("sp500");
  setInterval(() => { fetchStocksCatalog("nasdaq"); fetchStocksCatalog("sp500"); }, 180000);
  fetchStateFallback();
  connectWs();
})();
