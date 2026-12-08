/**
 * GitHub Traffic Analytics — Ultra-Graphical 120fps Offscreen-Cached Canvas Engine
 * Zero external libraries · Double-buffered static layers · Optical-sheen splines
 * Split dual-lane telemetry · Axis hover capsules · Treemap · 2D Bubble Matrix
 */

export const METRICS = {
  views: { key: "views", label: "Views", jp: "閲覧数", cssVar: "--c-views", group: "left" },
  uniques: { key: "uniques", label: "Unique", jp: "閲覧者数", cssVar: "--c-uniques", group: "left" },
  clones: { key: "clones", label: "Clones", jp: "クローン数", cssVar: "--c-clones", group: "right" },
  unique_cloners: { key: "unique_cloners", label: "U.Cloners", jp: "ユニーククローン", cssVar: "--c-ucloners", group: "right" },
};

export const COMPARE_PALETTE_LIGHT = ["#0d9488", "#d97706", "#0284c7", "#dc4a38", "#4d7c0f"];
export const COMPARE_PALETTE_DARK = ["#2dd4bf", "#f59e0b", "#38bdf8", "#fb7185", "#a3e635"];
const JP_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export const fmtNum = (n) => Number(n || 0).toLocaleString("ja-JP");

export function fmtCompact(n) {
  const v = Number(n || 0);
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(v));
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function formatDateWithWeekday(iso) {
  if (!iso || iso.length < 10) return iso || "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${iso} (${JP_WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}

export function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

/* ---------- Exact CSS light-dark() -> rgb() Resolver for Canvas 2D ---------- */
let _probeEl = null;
let _pixelCtx = null;
const _rgbCache = new Map();
let _themeCache = null;

function resolveCssVar(varName, fallback) {
  if (!_probeEl || !_probeEl.isConnected) {
    _probeEl = document.createElement("span");
    _probeEl.setAttribute("aria-hidden", "true");
    _probeEl.style.cssText = "position:fixed;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;";
    (document.body || document.documentElement).appendChild(_probeEl);
  }
  _probeEl.style.color = "";
  _probeEl.style.color = `var(${varName}, ${fallback})`;
  return getComputedStyle(_probeEl).color || fallback;
}

function parseRgb(cssColor) {
  const key = String(cssColor || "").trim();
  if (_rgbCache.has(key)) return _rgbCache.get(key);
  const m = key.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (m) {
    const val = [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))];
    _rgbCache.set(key, val);
    return val;
  }
  if (!_pixelCtx) {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    _pixelCtx = c.getContext("2d", { willReadFrequently: true });
  }
  _pixelCtx.clearRect(0, 0, 1, 1);
  _pixelCtx.fillStyle = "#000000";
  _pixelCtx.fillStyle = key;
  _pixelCtx.fillRect(0, 0, 1, 1);
  const d = _pixelCtx.getImageData(0, 0, 1, 1).data;
  const val = [d[0], d[1], d[2]];
  if (_rgbCache.size > 240) _rgbCache.clear();
  _rgbCache.set(key, val);
  return val;
}

export function withAlpha(cssColor, alpha) {
  const [r, g, b] = parseRgb(cssColor);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

export function invalidateThemeCache() {
  _themeCache = null;
}

export function getTheme() {
  if (_themeCache) return _themeCache;
  const bg = resolveCssVar("--bg", "#f5f7f6");
  const [r, g, b] = parseRgb(bg);
  const isDark = (r * 0.299 + g * 0.587 + b * 0.114) < 128;
  _themeCache = {
    isDark,
    bg,
    surface: resolveCssVar("--surface", isDark ? "#10161e" : "#ffffff"),
    surface2: resolveCssVar("--surface-2", isDark ? "#161f2b" : "#eef1f0"),
    ink: resolveCssVar("--ink", isDark ? "#eef3f8" : "#0f161d"),
    ink2: resolveCssVar("--ink-2", isDark ? "#c3d0de" : "#334150"),
    muted: resolveCssVar("--muted", isDark ? "#8696a8" : "#586675"),
    line: resolveCssVar("--line", isDark ? "rgba(226,236,248,0.09)" : "rgba(15,22,29,0.085)"),
    lineStrong: resolveCssVar("--line-strong", isDark ? "rgba(226,236,248,0.17)" : "rgba(15,22,29,0.16)"),
    series: {
      views: resolveCssVar("--c-views", isDark ? "#2dd4bf" : "#0d9488"),
      uniques: resolveCssVar("--c-uniques", isDark ? "#38bdf8" : "#0284c7"),
      clones: resolveCssVar("--c-clones", isDark ? "#f59e0b" : "#d97706"),
      unique_cloners: resolveCssVar("--c-ucloners", isDark ? "#fb7185" : "#dc4a38"),
    },
    comparePalette: isDark ? COMPARE_PALETTE_DARK : COMPARE_PALETTE_LIGHT,
    monoFont: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
    sansFont: 'system-ui, -apple-system, "Hiragino Sans", "Yu Gothic UI", sans-serif',
  };
  return _themeCache;
}

/* ---------- High-DPI Setup, Offscreen Layer Buffer & Precision Math ---------- */
function setupCanvas(canvas, explicitW, explicitH) {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const w = explicitW ?? canvas.clientWidth;
  const h = explicitH ?? canvas.clientHeight;
  if (!w || !h) return null;
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h, dpr };
}

function allocOffscreen(buf, w, h, dpr) {
  const c = buf || document.createElement("canvas");
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (c.width !== pw || c.height !== ph) {
    c.width = pw;
    c.height = ph;
  }
  const ctx = c.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { canvas: c, ctx };
}

/**
 * Computes a clean axis ceiling strictly divisible by `ticks` (default 4)
 * with 6% peak headroom so every tick is a crisp integer (e.g. 0,40,80,120,160).
 */
function niceMax(rawMax, ticks = 4) {
  if (!rawMax || rawMax <= 0) return ticks;
  const target = rawMax * 1.06;
  if (target <= ticks * 4) return Math.ceil(target / ticks) * ticks;
  const exp = Math.pow(10, Math.floor(Math.log10(target)));
  const f = target / exp;
  const steps = ticks === 2 ? [1, 1.2, 1.4, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10] : [1, 1.2, 1.6, 2, 2.4, 2.8, 3.2, 4, 4.8, 6, 8, 10];
  let nice = 10;
  for (const s of steps) {
    if (f <= s) { nice = s; break; }
  }
  return Math.round(nice * exp);
}

function traceMonotoneSpline(ctx, pts) {
  const n = pts.length;
  if (!n) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  if (n === 1) return;
  if (n === 2) { ctx.lineTo(pts[1].x, pts[1].y); return; }
  const dx = new Float64Array(n - 1), dy = new Float64Array(n - 1), m = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1].x - pts[i].x || 1e-6;
    dy[i] = pts[i + 1].y - pts[i].y;
    m[i] = dy[i] / dx[i];
  }
  const t = new Float64Array(n);
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) t[i] = 0;
    else {
      const w1 = 2 * dx[i] + dx[i - 1], w2 = dx[i] + 2 * dx[i - 1];
      t[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    ctx.bezierCurveTo(pts[i].x + h, pts[i].y + t[i] * h, pts[i + 1].x - h, pts[i + 1].y - t[i + 1] * h, pts[i + 1].x, pts[i + 1].y);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function topRoundRect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h));
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

/**
 * 3-Layer Optical-Sheen Luminous Spline:
 * 1) Multi-stop atmospheric area wash
 * 2) Chromatic ambient bloom + crisp primary stroke
 * 3) Delicate specular fiber highlight rim
 */
function drawLuminousSpline(ctx, pts, bottom, padTop, color, theme, { lineWidth = 2.5, primary = true, fill = true } = {}) {
  if (!pts.length) return;
  if (fill) {
    const grad = ctx.createLinearGradient(0, padTop, 0, bottom);
    const topA = primary ? (theme.isDark ? 0.36 : 0.25) : (theme.isDark ? 0.17 : 0.11);
    const midA = primary ? (theme.isDark ? 0.12 : 0.075) : (theme.isDark ? 0.045 : 0.03);
    grad.addColorStop(0, withAlpha(color, topA));
    grad.addColorStop(0.55, withAlpha(color, midA));
    grad.addColorStop(1, withAlpha(color, 0));
    ctx.beginPath();
    traceMonotoneSpline(ctx, pts);
    ctx.lineTo(pts[pts.length - 1].x, bottom);
    ctx.lineTo(pts[0].x, bottom);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }
  ctx.save();
  if (primary) {
    ctx.shadowColor = withAlpha(color, theme.isDark ? 0.50 : 0.24);
    ctx.shadowBlur = theme.isDark ? 12 : 7;
    ctx.shadowOffsetY = theme.isDark ? 0 : 2;
  }
  ctx.beginPath();
  traceMonotoneSpline(ctx, pts);
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();

  // Subtle optical specular rim on primary curves
  if (primary && lineWidth >= 2.2) {
    ctx.save();
    ctx.translate(0, -0.65);
    ctx.beginPath();
    traceMonotoneSpline(ctx, pts);
    ctx.strokeStyle = withAlpha("#ffffff", theme.isDark ? 0.26 : 0.34);
    ctx.lineWidth = 0.85;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
  }
}

function drawSculptedBar(ctx, x, y, w, h, color, theme, highlighted, dimmed) {
  if (h <= 0.4) return;
  const r = Math.min(5, w / 2);
  const aTop = dimmed ? 0.24 : highlighted ? 1 : 0.92;
  const aBot = dimmed ? 0.08 : highlighted ? 0.54 : 0.32;
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, withAlpha(color, aTop));
  grad.addColorStop(1, withAlpha(color, aBot));
  ctx.save();
  if (highlighted) {
    ctx.shadowColor = withAlpha(color, theme.isDark ? 0.42 : 0.22);
    ctx.shadowBlur = 10;
  }
  topRoundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
  if (h > 4 && !dimmed) {
    ctx.save();
    ctx.strokeStyle = withAlpha("#ffffff", highlighted ? 0.60 : 0.34);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + r * 0.5, y + 0.75);
    ctx.lineTo(x + w - r * 0.5, y + 0.75);
    ctx.stroke();
    ctx.restore();
  }
}

function drawTargetRings(ctx, x, y, color, theme) {
  ctx.beginPath();
  ctx.arc(x, y, 10, 0, Math.PI * 2);
  ctx.fillStyle = withAlpha(color, theme.isDark ? 0.22 : 0.16);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 5.2, 0, Math.PI * 2);
  ctx.fillStyle = theme.surface;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 2, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function drawHoverBeam(ctx, x, top, bottom, color, theme, beamW = 16) {
  const grad = ctx.createLinearGradient(0, top, 0, bottom);
  grad.addColorStop(0, withAlpha(color, theme.isDark ? 0.15 : 0.085));
  grad.addColorStop(1, withAlpha(color, 0.01));
  ctx.fillStyle = grad;
  ctx.fillRect(x - beamW / 2, top, beamW, bottom - top);
  ctx.save();
  ctx.strokeStyle = withAlpha(theme.ink, theme.isDark ? 0.30 : 0.22);
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(Math.round(x) + 0.5, top);
  ctx.lineTo(Math.round(x) + 0.5, bottom);
  ctx.stroke();
  ctx.restore();
}

