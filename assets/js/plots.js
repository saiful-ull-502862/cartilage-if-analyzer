// Plotly figures: depth profile, 3D surface / heatmap, group comparison.
import { normalizeProfile, Y_MODES } from "./core/metrics.js";
import { smoothNaN } from "./core/util.js";

const Plotly = () => self.Plotly;
const CONFIG = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ["select2d", "lasso2d"] };
// 2D graphs: click a title, axis title or legend entry to edit it; drag the legend to move it.
const EDIT_CONFIG = { ...CONFIG, edits: { titleText: true, axisTitleText: true, legendText: true, legendPosition: true } };

export function hexA(hex, a) {
  const h = hex.replace("#", ""); const n = parseInt(h.length === 3 ? h.split("").map(c => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function legendLayout(pos, fs, custom = null) {
  const base = { bgcolor: "rgba(255,255,255,0.85)", bordercolor: "#e2e8f0", borderwidth: 1, font: { size: Math.max(8, fs - 1) } };
  const m = { l: 70, r: 24, t: 48, b: 58 };
  switch (pos) {
    case "custom": return { showlegend: true, legend: { ...base, x: custom?.x ?? 0.99, y: custom?.y ?? 0.99, xanchor: custom?.xanchor ?? "auto", yanchor: custom?.yanchor ?? "auto" }, margin: { ...m, r: (custom?.x ?? 0) > 1 ? 180 : m.r } };
    case "hidden": return { showlegend: false, margin: m };
    case "top-left": return { showlegend: true, legend: { ...base, x: 0.01, y: 0.99, xanchor: "left", yanchor: "top" }, margin: m };
    case "bottom-right": return { showlegend: true, legend: { ...base, x: 0.99, y: 0.02, xanchor: "right", yanchor: "bottom" }, margin: m };
    case "bottom-left": return { showlegend: true, legend: { ...base, x: 0.01, y: 0.02, xanchor: "left", yanchor: "bottom" }, margin: m };
    case "outside-right": return { showlegend: true, legend: { ...base, x: 1.02, y: 1, xanchor: "left", yanchor: "top" }, margin: { ...m, r: 160 } };
    case "outside-top": return { showlegend: true, legend: { ...base, orientation: "h", x: 0.5, y: 1.02, xanchor: "center", yanchor: "bottom" }, margin: { ...m, t: 84 } };
    default: return { showlegend: true, legend: { ...base, x: 0.99, y: 0.99, xanchor: "right", yanchor: "top" }, margin: m };
  }
}

export function xAxisLabel(xMode, calibrated) {
  if (xMode === "pct") return "Depth (% of cartilage thickness)";
  if (xMode === "frac") return "Normalized depth (0 = surface, 1 = deep boundary)";
  return calibrated ? "Depth from articular surface (µm)" : "Depth from articular surface (px, not calibrated)";
}

function range(lo, hi) { return lo == null && hi == null ? undefined : [lo, hi]; }

export function emptyPlot(el, msg) {
  Plotly().react(el, [], {
    margin: { l: 60, r: 20, t: 30, b: 50 }, xaxis: { visible: false }, yaxis: { visible: false },
    annotations: [{ text: msg, showarrow: false, font: { color: "#94a3b8", size: 14 }, x: 0.5, y: 0.5, xref: "paper", yref: "paper" }],
    paper_bgcolor: "#fff", plot_bgcolor: "#fff",
  }, CONFIG);
}

/** Profile figure for one sample. */
export function drawProfile(el, result, metrics, P) {
  if (!result || !result.profileUm.x.length) { emptyPlot(el, result ? "No depth bin has enough pixels" : "Open an image and draw a region of interest"); return null; }
  const prof = P.xMode === "um" ? result.profileUm : result.profileNorm;
  const ref = { bg: result.background ? result.background.mean : 0, I0: metrics.I0, peak: metrics.peak };
  const yMode = P.yMode;
  const np = normalizeProfile(prof, yMode, ref);
  const xs = np.x.map(v => P.xMode === "pct" ? 100 * v : v);
  const sm = smoothNaN(np.y, P.smooth);
  const log = P.yScale === "log";
  const clean = (arr) => arr.map(v => (log && !(v > 0)) ? null : (Number.isNaN(v) ? null : v));
  const color = P.color, fs = P.fontSize;
  const unit = P.xMode === "um" ? (result.calibrated ? "µm" : "px") : P.xMode === "pct" ? "%" : "";
  const hx = `%{x:.${P.xMode === "frac" ? 3 : 1}f} ${unit}`;
  const traces = [], names = P.names || {};
  if (P.showSD) {
    const base = P.showSmooth ? sm : np.y;
    const lo = base.map((v, i) => v - np.sd[i]), hi = base.map((v, i) => v + np.sd[i]);
    traces.push({ x: xs, y: clean(lo), mode: "lines", line: { width: 0 }, name: "SD band, lower edge", hoverinfo: "skip", showlegend: false });
    traces.push({ x: xs, y: clean(hi), mode: "lines", line: { width: 0 }, fill: "tonexty", fillcolor: hexA(color, 0.14), name: names.sd || "± SD (pixels)", meta: "sd", hoverinfo: "skip" });
  }
  const lw = P.lineWidth || 2.6;
  if (P.showMean) traces.push({ x: xs, y: clean(np.y), mode: "lines", name: names.mean || "Mean", meta: "mean", line: { color: hexA(color, P.showSmooth ? 0.45 : 1), width: P.showSmooth ? Math.max(0.6, lw * 0.42) : lw },
    customdata: np.n, hovertemplate: `${hx}<br>y = %{y:.3f}<br>n = %{customdata} px<extra>mean</extra>` });
  if (P.showSmooth) traces.push({ x: xs, y: clean(sm), mode: "lines", name: names.smooth || `Smoothed (σ = ${P.smooth} bins)`, meta: "smooth", line: { color, width: lw },
    hovertemplate: `${hx}<br>y = %{y:.3f}<extra>smoothed</extra>` });

  const shapes = [], annotations = [];
  if (P.showMarkers && P.xMode === "um") {
    const mk = [["half-max", metrics.halfMaxDepth, "#2563eb"], ["1/e", metrics.eDepth, "#7c3aed"], ["LOD", metrics.lodDepth, "#64748b"]];
    for (const [name, d, c] of mk) if (d != null) {
      shapes.push({ type: "line", x0: d, x1: d, yref: "paper", y0: 0, y1: 1, line: { color: c, width: 1.2, dash: "dot" } });
      annotations.push({ x: d, yref: "paper", y: 1, text: name, showarrow: false, yanchor: "bottom", font: { size: fs - 2, color: c } });
    }
  }
  const lg = legendLayout(P.legend, fs, P.legendXY);
  const layout = {
    title: { text: P.title, font: { size: fs + 2 } },
    font: { family: P.font, size: fs, color: "#0f172a" },
    ...lg,
    xaxis: { title: { text: P.xLabel || xAxisLabel(P.xMode, result.calibrated) }, showgrid: P.grid, gridcolor: "#e2e8f0", zeroline: false,
      range: range(P.xMin ?? (P.xMax != null ? 0 : null), P.xMax), autorange: P.xMin == null && P.xMax == null, ticks: "outside", showline: true, linecolor: "#334155" },
    yaxis: { title: { text: P.yLabel || Y_MODES[yMode].axis }, showgrid: P.grid, gridcolor: "#e2e8f0", zeroline: false, type: log ? "log" : "linear",
      range: log ? undefined : range(P.yMin, P.yMax), autorange: log || (P.yMin == null && P.yMax == null), ticks: "outside", showline: true, linecolor: "#334155" },
    shapes, annotations,
    paper_bgcolor: "#fff", plot_bgcolor: "#fff", hovermode: "x unified",
  };
  if (!layout.xaxis.autorange && layout.xaxis.range && layout.xaxis.range[1] == null) layout.xaxis.range[1] = xs[xs.length - 1];
  if (!layout.yaxis.autorange && layout.yaxis.range) {
    const fin = np.y.filter(v => Number.isFinite(v));
    if (layout.yaxis.range[0] == null) layout.yaxis.range[0] = Math.min(0, ...fin);
    if (layout.yaxis.range[1] == null) layout.yaxis.range[1] = Math.max(...fin) * 1.05;
  }
  Plotly().react(el, traces, layout, EDIT_CONFIG);
  return { x: xs, y: np.y, sd: np.sd, n: np.n, smoothed: sm };
}

/** 3D surface or heatmap. Returns the plotted grid for export. */
export function draw3D(el, result, P) {
  const m = result && result.matrix3D;
  if (!m) { emptyPlot(el, result ? "Computing…" : "Open an image and draw a region of interest"); return null; }
  const { nLat, nDep, latStepUm, depStepUm } = m;
  let Z = [];
  for (let d = 0; d < nDep; d++) Z.push(Array.from(m.Z.subarray(d * nLat, (d + 1) * nLat)));
  // trim trailing empty depth rows
  while (Z.length && Z[Z.length - 1].every(v => Number.isNaN(v))) Z.pop();
  if (P.sigma > 0) {
    Z = Z.map(row => Array.from(smoothNaN(row, P.sigma)));
    for (let c = 0; c < nLat; c++) {
      const col = smoothNaN(Z.map(r => r[c]), P.sigma);
      Z.forEach((r, i) => { r[c] = col[i]; });
    }
  }
  const bg = result.background ? result.background.mean : 0;
  let zLabel = "Intensity (a.u.)";
  if (P.zMode === "bgsub") { Z = Z.map(r => r.map(v => v - bg)); zLabel = "Intensity − background"; }
  if (P.zMode === "minmax") {
    let lo = Infinity, hi = -Infinity; for (const r of Z) for (const v of r) if (!Number.isNaN(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    Z = Z.map(r => r.map(v => (v - lo) / ((hi - lo) || 1))); zLabel = "Normalized intensity (0–1)";
  }
  const u = result.calibrated ? "µm" : "px";
  const X = Array.from({ length: nLat }, (_, i) => (i + 0.5) * latStepUm);
  const Y = Z.map((_, i) => (i + 0.5) * depStepUm);
  const Zp = Z.map(r => r.map(v => Number.isNaN(v) ? null : v));
  const heat = P.type === "heatmap";
  const trace = { type: heat ? "heatmap" : "surface", x: X, y: Y, z: Zp, colorscale: P.cmap, showscale: P.cbar,
    colorbar: { title: { text: zLabel } }, hovertemplate: `lateral %{x:.0f} ${u}<br>depth %{y:.0f} ${u}<br>I = %{z:.2f}<extra></extra>` };
  if (!heat) { trace.lighting = { ambient: 0.65, diffuse: 0.5, specular: 0.15, roughness: 0.6 }; trace.contours = { z: { show: false } }; }
  const axes = { x: { title: { text: `Lateral position (${u})` } }, y: { title: { text: `Depth from surface (${u})` }, autorange: P.invert ? "reversed" : true }, z: { title: { text: zLabel } } };
  const layout = { margin: heat ? { l: 70, r: 20, t: 20, b: 60 } : { l: 0, r: 0, t: 10, b: 0 }, paper_bgcolor: "#fff", font: { family: "Arial", size: 12 } };
  if (heat) { layout.xaxis = axes.x; layout.yaxis = axes.y; }
  else layout.scene = { xaxis: axes.x, yaxis: axes.y, zaxis: axes.z, aspectmode: "manual", aspectratio: { x: 1.5, y: 1.2, z: P.zAspect },
    camera: { eye: { x: 1.5, y: -1.6, z: 1.0 } } };
  Plotly().react(el, [trace], layout, CONFIG);
  return { X, Y, Z, zLabel, unit: u };
}

export const GROUP_COLORS = ["#dc2626", "#2563eb", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#be185d", "#4d7c0f", "#475569", "#a16207"];
// Colour-blind-safe sample colours (Okabe–Ito, then Tol); after 12 samples the line style changes too.
export const SAMPLE_COLORS = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#D55E00", "#56B4E9", "#000000", "#882255", "#44AA99", "#999933", "#AA4499", "#6699CC"];
export const SAMPLE_DASHES = ["solid", "dash", "dot", "dashdot"];

/** Shared layout for the comparison graph; C = S.cmp (style + ranges). */
function compareLayout(C, xLabel, yLabel, nLegend) {
  const fs = C.fontSize || 12;
  const pos = C.legend || (nLegend > 6 ? "outside-right" : "top-right");
  const lg = legendLayout(pos, fs, C.legendXY);
  const rng = (lo, hi) => lo == null && hi == null ? undefined : [lo ?? 0, hi];
  const layout = {
    title: C.title ? { text: C.title, font: { size: fs + 2 } } : undefined,
    font: { family: C.font || "Arial", size: fs, color: "#0f172a" }, ...lg,
    margin: { ...lg.margin, t: C.title ? 48 : (lg.margin.t > 48 ? lg.margin.t : 20) },
    xaxis: { title: { text: C.xLabel || xLabel }, ticks: "outside", showline: true, linecolor: "#334155", gridcolor: "#e2e8f0", showgrid: C.grid !== false, zeroline: false },
    yaxis: { title: { text: C.yLabel || yLabel }, ticks: "outside", showline: true, linecolor: "#334155", gridcolor: "#e2e8f0", showgrid: C.grid !== false, zeroline: false },
    paper_bgcolor: "#fff", plot_bgcolor: "#fff", hovermode: "closest",
  };
  const xr = rng(C.xMin, C.xMax), yr = rng(C.yMin, C.yMax);
  if (xr) { layout.xaxis.range = xr; layout.xaxis.autorange = false; }
  if (yr) { layout.yaxis.range = yr; layout.yaxis.autorange = false; }
  return layout;
}
const fillRange = (el, layout) => {      // an open-ended range ("from 0, max auto") needs the data's far end
  for (const ax of ["xaxis", "yaxis"]) {
    const r = layout[ax].range; if (!r || r[1] != null) continue;
    let hi = -Infinity; for (const t of el.data || []) for (const v of (ax === "xaxis" ? t.x : t.y) || []) if (v != null && v > hi) hi = v;
    r[1] = Number.isFinite(hi) ? hi * (ax === "yaxis" ? 1.05 : 1) : 1;
  }
};

function quietRange(el, layout) {      // programmatic range: do not feed it back as a user zoom
  fillRange(el, layout);
  const upd = {};
  if (layout.xaxis.range) upd["xaxis.range"] = layout.xaxis.range;
  if (layout.yaxis.range) upd["yaxis.range"] = layout.yaxis.range;
  el._silent = true;
  Promise.resolve(Plotly().relayout(el, upd)).finally(() => { el._silent = false; });
}

/** One coloured line per sample: samples = [{key, name, group, color, dash, x, y}] */
export function drawSampleCompare(el, samples, C, xLabel, yLabel) {
  if (!samples.length) { emptyPlot(el, "Add samples to the batch to compare them"); return; }
  const lw = C.lineWidth || 2.2;
  const traces = samples.map(smp => ({
    x: smp.x, y: smp.y.map(v => Number.isNaN(v) ? null : v), mode: "lines", meta: smp.key,
    line: { color: smp.color, width: lw, dash: smp.dash },
    name: smp.label || (smp.group && smp.group !== smp.name ? `${smp.name} · ${smp.group}` : smp.name),
    hovertemplate: `${smp.name}<br>%{x:.1f}, %{y:.3f}<extra></extra>`,
  }));
  const layout = compareLayout(C, xLabel, yLabel, samples.length);
  Plotly().react(el, traces, layout, EDIT_CONFIG);
  if (layout.xaxis.range || layout.yaxis.range) quietRange(el, layout);
}

/** Group comparison: series = [{group, color, x, mean, band, samples:[{name, x, y}]}] */
export function drawCompare(el, series, C, xLabel, yLabel) {
  if (!series.length) { emptyPlot(el, "Add samples to the batch to compare groups"); return; }
  const lw = C.lineWidth || 2.6, labels = C.groupLabels || {};
  const traces = [];
  for (const s of series) {
    const gname = labels[s.group] || `${s.group} (n = ${s.samples.length})`;
    if (C.showSamples) for (const smp of s.samples) traces.push({ x: smp.x, y: smp.y.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { color: hexA(s.color, 0.3), width: Math.max(0.6, lw * 0.4) },
      name: smp.name, legendgroup: s.group, showlegend: false, hovertemplate: `${smp.name}<br>%{x:.1f}, %{y:.3f}<extra></extra>` });
    if (C.band !== "none") {
      const lo = s.mean.map((v, i) => v - s.band[i]), hi = s.mean.map((v, i) => v + s.band[i]);
      traces.push({ x: s.x, y: lo.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { width: 0 }, name: `${gname} − ${C.band === "sem" ? "SEM" : "SD"}`, legendgroup: s.group, showlegend: false, hoverinfo: "skip" });
      traces.push({ x: s.x, y: hi.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { width: 0 }, fill: "tonexty", fillcolor: hexA(s.color, 0.16), name: `${gname} + ${C.band === "sem" ? "SEM" : "SD"}`, legendgroup: s.group, showlegend: false, hoverinfo: "skip" });
    }
    traces.push({ x: s.x, y: s.mean.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { color: s.color, width: lw }, name: gname, meta: "group:" + s.group, legendgroup: s.group,
      hovertemplate: `${s.group}<br>%{x:.1f}, %{y:.3f}<extra></extra>` });
  }
  const layout = compareLayout(C, xLabel, yLabel, series.length);
  Plotly().react(el, traces, layout, EDIT_CONFIG);
  if (layout.xaxis.range || layout.yaxis.range) quietRange(el, layout);
}

/**
 * Edits made on the graph itself (titles, axis titles, legend text and position, zoom) are written
 * back into the settings object, so they stick and reach every export. map = { title, xLabel, yLabel,
 * legend, legendXY, xMin, xMax, yMin, yMax } (property names in `target`); onName(meta, name).
 */
export function watchEdits(el, target, onChange, onName) {
  if (el._watching) return; el._watching = true;
  const r = (v) => +(+v).toPrecision(4);
  el.on("plotly_relayout", (ev) => {
    if (el._silent) return;
    let changed = false;
    const set = (k, v) => { if (target[k] !== v) { target[k] = v; changed = true; } };
    if ("title.text" in ev) set("title", ev["title.text"]);
    if ("xaxis.title.text" in ev) set("xLabel", ev["xaxis.title.text"]);
    if ("yaxis.title.text" in ev) set("yLabel", ev["yaxis.title.text"]);
    if ("legend.x" in ev || "legend.y" in ev) { set("legend", "custom"); target.legendXY = { x: ev["legend.x"] ?? el.layout.legend.x, y: ev["legend.y"] ?? el.layout.legend.y, xanchor: el.layout.legend.xanchor, yanchor: el.layout.legend.yanchor }; changed = true; }
    if ("xaxis.range[0]" in ev) { set("xMin", r(ev["xaxis.range[0]"])); set("xMax", r(ev["xaxis.range[1]"])); }
    if ("yaxis.range[0]" in ev) { set("yMin", r(ev["yaxis.range[0]"])); set("yMax", r(ev["yaxis.range[1]"])); }
    if (ev["xaxis.autorange"]) { set("xMin", null); set("xMax", null); }
    if (ev["yaxis.autorange"]) { set("yMin", null); set("yMax", null); }
    if (changed) onChange();
  });
  el.on("plotly_restyle", (ev) => {
    if (!ev || !ev[0] || !("name" in ev[0])) return;
    const idx = ev[1] || [];
    idx.forEach((i, k) => { const t = el.data[i]; const nm = Array.isArray(ev[0].name) ? ev[0].name[k] : ev[0].name; if (t && t.meta) onName(t.meta, nm); });
  });
}

/** What the graph shows right now, as traces for the Excel export (+ figure properties for its chart). */
export function graphForExport(el, ranges = {}) {
  const L = el.layout || {}, traces = [];
  let lastColor = "#444444";
  for (const t of el.data || []) {
    if (t.visible === "legendonly" || t.visible === false || !t.x) continue;
    const isBand = t.line && t.line.width === 0;
    const color = isBand ? (t.fillcolor || lastColor) : (t.line && t.line.color) || lastColor;
    if (!isBand) lastColor = color;
    traces.push({ name: t.name || "series", x: Array.from(t.x, v => v == null ? NaN : +v), y: Array.from(t.y, v => v == null ? NaN : +v),
      color: isBand ? lastColor : color, dash: isBand ? "dot" : (t.line && t.line.dash) || "solid", width: isBand ? 0.75 : (t.line && t.line.width) || 2,
      alpha: isBand ? 0.6 : (/rgba\([^)]*,\s*0?\.\d+\)/.test(color) ? +/,\s*(0?\.\d+)\)/.exec(color)[1] : 1), legend: t.showlegend !== false });
  }
  const txt = (o) => o && (o.text ?? o) || "";
  // only limits the person set are passed on; otherwise Excel picks tidy ticks itself
  const ax = (a, lo, hi) => ({ min: lo ?? undefined, max: hi ?? undefined, log: !!(a && a.type === "log") });
  const lp = L.showlegend === false ? "none" : (L.legend && L.legend.x > 1 ? "r" : L.legend && L.legend.y > 1 ? "t" : "r");
  return { traces, fig: { title: txt(L.title), xTitle: txt(L.xaxis && L.xaxis.title), yTitle: txt(L.yaxis && L.yaxis.title), font: (L.font && L.font.family) || "Arial",
    fontSize: Math.round(((L.font && L.font.size) || 12) * 0.9), legend: lp, grid: !(L.yaxis && L.yaxis.showgrid === false), x: ax(L.xaxis, ranges.xMin, ranges.xMax), y: ax(L.yaxis, ranges.yMin, ranges.yMax) } };
}

export function downloadPlot(el, fmt, name, E) {
  const pxW = Math.round(E.wMm / 25.4 * 96), pxH = Math.round(E.hMm / 25.4 * 96);
  return Plotly().downloadImage(el, { format: fmt, filename: name, width: pxW, height: pxH, scale: fmt === "svg" ? 1 : E.dpi / 96 });
}
