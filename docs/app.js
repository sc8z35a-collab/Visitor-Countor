import {
  ActivityHeatmap,
  CompositionDonut,
  HeroTelemetryChart,
  METRICS,
  MacroArchiveChart,
  MultiRepoCompareChart,
  RepoDetailChart,
  TopReposVisual,
  WeekdayRhythmChart,
  buildRowSparkSvg,
  drawSparkline,
  escapeHtml,
  fmtCompact,
  fmtNum,
  formatDateWithWeekday,
  getTheme,
  invalidateThemeCache,
  prefersReducedMotion,
} from "./charts.js";

const state = {
  raw: null,
  daily: [],
  dailyMap: new Map(),
  repos: [],
  repoMap: new Map(),
  dayTopRepos: new Map(),
  monthly: [],
  yearly: [],

  activeMetric: "views",
  heroSeries: ["views", "clones"],
  heroMode: "area",
  heroRange: "all",
  heroShowMA: true,
  heroNormalize: false,
  zoomRange: null,
  pendingBrush: null,

  heatmapYear: "",
  selectedHeatDate: null,
  topViewMode: "bars", // "bars" | "treemap" | "bubble"
  macroGranularity: "monthly",
  compareRepos: [],

  filter: "all",
  searchQuery: "",
  sortKey: "views",
  sortDir: "descending",

  dialogRepo: null,
  dialogMetric: "views",
  dialogRange: 30,
};

let heroChart, heatmapChart, donutChart, weekdayChart, topVisual, compareChart, macroChart, detailChart;
let donutSlices = [];
const rowElements = new Map();
const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
const METRIC_ORDER = ["views", "uniques", "clones", "unique_cloners"];
const JP_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/* ---------- Modern Web Guidance: Two-State Dark/Light Theme Toggle ---------- */
const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
const getMetaScheme = () => document.querySelector('meta[name="color-scheme"]');
const getSystemScheme = () => (darkMedia.matches ? "dark" : "light");
const getRenderedScheme = () => {
  const c = getMetaScheme()?.content?.trim();
  return c === "dark" || c === "light" ? c : getSystemScheme();
};

function applySchemeMeta(val) {
  const m = getMetaScheme();
  if (m) m.content = val || "light dark";
  invalidateThemeCache();
  // Defer 1 frame so computed CSS color-scheme settles before Canvas reads probe
  requestAnimationFrame(() => redrawAllCharts());
}

function initThemeToggle() {
  const toggleTheme = () => {
    const target = getRenderedScheme() === "dark" ? "light" : "dark";
    const sys = getSystemScheme();
    try {
      if (target === sys) localStorage.removeItem("color-scheme");
      else localStorage.setItem("color-scheme", target);
    } catch {}
    applySchemeMeta(target === sys ? "light dark" : target);
  };
  document.getElementById("theme-toggle")?.addEventListener("click", toggleTheme);
  window.addEventListener("storage", (e) => {
    if (e.key === "color-scheme") applySchemeMeta(e.newValue ?? "light dark");
  });
  darkMedia.addEventListener("change", () => {
    invalidateThemeCache();
    requestAnimationFrame(() => redrawAllCharts());
  });
  return toggleTheme;
}

/* ---------- Modern Web Guidance: Dialog Light-Dismiss & Exit Fallbacks ---------- */
let _canDispTrans;
function canTransitionDisplay() {
  if (_canDispTrans !== undefined) return _canDispTrans;
  if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) return false;
  const p = document.createElement("div");
  p.style.cssText = "transition:display 1s allow-discrete !important;display:block;";
  document.body.appendChild(p);
  getComputedStyle(p).display;
  p.style.display = "none";
  _canDispTrans = getComputedStyle(p).display === "block";
  p.remove();
  return _canDispTrans;
}

const supportsTopLayerExit = () => Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());

async function closeTopLayerDialog(dialog) {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute("data-closing", "");
    const anims = dialog.getAnimations({ subtree: true });
    if (anims.length) {
      await Promise.race([Promise.allSettled(anims.map((a) => a.finished)), new Promise((r) => setTimeout(r, 380))]);
    }
    if (!dialog.hasAttribute("data-closing")) return;
    dialog.removeAttribute("data-closing");
  }
  dialog.close();
}

function enhanceDialog(dialog) {
  if (!dialog) return;
  dialog.addEventListener("cancel", (e) => {
    if (!supportsTopLayerExit()) {
      e.preventDefault();
      closeTopLayerDialog(dialog);
    }
  });
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    dialog.addEventListener("click", (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (!(r.top <= e.clientY && e.clientY <= r.bottom && r.left <= e.clientX && e.clientX <= r.right)) {
        closeTopLayerDialog(dialog);
      }
    });
  }
}

/* ---------- Single-Pass Analytics Indexer ---------- */
function enumerateDates(startIso, endIso) {
  const out = [];
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  let cur = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  while (cur <= end) {
    out.push(new Date(cur).toISOString().slice(0, 10));
    cur += 86400000;
  }
  return out;
}