function drawAxisCapsule(ctx, cx, cy, text, bgColor, textColor, boundsMin, boundsMax) {
  ctx.save();
  ctx.font = `650 10px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
  const tw = ctx.measureText(text).width + 12;
  const bh = 18;
  const bx = Math.max(boundsMin, Math.min(boundsMax - tw, cx - tw / 2));
  const by = cy - bh / 2;
  roundRect(ctx, bx, by, tw, bh, 5);
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  ctx.fillText(text, bx + tw / 2, by + 12.5);
  ctx.restore();
}

function drawPeakCallout(ctx, px, py, label, color, theme, bounds) {
  ctx.save();
  ctx.font = `650 10.5px ${theme.monoFont}`;
  const tw = ctx.measureText(label).width + 22;
  const bh = 21;
  const bx = Math.max(bounds.left + 2, Math.min(bounds.right - tw - 2, px - tw / 2));
  const by = Math.max(bounds.top - 24, Math.min(py - bh - 9, bounds.bottom - bh - 12));

  ctx.strokeStyle = withAlpha(color, 0.58);
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(px, by + bh);
  ctx.lineTo(px, Math.max(by + bh + 2, py - 4));
  ctx.stroke();

  ctx.shadowColor = theme.isDark ? "rgba(0,0,0,0.55)" : "rgba(15,22,29,0.12)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  roundRect(ctx, bx, by, tw, bh, 6.5);
  ctx.fillStyle = theme.surface;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = withAlpha(color, 0.52);
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(bx + 9, by + bh / 2, 3, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = theme.ink;
  ctx.textAlign = "left";
  ctx.fillText(label, bx + 16, by + 14);
  ctx.restore();
}

function drawXDateTicks(ctx, dates, xFor, plot, h, theme) {
  const n = dates.length;
  if (!n) return;
  ctx.font = `10.5px ${theme.monoFont}`;
  ctx.fillStyle = theme.muted;
  ctx.textAlign = "center";
  const sampleW = ctx.measureText(n > 180 ? "2026-12" : "12-08").width;
  const minGap = sampleW + 22;
  const maxLabels = Math.max(2, Math.floor(plot.width / minGap));
  const step = Math.max(1, Math.ceil((n - 1) / Math.max(maxLabels - 1, 1)));
  let lastX = -999;
  const drawTick = (i) => {
    const rawX = xFor(i);
    const x = Math.max(plot.left + sampleW / 2, Math.min(plot.right - sampleW / 2, rawX));
    if (x - lastX < minGap * 0.85) return;
    // Precision micro-tick mark on baseline
    ctx.strokeStyle = theme.lineStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(rawX) + 0.5, plot.bottom);
    ctx.lineTo(Math.round(rawX) + 0.5, plot.bottom + 4);
    ctx.stroke();
    ctx.fillStyle = theme.muted;
    ctx.fillText(n > 180 ? dates[i].slice(0, 7) : dates[i].slice(5), x, h - 9);
    lastX = x;
  };
  for (let i = 0; i < n; i += step) drawTick(i);
  if (n > 1) drawTick(n - 1);
}

function positionTooltip(tooltipEl, stageEl, anchorX, anchorY) {
  const sw = stageEl.clientWidth, sh = stageEl.clientHeight;
  const tw = tooltipEl.offsetWidth || 215, th = tooltipEl.offsetHeight || 110;
  const pad = 10;
  let tx = anchorX + 16;
  if (tx + tw + pad > sw) tx = anchorX - tw - 16;
  if (tx < pad) tx = pad;
  let ty = anchorY - th * 0.36;
  if (ty + th + pad > sh) ty = sh - th - pad;
  if (ty < pad) ty = pad;
  tooltipEl.style.transform = `translate3d(${Math.round(tx)}px,${Math.round(ty)}px,0)`;
}

/* ==========================================================================
   1. KPI Luminous Waveform Sparkline & Table Inline SVG Sparkline
   ========================================================================== */
export function drawSparkline(canvas, values, color) {
  const env = setupCanvas(canvas);
  if (!env || !values.length) return;
  const { ctx, w, h } = env;
  const theme = getTheme();
  const padX = 5, padY = 6;
  const max = Math.max(...values, 1);
  const n = values.length;
  const pts = values.map((v, i) => ({
    x: padX + ((w - padX * 2) * i) / Math.max(n - 1, 1),
    y: h - padY - ((h - padY * 2) * v) / max,
  }));

  ctx.strokeStyle = withAlpha(theme.ink, theme.isDark ? 0.06 : 0.055);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, h - padY + 0.5);
  ctx.lineTo(w - padX, h - padY + 0.5);
  ctx.stroke();

  drawLuminousSpline(ctx, pts, h - padY, padY, color, theme, { lineWidth: 1.9, primary: true, fill: true });

  let peakIdx = 0;
  for (let i = 1; i < n; i++) if (values[i] > values[peakIdx]) peakIdx = i;
  if (values[peakIdx] > 0 && peakIdx < n - 1) {
    ctx.beginPath();
    ctx.arc(pts[peakIdx].x, pts[peakIdx].y, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  const last = pts[n - 1];
  ctx.beginPath();
  ctx.arc(last.x, last.y, 5, 0, Math.PI * 2);
  ctx.fillStyle = withAlpha(color, 0.22);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(last.x, last.y, 2.4, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

export function buildRowSparkSvg(values, cssColorVar) {
  const w = 76, h = 22, pad = 2.5;
  if (!values.length) return "";
  const max = Math.max(...values, 0);
  if (max === 0) {
    return `<svg class="row-spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="${cssColorVar}" stroke-opacity="0.22" stroke-width="1.2" stroke-dasharray="2 2"/></svg>`;
  }
  const step = (w - pad * 2) / Math.max(values.length - 1, 1);
  const pts = values.map((v, i) => [(pad + i * step).toFixed(1), (h - pad - ((h - pad * 2) * v) / max).toFixed(1)]);
  const line = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");
  const area = `${line} L${pts[pts.length - 1][0]} ${h - pad} L${pts[0][0]} ${h - pad} Z`;
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="row-spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="${area}" fill="${cssColorVar}" fill-opacity="0.16"/><path d="${line}" fill="none" stroke="${cssColorVar}" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${lx}" cy="${ly}" r="1.9" fill="${cssColorVar}"/></svg>`;
}

/* ==========================================================================
   2. Hero Telemetry Studio (Offscreen-Cached 120fps + Split Dual-Lane Mode!)
   ========================================================================== */
export class HeroTelemetryChart {
  constructor(canvas, stageEl, tooltipEl, callbacks = {}) {
    this.canvas = canvas;
    this.stageEl = stageEl;
    this.tooltipEl = tooltipEl;
    this.callbacks = callbacks;
    this.days = [];
    this.activeSeries = ["views", "clones"];
    this.mode = "area"; // "area" | "split" | "bar" | "cumulative"
    this.showMA = true;
    this.normalize = false;
    this.dayTopRepos = null;
    this.hoverIdx = -1;
    this.brushStart = -1;
    this.brushEnd = -1;
    this.isDragging = false;
    this._raf = 0;
    this._hoverRaf = 0;
    this._plot = null;
    this._splitLanes = null;
    this._computed = null;
    this._baseBuf = null;
    this._baseW = 0;
    this._baseH = 0;
    this._baseValid = false;
    this._bindEvents();
  }

  _bindEvents() {
    const idxFromEvt = (e) => {
      if (!this._plot || !this.days.length) return -1;
      const r = this.canvas.getBoundingClientRect();
      if (this.days.length === 1) return 0;
      const t = Math.max(0, Math.min(1, (e.clientX - r.left - this._plot.left) / Math.max(this._plot.width, 1)));
      return Math.round(t * (this.days.length - 1));
    };

    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.days.length) return;
      const idx = idxFromEvt(e);
      if (idx < 0) return;
      this.isDragging = true;
      this.brushStart = this.brushEnd = idx;
      this.canvas.setPointerCapture?.(e.pointerId);
      this._compositeOverlay();
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.days.length) return;
      const idx = idxFromEvt(e);
      if (this.isDragging) {
        if (idx !== this.brushEnd) {
          this.brushEnd = this.hoverIdx = idx;
          this._scheduleOverlay(e);
          this._emitBrush(false);
        }
        return;
      }
      if (idx !== this.hoverIdx) {
        this.hoverIdx = idx;
        this._scheduleOverlay(e);
      } else if (this.hoverIdx >= 0) {
        const r = this.stageEl.getBoundingClientRect();
        positionTooltip(this.tooltipEl, this.stageEl, e.clientX - r.left, e.clientY - r.top);
      }
    });

    const endDrag = () => {
      if (!this.isDragging) return;
      this.isDragging = false;
      const lo = Math.min(this.brushStart, this.brushEnd), hi = Math.max(this.brushStart, this.brushEnd);
      if (hi - lo >= 2) this._emitBrush(true);
      else {
        const clickedDate = this.days[lo]?.date;
        this.brushStart = this.brushEnd = -1;
        this.callbacks.onBrushClear?.();
        if (clickedDate) this.callbacks.onSelectDate?.(clickedDate);
        this._compositeOverlay();
      }
    };
    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);
    this.canvas.addEventListener("pointerleave", () => {
      if (this.isDragging) return;
      this.hoverIdx = -1;
      this.tooltipEl.classList.remove("visible");
      this._compositeOverlay();
    });
  }

  _emitBrush(finalized) {
    this.callbacks.onBrush?.(Math.min(this.brushStart, this.brushEnd), Math.max(this.brushStart, this.brushEnd), finalized);
  }

  clearBrush() {
    this.brushStart = this.brushEnd = -1;
    this._compositeOverlay();
  }

  invalidateBase() {
    this._baseValid = false;
  }

  setConfig({ days, activeSeries, mode, showMA, normalize, dayTopRepos, animate = true }) {
    if (days !== undefined) this.days = days;
    if (activeSeries !== undefined) this.activeSeries = activeSeries;
    if (mode !== undefined) this.mode = mode;
    if (showMA !== undefined) this.showMA = showMA;
    if (normalize !== undefined) this.normalize = normalize;
    if (dayTopRepos !== undefined) this.dayTopRepos = dayTopRepos;
    this.brushStart = this.brushEnd = this.hoverIdx = -1;
    this.tooltipEl.classList.remove("visible");
    this._baseValid = false;
    this._compute();
    this.render(animate);
  }

  _compute() {
    const days = this.days;
    const keys = this.activeSeries.length ? this.activeSeries : ["views"];
    const rawSeries = {}, displaySeries = {}, maxPer = {};
    for (const k of keys) {
      let acc = 0;
      const vals = days.map((d) => {
        const v = Number(d[k] || 0);
        return this.mode === "cumulative" ? (acc += v) : v;
      });
      rawSeries[k] = vals;
      maxPer[k] = Math.max(...vals, 1);
    }

    const leftKeys = keys.filter((k) => METRICS[k]?.group === "left");
    const rightKeys = keys.filter((k) => METRICS[k]?.group === "right");
    const useDualAxis = this.mode !== "split" && !this.normalize && leftKeys.length > 0 && rightKeys.length > 0;
    const isSplit = this.mode === "split";
    const ticks = isSplit ? 2 : 4;

    let leftMax = 4, rightMax = 4;
    if (this.normalize && !isSplit) {
      for (const k of keys) displaySeries[k] = rawSeries[k].map((v) => (v / maxPer[k]) * 100);
      leftMax = 100;
    } else if (useDualAxis || isSplit) {
      const lSource = leftKeys.length ? leftKeys : ["views"];
      const rSource = rightKeys.length ? rightKeys : ["clones"];
      leftMax = niceMax(Math.max(...lSource.map((k) => Math.max(...days.map((d) => Number(d[k] || 0)), 1)), 1), ticks);
      rightMax = niceMax(Math.max(...rSource.map((k) => Math.max(...days.map((d) => Number(d[k] || 0)), 1)), 1), ticks);
      for (const k of keys) displaySeries[k] = rawSeries[k];
    } else {
      leftMax = niceMax(Math.max(...keys.map((k) => maxPer[k]), 1), 4);
      for (const k of keys) displaySeries[k] = rawSeries[k];
    }

    const primaryKey = keys[0];
    const calcMA = (arr) => arr.map((_, i) => {
      const s = Math.max(0, i - 6);
      let sum = 0;
      for (let j = s; j <= i; j++) sum += arr[j];
      return sum / (i - s + 1);
    });
    const ma7 = calcMA(displaySeries[primaryKey] || []);
    const ma7Raw = calcMA(rawSeries[primaryKey] || []);

    const findPeak = (arr) => {
      if (this.mode === "cumulative" || !arr || arr.length <= 2) return -1;
      let best = 0, idx = -1;
      arr.forEach((v, i) => { if (v > best) { best = v; idx = i; } });
      return idx;
    };

    this._computed = {
      keys, rawSeries, displaySeries, leftKeys, rightKeys, useDualAxis, isSplit,
      leftMax, rightMax, primaryKey, ma7, ma7Raw,
      peakIdx: findPeak(rawSeries[primaryKey]),
      viewsPeak: findPeak(days.map((d) => d.views)),
      clonesPeak: findPeak(days.map((d) => d.clones)),
    };
  }

  _scheduleOverlay(e) {
    if (this._hoverRaf) cancelAnimationFrame(this._hoverRaf);
    this._hoverRaf = requestAnimationFrame(() => {
      this._hoverRaf = 0;
      if (this.mode === "bar") this._drawBaseAndOverlay(1);
      else this._compositeOverlay();
      if (this.hoverIdx >= 0) this._renderTooltip(this.hoverIdx, e);
    });
  }

  _renderTooltip(idx, e) {
    const d = this.days[idx];
    if (!d || !this._computed) return;
    const theme = getTheme();
    const { keys, rawSeries, ma7Raw, primaryKey, isSplit } = this._computed;
    const showKeys = isSplit ? ["views", "uniques", "clones", "unique_cloners"] : keys;
    let rows = "";
    for (const k of showKeys) {
      const val = isSplit ? d[k] : rawSeries[k][idx];
      const suffix = this.mode === "cumulative" ? ` <span style="color:var(--muted);font-weight:500">(+${fmtNum(d[k] || 0)})</span>` : "";
      rows += `<div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series[k]}"></span>${escapeHtml(METRICS[k].label)}</span><span class="tt-val">${fmtNum(val)}${suffix}</span></div>`;
    }
    if (this.showMA && !isSplit && this.mode !== "cumulative") {
      rows += `<div class="tt-row"><span class="tt-name" style="color:var(--muted)">7日平均 (${escapeHtml(METRICS[primaryKey].label)})</span><span class="tt-val">${ma7Raw[idx].toFixed(1)}</span></div>`;
    }
    const topList = this.dayTopRepos?.get(d.date)?.[primaryKey] || [];
    const topHtml = topList.length
      ? `<div class="tt-sub-section"><div class="tt-sub-title">当日の上位リポジトリ (${escapeHtml(METRICS[primaryKey].label)})</div>${topList.slice(0, 3).map((x) => `<div class="tt-repo-row"><span class="tt-repo-name">${escapeHtml(x.short)}</span><span class="tt-val">${fmtNum(x.val)}</span></div>`).join("")}</div>`
      : "";
    const tag = this.mode === "cumulative" ? "累積" : isSplit ? "2レーン" : "日別";
    this.tooltipEl.innerHTML = `<div class="tt-date"><span>${escapeHtml(formatDateWithWeekday(d.date))}</span><span style="color:var(--muted);font-weight:500">${tag}</span></div><div class="tt-rows">${rows}</div>${topHtml}`;
    this.tooltipEl.classList.add("visible");
    if (e) {
      const r = this.stageEl.getBoundingClientRect();
      positionTooltip(this.tooltipEl, this.stageEl, e.clientX - r.left, e.clientY - r.top);
    }
  }

  _xFor(i) {
    const { left, width } = this._plot;
    const n = this.days.length;
    if (this.mode === "bar") return left + (width / Math.max(n, 1)) * (i + 0.5);
    return n <= 1 ? left + width / 2 : left + (width * i) / (n - 1);
  }

  render(animate = false) {
    this._baseValid = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    if (!animate || prefersReducedMotion()) {
      this._drawBaseAndOverlay(1);
      return;
    }
    const t0 = performance.now(), dur = 360;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      this._drawBaseAndOverlay(1 - Math.pow(1 - p, 3));
      this._raf = p < 1 ? requestAnimationFrame(step) : 0;
    };
    this._raf = requestAnimationFrame(step);
  }

  _drawBaseAndOverlay(progress) {
    const env = setupCanvas(this.canvas);
    if (!env) return;
    const { ctx, w, h, dpr } = env;
    if (progress >= 1 && this.mode !== "bar") {
      // Cache fully rendered static scene into offscreen Retina bitmap for 120fps hover blits!
      const off = allocOffscreen(this._baseBuf, w, h, dpr);
      this._baseBuf = off.canvas;
      this._baseW = w;
      this._baseH = h;
      this._drawStaticScene(off.ctx, w, h, 1);
      this._baseValid = true;
      ctx.drawImage(this._baseBuf, 0, 0, w, h);
      this._drawDynamicOverlay(ctx, w, h);
    } else {
      this._drawStaticScene(ctx, w, h, progress);
      if (progress >= 1) this._drawDynamicOverlay(ctx, w, h);
    }
  }

  _compositeOverlay() {
    if (!this._baseValid || !this._baseBuf || this._baseW !== this.canvas.clientWidth || this._baseH !== this.canvas.clientHeight) {
      this._drawBaseAndOverlay(1);
      return;
    }
    const env = setupCanvas(this.canvas);
    if (!env) return;
    env.ctx.drawImage(this._baseBuf, 0, 0, env.w, env.h);
    this._drawDynamicOverlay(env.ctx, env.w, env.h);
  }

  _drawStaticScene(ctx, w, h, progress) {
    const theme = getTheme();
    if (!this.days.length || !this._computed) return;
    const c = this._computed;

    if (c.isSplit) {
      this._drawSplitScene(ctx, w, h, progress, theme);
      return;
    }
    this._splitLanes = null;

    ctx.font = `10.5px ${theme.monoFont}`;
    const leftLblW = ctx.measureText(this.normalize ? "100%" : fmtCompact(c.leftMax)).width;
    const rightLblW = c.useDualAxis ? ctx.measureText(fmtCompact(c.rightMax)).width : 0;
    const padTop = 32, padBottom = 30;
    const padLeft = Math.max(44, Math.ceil(leftLblW) + 16);
    const padRight = c.useDualAxis ? Math.max(46, Math.ceil(rightLblW) + 16) : 16;
    const plotW = Math.max(20, w - padLeft - padRight);
    const plotH = Math.max(20, h - padTop - padBottom);
    const bottom = padTop + plotH, right = padLeft + plotW;
    this._plot = { left: padLeft, right, top: padTop, bottom, width: plotW, height: plotH };

    const yFor = (val, key) => {
      const max = (c.useDualAxis && METRICS[key]?.group === "right") ? c.rightMax : c.leftMax;
      return bottom - plotH * Math.max(0, Math.min(1, val / Math.max(max, 1))) * progress;
    };

    // Gridlines + Round Integer Y ticks
    ctx.font = `10.5px ${theme.monoFont}`;
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const y = Math.round(padTop + plotH * frac) + 0.5;
      ctx.save();
      ctx.strokeStyle = i === 4 ? theme.lineStrong : theme.line;
      if (i < 4) ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(right, y); ctx.stroke();
      ctx.restore();

      const lv = c.leftMax * (1 - frac);
      ctx.fillStyle = c.useDualAxis ? theme.series[c.leftKeys[0]] : theme.muted;
      ctx.textAlign = "right";
      ctx.fillText(this.normalize ? `${Math.round(lv)}%` : fmtCompact(lv), padLeft - 9, y + 3.5);
      if (c.useDualAxis) {
        ctx.fillStyle = theme.series[c.rightKeys[0]];
        ctx.textAlign = "left";
        ctx.fillText(fmtCompact(c.rightMax * (1 - frac)), right + 9, y + 3.5);
      }
    }

    drawXDateTicks(ctx, this.days.map((d) => d.date), (i) => this._xFor(i), this._plot, h, theme);

    const n = this.days.length;
    if (this.mode === "bar") {
      const slotW = plotW / Math.max(n, 1);
      const availW = Math.max(2, slotW * 0.78);
      const barW = Math.max(2, Math.min(28, availW / c.keys.length - (c.keys.length > 1 ? 1.5 : 0)));
      const grpW = barW * c.keys.length + Math.max(0, c.keys.length - 1) * 1.5;
      for (let i = 0; i < n; i++) {
        const startX = this._xFor(i) - grpW / 2;
        const isHov = i === this.hoverIdx;
        const dimmed = this.hoverIdx >= 0 && !isHov;
        c.keys.forEach((k, sIdx) => {
          const y = yFor(c.displaySeries[k][i], k);
          drawSculptedBar(ctx, startX + sIdx * (barW + 1.5), y, barW, Math.max(0, bottom - y), theme.series[k], theme, isHov, dimmed);
        });
      }
    } else {
      for (const k of [...c.keys].reverse()) {
        const col = theme.series[k], vals = c.displaySeries[k];
        const pts = vals.map((v, i) => ({ x: this._xFor(i), y: yFor(v, k) }));
        const isPrimary = k === c.primaryKey;
        drawLuminousSpline(ctx, pts, bottom, padTop, col, theme, { lineWidth: isPrimary ? 2.6 : 1.9, primary: isPrimary, fill: true });
        if (n <= 34) {
          for (let i = 0; i < n; i++) {
            if (vals[i] <= 0) continue;
            ctx.beginPath();
            ctx.arc(pts[i].x, pts[i].y, isPrimary ? 2.6 : 2, 0, Math.PI * 2);
            ctx.fillStyle = theme.surface; ctx.fill();
            ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
          }
        }
      }
    }

    if (this.showMA && this.mode !== "cumulative" && c.ma7.length > 1) {
      const maPts = c.ma7.map((v, i) => ({ x: this._xFor(i), y: yFor(v, c.primaryKey) }));
      ctx.save();
      ctx.beginPath(); traceMonotoneSpline(ctx, maPts);
      ctx.strokeStyle = withAlpha(theme.ink, theme.isDark ? 0.65 : 0.54);
      ctx.lineWidth = 1.55; ctx.setLineDash([5, 4]); ctx.stroke();
      ctx.restore();
    }

    if (c.peakIdx >= 0 && progress > 0.85) {
      drawPeakCallout(ctx, this._xFor(c.peakIdx), yFor(c.displaySeries[c.primaryKey][c.peakIdx], c.primaryKey), `Peak ${fmtCompact(c.rawSeries[c.primaryKey][c.peakIdx])} · ${this.days[c.peakIdx].date.slice(5)}`, theme.series[c.primaryKey], theme, this._plot);
    }
  }

  _drawSplitScene(ctx, w, h, progress, theme) {
    const c = this._computed;
    ctx.font = `10.5px ${theme.monoFont}`;
    const maxLblW = Math.max(ctx.measureText(fmtCompact(c.leftMax)).width, ctx.measureText(fmtCompact(c.rightMax)).width);
    const padLeft = Math.max(46, Math.ceil(maxLblW) + 16), padRight = 16;
    const padTop = 26, padBottom = 28, laneGap = 24;
    const plotW = Math.max(20, w - padLeft - padRight);
    const laneH = Math.max(40, (h - padTop - padBottom - laneGap) / 2);
    const topLane = { top: padTop, bottom: padTop + laneH, max: c.leftMax, key: "views", label: "Views (閲覧数)" };
    const botLane = { top: padTop + laneH + laneGap, bottom: padTop + laneH * 2 + laneGap, max: c.rightMax, key: "clones", label: "Clones (クローン数)" };
    this._plot = { left: padLeft, right: padLeft + plotW, top: padTop, bottom: botLane.bottom, width: plotW, height: botLane.bottom - padTop };
    this._splitLanes = [topLane, botLane];

    const n = this.days.length;
    for (const lane of this._splitLanes) {
      const col = theme.series[lane.key];
      const lh = lane.bottom - lane.top;
      const yFor = (v) => lane.bottom - lh * Math.max(0, Math.min(1, v / Math.max(lane.max, 1))) * progress;

      // Lane caption
      ctx.fillStyle = col;
      ctx.font = `700 10.5px ${theme.sansFont}`;
      ctx.textAlign = "left";
      ctx.fillText(lane.label, padLeft + 2, lane.top - 7);

      // 2-interval crisp ticks
      ctx.font = `10.5px ${theme.monoFont}`;
      for (let i = 0; i <= 2; i++) {
        const y = Math.round(lane.top + (lh * i) / 2) + 0.5;
        ctx.save();
        ctx.strokeStyle = i === 2 ? theme.lineStrong : theme.line;
        if (i < 2) ctx.setLineDash([3, 4]);
        ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(padLeft + plotW, y); ctx.stroke();
        ctx.restore();
        ctx.fillStyle = theme.muted; ctx.textAlign = "right";
        ctx.fillText(fmtCompact(lane.max * (1 - i / 2)), padLeft - 9, y + 3.5);
      }

      const vals = this.days.map((d) => d[lane.key] || 0);
      const pts = vals.map((v, i) => ({ x: this._xFor(i), y: yFor(v) }));
      drawLuminousSpline(ctx, pts, lane.bottom, lane.top, col, theme, { lineWidth: 2.3, primary: true, fill: true });

      const pIdx = lane.key === "views" ? c.viewsPeak : c.clonesPeak;
      if (pIdx >= 0 && progress > 0.85) {
        drawPeakCallout(ctx, this._xFor(pIdx), yFor(vals[pIdx]), `Peak ${fmtCompact(vals[pIdx])} · ${this.days[pIdx].date.slice(5)}`, col, theme, { left: padLeft, right: padLeft + plotW, top: lane.top, bottom: lane.bottom });
      }
    }
    drawXDateTicks(ctx, this.days.map((d) => d.date), (i) => this._xFor(i), this._plot, h, theme);
  }

  _drawDynamicOverlay(ctx, w, h) {
    if (!this._plot || !this._computed || !this.days.length) return;
    const theme = getTheme(), c = this._computed;
    const { left, right, top, bottom, height } = this._plot;

    // Brush selection wings + glowing edges
    if (this.brushStart >= 0 && this.brushEnd >= 0 && this.brushStart !== this.brushEnd) {
      const lo = Math.min(this.brushStart, this.brushEnd), hi = Math.max(this.brushStart, this.brushEnd);
      const x1 = this._xFor(lo), x2 = this._xFor(hi);
      ctx.save();
      ctx.fillStyle = withAlpha(theme.bg, theme.isDark ? 0.42 : 0.46);
      ctx.fillRect(left, top, Math.max(0, x1 - left), height);
      ctx.fillRect(x2, top, Math.max(0, right - x2), height);
      ctx.fillStyle = withAlpha(theme.series[c.primaryKey], theme.isDark ? 0.14 : 0.10);
      ctx.fillRect(x1, top, Math.max(2, x2 - x1), height);
      ctx.strokeStyle = theme.series[c.primaryKey];
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x1 + 0.5, top); ctx.lineTo(x1 + 0.5, bottom);
      ctx.moveTo(x2 + 0.5, top); ctx.lineTo(x2 + 0.5, bottom);
      ctx.stroke();
      ctx.restore();
    }

    if (this.hoverIdx < 0 || this.hoverIdx >= this.days.length) return;
    const hx = this._xFor(this.hoverIdx);

    if (c.isSplit && this._splitLanes) {
      drawHoverBeam(ctx, hx, top, bottom, theme.series[c.primaryKey], theme, 14);
      for (const lane of this._splitLanes) {
        const v = this.days[this.hoverIdx][lane.key] || 0;
        const hy = lane.bottom - (lane.bottom - lane.top) * Math.max(0, Math.min(1, v / Math.max(lane.max, 1)));
        drawTargetRings(ctx, hx, hy, theme.series[lane.key], theme);
      }
    } else {
      if (this.mode !== "bar") drawHoverBeam(ctx, hx, top, bottom, theme.series[c.primaryKey], theme, 16);
      const yFor = (val, key) => {
        const max = (c.useDualAxis && METRICS[key]?.group === "right") ? c.rightMax : c.leftMax;
        return bottom - height * Math.max(0, Math.min(1, val / Math.max(max, 1)));
      };
      for (const k of c.keys) {
        drawTargetRings(ctx, hx, yFor(c.displaySeries[k][this.hoverIdx], k), theme.series[k], theme);
      }
      // Y-axis live value capsule for primary series
      const pv = c.displaySeries[c.primaryKey][this.hoverIdx];
      const py = yFor(pv, c.primaryKey);
      const isRight = c.useDualAxis && METRICS[c.primaryKey]?.group === "right";
      const valTxt = this.normalize ? `${Math.round(pv)}%` : fmtCompact(c.rawSeries[c.primaryKey][this.hoverIdx]);
      if (isRight) {
        drawAxisCapsule(ctx, right + 22, py, valTxt, theme.series[c.primaryKey], "#ffffff", right + 2, w - 2);
      } else {
        drawAxisCapsule(ctx, left - 22, py, valTxt, theme.series[c.primaryKey], "#ffffff", 2, left - 2);
      }
    }

    // X-axis live Date Capsule directly beneath crosshair
    const dIso = this.days[this.hoverIdx].date;
    const [y, m, dd] = dIso.split("-").map(Number);
    const wd = JP_WEEKDAYS[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()];
    drawAxisCapsule(ctx, hx, h - 13, `${dIso.slice(5)} ${wd}`, theme.ink, theme.bg, left, right);
  }

  exportPng({ title, subtitle }) {
    const theme = getTheme();
    const scale = 2, w = 1080, h = 460;
    const out = document.createElement("canvas");
    out.width = w * scale; out.height = h * scale;
    const ctx = out.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = theme.surface; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = theme.ink; ctx.font = `700 18px ${theme.sansFont}`; ctx.fillText(title, 28, 36);
    ctx.fillStyle = theme.muted; ctx.font = `12px ${theme.monoFont}`; ctx.fillText(subtitle, 28, 56);
    let lx = w - 28;
    const keys = this._computed?.keys || ["views"];
    ctx.font = `600 12px ${theme.sansFont}`;
    for (let i = keys.length - 1; i >= 0; i--) {
      const k = keys[i], lbl = METRICS[k].label;
      lx -= ctx.measureText(lbl).width;
      ctx.fillStyle = theme.ink2; ctx.fillText(lbl, lx, 38);
      lx -= 14;
      ctx.beginPath(); ctx.arc(lx + 4, 34, 4, 0, Math.PI * 2); ctx.fillStyle = theme.series[k]; ctx.fill();
      lx -= 14;
    }
    ctx.save();
    ctx.translate(16, 74);
    this._drawStaticScene(ctx, w - 32, h - 94, 1);
    ctx.restore();
    const a = document.createElement("a");
    a.download = `github-traffic-${new Date().toISOString().slice(0, 10)}.png`;
    a.href = out.toDataURL("image/png");
    a.click();
  }
}

