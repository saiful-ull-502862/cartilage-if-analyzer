// Settings model: defaults, persistence, and two-way binding to [data-s] controls.

export const APP_VERSION = "2.2.0";

export const DEFAULTS = {
  signalChannel: 0, displayGain: 1,
  surface: { mode: "auto", channel: "signal", autoThreshold: true, threshold: 40, smoothSigma: 15 },
  depthMode: "normal",
  window: { startUm: 0, endUm: null, scaleMax: null },
  mask: { mode: "geometric", channel: 2, autoThreshold: true, threshold: 30 },
  bg: { mode: "auto", value: 0 },
  binUm: null, minPixelsPerBin: 20, excludeWhite: true,
  view: { overlay: true, contours: false },
  plot: {
    yMode: "minmax", xMode: "um", yScale: "linear", xMin: null, xMax: null, yMin: null, yMax: null,
    showMean: true, showSmooth: true, showSD: true, showMarkers: false, smooth: 2,
    title: "Signal intensity vs depth from the articular surface", xLabel: "", yLabel: "",
    font: "Arial", fontSize: 12, color: "#dc2626", legend: "top-right", grid: true,
    lineWidth: 2.6, names: {}, legendXY: null,
  },
  metrics: { surfaceUm: 10, zones: "20, 60", timeH: null },
  export: { wMm: 160, hMm: 100, dpi: 300 },
  p3: { type: "surface", cmap: "Inferno", zMode: "bgsub", latBin: 4, depBin: null, sigma: 1, zAspect: 0.6, cbar: true, invert: true },
  batch: { roiMode: "auto", calMode: "image" },
  cmp: { xMode: "pct", yMode: "surface", band: "sd", showSamples: true, xMax: null, colorBy: "auto",
    title: "", xLabel: "", yLabel: "", font: "Arial", fontSize: 12, lineWidth: 2.4, legend: "", legendXY: null, grid: true,
    xMin: null, yMin: null, yMax: null, groupLabels: {} },
};

const KEY = "cartilage-if-analyzer.settings.v2";

export const clone = (o) => JSON.parse(JSON.stringify(o));
function deepMerge(base, over) {
  if (!over || typeof over !== "object") return base;
  for (const k of Object.keys(base)) {
    if (!(k in over)) continue;
    // maps with free keys (series names, group labels) are taken over whole
    if (base[k] && typeof base[k] === "object" && !Array.isArray(base[k]) && Object.keys(base[k]).length) deepMerge(base[k], over[k]);
    else base[k] = over[k];
  }
  return base;
}
export function loadSettings() {
  const s = clone(DEFAULTS);
  try { deepMerge(s, JSON.parse(localStorage.getItem(KEY) || "null")); } catch { /* private mode etc. */ }
  return s;
}
let saveT = 0;
export function saveSettings(s) {
  clearTimeout(saveT);
  saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { } }, 300);
}
export function mergeInto(target, src) { return deepMerge(target, src); }

export const getPath = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
export function setPath(o, p, v) { const ks = p.split("."); const last = ks.pop(); const t = ks.reduce((a, k) => (a[k] ??= {}), o); t[last] = v; }

function readControl(el) {
  const t = el.dataset.type;
  if (el.type === "checkbox") return el.checked;
  if (el.type === "radio") return el.value;
  const v = el.value;
  if (t === "num" || t === "int") { if (v === "" || v == null) return null; const n = t === "int" ? parseInt(v, 10) : parseFloat(v); return Number.isFinite(n) ? n : null; }
  return v;
}
export function writeControl(el, v) {
  if (el.type === "checkbox") el.checked = !!v;
  else if (el.type === "radio") el.checked = String(v) === el.value;
  else el.value = v == null ? "" : String(v);
}

/** Bind every [data-s] control. onChange(path, value, effect, el) is called after the model changes. */
export function bindControls(root, S, onChange) {
  const els = [...root.querySelectorAll("[data-s]")];
  for (const el of els) {
    const ev = el.type === "range" || el.type === "number" || el.type === "text" || el.type === "color" ? "input" : "change";
    el.addEventListener(ev, () => {
      if (el.type === "radio" && !el.checked) return;
      const v = readControl(el);
      setPath(S, el.dataset.s, v);
      showOutputs(root, S, el.dataset.s);
      saveSettings(S);
      onChange(el.dataset.s, v, el.dataset.effect, el);
    });
  }
  return els;
}
export function syncControls(root, S) {
  for (const el of root.querySelectorAll("[data-s]")) writeControl(el, getPath(S, el.dataset.s));
  showOutputs(root, S);
}
export function showOutputs(root, S, path = null) {
  for (const o of root.querySelectorAll("output[data-for]")) {
    if (path && o.dataset.for !== path) continue;
    const v = getPath(S, o.dataset.for);
    o.textContent = v == null ? "auto" : typeof v === "number" ? (Number.isInteger(v) ? v : v.toFixed(v < 10 ? 2 : 1)) : v;
  }
}