function indexData(raw) {
  state.raw = raw;
  const rawDaily = raw.daily || {};
  const rawDates = Object.keys(rawDaily).sort();
  const continuousDates = rawDates.length ? enumerateDates(rawDates[0], rawDates[rawDates.length - 1]) : [];

  state.daily = continuousDates.map((date) => {
    const v = rawDaily[date] || {};
    return {
      date,
      views: Number(v.views || 0),
      uniques: Number(v.uniques || 0),
      clones: Number(v.clones || 0),
      unique_cloners: Number(v.unique_cloners || 0),
    };
  });
  state.dailyMap = new Map(state.daily.map((d) => [d.date, d]));

  const last14 = continuousDates.slice(-14);
  const last7Set = new Set(continuousDates.slice(-7));
  const recentMap = raw.repo_recent_daily || {};

  const dayBuckets = new Map();
  for (const [fullName, daysObj] of Object.entries(recentMap)) {
    const short = fullName.includes("/") ? fullName.split("/")[1] : fullName;
    for (const [dt, vals] of Object.entries(daysObj || {})) {
      let b = dayBuckets.get(dt);
      if (!b) {
        b = { views: [], uniques: [], clones: [], unique_cloners: [] };
        dayBuckets.set(dt, b);
      }
      for (const m of METRIC_ORDER) {
        const v = Number(vals[m] || 0);
        if (v > 0) b[m].push({ name: fullName, short, val: v });
      }
    }
  }
  for (const b of dayBuckets.values()) {
    for (const m of METRIC_ORDER) b[m].sort((a, c) => c.val - a.val);
  }
  state.dayTopRepos = dayBuckets;

  state.repos = Object.entries(raw.per_repo || {}).map(([name, r]) => {
    const short = name.includes("/") ? name.split("/")[1] : name;
    const rd = recentMap[name] || {};
    let r7v = 0, r7c = 0;
    for (const dt of last7Set) {
      const d = rd[dt];
      if (!d) continue;
      r7v += Number(d.views || 0);
      r7c += Number(d.clones || 0);
    }
    return {
      name,
      short,
      views: Number(r.views || 0),
      uniques: Number(r.uniques || 0),
      clones: Number(r.clones || 0),
      unique_cloners: Number(r.unique_cloners || 0),
      days_recorded: Number(r.days_recorded || 0),
      first_seen: r.first_seen || "",
      last_seen: r.last_seen || "",
      yearly: r.yearly || {},
      language: r.language || null,
      stars: Number(r.stars || 0),
      description: r.description || "",
      recent7Total: r7v + r7c,
      spark14Views: last14.map((dt) => Number(rd[dt]?.views || 0)),
      spark14Clones: last14.map((dt) => Number(rd[dt]?.clones || 0)),
    };
  });
  state.repoMap = new Map(state.repos.map((r) => [r.name, r]));

  state.yearly = Object.entries(raw.yearly || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, v]) => ({
      label,
      views: Number(v.views || 0),
      uniques: Number(v.uniques || 0),
      clones: Number(v.clones || 0),
      unique_cloners: Number(v.unique_cloners || 0),
    }));

  if (raw.monthly && Object.keys(raw.monthly).length) {
    state.monthly = Object.entries(raw.monthly)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, v]) => ({
        label,
        views: Number(v.views || 0),
        uniques: Number(v.uniques || 0),
        clones: Number(v.clones || 0),
        unique_cloners: Number(v.unique_cloners || 0),
      }));
  } else {
    const mm = new Map();
    for (const d of state.daily) {
      const ym = d.date.slice(0, 7);
      const cur = mm.get(ym) || { label: ym, views: 0, uniques: 0, clones: 0, unique_cloners: 0 };
      cur.views += d.views; cur.uniques += d.uniques; cur.clones += d.clones; cur.unique_cloners += d.unique_cloners;
      mm.set(ym, cur);
    }
    state.monthly = [...mm.values()].sort((a, b) => a.label.localeCompare(b.label));
  }

  const latestActive = [...state.daily].reverse().find((d) => d.views > 0 || d.clones > 0);
  state.selectedHeatDate = latestActive?.date || state.daily[state.daily.length - 1]?.date || null;
  state.compareRepos = [...state.repos]
    .sort((a, b) => b.views + b.clones * 0.1 - (a.views + a.clones * 0.1))
    .slice(0, 3)
    .map((r) => r.name);
}

/* ---------- Header & KPI Command Strip ---------- */
function formatGeneratedJst(iso) {
  if (!iso) return "-";
  try {
    return (
      new Intl.DateTimeFormat("ja-JP", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(iso)) + " JST"
    );
  } catch {
    return iso.replace("T", " ").slice(0, 16) + " UTC";
  }
}

function renderHeaderMeta() {
  const raw = state.raw;
  const owner = escapeHtml(raw.owner || "sc8z35a-collab");
  document.getElementById("header-meta").innerHTML = `
    <a href="https://github.com/${owner}" target="_blank" rel="noopener">@${owner}</a>
    <span class="sep">·</span>
    <span>記録開始 <strong class="mono">${escapeHtml(raw.tracking_since || "-")}</strong> (${fmtNum(state.daily.length)}日間)</span>
    <span class="sep">·</span>
    <span>対象 <strong class="mono">${fmtNum(state.repos.length)}</strong> リポジトリ</span>
    <span class="sep">·</span>
    <span>更新 <strong class="mono">${escapeHtml(formatGeneratedJst(raw.generated_at))}</strong></span>
  `;
}

function computeDelta(k) {
  const n = state.daily.length;
  if (n < 14) return { pct: null, cur: 0 };
  const cur = state.daily.slice(n - 7, n).reduce((s, d) => s + d[k], 0);
  const prev = state.daily.slice(n - 14, n - 7).reduce((s, d) => s + d[k], 0);
  if (prev === 0 && cur === 0) return { pct: 0, cur };
  if (prev === 0) return { pct: null, cur };
  return { pct: ((cur - prev) / prev) * 100, cur };
}

function ringSvg(ratio, cssColorVar) {
  const pct = Math.max(0.04, Math.min(1, ratio));
  const r = 10.5, c = 2 * Math.PI * r;
  return `<svg viewBox="0 0 28 28" width="28" height="28"><circle cx="14" cy="14" r="${r}" fill="none" stroke="var(--line)" stroke-width="2.6"/><circle cx="14" cy="14" r="${r}" fill="none" stroke="${cssColorVar}" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 14 14)"/></svg>`;
}