/* ==========================================================================
   3. Activity Calendar Heatmap
   ========================================================================== */
export class ActivityHeatmap {
  constructor(canvas, stageEl, tooltipEl, onSelectDate) {
    this.canvas = canvas; this.stageEl = stageEl; this.tooltipEl = tooltipEl; this.onSelectDate = onSelectDate;
    this.cells = []; this.hoverCell = null; this.selectedDate = null; this.metric = "views"; this.dayMap = new Map(); this.year = null;
    this._bindEvents();
  }

  _bindEvents() {
    const hit = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      return this.cells.find((c) => mx >= c.x && mx <= c.x + c.size && my >= c.y && my <= c.y + c.size) || null;
    };
    this.canvas.addEventListener("pointermove", (e) => {
      const c = hit(e);
      if (c !== this.hoverCell) { this.hoverCell = c; this.render(); }
      if (c) {
        const d = this.dayMap.get(c.date), theme = getTheme(), m = METRICS[this.metric];
        this.tooltipEl.innerHTML = `<div class="tt-date"><span>${escapeHtml(formatDateWithWeekday(c.date))}</span></div><div class="tt-rows"><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series[this.metric]}"></span>${escapeHtml(m.label)}</span><span class="tt-val">${fmtNum(d?.[this.metric] || 0)}</span></div><div class="tt-row"><span class="tt-name">Views / Clones</span><span class="tt-val">${fmtNum(d?.views || 0)} / ${fmtNum(d?.clones || 0)}</span></div></div>`;
        this.tooltipEl.classList.add("visible");
        const sr = this.stageEl.getBoundingClientRect();
        positionTooltip(this.tooltipEl, this.stageEl, e.clientX - sr.left, e.clientY - sr.top);
      } else this.tooltipEl.classList.remove("visible");
    });
    this.canvas.addEventListener("pointerleave", () => { this.hoverCell = null; this.tooltipEl.classList.remove("visible"); this.render(); });
    this.canvas.addEventListener("click", (e) => { const c = hit(e); if (c) { this.selectedDate = c.date; this.render(); this.onSelectDate?.(c.date); } });
  }

  setData({ dailyList, metric, selectedDate, year }) {
    this.metric = metric;
    if (selectedDate !== undefined) this.selectedDate = selectedDate;
    this.year = year || null;
    this.dayMap = new Map(dailyList.map((d) => [d.date, d]));
    this.render();
  }

  render() {
    const env = setupCanvas(this.canvas);
    if (!env) return;
    const { ctx, w, h } = env;
    const theme = getTheme(), base = theme.series[this.metric];
    const dates = [...this.dayMap.keys()].sort();
    if (!dates.length) return;

    let startDt, endDt;
    if (this.year) {
      startDt = new Date(Date.UTC(Number(this.year), 0, 1));
      endDt = new Date(Date.UTC(Number(this.year), 11, 31));
    } else {
      const [ly, lm, ld] = dates[dates.length - 1].split("-").map(Number);
      const [fy, fm, fd] = dates[0].split("-").map(Number);
      endDt = new Date(Date.UTC(ly, lm - 1, ld));
      const span = Math.round((endDt - new Date(Date.UTC(fy, fm - 1, fd))) / 86400000);
      startDt = new Date(endDt.getTime() - Math.min(364, Math.max(span, 6 * 7 - 1)) * 86400000);
    }

    const startAligned = new Date(startDt.getTime() - startDt.getUTCDay() * 86400000);
    const totalDays = Math.floor((endDt - startAligned) / 86400000) + 1;
    const weeks = Math.ceil(totalDays / 7);
    const padLeft = 28, padTop = 24, padRight = 8, padBottom = 8;
    const gap = weeks > 32 ? 3 : 5;
    const cellSize = Math.max(8, Math.min(20, Math.floor((w - padLeft - padRight - (weeks - 1) * gap) / Math.max(weeks, 1)), Math.floor((h - padTop - padBottom - 6 * gap) / 7)));
    const gridW = weeks * (cellSize + gap) - gap;
    const offsetX = padLeft + Math.max(0, Math.floor((w - padLeft - padRight - gridW) / 2));
    const offsetY = padTop;

    const nonZero = [];
    for (let i = 0; i < totalDays; i++) {
      const iso = new Date(startAligned.getTime() + i * 86400000).toISOString().slice(0, 10);
      const v = this.dayMap.get(iso)?.[this.metric] || 0;
      if (v > 0) nonZero.push(v);
    }
    nonZero.sort((a, b) => a - b);
    const q = (p) => nonZero[Math.min(nonZero.length - 1, Math.floor(nonZero.length * p))] || 1;
    const t1 = q(0.25), t2 = q(0.5), t3 = q(0.8);

    ctx.fillStyle = theme.muted; ctx.font = `10.5px ${theme.sansFont}`; ctx.textAlign = "right";
    for (const row of [1, 3, 5]) ctx.fillText(JP_WEEKDAYS[row], offsetX - 8, offsetY + row * (cellSize + gap) + cellSize * 0.78);

    this.cells = [];
    const monthDrawn = new Set();
    let lastMonthX = -999;
    ctx.font = `600 10.5px ${theme.monoFont}`; ctx.textAlign = "left";

    for (let i = 0; i < totalDays; i++) {
      const dt = new Date(startAligned.getTime() + i * 86400000);
      const iso = dt.toISOString().slice(0, 10);
      const col = Math.floor(i / 7), row = dt.getUTCDay();
      const x = offsetX + col * (cellSize + gap), y = offsetY + row * (cellSize + gap);
      const rec = this.dayMap.get(iso), val = rec?.[this.metric] || 0;
      const ym = iso.slice(0, 7);
      if ((dt.getUTCDate() === 1 || (rec && !monthDrawn.size)) && !monthDrawn.has(ym) && x - lastMonthX >= 34) {
        ctx.fillStyle = theme.muted;
        ctx.fillText(`${dt.getUTCMonth() + 1}月`, x, offsetY - 8);
        monthDrawn.add(ym); lastMonthX = x;
      }
      this.cells.push({ x, y, size: cellSize, date: iso, val });
      const rad = Math.min(4, cellSize * 0.26);
      roundRect(ctx, x, y, cellSize, cellSize, rad);
      if (val <= 0) {
        ctx.fillStyle = rec ? (theme.isDark ? "rgba(255,255,255,0.07)" : "rgba(15,22,29,0.075)") : (theme.isDark ? "rgba(255,255,255,0.024)" : "rgba(15,22,29,0.032)");
        ctx.fill();
      } else {
        const a = val <= t1 ? (theme.isDark ? 0.34 : 0.30) : val <= t2 ? (theme.isDark ? 0.56 : 0.52) : val <= t3 ? (theme.isDark ? 0.80 : 0.78) : 0.98;
        const grad = ctx.createLinearGradient(x, y, x, y + cellSize);
        grad.addColorStop(0, withAlpha(base, Math.min(1, a + 0.08)));
        grad.addColorStop(1, withAlpha(base, Math.max(0.18, a - 0.12)));
        ctx.fillStyle = grad;
        ctx.fill();
      }
      const isSel = iso === this.selectedDate, isHov = this.hoverCell?.date === iso;
      if (isSel || isHov) {
        roundRect(ctx, x + 0.5, y + 0.5, cellSize - 1, cellSize - 1, rad);
        ctx.strokeStyle = isSel ? theme.ink : withAlpha(theme.ink, 0.55);
        ctx.lineWidth = isSel ? 1.8 : 1.2;
        ctx.stroke();
      }
    }
  }
}

