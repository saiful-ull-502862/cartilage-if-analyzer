// Plotly figures: depth profile, 3D surface / heatmap, group comparison.
import { normalizeProfile, Y_MODES } from "./core/metrics.js";
import { smoothNaN } from "./core/util.js";

const Plotly = () => self.Plotly;
const CONFIG = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ["select2d", "lasso2d"] };

export function hexA(hex, a) {
  const h = hex.replace("#", ""); const n = parseInt(h.length === 3 ? h.split("").map(c => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function legendLayout(pos, fs) {
  const base = { bgcolor: "rgba(255,255,255,0.85)", bordercolor: "#e2e8f0", borderwidth: 1, font: { size: Math.max(8, fs - 1) } };
  const m = { l: 70, r: 24, t: 48, b: 58 };
  switch (pos) {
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
  const traces = [];
  if (P.showSD) {
    const base = P.showSmooth ? sm : np.y;
    const lo = base.map((v, i) => v - np.sd[i]), hi = base.map((v, i) => v + np.sd[i]);
    traces.push({ x: xs, y: clean(lo), mode: "lines", line: { width: 0 }, hoverinfo: "skip", showlegend: false });
    traces.push({ x: xs, y: clean(hi), mode: "lines", line: { width: 0 }, fill: "tonexty", fillcolor: hexA(color, 0.14), name: "± SD (pixels)", hoverinfo: "skip" });
  }
  if (P.showMean) traces.push({ x: xs, y: clean(np.y), mode: "lines", name: "Mean", line: { color: hexA(color, P.showSmooth ? 0.45 : 1), width: P.showSmooth ? 1.1 : 2.4 },
    customdata: np.n, hovertemplate: `${hx}<br>y = %{y:.3f}<br>n = %{customdata} px<extra>mean</extra>` });
  if (P.showSmooth) traces.push({ x: xs, y: clean(sm), mode: "lines", name: `Smoothed (σ = ${P.smooth} bins)`, line: { color, width: 2.6 },
    hovertemplate: `${hx}<br>y = %{y:.3f}<extra>smoothed</extra>` });

  const shapes = [], annotations = [];
  if (P.showMarkers && P.xMode === "um") {
    const mk = [["half-max", metrics.halfMaxDepth, "#2563eb"], ["1/e", metrics.eDepth, "#7c3aed"], ["LOD", metrics.lodDepth, "#64748b"]];
    for (const [name, d, c] of mk) if (d != null) {
      shapes.push({ type: "line", x0: d, x1: d, yref: "paper", y0: 0, y1: 1, line: { color: c, width: 1.2, dash: "dot" } });
      annotations.push({ x: d, yref: "paper", y: 1, text: name, showarrow: false, yanchor: "bottom", font: { size: fs - 2, color: c } });
    }
  }
  const lg = legendLayout(P.legend, fs);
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
  Plotly().react(el, traces, layout, CONFIG);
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

/** One coloured line per sample: samples = [{name, group, color, dash, x, y}] */
export function drawSampleCompare(el, samples, P, xLabel, yLabel) {
  if (!samples.length) { emptyPlot(el, "Add samples to the batch to compare them"); return; }
  const traces = samples.map(smp => ({
    x: smp.x, y: smp.y.map(v => Number.isNaN(v) ? null : v), mode: "lines",
    line: { color: smp.color, width: 2.2, dash: smp.dash },
    name: smp.group && smp.group !== smp.name ? `${smp.name} · ${smp.group}` : smp.name,
    hovertemplate: `${smp.name}<br>%{x:.1f}, %{y:.3f}<extra></extra>`,
  }));
  const many = samples.length > 6;
  Plotly().react(el, traces, {
    font: { family: "Arial", size: 12 }, margin: { l: 70, r: many ? 220 : 20, t: 20, b: 58 },
    xaxis: { title: { text: xLabel }, ticks: "outside", showline: true, linecolor: "#334155", gridcolor: "#e2e8f0", range: P.xMax != null ? [0, P.xMax] : undefined },
    yaxis: { title: { text: yLabel }, ticks: "outside", showline: true, linecolor: "#334155", gridcolor: "#e2e8f0", zeroline: false },
    legend: many ? { x: 1.02, y: 1, xanchor: "left", yanchor: "top", font: { size: 11 } }
      : { x: 0.99, y: 0.99, xanchor: "right", yanchor: "top", bgcolor: "rgba(255,255,255,.85)", bordercolor: "#e2e8f0", borderwidth: 1 },
    paper_bgcolor: "#fff", plot_bgcolor: "#fff", hovermode: "closest",
  }, CONFIG);
}

/** Group comparison: series = [{group, color, x, mean, band, samples:[{name, x, y}]}] */
export function drawCompare(el, series, P, xLabel, yLabel) {
  if (!series.length) { emptyPlot(el, "Add samples to the batch to compare groups"); return; }
  const traces = [];
  for (const s of series) {
    if (P.showSamples) for (const smp of s.samples) traces.push({ x: smp.x, y: smp.y.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { color: hexA(s.color, 0.3), width: 1 },
      name: smp.name, legendgroup: s.group, showlegend: false, hovertemplate: `${smp.name}<br>%{x:.1f}, %{y:.3f}<extra></extra>` });
    if (P.band !== "none") {
      const lo = s.mean.map((v, i) => v - s.band[i]), hi = s.mean.map((v, i) => v + s.band[i]);
      traces.push({ x: s.x, y: lo.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { width: 0 }, legendgroup: s.group, showlegend: false, hoverinfo: "skip" });
      traces.push({ x: s.x, y: hi.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { width: 0 }, fill: "tonexty", fillcolor: hexA(s.color, 0.16), legendgroup: s.group, showlegend: false, hoverinfo: "skip" });
    }
    traces.push({ x: s.x, y: s.mean.map(v => Number.isNaN(v) ? null : v), mode: "lines", line: { color: s.color, width: 2.6 }, name: `${s.group} (n = ${s.samples.length})`, legendgroup: s.group,
      hovertemplate: `${s.group}<br>%{x:.1f}, %{y:.3f}<extra></extra>` });
  }
  Plotly().react(el, traces, {
    font: { family: "Arial", size: 12 }, margin: { l: 70, r: 20, t: 20, b: 58 },
    xaxis: { title: { text: xLabel }, ticks: "outside", showline: true, linecolor: "#334155", gridcolor: "#e2e8f0", range: P.xMax != null ? [0, P.xMax] : undefined },
    yaxis: { title: { text: yLabel }, ticks: "outside", showline: true, linecolor: "#334155", gridcolor: "#e2e8f0", zeroline: false },
    legend: { x: 0.99, y: 0.99, xanchor: "right", yanchor: "top", bgcolor: "rgba(255,255,255,.85)", bordercolor: "#e2e8f0", borderwidth: 1 },
    paper_bgcolor: "#fff", plot_bgcolor: "#fff", hovermode: "closest",
  }, CONFIG);
}

export function downloadPlot(el, fmt, name, E) {
  const pxW = Math.round(E.wMm / 25.4 * 96), pxH = Math.round(E.hMm / 25.4 * 96);
  return Plotly().downloadImage(el, { format: fmt, filename: name, width: pxW, height: pxH, scale: fmt === "svg" ? 1 : E.dpi / 96 });
}