function animateCount(el, target) {
  if (prefersReducedMotion()) {
    el.textContent = fmtNum(target);
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / 520);
    el.textContent = fmtNum(Math.round(target * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(step);
    else el.textContent = fmtNum(target);
  };
  requestAnimationFrame(step);
}

function renderKpiCards(animate = false) {
  const t = state.raw.cumulative_total || {};
  const daysN = Math.max(state.daily.length, 1);
  const repoN = Math.max(state.repos.length, 1);
  const vActive = state.repos.filter((r) => r.views > 0).length;
  const cActive = state.repos.filter((r) => r.clones > 0).length;
  const vPerU = t.uniques ? (t.views / t.uniques).toFixed(1) : "0.0";
  const cPerU = t.unique_cloners ? (t.clones / t.unique_cloners).toFixed(1) : "0.0";

  const cards = [
    { key: "views", val: Number(t.views || 0), ring: vActive / repoN, left: `日平均 ${(Number(t.views || 0) / daysN).toFixed(1)}`, right: `閲覧 ${vActive}/${state.repos.length}` },
    { key: "uniques", val: Number(t.uniques || 0), ring: Math.min(1, Number(t.uniques || 0) / Math.max(Number(t.views || 1), 1)), left: `延べ · ${vPerU} v/人`, right: `日平均 ${(Number(t.uniques || 0) / daysN).toFixed(1)}` },
    { key: "clones", val: Number(t.clones || 0), ring: cActive / repoN, left: `日平均 ${fmtNum(Math.round(Number(t.clones || 0) / daysN))}`, right: `稼働 ${cActive}/${state.repos.length}` },
    { key: "unique_cloners", val: Number(t.unique_cloners || 0), ring: Math.min(1, Number(t.unique_cloners || 0) / Math.max(Number(t.clones || 1), 1)), left: `延べ · ${cPerU} c/人`, right: `日平均 ${fmtNum(Math.round(Number(t.unique_cloners || 0) / daysN))}` },
  ];

  const theme = getTheme();
  const sparkSlice = state.daily.slice(-30);
  for (const c of cards) {
    const el = document.querySelector(`.kpi-card[data-metric="${c.key}"]`);
    if (!el) continue;
    el.setAttribute("aria-pressed", String(state.activeMetric === c.key));
    const valEl = el.querySelector(".kpi-value");
    if (animate) animateCount(valEl, c.val);
    else valEl.textContent = fmtNum(c.val);

    const delta = computeDelta(c.key);
    const badge = el.querySelector(".delta-badge");
    if (delta.pct === null) {
      badge.className = "delta-badge flat";
      badge.textContent = `7日 ${fmtCompact(delta.cur)}`;
    } else if (delta.pct > 0.5) {
      badge.className = "delta-badge up";
      badge.textContent = `▲ +${delta.pct.toFixed(0)}% (7d)`;
    } else if (delta.pct < -0.5) {
      badge.className = "delta-badge down";
      badge.textContent = `▼ ${delta.pct.toFixed(0)}% (7d)`;
    } else {
      badge.className = "delta-badge flat";
      badge.textContent = `±0% (7d)`;
    }

    el.querySelector(".kpi-ring").innerHTML = ringSvg(c.ring, `var(${METRICS[c.key].cssVar})`);
    el.querySelector(".kpi-meta-left").textContent = c.left;
    el.querySelector(".kpi-meta-right").textContent = c.right;
    drawSparkline(el.querySelector(".kpi-spark"), sparkSlice.map((d) => d[c.key]), theme.series[c.key]);
  }
}

/* ---------- Hero Chart Coordination ---------- */
function getHeroDays() {
  if (state.zoomRange) return state.daily.filter((d) => d.date >= state.zoomRange[0] && d.date <= state.zoomRange[1]);
  return state.heroRange === "all" ? state.daily : state.daily.slice(-Number(state.heroRange));
}

function updateHeroChart(animate = false) {
  const days = getHeroDays();
  const ordered = [...state.heroSeries];
  const idx = ordered.indexOf(state.activeMetric);
  if (idx > 0) {
    ordered.splice(idx, 1);
    ordered.unshift(state.activeMetric);
  }
  heroChart.setConfig({
    days,
    activeSeries: ordered,
    mode: state.heroMode,
    showMA: state.heroShowMA,
    normalize: state.heroNormalize,
    dayTopRepos: state.dayTopRepos,
    animate,
  });

  const pk = ordered[0] || "views";
  let total = 0, peakVal = -1, peakDate = "-", activeDays = 0;
  for (const d of days) {
    const v = d[pk] || 0;
    total += v;
    if (v > 0) activeDays++;
    if (v > peakVal) { peakVal = v; peakDate = d.date; }
  }
  const avg = days.length ? total / days.length : 0;
  document.getElementById("stat-period-label").textContent = `期間合計 (${METRICS[pk].label})`;
  document.getElementById("stat-period-total").textContent = fmtNum(total);
  document.getElementById("stat-period-avg").textContent = avg >= 10 ? fmtNum(Math.round(avg)) : avg.toFixed(1);
  document.getElementById("stat-period-peak").textContent = peakVal >= 0 ? `${fmtNum(peakVal)} (${peakDate.slice(5)})` : "-";
  document.getElementById("stat-period-active").textContent = `${activeDays} / ${days.length}日`;
  document.getElementById("btn-reset-zoom").hidden = !state.zoomRange;

  document.querySelectorAll(".series-pill[data-series]").forEach((b) => b.setAttribute("aria-pressed", String(state.heroSeries.includes(b.dataset.series))));
  document.querySelectorAll("[data-chart-mode]").forEach((b) => b.setAttribute("aria-pressed", String(state.heroMode === b.dataset.chartMode)));
  document.querySelectorAll("[data-range]").forEach((b) => b.setAttribute("aria-pressed", String(!state.zoomRange && state.heroRange === b.dataset.range)));
  document.getElementById("toggle-ma")?.setAttribute("aria-pressed", String(state.heroShowMA));
  document.getElementById("toggle-norm")?.setAttribute("aria-pressed", String(state.heroNormalize));
}

/* ---------- Heatmap, Composition Donut & Weekday Rhythm ---------- */
function populateHeatmapYears() {
  const sel = document.getElementById("heatmap-year");
  const years = state.yearly.map((y) => y.label).reverse();
  sel.innerHTML = `<option value="">直近推移</option>` + years.map((y) => `<option value="${escapeHtml(y)}">${escapeHtml(y)}年</option>`).join("");
  sel.hidden = years.length <= 1;
}

function updateHeatmap() {
  const m = METRICS[state.activeMetric];
  const theme = getTheme();
  const base = theme.series[state.activeMetric];
  document.getElementById("heatmap-metric-label").textContent = `${m.label} (${m.jp})`;
  const alphas = [0, 0.30, 0.54, 0.78, 0.98];
  document.querySelectorAll("#heat-legend .heat-swatch").forEach((el, i) => {
    el.style.background =
      i === 0
        ? (theme.isDark ? "rgba(255,255,255,0.07)" : "rgba(15,22,29,0.075)")
        : `color-mix(in srgb, ${base} ${Math.round(alphas[i] * 100)}%, transparent)`;
  });
  heatmapChart.setData({ dailyList: state.daily, metric: state.activeMetric, selectedDate: state.selectedHeatDate, year: state.heatmapYear || null });
  renderDaySpotlight();
}

function renderDaySpotlight() {
  const dt = state.selectedHeatDate;
  const titleEl = document.getElementById("spotlight-date");
  const totalEl = document.getElementById("spotlight-total");
  const chipsEl = document.getElementById("spotlight-chips");
  if (!dt) return;
  const day = state.dailyMap.get(dt);
  const m = METRICS[state.activeMetric];
  titleEl.textContent = `${formatDateWithWeekday(dt)} の上位リポジトリ`;
  totalEl.textContent = `${m.label}: ${fmtNum(day?.[state.activeMetric] || 0)}`;
  const list = state.dayTopRepos.get(dt)?.[state.activeMetric] || [];
  chipsEl.innerHTML = list.length
    ? list.slice(0, 6).map((x) => `<button type="button" class="day-chip" data-open-repo="${escapeHtml(x.name)}"><span>${escapeHtml(x.short)}</span><strong>${fmtNum(x.val)}</strong></button>`).join("")
    : `<span class="empty-inline">この日は ${escapeHtml(m.label)} の記録がありません</span>`;
}

function updateCompositionAndWeekday(animateDonut = false) {
  const key = state.activeMetric;
  const m = METRICS[key];
  const theme = getTheme();
  const total = Number(state.raw.cumulative_total?.[key] || 0);

  const sorted = [...state.repos].filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key]);
  const top5 = sorted.slice(0, 5);
  const restVal = sorted.slice(5).reduce((s, r) => s + r[key], 0);
  const pool = [theme.series.views, theme.series.clones, theme.series.uniques, theme.series.unique_cloners, theme.isDark ? "#a3e635" : "#4d7c0f"];
  const primary = theme.series[key];
  const colors = [primary, ...pool.filter((c) => c !== primary)];

  donutSlices = top5.map((r, i) => ({ label: r.short, repoName: r.name, value: r[key], color: colors[i % colors.length] }));
  if (restVal > 0) {
    donutSlices.push({ label: `その他 (${sorted.length - 5}件)`, repoName: null, value: restVal, color: theme.isDark ? "#3b4758" : "#cbd5e1" });
  }
  donutChart.setSlices(donutSlices, animateDonut);
  updateDonutCenter(-1, total, m.label);

  document.getElementById("donut-legend").innerHTML = donutSlices
    .map((s, i) => `<button type="button" class="donut-legend-item" data-slice="${i}" ${s.repoName ? `data-repo="${escapeHtml(s.repoName)}"` : ""}><span class="swatch-dot" style="background:${s.color}"></span><span class="donut-legend-name">${escapeHtml(s.label)}</span><span class="donut-legend-pct">${total ? ((s.value / total) * 100).toFixed(1) : "0.0"}%</span></button>`)
    .join("");

  const sums = new Float64Array(7), cnts = new Float64Array(7);
  for (const d of state.daily) {
    const [y, mo, da] = d.date.split("-").map(Number);
    const wd = new Date(Date.UTC(y, mo - 1, da)).getUTCDay();
    sums[wd] += d[key]; cnts[wd] += 1;
  }
  const avgs = [1, 2, 3, 4, 5, 6, 0].map((wd) => ({ wd, label: JP_WEEKDAYS[wd], avg: cnts[wd] ? sums[wd] / cnts[wd] : 0 }));
  let peak = avgs[0];
  for (const a of avgs) if (a.avg > peak.avg) peak = a;
  document.getElementById("weekday-peak-note").textContent =
    peak.avg > 0 ? `ピーク: ${peak.label}曜 (平均 ${peak.avg >= 10 ? fmtNum(Math.round(peak.avg)) : peak.avg.toFixed(1)})` : "データ集計中";
  weekdayChart.setData({ avgs, metric: key });
}