/* ==========================================================================
   4. Interactive Composition Donut & High-DPI Weekday Rhythm Pillars + Spline
   ========================================================================== */
export class CompositionDonut {
  constructor(canvas, onHoverSlice, onClickSlice) {
    this.canvas = canvas; this.onHoverSlice = onHoverSlice; this.onClickSlice = onClickSlice;
    this.slices = []; this.hoverIdx = -1; this._raf = 0;
    this._bindEvents();
  }

  _bindEvents() {
    const hit = (e) => {
      if (!this.slices.length) return -1;
      const r = this.canvas.getBoundingClientRect();
      const cx = r.width / 2, cy = r.height / 2;
      const dx = e.clientX - r.left - cx, dy = e.clientY - r.top - cy;
      const dist = Math.hypot(dx, dy);
      const outer = Math.min(cx, cy) - 10, inner = outer * 0.64;
      if (dist < inner - 5 || dist > outer + 7) return -1;
      let a = Math.atan2(dy, dx);
      if (a < -Math.PI / 2) a += Math.PI * 2;
      return this.slices.findIndex((s) => a >= s.start && a <= s.end);
    };
    this.canvas.addEventListener("pointermove", (e) => { const idx = hit(e); if (idx !== this.hoverIdx) { this.hoverIdx = idx; this.render(1); this.onHoverSlice?.(idx); } });
    this.canvas.addEventListener("pointerleave", () => { if (this.hoverIdx !== -1) { this.hoverIdx = -1; this.render(1); this.onHoverSlice?.(-1); } });
    this.canvas.addEventListener("click", (e) => { const idx = hit(e); if (idx >= 0 && this.slices[idx]?.repoName) this.onClickSlice?.(this.slices[idx].repoName); });
  }

  setSlices(slices, animate = false) {
    const total = slices.reduce((s, x) => s + x.value, 0) || 1;
    let a = -Math.PI / 2;
    this.slices = slices.map((s) => {
      const span = (s.value / total) * Math.PI * 2;
      const out = { ...s, start: a, end: a + span, pct: (s.value / total) * 100 };
      a += span; return out;
    });
    this.hoverIdx = -1;
    if (!animate || prefersReducedMotion()) { this.render(1); return; }
    if (this._raf) cancelAnimationFrame(this._raf);
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 360);
      this.render(1 - Math.pow(1 - p, 3));
      this._raf = p < 1 ? requestAnimationFrame(step) : 0;
    };
    this._raf = requestAnimationFrame(step);
  }

  setHighlight(idx) { if (this.hoverIdx !== idx) { this.hoverIdx = idx; this.render(1); } }

  render(progress = 1) {
    const env = setupCanvas(this.canvas);
    if (!env) return;
    const { ctx, w, h } = env;
    const theme = getTheme(), cx = w / 2, cy = h / 2;
    const baseR = Math.min(cx, cy) - 10, innerR = baseR * 0.65;
    ctx.beginPath(); ctx.arc(cx, cy, (baseR + innerR) / 2, 0, Math.PI * 2);
    ctx.strokeStyle = theme.surface2; ctx.lineWidth = baseR - innerR; ctx.stroke();
    if (!this.slices.length) return;

    const maxAngle = -Math.PI / 2 + Math.PI * 2 * progress;
    const gap = this.slices.length > 1 ? 0.03 : 0;
    this.slices.forEach((s, i) => {
      if (s.start >= maxAngle) return;
      const isAct = i === this.hoverIdx, rOut = isAct ? baseR + 5 : baseR;
      const a0 = s.start + gap / 2, a1 = Math.max(a0 + 0.01, Math.min(s.end, maxAngle) - gap / 2);
      ctx.save();
      if (isAct) { ctx.shadowColor = withAlpha(s.color, theme.isDark ? 0.48 : 0.28); ctx.shadowBlur = 12; }
      ctx.beginPath(); ctx.arc(cx, cy, rOut, a0, a1); ctx.arc(cx, cy, innerR, a1, a0, true); ctx.closePath();
      const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, rOut);
      const alpha = this.hoverIdx >= 0 && !isAct ? 0.36 : 1;
      grad.addColorStop(0, withAlpha(s.color, alpha * 0.80));
      grad.addColorStop(1, withAlpha(s.color, alpha));
      ctx.fillStyle = grad; ctx.fill();
      ctx.restore();
    });
  }
}

export class WeekdayRhythmChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.avgs = [];
    this.metric = "views";
    this.hoverIdx = -1;
    this._slots = [];
    this.canvas.addEventListener("pointermove", (e) => {
      const r = this.canvas.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const idx = this._slots.findIndex((s) => mx >= s.x && mx <= s.x + s.w);
      if (idx !== this.hoverIdx) { this.hoverIdx = idx; this.render(); }
    });
    this.canvas.addEventListener("pointerleave", () => {
      if (this.hoverIdx !== -1) { this.hoverIdx = -1; this.render(); }
    });
  }

  setData({ avgs, metric }) {
    this.avgs = avgs; this.metric = metric; this.hoverIdx = -1;
    this.render();
  }

  render() {
    const env = setupCanvas(this.canvas);
    if (!env || !this.avgs.length) return;
    const { ctx, w, h } = env;
    const theme = getTheme(), col = theme.series[this.metric];
    const padTop = 24, padBottom = 20, padX = 6;
    const plotW = w - padX * 2, plotH = h - padTop - padBottom, bottom = padTop + plotH;
    const maxAvg = Math.max(...this.avgs.map((a) => a.avg), 0.001);
    let peakIdx = 0;
    this.avgs.forEach((a, i) => { if (a.avg > this.avgs[peakIdx].avg) peakIdx = i; });

    const slotW = plotW / 7;
    const barW = Math.min(28, slotW * 0.54);
    this._slots = [];
    const trendPts = [];

    // Subtle baseline
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padX, bottom + 0.5); ctx.lineTo(w - padX, bottom + 0.5); ctx.stroke();

    this.avgs.forEach((a, i) => {
      const sx = padX + i * slotW, cx = sx + slotW / 2;
      this._slots.push({ x: sx, w: slotW });
      const bh = Math.max(4, (plotH * a.avg) / maxAvg);
      const by = bottom - bh;
      trendPts.push({ x: cx, y: by });

      const isPeak = i === peakIdx && a.avg > 0;
      const isHov = i === this.hoverIdx;
      const dimmed = this.hoverIdx >= 0 && !isHov;

      // Track slot
      topRoundRect(ctx, cx - barW / 2, padTop + 2, barW, plotH - 2, 6);
      ctx.fillStyle = withAlpha(theme.ink, theme.isDark ? 0.04 : 0.035);
      ctx.fill();

      drawSculptedBar(ctx, cx - barW / 2, by, barW, bh, col, theme, isPeak || isHov, dimmed);

      // Value readout above bar (clear of peak halo dot)
      const valTxt = a.avg >= 10 ? fmtCompact(a.avg) : a.avg.toFixed(1);
      ctx.font = `${isPeak || isHov ? "700" : "500"} 10px ${theme.monoFont}`;
      ctx.fillStyle = isPeak || isHov ? theme.ink : theme.muted;
      ctx.textAlign = "center";
      ctx.fillText(valTxt, cx, Math.max(11, by - 8));

      // Weekday label below
      ctx.font = `${isPeak || isHov ? "700" : "600"} 11px ${theme.sansFont}`;
      ctx.fillStyle = isPeak || isHov ? theme.ink : theme.muted;
      ctx.fillText(a.label, cx, h - 4);
    });

    // Smooth trend wave connecting weekday averages
    ctx.save();
    ctx.beginPath();
    traceMonotoneSpline(ctx, trendPts);
    ctx.strokeStyle = withAlpha(theme.ink, theme.isDark ? 0.36 : 0.24);
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // Luminous crown dot on peak weekday
    if (this.avgs[peakIdx]?.avg > 0) {
      const p = trendPts[peakIdx];
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(col, 0.28); ctx.fill();
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = col; ctx.fill();
    }
  }
}