function updateDonutCenter(idx, fallbackTotal, fallbackLabel) {
  const total = fallbackTotal ?? Number(state.raw?.cumulative_total?.[state.activeMetric] || 0);
  const label = fallbackLabel ?? METRICS[state.activeMetric].label;
  const vEl = document.getElementById("donut-center-val");
  const lEl = document.getElementById("donut-center-label");
  if (idx >= 0 && donutSlices[idx]) {
    const s = donutSlices[idx];
    vEl.textContent = `${total ? ((s.value / total) * 100).toFixed(1) : "0.0"}%`;
    lEl.textContent = `${s.label} (${fmtNum(s.value)})`;
  } else {
    vEl.textContent = fmtCompact(total);
    lEl.textContent = `${label} 合計`;
  }
  document.querySelectorAll("#donut-legend .donut-legend-item").forEach((el, i) => el.classList.toggle("active", i === idx));
}

/* ---------- Top Impact (Bars ⇄ Treemap ⇄ Bubble Matrix) & Multi-Repo Comparison ---------- */
function updateTopVisual() {
  const key = state.activeMetric;
  const m = METRICS[key];
  document.getElementById("leaderboard-metric-label").textContent =
    state.topViewMode === "bubble" ? "Views × Clones (全アクティブ)" : `${m.label} (${m.jp})`;
  document.querySelectorAll("[data-top-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.topView === state.topViewMode)));
  const total = Number(state.raw.cumulative_total?.[key] || 1);
  const items = [...state.repos]
    .filter((r) => r[key] > 0)
    .sort((a, b) => b[key] - a[key])
    .slice(0, 18)
    .map((r) => ({ ...r, val: r[key] }));
  topVisual.setData({ items, allRepos: state.repos, metric: key, total, viewMode: state.topViewMode });
}

function updateComparison() {
  const key = state.activeMetric;
  const theme = getTheme();
  const recentMap = state.raw.repo_recent_daily || {};
  const dates = state.daily.slice(-30).map((d) => d.date);
  const series = state.compareRepos.map((fullName, idx) => {
    const r = state.repoMap.get(fullName);
    const rd = recentMap[fullName] || {};
    return {
      name: fullName,
      short: r?.short || fullName,
      color: theme.comparePalette[idx % theme.comparePalette.length],
      values: dates.map((dt) => Number(rd[dt]?.[key] || 0)),
    };
  });
  document.getElementById("compare-chips").innerHTML = series.length
    ? series.map((s) => `<span class="compare-chip"><span class="swatch-dot" style="background:${s.color}"></span><span>${escapeHtml(s.short)}</span><button type="button" data-uncompare="${escapeHtml(s.name)}" aria-label="${escapeHtml(s.short)} を比較から外す">×</button></span>`).join("")
    : `<span class="empty-inline">比較中のリポジトリはありません（最大5件まで選択可）</span>`;
  for (const [name, tr] of rowElements.entries()) {
    const cb = tr.querySelector(".cmp-check");
    if (cb) cb.checked = state.compareRepos.includes(name);
  }
  compareChart.setData({ dates, series, metric: key });
}

function toggleCompareRepo(fullName) {
  const idx = state.compareRepos.indexOf(fullName);
  if (idx >= 0) state.compareRepos.splice(idx, 1);
  else {
    if (state.compareRepos.length >= 5) state.compareRepos.shift();
    state.compareRepos.push(fullName);
  }
  updateComparison();
}

/* ---------- Macro Archive ---------- */
function updateMacroArchive() {
  const rows = state.macroGranularity === "monthly" ? state.monthly : state.yearly;
  document.querySelectorAll("[data-macro]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.macro === state.macroGranularity)));
  macroChart.setData({ rows, metric: state.activeMetric });
  document.getElementById("macro-period-th").textContent = state.macroGranularity === "monthly" ? "年月" : "年";
  document.querySelector("#macro-table tbody").innerHTML = [...rows]
    .reverse()
    .map((r) => `<tr><td class="col-left mono">${escapeHtml(r.label)}</td><td class="mono">${fmtNum(r.views)}</td><td class="mono">${fmtNum(r.uniques)}</td><td class="mono">${fmtNum(r.clones)}</td><td class="mono">${fmtNum(r.unique_cloners)}</td></tr>`)
    .join("");
}

/* ---------- Accessible Sortable Table (In-Place moveBefore Reordering) ---------- */
function buildRepoTableOnce() {
  const tbody = document.querySelector("#repos-table tbody");
  tbody.textContent = "";
  rowElements.clear();
  const maxV = Math.max(...state.repos.map((r) => r.views), 1);
  const maxC = Math.max(...state.repos.map((r) => r.clones), 1);
  const frag = document.createDocumentFragment();

  for (const r of state.repos) {
    const tr = document.createElement("tr");
    tr.dataset.name = r.name;
    const hasRecentV = r.spark14Views.some((v) => v > 0);
    const hasRecentC = r.spark14Clones.some((v) => v > 0);
    const sparkSvg = hasRecentV
      ? buildRowSparkSvg(r.spark14Views, "var(--c-views)")
      : hasRecentC
      ? buildRowSparkSvg(r.spark14Clones, "var(--c-clones)")
      : buildRowSparkSvg(r.spark14Views, "var(--muted)");

    const metaParts = [];
    if (r.language) metaParts.push(`<span><span class="lang-dot"></span>${escapeHtml(r.language)}</span>`);
    if (r.stars > 0) metaParts.push(`<span class="mono">★ ${fmtNum(r.stars)}</span>`);

    tr.innerHTML = `
      <td class="col-cmp"><input type="checkbox" class="cmp-check" aria-label="${escapeHtml(r.short)} を比較対象に追加" ${state.compareRepos.includes(r.name) ? "checked" : ""}></td>
      <td class="col-left" data-value="${escapeHtml(r.short)}"><div class="repo-cell"><div class="repo-name-row"><a class="repo-link" href="https://github.com/${encodeURI(r.name)}" target="_blank" rel="noopener">${escapeHtml(r.short)}</a></div>${metaParts.length ? `<div class="repo-sub-tags">${metaParts.join("")}</div>` : ""}</div></td>
      <td class="hide-mobile" data-value="${r.recent7Total}">${sparkSvg}</td>
      <td class="metric-bar-cell" data-value="${r.views}"><div class="metric-bar-bg"><span class="metric-bar-fill views" style="width:${Math.round((r.views / maxV) * 100)}%"></span><span class="metric-bar-num">${fmtNum(r.views)}</span></div></td>
      <td class="mono" data-value="${r.uniques}">${fmtNum(r.uniques)}</td>
      <td class="metric-bar-cell" data-value="${r.clones}"><div class="metric-bar-bg"><span class="metric-bar-fill clones" style="width:${Math.round((r.clones / maxC) * 100)}%"></span><span class="metric-bar-num">${fmtNum(r.clones)}</span></div></td>
      <td class="mono hide-mobile" data-value="${r.unique_cloners}">${fmtNum(r.unique_cloners)}</td>
      <td data-value="${r.recent7Total}"><span class="momentum-pill${r.recent7Total > 0 ? " active" : ""}">${r.recent7Total > 0 ? `+${fmtCompact(r.recent7Total)}` : "0"}</span></td>
      <td class="mono hide-mobile" data-value="${r.days_recorded}">${fmtNum(r.days_recorded)}</td>
      <td class="mono hide-mobile" data-value="${escapeHtml(r.first_seen)}">${escapeHtml(r.first_seen || "-")}</td>
    `;
    rowElements.set(r.name, tr);
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
  const setF = (id, lbl, n) => { const el = document.getElementById(id); if (el) el.textContent = `${lbl} (${n})`; };
  setF("filter-all", "すべて", state.repos.length);
  setF("filter-views", "閲覧あり", state.repos.filter((r) => r.views > 0).length);
  setF("filter-clones", "クローンあり", state.repos.filter((r) => r.clones > 0).length);
  setF("filter-recent", "直近7日稼働", state.repos.filter((r) => r.recent7Total > 0).length);
  applySortAndFilter(false);
}

function applySortAndFilter(announce = false) {
  const table = document.getElementById("repos-table");
  const tbody = table.tBodies[0];
  const factor = state.sortDir === "ascending" ? 1 : -1;
  const key = state.sortKey;
  const sorted = [...state.repos].sort((a, b) => {
    if (key === "short" || key === "first_seen") return factor * collator.compare(a[key] || "", b[key] || "");
    const d = (a[key] || 0) - (b[key] || 0);
    return d !== 0 ? factor * d : collator.compare(a.short, b.short);
  });

  const q = state.searchQuery.trim().toLowerCase();
  const useMoveBefore = typeof tbody.moveBefore === "function";
  let visible = 0;

  for (const r of sorted) {
    const tr = rowElements.get(r.name);
    if (!tr) continue;
    let match = true;
    if (state.filter === "views" && r.views <= 0) match = false;
    else if (state.filter === "clones" && r.clones <= 0) match = false;
    else if (state.filter === "recent" && r.recent7Total <= 0) match = false;
    if (match && q && !`${r.name} ${r.language || ""} ${r.description || ""}`.toLowerCase().includes(q)) match = false;
    tr.classList.toggle("is-hidden", !match);
    if (match) visible++;
    if (useMoveBefore) tbody.moveBefore(tr, null);
    else tbody.appendChild(tr);
  }

  for (const th of table.tHead.rows[0].cells) {
    if (th.dataset.sortKey === key) th.setAttribute("aria-sort", state.sortDir);
    else th.removeAttribute("aria-sort");
  }
  document.getElementById("repo-count-status").textContent = `${fmtNum(state.repos.length)}件中 ${fmtNum(visible)}件を表示`;
  if (announce) {
    const th = [...table.tHead.rows[0].cells].find((c) => c.dataset.sortKey === key);
    document.getElementById("table-sort-status").textContent = `${th?.textContent?.trim() || key}で${state.sortDir === "ascending" ? "昇順" : "降順"}に並び替えました（${visible}件表示）`;
  }
}

function handleTableSort(button) {
  const th = button.closest("th");
  const key = th?.dataset.sortKey;
  if (!key) return;
  if (state.sortKey === key) state.sortDir = state.sortDir === "ascending" ? "descending" : "ascending";
  else { state.sortKey = key; state.sortDir = th.dataset.type === "string" ? "ascending" : "descending"; }
  applySortAndFilter(true);
}

/* ---------- Native Repository Detail <dialog> ---------- */
function openRepoDialog(fullName) {
  const repo = state.repoMap.get(fullName);
  if (!repo) return;
  state.dialogRepo = fullName;
  state.dialogMetric = state.activeMetric;

  const dialog = document.getElementById("repo-dialog");
  document.getElementById("dialog-repo-title").textContent = repo.short;
  const parts = [escapeHtml(repo.name), `計測開始 ${escapeHtml(repo.first_seen || "-")}`, `記録 ${fmtNum(repo.days_recorded)}日`];
  if (repo.language) parts.push(escapeHtml(repo.language));
  if (repo.stars > 0) parts.push(`★ ${fmtNum(repo.stars)}`);
  document.getElementById("dialog-repo-meta").innerHTML = parts.join(" · ");
  document.getElementById("dialog-gh-link").href = `https://github.com/${encodeURI(repo.name)}`;

  const cmpBtn = document.getElementById("dialog-compare-btn");
  const syncCmp = () => { cmpBtn.textContent = state.compareRepos.includes(repo.name) ? "比較中 ✓" : "比較に追加"; };
  syncCmp();
  cmpBtn.onclick = () => { toggleCompareRepo(repo.name); syncCmp(); };

  const totals = state.raw.cumulative_total || {};
  document.getElementById("dialog-kpis").innerHTML = METRIC_ORDER.map((k) => {
    const pct = totals[k] ? `${((repo[k] / totals[k]) * 100).toFixed(1)}%` : "0.0%";
    return `<div class="dialog-kpi"><div class="dialog-kpi-label"><span class="swatch-dot" style="background:var(${METRICS[k].cssVar})"></span>${escapeHtml(METRICS[k].label)}</div><div class="dialog-kpi-val">${fmtNum(repo[k])}</div><div class="dialog-kpi-sub">全体の ${pct}</div></div>`;
  }).join("");

  const years = Object.entries(repo.yearly || {}).sort(([a], [b]) => b.localeCompare(a));
  document.querySelector("#dialog-yearly-table tbody").innerHTML =
    years.map(([y, v]) => `<tr><td class="col-left mono">${escapeHtml(y)}</td><td class="mono">${fmtNum(v.views)}</td><td class="mono">${fmtNum(v.uniques)}</td><td class="mono">${fmtNum(v.clones)}</td></tr>`).join("") ||
    '<tr><td colspan="4" class="col-left">データなし</td></tr>';

  const rd = (state.raw.repo_recent_daily || {})[fullName] || {};
  document.querySelector("#dialog-recent-table tbody").innerHTML = state.daily
    .slice(-14)
    .map((d) => d.date)
    .reverse()
    .map((dt) => {
      const v = rd[dt] || {};
      return `<tr><td class="col-left mono">${escapeHtml(dt)}</td><td class="mono">${fmtNum(v.views)}</td><td class="mono">${fmtNum(v.uniques)}</td><td class="mono">${fmtNum(v.clones)}</td></tr>`;
    })
    .join("");

  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => updateDialogChart());
}

function updateDialogChart() {
  if (!state.dialogRepo) return;
  const rd = (state.raw.repo_recent_daily || {})[state.dialogRepo] || {};
  const days = state.daily.slice(-state.dialogRange).map((d) => {
    const v = rd[d.date] || {};
    return { date: d.date, views: Number(v.views || 0), uniques: Number(v.uniques || 0), clones: Number(v.clones || 0), unique_cloners: Number(v.unique_cloners || 0) };
  });
  document.querySelectorAll("[data-dialog-metric]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.dialogMetric === state.dialogMetric)));
  document.querySelectorAll("[data-dialog-range]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.dialogRange) === state.dialogRange)));
  detailChart.setData({ days, metric: state.dialogMetric });
}

/* ---------- Export Helpers ---------- */
function getVisibleRepos() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.repos.filter((r) => {
    if (state.filter === "views" && r.views <= 0) return false;
    if (state.filter === "clones" && r.clones <= 0) return false;
    if (state.filter === "recent" && r.recent7Total <= 0) return false;
    return !q || `${r.name} ${r.language || ""} ${r.description || ""}`.toLowerCase().includes(q);
  });
}

function downloadBlob(content, filename, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCsv() {
  const rows = getVisibleRepos();
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [
    ["repository", "views", "uniques", "clones", "unique_cloners", "recent_7d_total", "days_recorded", "first_seen", "last_seen", "language", "stars"].join(","),
    ...rows.map((r) => [r.name, r.views, r.uniques, r.clones, r.unique_cloners, r.recent7Total, r.days_recorded, r.first_seen, r.last_seen, r.language || "", r.stars].map(esc).join(",")),
  ];
  downloadBlob("\uFEFF" + lines.join("\n"), `github-traffic-repos-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8");
}

function exportJson() {
  const rows = getVisibleRepos();
  downloadBlob(JSON.stringify({ exported_at: new Date().toISOString(), count: rows.length, repositories: rows }, null, 2), `github-traffic-repos-${new Date().toISOString().slice(0, 10)}.json`, "application/json");
}

/* ---------- Global Metric Focus & Redraw ---------- */
function setActiveMetric(metricKey) {
  if (!METRICS[metricKey]) return;
  state.activeMetric = metricKey;
  document.documentElement.style.setProperty("--active-accent", `var(${METRICS[metricKey].cssVar})`);
  if (!state.heroSeries.includes(metricKey)) state.heroSeries = [metricKey, ...state.heroSeries.slice(0, 1)];
  renderKpiCards(false);
  updateHeroChart(false);
  updateHeatmap();
  updateCompositionAndWeekday(true);
  updateTopVisual();
  updateComparison();
  updateMacroArchive();
}

function redrawAllCharts() {
  if (!state.raw) return;
  invalidateThemeCache();
  renderKpiCards(false);
  heroChart?.render(false);
  updateHeatmap();
  updateCompositionAndWeekday(false);
  topVisual?.render();
  updateComparison();
  macroChart?.render();
  if (document.getElementById("repo-dialog")?.open) detailChart?.render();
}

const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ---------- Bootstrap ---------- */
async function init() {
  const toggleTheme = initThemeToggle();

  heroChart = new HeroTelemetryChart(
    document.getElementById("main-chart"),
    document.getElementById("main-chart-stage"),
    document.getElementById("main-chart-tooltip"),
    {
      onBrush(lo, hi, finalized) {
        const slice = getHeroDays().slice(lo, hi + 1);
        if (!slice.length) return;
        const pk = state.heroSeries[0] || "views";
        const sum = slice.reduce((s, d) => s + (d[pk] || 0), 0);
        state.pendingBrush = { loDate: slice[0].date, hiDate: slice[slice.length - 1].date };
        document.getElementById("brush-text").textContent = `選択 ${slice[0].date.slice(5)}〜${slice[slice.length - 1].date.slice(5)} (${slice.length}日): ${METRICS[pk].label} 合計 ${fmtNum(sum)} / 平均 ${(sum / slice.length).toFixed(1)}`;
        document.getElementById("brush-banner").classList.add("visible");
        if (finalized) document.getElementById("btn-apply-zoom").hidden = false;
      },
      onBrushClear() {
        state.pendingBrush = null;
        document.getElementById("brush-banner").classList.remove("visible");
      },
      onSelectDate(dateIso) {
        state.selectedHeatDate = dateIso;
        updateHeatmap();
      },
    }
  );
  heatmapChart = new ActivityHeatmap(document.getElementById("heatmap-canvas"), document.getElementById("heatmap-stage"), document.getElementById("heatmap-tooltip"), (dt) => { state.selectedHeatDate = dt; renderDaySpotlight(); });
  donutChart = new CompositionDonut(document.getElementById("donut-canvas"), (i) => updateDonutCenter(i), (repo) => openRepoDialog(repo));
  weekdayChart = new WeekdayRhythmChart(document.getElementById("weekday-canvas"));
  topVisual = new TopReposVisual(document.getElementById("top-bars-canvas"), document.getElementById("top-bars-stage"), document.getElementById("top-bars-tooltip"), (repo) => openRepoDialog(repo));
  compareChart = new MultiRepoCompareChart(document.getElementById("compare-canvas"), document.getElementById("compare-stage"), document.getElementById("compare-tooltip"));
  macroChart = new MacroArchiveChart(document.getElementById("macro-canvas"), document.getElementById("macro-stage"), document.getElementById("macro-tooltip"));
  detailChart = new RepoDetailChart(document.getElementById("dialog-chart-canvas"), document.getElementById("dialog-chart-stage"), document.getElementById("dialog-chart-tooltip"));

  const repoDialog = document.getElementById("repo-dialog");
  const shortcutsDialog = document.getElementById("shortcuts-dialog");
  enhanceDialog(repoDialog);
  enhanceDialog(shortcutsDialog);
  document.getElementById("dialog-close-btn")?.addEventListener("click", () => closeTopLayerDialog(repoDialog));
  document.getElementById("shortcuts-open-btn")?.addEventListener("click", () => shortcutsDialog.showModal());
  document.getElementById("shortcuts-close-btn")?.addEventListener("click", () => closeTopLayerDialog(shortcutsDialog));

  document.querySelectorAll(".kpi-card[data-metric]").forEach((c) => c.addEventListener("click", () => setActiveMetric(c.dataset.metric)));
  document.querySelectorAll(".series-pill[data-series]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const s = btn.dataset.series;
      const has = state.heroSeries.includes(s);
      if (has && state.heroSeries.length === 1) return;
      if (has) state.heroSeries = state.heroSeries.filter((x) => x !== s);
      else {
        state.heroSeries = [s, ...state.heroSeries];
        state.activeMetric = s;
        document.documentElement.style.setProperty("--active-accent", `var(${METRICS[s].cssVar})`);
        renderKpiCards(false);
      }
      updateHeroChart(false);
    })
  );
  document.querySelectorAll("[data-chart-mode]").forEach((b) => b.addEventListener("click", () => { state.heroMode = b.dataset.chartMode; updateHeroChart(true); }));
  document.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => { state.zoomRange = state.pendingBrush = null; document.getElementById("brush-banner").classList.remove("visible"); state.heroRange = b.dataset.range; updateHeroChart(true); }));
  document.getElementById("toggle-ma")?.addEventListener("click", () => { state.heroShowMA = !state.heroShowMA; updateHeroChart(false); });
  document.getElementById("toggle-norm")?.addEventListener("click", () => { state.heroNormalize = !state.heroNormalize; updateHeroChart(false); });
  document.getElementById("btn-apply-zoom")?.addEventListener("click", () => { if (!state.pendingBrush) return; state.zoomRange = [state.pendingBrush.loDate, state.pendingBrush.hiDate]; state.pendingBrush = null; document.getElementById("brush-banner").classList.remove("visible"); updateHeroChart(true); });
  document.getElementById("btn-clear-brush")?.addEventListener("click", () => { state.pendingBrush = null; document.getElementById("brush-banner").classList.remove("visible"); heroChart.clearBrush(); });
  document.getElementById("btn-reset-zoom")?.addEventListener("click", () => { state.zoomRange = null; updateHeroChart(true); });
  document.getElementById("btn-export-png")?.addEventListener("click", () => {
    const days = getHeroDays();
    heroChart.exportPng({ title: `GitHub Traffic Analytics — ${state.raw?.owner || ""}`, subtitle: `${days[0]?.date || ""} ~ ${days[days.length - 1]?.date || ""} · ${state.heroSeries.map((k) => METRICS[k].label).join(" / ")}` });
  });

  document.getElementById("heatmap-year")?.addEventListener("change", (e) => { state.heatmapYear = e.target.value; updateHeatmap(); });
  document.getElementById("spotlight-chips")?.addEventListener("click", (e) => { const b = e.target.closest("[data-open-repo]"); if (b) openRepoDialog(b.dataset.openRepo); });

  const donutLegend = document.getElementById("donut-legend");
  donutLegend?.addEventListener("pointerover", (e) => { const it = e.target.closest("[data-slice]"); if (it) { const i = Number(it.dataset.slice); donutChart.setHighlight(i); updateDonutCenter(i); } });
  donutLegend?.addEventListener("pointerleave", () => { donutChart.setHighlight(-1); updateDonutCenter(-1); });
  donutLegend?.addEventListener("click", (e) => { const it = e.target.closest("[data-repo]"); if (it?.dataset.repo) openRepoDialog(it.dataset.repo); });

  document.querySelectorAll("[data-top-view]").forEach((b) => b.addEventListener("click", () => { state.topViewMode = b.dataset.topView; updateTopVisual(); }));
  document.getElementById("compare-chips")?.addEventListener("click", (e) => { const b = e.target.closest("[data-uncompare]"); if (b) toggleCompareRepo(b.dataset.uncompare); });
  document.getElementById("btn-compare-top3")?.addEventListener("click", () => { state.compareRepos = [...state.repos].sort((a, b) => b[state.activeMetric] - a[state.activeMetric]).slice(0, 3).map((r) => r.name); updateComparison(); });
  document.getElementById("btn-compare-clear")?.addEventListener("click", () => { state.compareRepos = []; updateComparison(); });
  document.querySelectorAll("[data-macro]").forEach((b) => b.addEventListener("click", () => { state.macroGranularity = b.dataset.macro; updateMacroArchive(); }));

  const reposTable = document.getElementById("repos-table");
  reposTable.addEventListener("command", (e) => { if (e.command === "--sort") handleTableSort(e.source); });
  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    for (const btn of reposTable.tHead.querySelectorAll('button[command="--sort"]')) btn.addEventListener("click", () => handleTableSort(btn));
  }
  reposTable.tBodies[0].addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const cb = e.target.closest(".cmp-check");
    if (cb) { const tr = cb.closest("tr[data-name]"); if (tr) toggleCompareRepo(tr.dataset.name); return; }
    const tr = e.target.closest("tr[data-name]");
    if (tr) openRepoDialog(tr.dataset.name);
  });

  const searchInput = document.getElementById("repo-search");
  searchInput?.addEventListener("input", debounce(() => { state.searchQuery = searchInput.value; applySortAndFilter(false); }, 110));
  document.querySelectorAll(".filter-pill[data-filter]").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll(".filter-pill[data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.filter === state.filter)));
      applySortAndFilter(false);
    })
  );
  document.getElementById("btn-export-csv")?.addEventListener("click", exportCsv);
  document.getElementById("btn-export-csv-top")?.addEventListener("click", exportCsv);
  document.getElementById("btn-export-json")?.addEventListener("click", exportJson);
  document.querySelectorAll("[data-dialog-metric]").forEach((b) => b.addEventListener("click", () => { state.dialogMetric = b.dataset.dialogMetric; updateDialogChart(); }));
  document.querySelectorAll("[data-dialog-range]").forEach((b) => b.addEventListener("click", () => { state.dialogRange = Number(b.dataset.dialogRange); updateDialogChart(); }));

  document.addEventListener("keydown", (e) => {
    const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
    if (e.key === "Escape" && document.activeElement === searchInput) {
      searchInput.value = state.searchQuery = "";
      applySortAndFilter(false);
      searchInput.blur();
      return;
    }
    if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "/") { e.preventDefault(); searchInput?.focus(); }
    else if (e.key === "1") setActiveMetric("views");
    else if (e.key === "2") setActiveMetric("uniques");
    else if (e.key === "3") setActiveMetric("clones");
    else if (e.key === "4") setActiveMetric("unique_cloners");
    else if (e.key === "t" || e.key === "T") toggleTheme();
    else if (e.key === "?") { shortcutsDialog.open ? closeTopLayerDialog(shortcutsDialog) : shortcutsDialog.showModal(); }
  });

  let rRaf = 0;
  const ro = new ResizeObserver(() => {
    if (rRaf) cancelAnimationFrame(rRaf);
    rRaf = requestAnimationFrame(() => { rRaf = 0; redrawAllCharts(); });
  });
  for (const id of ["main-chart-stage", "heatmap-stage", "weekday-stage", "top-bars-stage", "compare-stage", "macro-stage", "dialog-chart-stage"]) {
    const el = document.getElementById(id);
    if (el) ro.observe(el);
  }

  try {
    const res = await fetch("data.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    indexData(await res.json());
    renderHeaderMeta();
    populateHeatmapYears();
    renderKpiCards(true);
    updateHeroChart(true);
    updateHeatmap();
    updateCompositionAndWeekday(true);
    updateTopVisual();
    buildRepoTableOnce();
    updateComparison();
    updateMacroArchive();
  } catch {
    const banner = document.getElementById("error-banner");
    banner.textContent = "data.json を読み込めませんでした（初回収集の完了後にグラフと一覧が表示されます）。";
    banner.classList.add("visible");
    document.getElementById("header-meta").textContent = "データ待機中";
  }
}

init();