/* ==========================================================================
   5. Repository Impact Visual: Ranking Bars ⇄ Squarified Treemap ⇄ 2D Bubble Matrix!
   ========================================================================== */
function squarifyLayout(items, x, y, w, h) {
  const rects = [];
  if (!items.length || w <= 1 || h <= 1) return rects;
  const total = items.reduce((s, it) => s + it.val, 0);
  if (total <= 0) return rects;
  const norm = items.map((it) => ({ ...it, area: (it.val / total) * w * h }));
  let rx = x, ry = y, rw = w, rh = h, idx = 0;
  const worst = (row, side) => {
    const sum = row.reduce((s, r) => s + r.area, 0);
    if (!sum || !side) return Infinity;
    const maxA = Math.max(...row.map((r) => r.area)), minA = Math.min(...row.map((r) => r.area));
    const s2 = side * side;
    return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * Math.max(minA, 1e-6)));
  };
  while (idx < norm.length && rw > 1 && rh > 1) {
    const horiz = rw >= rh, side = horiz ? rh : rw;
    const row = [norm[idx++]];
    let curW = worst(row, side);
    while (idx < norm.length) {
      const wCand = worst([...row, norm[idx]], side);
      if (wCand <= curW) { row.push(norm[idx++]); curW = wCand; } else break;
    }
    const rowSum = row.reduce((s, r) => s + r.area, 0), thick = rowSum / Math.max(side, 1);
    let off = 0;
    for (const item of row) {
      const len = item.area / Math.max(thick, 1e-6);
      rects.push(horiz ? { item, x: rx, y: ry + off, w: thick, h: len } : { item, x: rx + off, y: ry, w: len, h: thick });
      off += len;
    }
    if (horiz) { rx += thick; rw -= thick; } else { ry += thick; rh -= thick; }
  }
  return rects;
}

export class TopReposVisual {
  constructor(canvas, stageEl, tooltipEl, onClickRepo) {
    this.canvas = canvas; this.stageEl = stageEl; this.tooltipEl = tooltipEl; this.onClickRepo = onClickRepo;
    this.items = []; this.allRepos = []; this.metric = "views"; this.viewMode = "bars";
    this.total = 1; this.hoverIdx = -1; this._hitBoxes = []; this._bubbles = [];
    this._bindEvents();
  }

  _bindEvents() {
    const hit = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      if (this.viewMode === "bubble") {
        // Test front-to-back (smaller bubbles on top for crisp hit selection)
        for (let i = this._bubbles.length - 1; i >= 0; i--) {
          const b = this._bubbles[i];
          if (Math.hypot(mx - b.x, my - b.y) <= b.r + 3) return i;
        }
        return -1;
      }
      return this._hitBoxes.findIndex((b) => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    };
    this.canvas.addEventListener("pointermove", (e) => {
      const idx = hit(e);
      if (idx !== this.hoverIdx) { this.hoverIdx = idx; this.render(); }
      const item = idx >= 0 ? (this.viewMode === "bubble" ? this._bubbles[idx]?.item : this._hitBoxes[idx]?.item) : null;
      if (item && this.viewMode !== "bars") {
        const theme = getTheme();
        const shareVal = item[this.metric] || 0;
        const pct = ((shareVal / this.total) * 100).toFixed(1);
        this.tooltipEl.innerHTML = `<div class="tt-date"><span>${escapeHtml(item.short)}</span><span style="color:var(--muted)">${pct}%</span></div><div class="tt-rows"><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.views}"></span>Views</span><span class="tt-val">${fmtNum(item.views)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.uniques}"></span>Unique</span><span class="tt-val">${fmtNum(item.uniques)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.clones}"></span>Clones</span><span class="tt-val">${fmtNum(item.clones)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.unique_cloners}"></span>U.Cloners</span><span class="tt-val">${fmtNum(item.unique_cloners)}</span></div></div>`;
        this.tooltipEl.classList.add("visible");
        const sr = this.stageEl.getBoundingClientRect();
        positionTooltip(this.tooltipEl, this.stageEl, e.clientX - sr.left, e.clientY - sr.top);
      } else this.tooltipEl.classList.remove("visible");
    });
    this.canvas.addEventListener("pointerleave", () => { this.hoverIdx = -1; this.tooltipEl.classList.remove("visible"); this.render(); });
    this.canvas.addEventListener("click", (e) => {
      const idx = hit(e);
      if (idx < 0) return;
      const item = this.viewMode === "bubble" ? this._bubbles[idx]?.item : this._hitBoxes[idx]?.item;
      if (item) this.onClickRepo?.(item.name);
    });
  }

  setData({ items, allRepos, metric, total, viewMode }) {
    if (items !== undefined) this.items = items;
    if (allRepos !== undefined) this.allRepos = allRepos;
    if (metric !== undefined) this.metric = metric;
    if (total !== undefined) this.total = Math.max(total || 1, 1);
    if (viewMode !== undefined) this.viewMode = viewMode;
    this.hoverIdx = -1; this.tooltipEl.classList.remove("visible");
    this.render();
  }

  render() {
    const env = setupCanvas(this.canvas);
    if (!env) return;
    const { ctx, w, h } = env;
    const theme = getTheme(), col = theme.series[this.metric];
    this._hitBoxes = []; this._bubbles = [];

    if (this.viewMode === "bubble") { this._renderBubbleMatrix(ctx, w, h, theme); return; }
    if (!this.items.length) {
      ctx.fillStyle = theme.muted; ctx.font = `13px ${theme.sansFont}`; ctx.textAlign = "center";
      ctx.fillText("対象リポジトリがありません", w / 2, h / 2); return;
    }
    if (this.viewMode === "treemap") this._renderTreemap(ctx, w, h, col, theme);
    else this._renderBars(ctx, w, h, col, theme);
  }

  _renderBars(ctx, w, h, col, theme) {
    const list = this.items.slice(0, 10);
    const rowH = Math.floor(h / Math.max(list.length, 1));
    const maxVal = Math.max(...list.map((x) => x.val), 1);
    const labelW = Math.min(168, Math.max(106, Math.floor(w * 0.35)));
    const valW = 94, barX = labelW + 10, barW = Math.max(40, w - barX - valW - 8);

    list.forEach((item, i) => {
      const y = i * rowH;
      this._hitBoxes.push({ x: 0, y, w, h: rowH, item });
      const isHov = i === this.hoverIdx, dimmed = this.hoverIdx >= 0 && !isHov;
      if (isHov) { roundRect(ctx, 0, y + 1, w, rowH - 2, 8); ctx.fillStyle = theme.surface2; ctx.fill(); }
      const cy = y + rowH / 2 + 4;
      ctx.font = `700 10.5px ${theme.monoFont}`; ctx.fillStyle = i < 3 ? col : theme.muted; ctx.textAlign = "right";
      ctx.fillText(String(i + 1), 18, cy);
      ctx.font = `${isHov ? "700" : "500"} 12px ${theme.sansFont}`; ctx.fillStyle = isHov ? theme.ink : theme.ink2; ctx.textAlign = "left";
      let short = item.short;
      while (short.length > 4 && ctx.measureText(short).width > labelW - 26) short = short.slice(0, -2) + "…";
      ctx.fillText(short, 26, cy);
      const bh = Math.min(12, Math.max(8, rowH - 17)), by = y + (rowH - bh) / 2;
      roundRect(ctx, barX, by, barW, bh, bh / 2);
      ctx.fillStyle = withAlpha(theme.ink, theme.isDark ? 0.06 : 0.055); ctx.fill();
      const fw = Math.max(bh, (barW * item.val) / maxVal);
      const grad = ctx.createLinearGradient(barX, 0, barX + fw, 0);
      grad.addColorStop(0, withAlpha(col, dimmed ? 0.28 : isHov ? 0.72 : 0.56));
      grad.addColorStop(1, withAlpha(col, dimmed ? 0.40 : isHov ? 1.0 : 0.95));
      roundRect(ctx, barX, by, fw, bh, bh / 2); ctx.fillStyle = grad; ctx.fill();
      ctx.font = `650 11.5px ${theme.monoFont}`; ctx.fillStyle = dimmed ? theme.muted : theme.ink; ctx.textAlign = "right";
      ctx.fillText(fmtNum(item.val), w - 44, cy);
      ctx.font = `500 10.5px ${theme.monoFont}`; ctx.fillStyle = theme.muted;
      ctx.fillText(`${((item.val / this.total) * 100).toFixed(1)}%`, w - 6, cy);
    });
  }

  _renderTreemap(ctx, w, h, col, theme) {
    const list = this.items.slice(0, 18);
    const rects = squarifyLayout(list, 2, 2, w - 4, h - 4);
    const maxVal = Math.max(...list.map((x) => x.val), 1), gap = 3;
    rects.forEach((r, i) => {
      const tx = r.x + gap / 2, ty = r.y + gap / 2, tw = Math.max(2, r.w - gap), th = Math.max(2, r.h - gap);
      this._hitBoxes.push({ x: tx, y: ty, w: tw, h: th, item: r.item });
      const isHov = i === this.hoverIdx, dimmed = this.hoverIdx >= 0 && !isHov;
      const strength = 0.25 + 0.75 * Math.pow(r.item.val / maxVal, 0.45);
      const baseA = dimmed ? strength * 0.35 : isHov ? Math.min(1, strength + 0.12) : strength * (theme.isDark ? 0.86 : 0.82);
      const grad = ctx.createLinearGradient(tx, ty, tx + tw, ty + th);
      grad.addColorStop(0, withAlpha(col, Math.min(1, baseA + 0.08)));
      grad.addColorStop(1, withAlpha(col, Math.max(0.16, baseA - 0.16)));
      const rad = Math.min(9, tw * 0.2, th * 0.2);
      roundRect(ctx, tx, ty, tw, th, rad); ctx.fillStyle = grad; ctx.fill();
      ctx.strokeStyle = isHov ? theme.ink : withAlpha("#ffffff", theme.isDark ? 0.14 : 0.45);
      ctx.lineWidth = isHov ? 1.8 : 1; ctx.stroke();

      if (tw >= 54 && th >= 32) {
        const textCol = baseA > 0.56 ? "#ffffff" : theme.ink;
        const subCol = baseA > 0.56 ? "rgba(255,255,255,0.82)" : theme.ink2;
        ctx.save();
        ctx.beginPath(); roundRect(ctx, tx + 4, ty + 3, tw - 8, th - 6, 4); ctx.clip();
        ctx.fillStyle = textCol; ctx.font = `700 ${tw > 120 && th > 64 ? 13 : 11}px ${theme.sansFont}`; ctx.textAlign = "left";
        let name = r.item.short;
        while (name.length > 3 && ctx.measureText(name).width > tw - 16) name = name.slice(0, -2) + "…";
        ctx.fillText(name, tx + 8, ty + (th > 54 ? 20 : 16));
        if (th >= 44) {
          ctx.fillStyle = subCol; ctx.font = `600 10.5px ${theme.monoFont}`;
          const pct = ((r.item.val / this.total) * 100).toFixed(1);
          ctx.fillText(tw > 110 ? `${fmtNum(r.item.val)} · ${pct}%` : fmtCompact(r.item.val), tx + 8, ty + (th > 54 ? 37 : 31));
        }
        ctx.restore();
      }
    });
  }

  /**
   * 2D Log-Scale Views × Clones Optical Bubble Matrix:
   * X = log1p(Clones), Y = log1p(Views), Radius = sqrt(Unique reach), Color = balance
   */
  _renderBubbleMatrix(ctx, w, h, theme) {
    const active = (this.allRepos.length ? this.allRepos : this.items).filter((r) => r.views > 0 || r.clones > 0);
    if (!active.length) return;
    const padLeft = 42, padRight = 18, padTop = 22, padBottom = 38;
    const innerPad = 12;
    const plotW = Math.max(40, w - padLeft - padRight), plotH = Math.max(40, h - padTop - padBottom);
    const bottom = padTop + plotH, right = padLeft + plotW;
    const innerW = Math.max(20, plotW - innerPad * 2), innerH = Math.max(20, plotH - innerPad * 1.5);

    const maxLogX = Math.max(...active.map((r) => Math.log1p(r.clones)), 1) * 1.06;
    const maxLogY = Math.max(...active.map((r) => Math.log1p(r.views)), 1) * 1.08;
    const maxReach = Math.max(...active.map((r) => r.uniques + r.unique_cloners), 1);

    const xFor = (clones) => padLeft + innerPad + (innerW * Math.log1p(clones)) / maxLogX;
    const yFor = (views) => bottom - innerPad - (innerH * Math.log1p(views)) / maxLogY;

    // Outer crisp L-frame axes
    ctx.strokeStyle = theme.lineStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft + 0.5, padTop);
    ctx.lineTo(padLeft + 0.5, bottom + 0.5);
    ctx.lineTo(right, bottom + 0.5);
    ctx.stroke();

    // Log-scale grid ticks
    const xTicks = [0, 10, 100, 1000, 10000].filter((v) => Math.log1p(v) <= maxLogX);
    const yTicks = [0, 5, 25, 100, 500].filter((v) => Math.log1p(v) <= maxLogY);

    ctx.font = `10px ${theme.monoFont}`;
    for (const v of yTicks) {
      const y = Math.round(yFor(v)) + 0.5;
      ctx.save(); ctx.strokeStyle = theme.line;
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(right, y); ctx.stroke(); ctx.restore();
      ctx.fillStyle = theme.muted; ctx.textAlign = "right";
      ctx.fillText(fmtCompact(v), padLeft - 7, y + 3.5);
    }
    for (const v of xTicks) {
      const x = Math.round(xFor(v)) + 0.5;
      ctx.save(); ctx.strokeStyle = theme.line;
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(x, padTop); ctx.lineTo(x, bottom); ctx.stroke(); ctx.restore();
      ctx.fillStyle = theme.muted; ctx.textAlign = "center";
      ctx.fillText(fmtCompact(v), x, bottom + 14);
    }

    // Axis titles
    ctx.fillStyle = theme.muted; ctx.font = `600 10px ${theme.sansFont}`;
    ctx.textAlign = "right"; ctx.fillText("Clones (対数) →", right, h - 5);
    ctx.textAlign = "left"; ctx.fillText("↑ Views (対数)", padLeft + 2, padTop - 8);

    // Draw largest bubbles first so smaller bubbles remain clickable on top
    const ordered = [...active]
      .map((r) => {
        const reach = r.uniques + r.unique_cloners;
        const rad = 4.5 + Math.sqrt(reach / maxReach) * 16;
        const color = r.views >= 20 && r.clones >= 100 ? theme.series.views : r.views > 0 && r.views >= r.clones * 0.15 ? theme.series.uniques : theme.series.clones;
        return { item: r, x: xFor(r.clones), y: yFor(r.views), r: rad, color, score: r.views * 8 + r.clones };
      })
      .sort((a, b) => b.r - a.r);

    this._bubbles = ordered;
    ordered.forEach((b, i) => {
      const isHov = i === this.hoverIdx;
      const dimmed = this.hoverIdx >= 0 && !isHov;
      const grad = ctx.createRadialGradient(b.x - b.r * 0.3, b.y - b.r * 0.3, b.r * 0.1, b.x, b.y, b.r);
      grad.addColorStop(0, withAlpha(b.color, dimmed ? 0.25 : isHov ? 0.95 : 0.78));
      grad.addColorStop(1, withAlpha(b.color, dimmed ? 0.08 : isHov ? 0.42 : 0.24));
      ctx.save();
      if (isHov) { ctx.shadowColor = withAlpha(b.color, 0.55); ctx.shadowBlur = 12; }
      ctx.beginPath(); ctx.arc(b.x, b.y, isHov ? b.r + 2 : b.r, 0, Math.PI * 2);
      ctx.fillStyle = grad; ctx.fill();
      ctx.strokeStyle = isHov ? theme.ink : withAlpha(b.color, dimmed ? 0.25 : 0.85);
      ctx.lineWidth = isHov ? 2 : 1.2; ctx.stroke();
      ctx.restore();
    });

    // Collision-free labels for top 4 standout repos
    const placedLabels = [];
    const topStandouts = [...ordered].sort((a, b) => b.score - a.score).slice(0, 5);
    ctx.font = `650 10.5px ${theme.sansFont}`;
    for (const b of topStandouts) {
      const lbl = b.item.short.length > 16 ? b.item.short.slice(0, 15) + "…" : b.item.short;
      const lw = ctx.measureText(lbl).width + 8;
      const lx = Math.max(padLeft + 4, Math.min(right - lw - 2, b.x - lw / 2));
      const ly = Math.max(padTop + 12, b.y - b.r - 6);
      const box = { x: lx, y: ly - 11, w: lw, h: 14 };
      if (placedLabels.some((p) => !(box.x + box.w < p.x || box.x > p.x + p.w || box.y + box.h < p.y || box.y > p.y + p.h))) continue;
      placedLabels.push(box);
      ctx.fillStyle = withAlpha(theme.surface, 0.82);
      roundRect(ctx, box.x, box.y, box.w, box.h, 4); ctx.fill();
      ctx.fillStyle = theme.ink; ctx.textAlign = "left";
      ctx.fillText(lbl, lx + 4, ly);
    }
  }
}

/* ==========================================================================
   6. Multi-Repo Comparison Overlay Chart (Offscreen-Cached 120fps)
   ========================================================================== */
export class MultiRepoCompareChart {
  constructor(canvas, stageEl, tooltipEl) {
    this.canvas = canvas; this.stageEl = stageEl; this.tooltipEl = tooltipEl;
    this.dates = []; this.series = []; this.metric = "views"; this.hoverIdx = -1;
    this._plot = null; this._baseBuf = null; this._baseValid = false; this._baseW = 0; this._baseH = 0;
    this._bindEvents();
  }

  _bindEvents() {
    this.canvas.addEventListener("pointermove", (e) => {
      if (!this._plot || !this.dates.length || !this.series.length) return;
      const r = this.canvas.getBoundingClientRect();
      const t = Math.max(0, Math.min(1, (e.clientX - r.left - this._plot.left) / Math.max(this._plot.width, 1)));
      const idx = Math.round(t * Math.max(this.dates.length - 1, 0));
      if (idx !== this.hoverIdx) { this.hoverIdx = idx; this._composite(); }
      const ranked = [...this.series].sort((a, b) => b.values[idx] - a.values[idx]);
      const rows = ranked.map((s) => `<div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${s.color}"></span><span class="tt-repo-name" style="max-width:130px">${escapeHtml(s.short)}</span></span><span class="tt-val">${fmtNum(s.values[idx])}</span></div>`).join("");
      this.tooltipEl.innerHTML = `<div class="tt-date"><span>${escapeHtml(formatDateWithWeekday(this.dates[idx]))}</span><span>${escapeHtml(METRICS[this.metric].label)}</span></div><div class="tt-rows">${rows}</div>`;
      this.tooltipEl.classList.add("visible");
      const sr = this.stageEl.getBoundingClientRect();
      positionTooltip(this.tooltipEl, this.stageEl, e.clientX - sr.left, e.clientY - sr.top);
    });
    this.canvas.addEventListener("pointerleave", () => { this.hoverIdx = -1; this.tooltipEl.classList.remove("visible"); this._composite(); });
  }

  setData({ dates, series, metric }) {
    this.dates = dates; this.series = series; this.metric = metric;
    this.hoverIdx = -1; this._baseValid = false; this.tooltipEl.classList.remove("visible");
    this.render();
  }

  render() {
    const env = setupCanvas(this.canvas);
    if (!env) return;
    const { ctx, w, h, dpr } = env;
    const off = allocOffscreen(this._baseBuf, w, h, dpr);
    this._baseBuf = off.canvas; this._baseW = w; this._baseH = h;
    this._drawStatic(off.ctx, w, h);
    this._baseValid = true;
    ctx.drawImage(this._baseBuf, 0, 0, w, h);
    this._drawOverlay(ctx);
  }

  _composite() {
    if (!this._baseValid || !this._baseBuf || this._baseW !== this.canvas.clientWidth || this._baseH !== this.canvas.clientHeight) { this.render(); return; }
    const env = setupCanvas(this.canvas);
    if (!env) return;
    env.ctx.drawImage(this._baseBuf, 0, 0, env.w, env.h);
    this._drawOverlay(env.ctx);
  }

  _drawStatic(ctx, w, h) {
    const theme = getTheme();
    if (!this.series.length || !this.dates.length) {
      ctx.fillStyle = theme.muted; ctx.font = `12.5px ${theme.sansFont}`; ctx.textAlign = "center";
      ctx.fillText("一覧のチェック、または「上位3件を比較」でリポジトリを重ねて比較", w / 2, h / 2);
      this._plot = null; return;
    }
    const maxVal = niceMax(Math.max(...this.series.flatMap((s) => s.values), 1));
    ctx.font = `10.5px ${theme.monoFont}`;
    const padLeft = Math.max(42, Math.ceil(ctx.measureText(fmtCompact(maxVal)).width) + 14);
    const padRight = 14, padTop = 16, padBottom = 28;
    const plotW = Math.max(10, w - padLeft - padRight), plotH = Math.max(10, h - padTop - padBottom);
    const bottom = padTop + plotH;
    this._plot = { left: padLeft, right: padLeft + plotW, top: padTop, bottom, width: plotW, height: plotH, maxVal };

    const n = this.dates.length;
    const xFor = (i) => (n <= 1 ? padLeft + plotW / 2 : padLeft + (plotW * i) / (n - 1));
    const yFor = (v) => bottom - (plotH * v) / maxVal;

    for (let i = 0; i <= 4; i++) {
      const y = Math.round(padTop + (plotH * i) / 4) + 0.5;
      ctx.save(); ctx.strokeStyle = i === 4 ? theme.lineStrong : theme.line;
      if (i < 4) ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(padLeft + plotW, y); ctx.stroke(); ctx.restore();
      ctx.fillStyle = theme.muted; ctx.textAlign = "right";
      ctx.fillText(fmtCompact(maxVal * (1 - i / 4)), padLeft - 8, y + 3.5);
    }
    drawXDateTicks(ctx, this.dates, xFor, this._plot, h, theme);
    this.series.forEach((s, idx) => {
      const pts = s.values.map((v, i) => ({ x: xFor(i), y: yFor(v) }));
      drawLuminousSpline(ctx, pts, bottom, padTop, s.color, theme, { lineWidth: 2.2, primary: idx === 0, fill: idx === 0 });
    });
  }

  _drawOverlay(ctx) {
    if (!this._plot || this.hoverIdx < 0 || this.hoverIdx >= this.dates.length) return;
    const theme = getTheme(), { left, top, bottom, width, height, maxVal } = this._plot;
    const n = this.dates.length;
    const hx = n <= 1 ? left + width / 2 : left + (width * this.hoverIdx) / (n - 1);
    drawHoverBeam(ctx, hx, top, bottom, this.series[0].color, theme, 12);
    for (const s of this.series) drawTargetRings(ctx, hx, bottom - (height * s.values[this.hoverIdx]) / maxVal, s.color, theme);
  }
}

/* ==========================================================================
   7. Macro Archive Combo Chart (Sculpted Columns + Companion Unique Spline)
   ========================================================================== */
export class MacroArchiveChart {
  constructor(canvas, stageEl, tooltipEl) {
    this.canvas = canvas; this.stageEl = stageEl; this.tooltipEl = tooltipEl;
    this.rows = []; this.metric = "views"; this.hoverIdx = -1; this._bars = [];
    this._bindEvents();
  }

  _bindEvents() {
    const hit = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const mx = e.clientX - r.left;
      return this._bars.findIndex((b) => mx >= b.slotX && mx <= b.slotX + b.slotW);
    };
    this.canvas.addEventListener("pointermove", (e) => {
      const idx = hit(e);
      if (idx !== this.hoverIdx) { this.hoverIdx = idx; this.render(); }
      if (idx >= 0) {
        const r = this.rows[idx], theme = getTheme();
        this.tooltipEl.innerHTML = `<div class="tt-date"><span>${escapeHtml(r.label)}</span></div><div class="tt-rows"><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.views}"></span>Views</span><span class="tt-val">${fmtNum(r.views)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.uniques}"></span>Unique</span><span class="tt-val">${fmtNum(r.uniques)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.clones}"></span>Clones</span><span class="tt-val">${fmtNum(r.clones)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.unique_cloners}"></span>U.Cloners</span><span class="tt-val">${fmtNum(r.unique_cloners)}</span></div></div>`;
        this.tooltipEl.classList.add("visible");
        const sr = this.stageEl.getBoundingClientRect();
        positionTooltip(this.tooltipEl, this.stageEl, e.clientX - sr.left, e.clientY - sr.top);
      } else this.tooltipEl.classList.remove("visible");
    });
    this.canvas.addEventListener("pointerleave", () => { this.hoverIdx = -1; this.tooltipEl.classList.remove("visible"); this.render(); });
  }

  setData({ rows, metric }) { this.rows = rows; this.metric = metric; this.hoverIdx = -1; this.render(); }

  render() {
    const env = setupCanvas(this.canvas);
    if (!env || !this.rows.length) return;
    const { ctx, w, h } = env;
    const theme = getTheme(), col = theme.series[this.metric];
    const compKey = this.metric === "views" ? "uniques" : this.metric === "clones" ? "unique_cloners" : null;
    const compCol = compKey ? theme.series[compKey] : null;
    const maxVal = niceMax(Math.max(...this.rows.map((r) => r[this.metric] || 0), 1));
    ctx.font = `10.5px ${theme.monoFont}`;
    const padLeft = Math.max(44, Math.ceil(ctx.measureText(fmtCompact(maxVal)).width) + 14);
    const padRight = 14, padTop = 26, padBottom = 28;
    const plotW = Math.max(10, w - padLeft - padRight), plotH = Math.max(10, h - padTop - padBottom);
    const bottom = padTop + plotH;

    for (let i = 0; i <= 4; i++) {
      const y = Math.round(padTop + (plotH * i) / 4) + 0.5;
      ctx.save(); ctx.strokeStyle = i === 4 ? theme.lineStrong : theme.line;
      if (i < 4) ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(padLeft + plotW, y); ctx.stroke(); ctx.restore();
      ctx.fillStyle = theme.muted; ctx.textAlign = "right";
      ctx.fillText(fmtCompact(maxVal * (1 - i / 4)), padLeft - 8, y + 3.5);
    }

    const n = this.rows.length, slotW = plotW / n, barW = Math.max(12, Math.min(58, slotW * 0.44));
    this._bars = [];
    const compPts = [];

    this.rows.forEach((r, i) => {
      const slotX = padLeft + i * slotW, cx = slotX + slotW / 2;
      const val = r[this.metric] || 0, bh = (plotH * val) / maxVal, by = bottom - bh;
      const isHov = i === this.hoverIdx, dimmed = this.hoverIdx >= 0 && !isHov;
      this._bars.push({ slotX, slotW });
      drawSculptedBar(ctx, cx - barW / 2, by, barW, Math.max(2, bh), col, theme, isHov, dimmed);
      if (compKey) compPts.push({ x: cx, y: bottom - (plotH * (r[compKey] || 0)) / maxVal });
      if (n <= 12) {
        ctx.fillStyle = isHov ? theme.ink : theme.muted; ctx.font = `650 10.5px ${theme.monoFont}`; ctx.textAlign = "center";
        ctx.fillText(fmtCompact(val), cx, Math.max(13, by - 6));
      }
      ctx.fillStyle = isHov ? theme.ink : theme.muted; ctx.font = `11px ${theme.monoFont}`; ctx.textAlign = "center";
      ctx.fillText(r.label, cx, h - 8);
    });

    // Overlaid companion unique line + marker dots
    if (compPts.length && compCol) {
      if (compPts.length >= 2) {
        ctx.save();
        ctx.beginPath(); traceMonotoneSpline(ctx, compPts);
        ctx.strokeStyle = compCol; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore();
      }
      compPts.forEach((p, i) => {
        ctx.beginPath(); ctx.arc(p.x, p.y, i === this.hoverIdx ? 4.5 : 3.2, 0, Math.PI * 2);
        ctx.fillStyle = theme.surface; ctx.fill();
        ctx.strokeStyle = compCol; ctx.lineWidth = 2; ctx.stroke();
      });
    }
  }
}

/* ==========================================================================
   8. Per-Repository Detail Modal Chart (Offscreen-Cached 120fps)
   ========================================================================== */
export class RepoDetailChart {
  constructor(canvas, stageEl, tooltipEl) {
    this.canvas = canvas; this.stageEl = stageEl; this.tooltipEl = tooltipEl;
    this.days = []; this.metric = "views"; this.hoverIdx = -1;
    this._plot = null; this._baseBuf = null; this._baseValid = false; this._baseW = 0; this._baseH = 0;
    this._bindEvents();
  }

  _bindEvents() {
    this.canvas.addEventListener("pointermove", (e) => {
      if (!this._plot || !this.days.length) return;
      const r = this.canvas.getBoundingClientRect();
      const t = Math.max(0, Math.min(1, (e.clientX - r.left - this._plot.left) / Math.max(this._plot.width, 1)));
      const idx = Math.round(t * Math.max(this.days.length - 1, 0));
      if (idx !== this.hoverIdx) { this.hoverIdx = idx; this._composite(); }
      const d = this.days[idx], theme = getTheme();
      this.tooltipEl.innerHTML = `<div class="tt-date"><span>${escapeHtml(formatDateWithWeekday(d.date))}</span></div><div class="tt-rows"><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.views}"></span>Views</span><span class="tt-val">${fmtNum(d.views)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.uniques}"></span>Unique</span><span class="tt-val">${fmtNum(d.uniques)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.clones}"></span>Clones</span><span class="tt-val">${fmtNum(d.clones)}</span></div><div class="tt-row"><span class="tt-name"><span class="swatch-dot" style="background:${theme.series.unique_cloners}"></span>U.Cloners</span><span class="tt-val">${fmtNum(d.unique_cloners)}</span></div></div>`;
      this.tooltipEl.classList.add("visible");
      const sr = this.stageEl.getBoundingClientRect();
      positionTooltip(this.tooltipEl, this.stageEl, e.clientX - sr.left, e.clientY - sr.top);
    });
    this.canvas.addEventListener("pointerleave", () => { this.hoverIdx = -1; this.tooltipEl.classList.remove("visible"); this._composite(); });
  }

  setData({ days, metric }) {
    this.days = days; this.metric = metric; this.hoverIdx = -1; this._baseValid = false;
    this.tooltipEl.classList.remove("visible"); this.render();
  }

  render() {
    const env = setupCanvas(this.canvas);
    if (!env) return;
    const { ctx, w, h, dpr } = env;
    const off = allocOffscreen(this._baseBuf, w, h, dpr);
    this._baseBuf = off.canvas; this._baseW = w; this._baseH = h;
    this._drawStatic(off.ctx, w, h);
    this._baseValid = true;
    ctx.drawImage(this._baseBuf, 0, 0, w, h);
    this._drawOverlay(ctx);
  }

  _composite() {
    if (!this._baseValid || !this._baseBuf || this._baseW !== this.canvas.clientWidth || this._baseH !== this.canvas.clientHeight) { this.render(); return; }
    const env = setupCanvas(this.canvas);
    if (!env) return;
    env.ctx.drawImage(this._baseBuf, 0, 0, env.w, env.h);
    this._drawOverlay(env.ctx);
  }

  _drawStatic(ctx, w, h) {
    const theme = getTheme(), col = theme.series[this.metric];
    if (!this.days.length) return;
    const vals = this.days.map((d) => d[this.metric] || 0);
    const maxVal = niceMax(Math.max(...vals, 1));
    ctx.font = `10.5px ${theme.monoFont}`;
    const padLeft = Math.max(42, Math.ceil(ctx.measureText(fmtCompact(maxVal)).width) + 14);
    const padRight = 14, padTop = 30, padBottom = 26;
    const plotW = Math.max(10, w - padLeft - padRight), plotH = Math.max(10, h - padTop - padBottom);
    const bottom = padTop + plotH;
    this._plot = { left: padLeft, right: padLeft + plotW, top: padTop, bottom, width: plotW, height: plotH, maxVal, vals };

    const n = this.days.length;
    const xFor = (i) => (n <= 1 ? padLeft + plotW / 2 : padLeft + (plotW * i) / (n - 1));
    const yFor = (v) => bottom - (plotH * v) / maxVal;

    for (let i = 0; i <= 4; i++) {
      const y = Math.round(padTop + (plotH * i) / 4) + 0.5;
      ctx.save(); ctx.strokeStyle = i === 4 ? theme.lineStrong : theme.line;
      if (i < 4) ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(padLeft + plotW, y); ctx.stroke(); ctx.restore();
      ctx.fillStyle = theme.muted; ctx.textAlign = "right";
      ctx.fillText(fmtCompact(maxVal * (1 - i / 4)), padLeft - 8, y + 3.5);
    }
    drawXDateTicks(ctx, this.days.map((d) => d.date), xFor, this._plot, h, theme);
    drawLuminousSpline(ctx, vals.map((v, i) => ({ x: xFor(i), y: yFor(v) })), bottom, padTop, col, theme, { lineWidth: 2.4, primary: true, fill: true });

    let peakIdx = -1, best = 0;
    vals.forEach((v, i) => { if (v > best) { best = v; peakIdx = i; } });
    if (peakIdx >= 0) {
      drawPeakCallout(ctx, xFor(peakIdx), yFor(vals[peakIdx]), `Peak ${fmtCompact(best)} · ${this.days[peakIdx].date.slice(5)}`, col, theme, this._plot);
    }
  }

  _drawOverlay(ctx) {
    if (!this._plot || this.hoverIdx < 0 || this.hoverIdx >= this.days.length) return;
    const theme = getTheme(), col = theme.series[this.metric];
    const { left, top, bottom, width, height, maxVal, vals } = this._plot;
    const n = this.days.length;
    const hx = n <= 1 ? left + width / 2 : left + (width * this.hoverIdx) / (n - 1);
    drawHoverBeam(ctx, hx, top, bottom, col, theme, 12);
    drawTargetRings(ctx, hx, bottom - (height * vals[this.hoverIdx]) / maxVal, col, theme);
  }
}
