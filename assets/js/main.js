// Application wiring: state, analysis requests, UI updates, exports, sessions, undo.
import { APP_VERSION, DEFAULTS, loadSettings, saveSettings, bindControls, syncControls, showOutputs, getPath, setPath, clone, mergeInto, writeControl } from "./settings.js";
import { decodeFile, makeDisplayRGBA } from "./decode.js";
import { detectScaleBar } from "./core/calibration.js";
import { computeMetrics, Y_MODES, normalizeProfile } from "./core/metrics.js";
import { LABEL } from "./core/analysis.js";
import { Viewer, TOOLS, fmtDepth } from "./viewer.js";
import { drawProfile, draw3D, emptyPlot, downloadPlot, xAxisLabel, watchEdits, graphForExport } from "./plots.js";
import { makeXlsx, makeCsv, download, graphSheets } from "./xlsx.js";
import { initBatch } from "./batch.js";
import { makeDemoImage } from "./demo.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ------------------------------------------------------------------ state
const S = loadSettings();
const A = {                                   // application (non-persisted) state
  img: null, file: null, displayCanvas: null, displayRGBA: null,
  cal: { umPerPx: null, source: null, bar: null, lengthUm: 500 },
  ann: emptyAnn(),
  result: null, metrics: null, plotted: null, plotted3D: null,
  tab: "profile", batchCurrentId: null,
  history: [], future: [],
};
function emptyAnn() { return { roi: null, exclusions: [], surfaceLine: null, deepLine: null, bgRegion: null }; }
$("#app-version").textContent = `v${APP_VERSION}`;

// ------------------------------------------------------------------ worker
const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
let reqId = 0, busy = false, pending = false, lastSent = 0;
const waiters = new Map();
worker.onmessage = (ev) => {
  const m = ev.data;
  if (waiters.has(m.id)) { const w = waiters.get(m.id); waiters.delete(m.id); m.type === "error" ? w.reject(new Error(m.message)) : w.resolve(m); return; }
  if (m.type === "result" && m.id === lastSent) onResult(m.result);
  if (m.type === "error" && m.id === lastSent) { banner("analysis-error", `<b>Analysis failed:</b> ${esc(m.message)}`, "error"); }
  busy = false; $("#busy").hidden = true;
  if (pending) { pending = false; runAnalysis(); }
};
function call(msg) { const id = ++reqId; return new Promise((resolve, reject) => { waiters.set(id, { resolve, reject }); worker.postMessage({ ...msg, id }); }); }

let schedT = 0;
function scheduleAnalysis(delay = 40) { clearTimeout(schedT); schedT = setTimeout(runAnalysis, delay); }
function runAnalysis() {
  if (!A.img || !A.ann.roi || roiTooSmall(A.ann.roi)) { clearResult(); return; }
  if (busy) { pending = true; return; }
  busy = true; lastSent = ++reqId;
  setTimeout(() => { if (busy) $("#busy").hidden = false; }, 250);
  clearBanner("analysis-error");
  worker.postMessage({ type: "analyze", id: lastSent, params: buildParams(S, A.ann, A.cal.umPerPx, A.tab === "3d") });
}
function roiTooSmall(r) { return r.type === "rect" ? (r.w < 3 || r.h < 3) : r.points.length < 3; }

export function buildParams(s, ann, umPerPx, want3D = false) {
  return {
    roi: ann.roi, exclusions: ann.exclusions, signalChannel: s.signalChannel, umPerPx,
    surface: {
      mode: s.surface.mode, channel: s.surface.channel === "signal" ? s.signalChannel : +s.surface.channel,
      threshold: s.surface.autoThreshold ? null : s.surface.threshold, smoothSigma: s.surface.smoothSigma, line: ann.surfaceLine,
    },
    deepLine: ann.deepLine, depthMode: s.depthMode,
    window: { startUm: s.window.startUm || 0, endUm: s.window.endUm },
    mask: { mode: s.mask.mode, channel: s.mask.channel, threshold: s.mask.autoThreshold ? null : s.mask.threshold, closeRadius: 3 },
    excludeWhite: s.excludeWhite, binUm: s.binUm, minPixelsPerBin: s.minPixelsPerBin || 1,
    background: { mode: s.bg.mode, value: s.bg.value, region: ann.bgRegion },
    want3D, latBinPx: s.p3.latBin || 4, depBinUm: s.p3.depBin,
  };
}
export function metricOpts(s, result) {
  const zones = String(s.metrics.zones || "").split(/[,;\s]+/).map(Number).filter(v => v > 0 && v < 100).sort((a, b) => a - b);
  return { bg: result.background, surfaceUm: s.metrics.surfaceUm ?? 10, zones: zones.length ? zones : [20, 60], timeH: s.metrics.timeH, smoothBins: 2 };
}

// ------------------------------------------------------------------ viewer
const viewer = new Viewer($("#view-canvas"), {
  getAnn: () => A.ann, getResult: () => A.result, getCal: () => A.cal,
  surfaceManual: () => S.surface.mode === "manual",
  onAnnChange: (commit) => { updateRoiStatus(); scheduleAnalysis(commit ? 0 : 30); if (commit) pushHistory(); },
  onCursor: showCursor,
  onToolChange: (t) => {
    $("#tool-name").textContent = TOOLS[t].name; $("#tool-hint").textContent = TOOLS[t].hint;
    $$("[data-tool]").forEach(b => b.classList.toggle("active", b.dataset.tool === t && t !== "select"));
  },
  onCalPoints: (a, b) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    setCalibration(A.cal.lengthUm / len, "two-point measurement", { kind: "manual", a, b, lengthPx: len });
    toast(`${len.toFixed(1)} px = ${A.cal.lengthUm} µm → ${(A.cal.lengthUm / len).toFixed(4)} µm/px`);
  },
  onPickEnd: (p) => {
    const r = A.result; if (!r) return toast("Draw a ROI first");
    const x = Math.floor(p.x) - r.box.x0, y = Math.floor(p.y) - r.box.y0;
    const d = x >= 0 && y >= 0 && x < r.box.w && y < r.box.h ? r.depthMap[y * r.box.w + x] : NaN;
    if (!Number.isFinite(d)) return toast("Click inside the ROI, below the articular surface");
    setWindow(S.window.startUm, Math.max((S.window.startUm || 0) + 1, Math.round(d)), true);
    toast(`End depth set to ${fmtDepth(Math.round(d), r.calibrated)}`);
  },
  onSurfaceDrawn: () => { if (S.surface.mode !== "manual") { S.surface.mode = "manual"; syncControls(document, S); saveSettings(S); } },
  onBgRegion: () => { if (S.bg.mode !== "region") { S.bg.mode = "region"; syncControls(document, S); saveSettings(S); } },
  onZoom: (s) => { $("#zoom-label").textContent = `${Math.round(s * 100)}%`; },
  toast,
});

function showCursor(p) {
  if (!p || !A.img) { $("#statusbar").textContent = A.img ? `${A.img.W} × ${A.img.H} px` : "—"; return; }
  const x = Math.floor(p.x), y = Math.floor(p.y), u = A.cal.umPerPx;
  const v = A.img.channels[Math.min(S.signalChannel, A.img.channels.length - 1)][y * A.img.W + x];
  let s = `x ${x}, y ${y} px`;
  if (u) s += `  (${(p.x * u).toFixed(0)}, ${(p.y * u).toFixed(0)} µm)`;
  s += `   ·   ${A.img.channelNames[S.signalChannel] || "signal"} = ${Number.isInteger(v) ? v : v?.toFixed(3)}`;
  const r = A.result;
  if (r) {
    const bx = x - r.box.x0, by = y - r.box.y0;
    if (bx >= 0 && by >= 0 && bx < r.box.w && by < r.box.h) {
      const d = r.depthMap[by * r.box.w + bx], lab = r.labels[by * r.box.w + bx];
      if (Number.isFinite(d)) s += `   ·   depth ${fmtDepth(d, r.calibrated)}`;
      s += `   ·   ${["outside ROI", "analysed", "beyond end / bone", "before start", "excluded", "slide (background)"][lab]}`;
    }
  }
  $("#statusbar").textContent = s;
}

// ------------------------------------------------------------------ settings binding
bindControls(document, S, (path, v, effect) => {
  updateDependentUI();
  if (path === "surface.mode" && v === "manual" && !A.ann.surfaceLine) viewer.setTool("surface");
  if (path === "bg.mode" && v === "region" && !A.ann.bgRegion) viewer.setTool("bg");
  switch (effect) {
    case "analyze": scheduleAnalysis(60); break;
    case "plot": redrawProfile(); break;
    case "metrics": recomputeMetrics(); break;
    case "plot3d": redraw3D(); break;
    case "display": rebuildDisplay(); break;
    case "render": viewer.showOverlay = S.view.overlay; viewer.requestRender(); break;
    case "overlay": buildOverlay(); break;
    case "compare": batch.render(); break;
  }
});
for (const sel of ["#sel-ymode", "#sel-cmp-ymode"]) $(sel).innerHTML = Object.entries(Y_MODES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
syncControls(document, S);
viewer.showOverlay = S.view.overlay;

function updateDependentUI() {
  $("#row-surface-thr").hidden = S.surface.autoThreshold || S.surface.mode !== "auto";
  $("#btn-draw-surface").hidden = S.surface.mode !== "manual";
  $("#mask-extra").hidden = S.mask.mode === "geometric";
  $("#sel-mask-ch").closest("label").hidden = S.mask.mode !== "channel";
  $("#rng-mask-thr").closest("label").hidden = S.mask.autoThreshold;
  const u = A.cal.umPerPx ? "µm" : "px";
  $$(".u").forEach(e => { e.textContent = u; });
}

// ------------------------------------------------------------------ image loading
$("#btn-open").onclick = $("#btn-open-2").onclick = () => $("#file-input").click();
$("#dropzone").onclick = () => $("#file-input").click();
$("#dropzone").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#file-input").click(); } };
$("#file-input").onchange = (e) => { const f = e.target.files[0]; if (f) openFile(f); e.target.value = ""; };
// Drop anywhere: without this, a file dropped outside the drop zone makes the browser leave the app.
window.addEventListener("dragover", e => { e.preventDefault(); $("#dropzone").classList.add("drag"); });
window.addEventListener("dragleave", e => { if (!e.relatedTarget) $("#dropzone").classList.remove("drag"); });
window.addEventListener("drop", e => {
  e.preventDefault(); $("#dropzone").classList.remove("drag");
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  if (A.tab === "batch") { batch.addFiles(files); return; }
  if (files.length > 1) toast(`Opened the first of ${files.length} files — use Batch & compare to analyse several at once`);
  openFile(files[0]);
});
$("#btn-demo").onclick = () => setImage(makeDemoImage(), null, { autoRoi: true });

export async function openFile(file, opts = {}) {
  $("#busy").textContent = "Decoding image…"; $("#busy").hidden = false;
  try {
    const img = await decodeFile(file);
    await setImage(img, file, opts);
  } catch (e) {
    console.error(e);
    banner("decode", `<b>Could not open ${esc(file.name)}:</b> ${esc(e.message)}`, "error");
  } finally { $("#busy").hidden = true; $("#busy").textContent = "Analysing…"; }
}

// ---- orientation: rotate / flip the decoded channels so the articular surface is on top
export function orientImage(img, ops) {
  let { W, H } = img, chans = img.channels;
  for (const op of ops) {
    const n = W * H, out = chans.map(c => new c.constructor(n));
    let W2 = W, H2 = H;
    if (op === "cw" || op === "ccw") { W2 = H; H2 = W; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let x2 = x, y2 = y;
      if (op === "cw") { x2 = H - 1 - y; y2 = x; }
      else if (op === "ccw") { x2 = y; y2 = W - 1 - x; }
      else if (op === "flipV") y2 = H - 1 - y;
      else if (op === "flipH") x2 = W - 1 - x;
      const s = y * W + x, d = y2 * W2 + x2;
      for (let k = 0; k < chans.length; k++) out[k][d] = chans[k][s];
    }
    chans = out; W = W2; H = H2;
  }
  return { ...img, W, H, channels: chans };
}
function simplifyOps(ops) {     // keep the list short: 4 quarter turns or 2 flips cancel out
  const out = [];
  for (const op of ops) {
    const last = out[out.length - 1];
    if ((op === "cw" && last === "ccw") || (op === "ccw" && last === "cw") || (op === last && (op === "flipV" || op === "flipH"))) out.pop();
    else out.push(op);
    const k = out.length;
    if (k >= 4 && out.slice(k - 4).every(o => o === op) && (op === "cw" || op === "ccw")) out.splice(k - 4, 4);
  }
  return out;
}
const OP_LABEL = { cw: "rotated 90° clockwise", ccw: "rotated 90° counter-clockwise", flipV: "flipped vertically", flipH: "mirrored" };
$$("[data-orient]").forEach(b => b.addEventListener("click", () => {
  if (!A.rawImg) return;
  const ops = simplifyOps([...(A.orientOps || []), b.dataset.orient]);
  setImage(A.rawImg, A.file, { orient: ops, batchId: A.batchCurrentId, keepCal: true });
}));

async function setImage(rawImg, file, opts = {}) {
  clearBanner("decode");
  A.rawImg = rawImg;
  A.orientOps = opts.orient ?? opts.session?.orientation ?? [];
  const img = A.orientOps.length ? orientImage(rawImg, A.orientOps) : rawImg;
  A.img = img; A.file = file; A.ann = emptyAnn(); A.result = null; A.metrics = null;
  A.history = []; A.future = []; A.batchCurrentId = opts.batchId ?? null;
  const prevCal = { ...A.cal };

  // channel selectors
  const opt = img.channelNames.map((n, i) => `<option value="${i}">${i + 1}: ${n}</option>`).join("");
  $("#sel-signal").innerHTML = opt; $("#sel-mask-ch").innerHTML = opt;
  $("#sel-surface-ch").innerHTML = `<option value="signal">Same as signal</option>` + opt;
  if (S.signalChannel >= img.channels.length) S.signalChannel = 0;
  if (S.mask.channel >= img.channels.length) S.mask.channel = img.channels.length - 1;
  if (S.surface.channel !== "signal" && +S.surface.channel >= img.channels.length) S.surface.channel = "signal";
  for (const id of ["#rng-surface-thr", "#rng-mask-thr"]) { const el = $(id); el.max = Number.isFinite(img.maxVal) ? img.maxVal : 1; el.step = img.bitDepth === 32 ? 0.001 : 1; }
  syncControls(document, S);

  rebuildDisplay();
  $("#viewer-empty").hidden = true;
  await call({ type: "setImage", img: { W: img.W, H: img.H, channels: img.channels, maxVal: img.maxVal, isRGB8: img.isRGB8 } });

  // calibration: metadata → scale bar → carry over a manually set value
  A.cal.bar = null;
  const bar0 = img.bitDepth === 8 ? detectScaleBar(rawRGBA(img), img.W, img.H) : null;
  if (bar0 && bar0.box) {   // the bar and its label box are overlays, not tissue
    const b = bar0.box;
    A.ann.exclusions.push([{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h }]);
  }
  if (opts.keepCal && prevCal.umPerPx && !img.umPerPxMeta && !bar0) setCalibration(prevCal.umPerPx, prevCal.source, null, false);
  else if (img.umPerPxMeta) setCalibration(img.umPerPxMeta, img.metaSource, null, false);
  else {
    const bar = bar0;
    if (bar) setCalibration(A.cal.lengthUm / bar.lengthPx, barSource(bar), bar, false);
    else if (prevCal.umPerPx && /typed|two-point|carried/.test(prevCal.source || "")) {
      setCalibration(prevCal.umPerPx, "carried over from previous image", null, false);
      banner("cal-carry", `Calibration <b>${prevCal.umPerPx.toFixed(4)} µm/px</b> carried over from the previous image — check it matches this image's magnification.`, "info");
    } else setCalibration(null, null, null, false);
  }

  // info
  const info = $("#image-info"); info.hidden = false;
  $("#orient-row").hidden = false;
  info.innerHTML = `<b>${esc(img.name)}</b><span>${img.W} × ${img.H} px · ${img.bitDepth}-bit · ${img.channels.length} channel${img.channels.length > 1 ? "s" : ""}${img.sha256 ? ` · SHA-256 ${img.sha256.slice(0, 10)}…` : ""}</span>` +
    (A.orientOps.length ? `<span>Orientation: ${A.orientOps.map(o => OP_LABEL[o]).join(", then ")}</span>` : "") +
    (A.ann.exclusions.length ? `<span>Scale-bar box excluded automatically (grey on the image).</span>` : "") +
    img.notes.map(n => `<span class="note">⚠ ${esc(n)}</span>`).join("");
  $("#st-image").textContent = `${img.W}×${img.H} · ${img.bitDepth}-bit`;
  stepState("image", "done");
  if (img.notes.length) banner("notes", img.notes.map(esc).join("<br>"), "info"); else clearBanner("notes");

  if (!opts.session && A.pendingSession) { opts.session = A.pendingSession; A.pendingSession = null; }
  // Surface lines, fitted polygons and background regions belong to one image: a new image starts
  // with automatic surface and background (unless a session restores them, or only the orientation changed).
  if (!opts.session) {
    if (S.surface.mode !== "auto") S.surface.mode = "auto";
    if (S.bg.mode === "region") S.bg.mode = "auto";
    saveSettings(S); syncControls(document, S);
  }
  if (opts.session) applySession(opts.session, true);
  else if (opts.autoRoi !== false) await autoRoi(true);
  pushHistory();
  updateRoiStatus(); updateDependentUI(); updateWindowUI(); runAnalysis();
  $("#btn-add-batch").disabled = false;
}

function rebuildDisplay() {
  if (!A.img) return;
  A.displayRGBA = makeDisplayRGBA(A.img, { gain: S.displayGain });
  const c = A.displayCanvas || document.createElement("canvas");
  c.width = A.img.W; c.height = A.img.H;
  c.getContext("2d").putImageData(A.displayRGBA, 0, 0);
  A.displayCanvas = c;
  if (viewer.img !== c) viewer.setImage(c, A.img.W, A.img.H); else viewer.requestRender();
}

// ------------------------------------------------------------------ calibration
/** Raw 8-bit RGBA (independent of the display brightness) for overlay detection. */
export function rawRGBA(img) {
  const n = img.W * img.H, out = new Uint8ClampedArray(n * 4), c = img.channels;
  const r = c[0], g = c[1] || c[0], b = c[2] || c[0];
  for (let i = 0; i < n; i++) { out[4 * i] = r[i]; out[4 * i + 1] = g[i]; out[4 * i + 2] = b[i]; out[4 * i + 3] = 255; }
  return out;
}
function barSource(bar) {
  return bar.ticks ? `ruler scale bar (${bar.ticks} ticks, ${bar.lengthPx.toFixed(1)} px between end ticks = ${A.cal.lengthUm} µm)` : `scale bar (${bar.lengthPx} px = ${A.cal.lengthUm} µm)`;
}
function setCalibration(umPerPx, source, bar = null, rerun = true) {
  A.cal.umPerPx = umPerPx && umPerPx > 0 ? umPerPx : null;
  A.cal.source = A.cal.umPerPx ? source : null; A.cal.bar = bar;
  $("#cal-umpx").value = A.cal.umPerPx ? +A.cal.umPerPx.toFixed(5) : "";
  $("#st-cal").textContent = A.cal.umPerPx ? `${A.cal.umPerPx.toFixed(4)} µm/px` : "Not set";
  $("#cal-source").textContent = A.cal.umPerPx ? `Source: ${source}.` : "No calibration: depths are reported in pixels. Enter the pixel size, detect the scale bar or measure two points.";
  stepState("cal", A.cal.umPerPx ? "done" : "warn");
  if (!A.cal.umPerPx && A.img) banner("cal", "<b>Not calibrated</b> — depths are in pixels. Set the pixel size in step 2.", "warn"); else clearBanner("cal");
  if (source !== "carried over from previous image") clearBanner("cal-carry");
  updateDependentUI();
  if (rerun) { viewer.requestRender(); scheduleAnalysis(); }
}
$("#cal-umpx").addEventListener("change", (e) => { const v = parseFloat(e.target.value); setCalibration(v > 0 ? v : null, "typed in"); });
$("#cal-length").addEventListener("change", (e) => {
  const v = parseFloat(e.target.value); if (!(v > 0)) return;
  A.cal.lengthUm = v;
  if (A.cal.bar) setCalibration(v / A.cal.bar.lengthPx, A.cal.bar.kind === "manual" ? "two-point measurement" : barSource(A.cal.bar), A.cal.bar);
});
$("#btn-cal-auto").onclick = () => {
  if (!A.img) return toast("Open an image first");
  const bar = A.img.bitDepth === 8 ? detectScaleBar(rawRGBA(A.img), A.img.W, A.img.H) : null;
  if (!bar) return toast("No white scale bar found — measure two points or type the pixel size");
  setCalibration(A.cal.lengthUm / bar.lengthPx, barSource(bar), bar);
  toast(`Scale bar: ${(+bar.lengthPx).toFixed(1)} px`);
};

// ------------------------------------------------------------------ tools & ROI
$$("[data-tool]").forEach(b => b.addEventListener("click", () => {
  if (!A.img) return toast("Open an image first");
  const t = b.dataset.tool;
  if (t === "pickEnd" && !A.result) return toast("Draw a ROI first");
  viewer.setTool(viewer.tool === t ? "select" : t);
}));
$("#btn-auto-roi").onclick = () => autoRoi(false);
async function autoRoi(silent) {
  if (!A.img) return toast("Open an image first");
  const b = A.cal.bar;
  const exclude = b && b.box ? b.box : null;
  try {
    const m = await call({ type: "autoRoi", channel: "sum", exclude });
    if (!m.box) { if (!silent) toast("Could not find tissue — draw the ROI by hand"); return; }
    A.ann.roi = { type: "rect", ...m.box };
    if (!silent) { pushHistory(); runAnalysis(); }
    updateRoiStatus(); viewer.requestRender();
    if (!silent) toast("ROI set to the detected tissue — trim it if needed");
  } catch (e) { if (!silent) toast(e.message); }
}
// ---- Fit ROI to surface: polygon whose top edge is the detected surface --------------------
function simplify(pts, tol) {              // Douglas–Peucker
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let dmax = 0, idx = -1;
    const A = pts[a], B = pts[b], dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * (pts[i].x - A.x) - dx * (pts[i].y - A.y)) / L; if (d > dmax) { dmax = d; idx = i; } }
    if (dmax > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
$("#btn-fit-surface").onclick = () => fitRoiToSurface();
function fitRoiToSurface() {
  const r = A.result, roi = A.ann.roi;
  if (!r || !roi) return toast("Draw a ROI first");
  if (S.surface.mode !== "auto" && !(S.surface.mode === "manual" && A.ann.surfaceLine)) return toast("Set the surface to Auto-detect (or draw it) first");
  const { x0, w } = r.box;
  const top = [];
  for (let c = 0; c < w; c++) { const y = r.surfaceY[c]; if (!Number.isNaN(y)) top.push({ x: x0 + c + 0.5, y }); }
  if (top.length < 10) return toast("No surface found in this ROI");
  const pts = simplify(top, 1.0);
  pts[0] = { x: Math.max(0, top[0].x - 0.5), y: pts[0].y };
  pts[pts.length - 1] = { x: Math.min(A.img.W, top[top.length - 1].x + 0.5), y: pts[pts.length - 1].y };
  const bottom = roi.type === "rect" ? roi.y + roi.h : Math.max(...roi.points.map(p => p.y));
  const xl = pts[0].x, xr = pts[pts.length - 1].x;
  // keep the slide strip above the surface as the background region
  const ymin = Math.min(...top.map(p => p.y)), roiTop = roi.type === "rect" ? roi.y : Math.min(...roi.points.map(p => p.y));
  if (S.bg.mode === "auto" && ymin - 3 - roiTop >= 5) {
    A.ann.bgRegion = { x: xl, y: roiTop, w: xr - xl, h: ymin - 3 - roiTop };
    S.bg.mode = "region";
  }
  A.ann.roi = { type: "poly", points: [...pts, { x: xr, y: bottom }, { x: xl, y: bottom }] };
  S.surface.mode = "flat";                  // depth is measured from the polygon's top edge
  saveSettings(S); syncControls(document, S); updateDependentUI();
  pushHistory(); updateRoiStatus(); runAnalysis(); viewer.requestRender();
  toast(`ROI fitted to the surface (${pts.length} points) — drag the top points to adjust`);
}
$("#btn-clear-roi").onclick = () => { A.ann.roi = null; pushHistory(); clearResult(); updateRoiStatus(); };
$("#btn-clear-excl").onclick = () => { A.ann.exclusions = []; pushHistory(); scheduleAnalysis(0); viewer.requestRender(); };
$("#btn-clear-deep").onclick = () => { A.ann.deepLine = null; pushHistory(); scheduleAnalysis(0); viewer.requestRender(); };

function updateRoiStatus() {
  const r = A.ann.roi;
  if (!r) { $("#st-roi").textContent = "None"; stepState("roi", ""); return; }
  const u = A.cal.umPerPx;
  if (r.type === "rect") $("#st-roi").textContent = u ? `${Math.round(r.w * u)} × ${Math.round(r.h * u)} µm` : `${Math.round(r.w)} × ${Math.round(r.h)} px`;
  else $("#st-roi").textContent = `Polygon · ${r.points.length} pts`;
  if (A.ann.exclusions.length) $("#st-roi").textContent += ` · ${A.ann.exclusions.length} excl.`;
  stepState("roi", "done");
}

// ------------------------------------------------------------------ depth window (dual range)
const rs = $("#rng-start"), re = $("#rng-end");
function scaleMax() {
  const avail = A.result ? A.result.maxDepthUm : 0;
  return S.window.scaleMax || Math.max(1000, Math.ceil(avail / 100) * 100, Math.ceil(((S.window.endUm || 0) + 1) / 100) * 100);
}
function setWindow(start, end, commit) {
  start = Math.max(0, +start || 0);
  if (end != null && end !== "" && Number.isFinite(+end)) end = Math.max(start + 1, +end); else end = null;
  S.window.startUm = start; S.window.endUm = end;
  saveSettings(S); updateWindowUI(); scheduleAnalysis(commit ? 0 : 30);
  if (commit) pushHistory();
}
function updateWindowUI() {
  const mx = scaleMax(), st = S.window.startUm || 0, en = S.window.endUm;
  rs.max = re.max = mx; rs.step = re.step = mx > 2000 ? 5 : 1;
  rs.value = st; re.value = en == null ? mx : Math.min(en, mx);
  $("#dual-max").textContent = mx;
  const pct = (v) => `${(100 * v / mx).toFixed(2)}%`;
  $("#dual-fill").style.left = pct(st); $("#dual-fill").style.width = pct((en == null ? mx : Math.min(en, mx)) - st);
  const av = A.result ? A.result.maxDepthUm : null;
  $("#dual-avail").hidden = !av; if (av) $("#dual-avail").style.left = pct(Math.min(av, mx));
  if (document.activeElement !== $("#win-start")) $("#win-start").value = st;
  if (document.activeElement !== $("#win-end")) $("#win-end").value = en ?? "";
  if (document.activeElement !== $("#win-scale")) $("#win-scale").value = S.window.scaleMax ?? "";
  $("#win-scale").placeholder = mx;
  $$("#win-presets .chip").forEach(c => c.classList.toggle("active", (c.dataset.end === "" && en == null) || +c.dataset.end === en));
  const cal = !!A.cal.umPerPx, f = (v) => fmtDepth(v, cal);
  $("#st-window").textContent = en == null ? (st ? `${f(st)} – full` : "Full depth") : `${f(st)} – ${f(en)}`;
  let txt = "";
  if (A.result) {
    const r = A.result;
    txt = `<b>Analysing ${f(st)} – ${en == null ? "full depth" : f(en)}</b> · tissue in ROI reaches ${f(r.maxDepthUm)} · ${(r.nIncluded / 1e6).toFixed(2)} M px`;
    if (en != null && en > r.maxDepthUm) txt += `<br><span class="hint">End is deeper than the tissue in the ROI, so nothing is cut.</span>`;
    if (A.ann.deepLine) txt += `<br>Bone boundary drawn — pixels below it are excluded and it defines 100 % thickness.`;
  } else txt = "Draw a ROI to see the available depth.";
  $("#win-readout").innerHTML = txt;
  stepState("window", en != null || A.ann.deepLine ? "done" : "");
}
rs.addEventListener("input", () => { const v = Math.min(+rs.value, +re.value - 1); setWindow(v, S.window.endUm, false); });
re.addEventListener("input", () => { const mx = +re.max; const v = Math.max(+re.value, +rs.value + 1); setWindow(S.window.startUm, v >= mx && !S.window.scaleMax && (!A.result || A.result.maxDepthUm <= mx) ? null : v, false); });
rs.addEventListener("change", () => pushHistory()); re.addEventListener("change", () => pushHistory());
$("#win-start").addEventListener("change", (e) => setWindow(e.target.value, S.window.endUm, true));
$("#win-end").addEventListener("change", (e) => setWindow(S.window.startUm, e.target.value === "" ? null : e.target.value, true));
$("#win-scale").addEventListener("change", (e) => { const v = parseFloat(e.target.value); S.window.scaleMax = v >= 50 ? v : null; saveSettings(S); updateWindowUI(); });
$$("#win-presets .chip").forEach(c => c.addEventListener("click", () => {
  const v = c.dataset.end === "" ? null : +c.dataset.end;
  if (v != null && v > scaleMax()) { S.window.scaleMax = Math.ceil(v / 100) * 100; }
  setWindow(S.window.startUm, v, true);
}));
$("#btn-axis-window").onclick = () => {
  S.plot.xMin = S.window.startUm || 0;
  S.plot.xMax = S.window.endUm ?? (A.result ? Math.ceil(A.result.maxDepthUm) : null);
  if (S.plot.xMode !== "um") S.plot.xMode = "um";
  syncControls(document, S); saveSettings(S); redrawProfile();
};
$("#btn-axis-auto").onclick = () => { S.plot.xMin = S.plot.xMax = S.plot.yMin = S.plot.yMax = null; syncControls(document, S); saveSettings(S); redrawProfile(); };

// ------------------------------------------------------------------ results
function clearResult() {
  A.result = null; A.metrics = null; viewer.setOverlay(null, 0, 0);
  redrawProfile(); redraw3D(); renderMetrics(); updateWindowUI(); exportsEnabled(false);
  $("#plot-meta").textContent = "No profile yet"; $("#st-surface").textContent = "—";
}
function onResult(r) {
  A.result = r;
  A.metrics = computeMetrics(r.profileUm, r.profileNorm, metricOpts(S, r));
  buildOverlay(); updateWindowUI(); redrawProfile(); renderMetrics(); exportsEnabled(true);
  if (A.tab === "3d") { if (!r.matrix3D) runAnalysis(); else redraw3D(); }
  // statuses & warnings
  $("#st-surface").textContent = S.surface.mode === "manual" ? (A.ann.surfaceLine ? "Drawn" : "Draw it") : S.surface.mode === "flat" ? "ROI top" : `Auto · thr ${r.surfaceThreshold != null ? fmtNum(r.surfaceThreshold) : "—"}`;
  stepState("surface", "done");
  if (S.surface.autoThreshold && r.surfaceThreshold != null) { const el = $("#rng-surface-thr"); el.value = r.surfaceThreshold; S.surface.threshold = Math.round(r.surfaceThreshold); showOutputs(document, S, "surface.threshold"); }
  if (S.mask.autoThreshold && r.maskThreshold != null) { $("#rng-mask-thr").value = r.maskThreshold; S.mask.threshold = Math.round(r.maskThreshold); showOutputs(document, S, "mask.threshold"); }
  if (r.warnings.length) banner("analysis", r.warnings.map(esc).join("<br>"), "warn"); else clearBanner("analysis");
  const dr = A.metrics.deepRise;
  if (dr && !A.ann.deepLine) {
    const end = Math.floor(dr.onsetDepth / 10) * 10, f = (v) => fmtDepth(v, r.calibrated);
    banner("deeprise", `<b>The signal jumps up again at about ${f(dr.onsetDepth)}</b> (to ${fmtNum(dr.value)} at ${f(dr.depth)}). ` +
      `A sharp deep rise is usually subchondral bone or calcified cartilage. Decay fits stop at ${f(dr.onsetDepth)}; set End there to leave it out of everything.`, "warn",
      [{ label: `Set End to ${f(end)}`, fn: () => setWindow(S.window.startUm, end, true) }, { label: "Draw bone boundary", fn: () => viewer.setTool("deep") }]);
  } else clearBanner("deeprise");
  const u = r.calibrated ? "µm" : "px";
  $("#plot-meta").textContent = `${r.profileUm.x.length} bins of ${fmtNum(r.binUm)} ${u} · ${(r.nIncluded / 1e3).toFixed(0)} k px`;
  viewer.requestRender();
}
function recomputeMetrics() { if (!A.result) return; A.metrics = computeMetrics(A.result.profileUm, A.result.profileNorm, metricOpts(S, A.result)); renderMetrics(); redrawProfile(); }
function redrawProfile() {
  A.plotted = drawProfile($("#plot"), A.result, A.metrics || {}, S.plot);
  // edits made on the graph (titles, legend text/position, zoom) go back into the settings
  watchEdits($("#plot"), S.plot, () => { saveSettings(S); syncControls(document, S); },
    (key, name) => { S.plot.names = { ...(S.plot.names || {}), [key]: name }; saveSettings(S); });
}
$("#btn-plot-reset-edits").onclick = () => {
  Object.assign(S.plot, { names: {}, legendXY: null, legend: S.plot.legend === "custom" ? "top-right" : S.plot.legend, title: DEFAULTS.plot.title, xLabel: "", yLabel: "", xMin: null, xMax: null, yMin: null, yMax: null });
  saveSettings(S); syncControls(document, S); redrawProfile();
};
function redraw3D() { if (A.tab !== "3d") return; A.plotted3D = draw3D($("#plot3d"), A.result, S.p3); $("#plot3d-meta").textContent = A.plotted3D ? `${A.plotted3D.X.length} × ${A.plotted3D.Y.length} grid` : ""; }
function exportsEnabled(on) { $$("[data-export]").forEach(b => b.disabled = !on); $$("[data-export3d]").forEach(b => b.disabled = !on); }

const OVERLAY_RGBA = [[0, 0, 0, 0], [34, 197, 94, 52], [239, 68, 68, 110], [245, 158, 11, 95], [100, 116, 139, 120], [56, 189, 248, 30]];
function buildOverlay() {
  const r = A.result; if (!r) return;
  const { w, h, x0, y0 } = r.box, L = r.labels, D = r.depthMap;
  const id = new ImageData(w, h), d = id.data;
  for (let i = 0; i < w * h; i++) { const c = OVERLAY_RGBA[L[i]]; d[4 * i] = c[0]; d[4 * i + 1] = c[1]; d[4 * i + 2] = c[2]; d[4 * i + 3] = c[3]; }
  // iso-depth lines
  if (S.view.contours) {
    const span = r.maxDepthUm, step = [10, 20, 25, 50, 100, 200, 250, 500, 1000].find(s => span / s <= 12) || 2000;
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
      const i = y * w + x, a = D[i]; if (!Number.isFinite(a)) continue;
      const b = D[i + 1], c = D[i + w];
      if ((Number.isFinite(b) && Math.floor(a / step) !== Math.floor(b / step)) || (Number.isFinite(c) && Math.floor(a / step) !== Math.floor(c / step))) {
        d[4 * i] = 255; d[4 * i + 1] = 255; d[4 * i + 2] = 255; d[4 * i + 3] = 170;
      }
    }
  }
  // bold line where the analysed region meets the end limit / bone
  const th = Math.max(1, Math.round(1.5 / Math.max(0.05, viewer.view.s)));
  const edge = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (L[i] !== LABEL.INCLUDED) continue;
    if ((y + 1 < h && L[i + w] === LABEL.BEYOND_END) || (x + 1 < w && L[i + 1] === LABEL.BEYOND_END) || (x > 0 && L[i - 1] === LABEL.BEYOND_END)) edge.push(i);
  }
  for (const i of edge) {
    const ex = i % w, ey = (i / w) | 0;
    for (let k = 0; k <= th; k++) { const yy = ey + k; if (yy >= h) break; const j = yy * w + ex; d[4 * j] = 239; d[4 * j + 1] = 68; d[4 * j + 2] = 68; d[4 * j + 3] = 255; }
  }
  const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").putImageData(id, 0, 0);
  viewer.setOverlay(c, x0, y0);
}

function renderMetrics() {
  const el = $("#metrics"), m = A.metrics, r = A.result;
  if (!m || !r || !r.profileUm.x.length) { el.innerHTML = `<div><dt>No profile yet</dt><dd></dd></div>`; $("#metrics-meta").textContent = ""; return; }
  const cal = r.calibrated, u = cal ? "µm" : "px", d = (v) => v == null || !Number.isFinite(v) ? "—" : `${fmtNum(v)} ${u}`;
  const bg = r.background;
  const rows = [
    ["sub", "Profile"],
    ["Analysed depth", `${fmtDepth(r.window.startUm, cal)} – ${fmtDepth(Math.min(r.window.endUm ?? Infinity, m.maxDepth + r.binUm / 2), cal)}`],
    ["Background", bg ? `${fmtNum(bg.mean)}${bg.sd != null ? ` ± ${fmtNum(bg.sd)}` : ""}` : "none", bg ? bg.source : ""],
    ["Surface I₀ (bg-sub)", fmtNum(m.I0), `mean of the first ${S.metrics.surfaceUm} ${u}`],
    ["Near-surface peak (bg-sub)", `${fmtNum(m.peak)} @ ${d(m.peakDepth)}`, `highest value in the first ${fmtNum(m.peakSearchUm)} ${u}`],
    ["Mean in window", fmtNum(m.meanIntensity)],
    ["Area under profile", `${fmtNum(m.auc)} ${u}·a.u.`],
    ["Saturated pixels", `${(100 * r.saturation.fraction).toFixed(2)} %`],
    ["sub", "Penetration"],
    ["Half-max depth", m.halfMaxDepth != null ? d(m.halfMaxDepth) : "not reached", "first depth below 50 % of the near-surface peak"],
    ["1/e depth", m.eDepth != null ? d(m.eDepth) : "not reached", "first depth below 37 % of the near-surface peak"],
    ["Detection-limit depth", m.lodDepth != null ? d(m.lodDepth) : bg?.sd ? "> window" : "needs background", "signal falls below background + 3 SD"],
    ["Exp. decay length λ", m.expLambda ? `${fmtNum(m.expLambda)} ${u} (R² ${m.expR2.toFixed(3)})` : m.expNoDecay ? "no clear decay" : "—", "fit of A·exp(−x/λ) + C from the near-surface peak down"],
    ["erfc length L = 2√(Dt)", m.erfcL ? `${fmtNum(m.erfcL)} ${u} (R² ${m.erfcR2?.toFixed(3)})` : "no clear decay", "fit of C₀·erfc(x/L) + C"],
    ["D_eff", m.Deff ? `${fmtNum(cal ? m.Deff : NaN)} µm²/s` : S.metrics.timeH ? "—" : "enter incubation time", "from L and the incubation time"],
  ];
  if (m.zones) { rows.push(["sub", "Zones (% of thickness, bg-sub mean)"]); for (const z of m.zones) rows.push([`${z.from}–${z.to} %`, fmtNum(z.mean)]); }
  el.innerHTML = rows.map(([k, v, tip]) => k === "sub" ? `<div class="sub">${v}</div>` : `<div title="${esc(tip || "")}"><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  $("#metrics-meta").textContent = bg ? "background-subtracted" : "no background subtraction";
}

// ------------------------------------------------------------------ tabs
$$(".tab").forEach(t => t.addEventListener("click", () => setTab(t.dataset.tab)));
function setTab(tab) {
  A.tab = tab;
  $$(".tab").forEach(t => { t.classList.toggle("active", t.dataset.tab === tab); t.setAttribute("aria-selected", t.dataset.tab === tab); });
  $("#workspace").hidden = tab === "batch"; $("#batch-view").hidden = tab !== "batch";
  $$(".tabpanel").forEach(p => { p.hidden = p.dataset.panel !== tab; });
  if (tab === "3d") { if (A.result && !A.result.matrix3D) runAnalysis(); else redraw3D(); }
  if (tab === "batch") batch.render();
  setTimeout(() => { for (const id of ["plot", "plot3d", "plot-cmp"]) { const el = document.getElementById(id); if (el && el.offsetParent && el.data) self.Plotly.Plots.resize(el); } viewer.resize(); }, 30);
}

// ------------------------------------------------------------------ exports
const stem = () => (A.img?.name || "image").replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "_");
$$("[data-export]").forEach(b => b.addEventListener("click", () => exportProfile(b.dataset.export)));
function profileRows(prof, kind) {
  const r = A.result, m = A.metrics, ref = { bg: r.background ? r.background.mean : 0, I0: m.I0, peak: m.peak };
  const u = r.calibrated ? "um" : "px";
  const head = [kind === "um" ? `depth_${u}` : "depth_pct_thickness", "mean_raw", "sd_raw_pixels", "n_pixels", "mean_bg_subtracted", "rel_surface_I_over_I0", "rel_peak", "minmax_0_1"];
  const ns = normalizeProfile(prof, "surface", ref), np = normalizeProfile(prof, "peak", ref), nm = normalizeProfile(prof, "minmax", ref), nb = normalizeProfile(prof, "bgsub", ref);
  const rows = [head];
  for (let i = 0; i < prof.x.length; i++) rows.push([kind === "um" ? +prof.x[i].toFixed(4) : +(100 * prof.x[i]).toFixed(3), r4(prof.mean[i]), r4(prof.sd[i]), prof.n[i], r4(nb.y[i]), r6(ns.y[i]), r6(np.y[i]), r6(nm.y[i])]);
  return rows;
}
const r4 = (v) => Number.isFinite(v) ? +v.toFixed(4) : null, r6 = (v) => Number.isFinite(v) ? +v.toFixed(6) : null;
export function metricsRows(m, r) {
  const u = r.calibrated ? "um" : "px";
  const rows = [["metric", "value", "unit"],
    ["start_depth", r.window.startUm, u], ["end_depth", r.window.endUm ?? "full", u], ["max_tissue_depth_in_roi", r4(r.maxDepthUm), u],
    ["pixels_analysed", r.nIncluded, "px"], ["saturated_fraction", r6(r.saturation.fraction), ""],
    ["background_mean", r.background ? r4(r.background.mean) : null, "a.u."], ["background_sd", r.background?.sd != null ? r4(r.background.sd) : null, "a.u."],
    ["background_source", r.background ? r.background.source : "none", ""],
    ["surface_I0_bgsub", r4(m.I0), "a.u."], ["peak_bgsub", r4(m.peak), "a.u."], ["peak_depth", r4(m.peakDepth), u],
    ["half_max_depth", r4(m.halfMaxDepth), u], ["one_over_e_depth", r4(m.eDepth), u], ["detection_limit_depth", r4(m.lodDepth), u],
    ["mean_in_window_bgsub", r4(m.meanIntensity), "a.u."], ["area_under_profile", r4(m.auc), `${u}*a.u.`],
    ["exp_decay_length", r4(m.expLambda), u], ["exp_fit_R2", r4(m.expR2), ""],
    ["erfc_L", r4(m.erfcL), u], ["erfc_C0", r4(m.erfcC0), "a.u."], ["erfc_fit_R2", r4(m.erfcR2), ""], ["D_eff", m.Deff != null && r.calibrated ? +m.Deff.toPrecision(5) : null, "um^2/s"]];
  for (const z of m.zones || []) rows.push([`zone_${z.from}_${z.to}_pct_mean_bgsub`, r4(z.mean), "a.u."]);
  return rows;
}
function settingsRows() {
  const img = A.img, p = buildParams(S, A.ann, A.cal.umPerPx);
  return [["key", "value"], ["app", `Cartilage IF Depth-Profile Analyzer v${APP_VERSION}`], ["generated_at", new Date().toISOString()],
    ["file", img.name], ["sha256", img.sha256 || ""], ["image_px", `${img.W} x ${img.H}`], ["bit_depth", img.bitDepth],
    ["orientation", (A.orientOps || []).join(" > ") || "as stored"],
    ["signal_channel", `${S.signalChannel + 1}: ${img.channelNames[S.signalChannel]}`],
    ["um_per_px", A.cal.umPerPx ?? "not calibrated"], ["calibration_source", A.cal.source || ""],
    ["roi", JSON.stringify(A.ann.roi)], ["exclusions", JSON.stringify(A.ann.exclusions)],
    ["surface_mode", S.surface.mode], ["surface_threshold", A.result?.surfaceThreshold ?? ""], ["surface_smoothing_px", S.surface.smoothSigma],
    ["surface_line", JSON.stringify(A.ann.surfaceLine)], ["bone_boundary_line", JSON.stringify(A.ann.deepLine)],
    ["depth_mode", S.depthMode], ["window_start", S.window.startUm], ["window_end", S.window.endUm ?? "full"],
    ["mask_mode", S.mask.mode], ["background_mode", S.bg.mode], ["bin_width", A.result?.binUm], ["min_pixels_per_bin", S.minPixelsPerBin],
    ["params_json", JSON.stringify(p)]];
}
function exportProfile(kind) {
  if (!A.result) return;
  const r = A.result;
  if (kind === "xlsx") download(makeXlsx([
    { name: "profile_depth", rows: profileRows(r.profileUm, "um") },
    { name: "profile_thickness", rows: profileRows(r.profileNorm, "pct") },
    { name: "metrics", rows: metricsRows(A.metrics, r) },
    { name: "settings", rows: settingsRows() }]), `${stem()}_profile.xlsx`);
  else if (kind === "csv") download(makeCsv(S.plot.xMode === "um" ? profileRows(r.profileUm, "um") : profileRows(r.profileNorm, "pct")), `${stem()}_profile.csv`);
  else if (kind === "png" || kind === "svg") downloadPlot($("#plot"), kind, `${stem()}_profile`, S.export);
  else if (kind === "graph") exportGraph($("#plot"), `${stem()}_profile_graph.xlsx`, [
    ["image", A.img.name], ["y axis", Y_MODES[S.plot.yMode].label], ["x axis", xAxisLabel(S.plot.xMode, r.calibrated)],
    ["smoothing (bins)", S.plot.smooth], ["analysed depth", `${r.window.startUm}–${r.window.endUm ?? "full"}`], ["µm/px", A.cal.umPerPx ?? "not calibrated"]],
    { xMin: S.plot.xMin, xMax: S.plot.xMax, yMin: S.plot.yScale === "log" ? null : S.plot.yMin, yMax: S.plot.yScale === "log" ? null : S.plot.yMax });
  else if (kind === "roi") exportAnnotated();
  else if (kind === "session") saveSession();
}
/** Excel file with exactly what a graph shows (as edited) plus a native, editable Excel chart. */
export function exportGraph(el, filename, info = [], ranges = {}) {
  const { traces, fig } = graphForExport(el, ranges);
  if (!traces.length) return toast("Nothing plotted yet");
  download(makeXlsx([...graphSheets(traces, fig),
    { name: "about", colWidths: [26, 70], rows: [["key", "value"], ["app", `Cartilage IF Depth-Profile Analyzer v${APP_VERSION}`], ["exported", new Date().toISOString()],
      ["what this is", "The x/y values of every line in the graph as shown (names, smoothing and normalisation included). The chart on the first sheet is a native Excel chart: edit it like any other."],
      ...info] }]), filename);
}
function exportAnnotated() {
  const W = A.img.W, H = A.img.H, c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"); g.drawImage(A.displayCanvas, 0, 0);
  if (viewer.overlay && S.view.overlay) g.drawImage(viewer.overlay, viewer.overlayAt.x, viewer.overlayAt.y);
  const lw = Math.max(2, Math.round(Math.max(W, H) / 500));
  const path = (pts, close) => { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); if (close) g.closePath(); g.stroke(); };
  const r = A.result, roi = A.ann.roi;
  g.lineWidth = lw; g.setLineDash([4 * lw, 2.5 * lw]); g.strokeStyle = "#22d3ee";
  if (roi) path(roi.type === "poly" ? roi.points : [{ x: roi.x, y: roi.y }, { x: roi.x + roi.w, y: roi.y }, { x: roi.x + roi.w, y: roi.y + roi.h }, { x: roi.x, y: roi.y + roi.h }], true);
  g.strokeStyle = "#cbd5e1"; for (const e of A.ann.exclusions) path(e, true);
  g.setLineDash([]);
  if (r) { g.strokeStyle = "#facc15"; const pts = []; r.surfaceY.forEach((y, i) => { if (!Number.isNaN(y)) pts.push({ x: r.box.x0 + i + 0.5, y }); }); path(pts, false); }
  if (A.ann.deepLine) { g.strokeStyle = "#fb923c"; path(A.ann.deepLine, false); }
  g.font = `600 ${8 * lw}px Arial`; g.fillStyle = "#fff";
  g.fillText(`${A.img.name} · ${A.cal.umPerPx ? A.cal.umPerPx.toFixed(4) + " µm/px" : "uncalibrated"} · depth ${fmtDepth(S.window.startUm || 0, !!A.cal.umPerPx)}–${S.window.endUm != null ? fmtDepth(S.window.endUm, !!A.cal.umPerPx) : "full"}`, 4 * lw, 10 * lw);
  c.toBlob(b => download(b, `${stem()}_annotated.png`));
}
$$("[data-export3d]").forEach(b => b.addEventListener("click", () => {
  const P = A.plotted3D; if (!P) return;
  const k = b.dataset.export3d, el = $("#plot3d");
  if (k === "png") downloadPlot(el, "png", `${stem()}_surface3d`, S.export);
  else if (k === "html") {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(stem())} — 3D surface</title><script src="https://cdn.plot.ly/plotly-${self.Plotly.version}.min.js"><\/script></head><body style="margin:0"><div id="p" style="width:100vw;height:100vh"></div><script>Plotly.newPlot("p", ${JSON.stringify(el.data)}, ${JSON.stringify(el.layout)}, {responsive:true, displaylogo:false});<\/script></body></html>`;
    download(new Blob([html], { type: "text/html" }), `${stem()}_surface3d.html`);
  } else {
    const rows = [[`depth_${P.unit} \\ lateral_${P.unit}`, ...P.X.map(v => +v.toFixed(3))], ...P.Y.map((y, i) => [+y.toFixed(3), ...P.Z[i].map(v => r4(v))])];
    if (k === "csv") download(makeCsv(rows), `${stem()}_surface3d.csv`);
    else download(makeXlsx([{ name: "matrix", rows }, { name: "settings", rows: settingsRows() }]), `${stem()}_surface3d.xlsx`);
  }
}));

// ------------------------------------------------------------------ sessions & undo
function sessionObject() {
  return { app: "cartilage-if-analyzer", version: APP_VERSION, savedAt: new Date().toISOString(),
    image: A.img ? { name: A.img.name, sha256: A.img.sha256, W: A.img.W, H: A.img.H } : null,
    orientation: A.orientOps || [],
    calibration: { umPerPx: A.cal.umPerPx, source: A.cal.source, lengthUm: A.cal.lengthUm, bar: A.cal.bar },
    annotations: clone(A.ann), settings: clone(S) };
}
export function currentSession() { return sessionObject(); }
function saveSession() { download(new Blob([JSON.stringify(sessionObject(), null, 2)], { type: "application/json" }), `${stem()}_session.json`); }
function applySession(ses, fromLoad = false) {
  if (!fromLoad && A.rawImg && JSON.stringify(ses.orientation || []) !== JSON.stringify(A.orientOps || [])) {
    return setImage(A.rawImg, A.file, { session: ses, batchId: A.batchCurrentId });
  }
  if (ses.settings) { mergeInto(S, ses.settings); saveSettings(S); }
  if (ses.calibration) { A.cal.lengthUm = ses.calibration.lengthUm || 500; $("#cal-length").value = A.cal.lengthUm; setCalibration(ses.calibration.umPerPx, ses.calibration.source || "session", ses.calibration.bar, false); }
  if (ses.annotations) A.ann = { ...emptyAnn(), ...clone(ses.annotations) };
  syncControls(document, S); updateDependentUI(); updateRoiStatus(); updateWindowUI();
  if (A.img && ses.image) {
    if (ses.image.sha256 && A.img.sha256 && ses.image.sha256 !== A.img.sha256) banner("session", `Session was saved for <b>${esc(ses.image.name)}</b>, which differs from the open image. ROI and lines were applied anyway — check them.`, "warn");
    else clearBanner("session");
  }
  if (!fromLoad) { pushHistory(); runAnalysis(); }
}
$("#btn-session").onclick = (e) => { e.stopPropagation(); $("#session-menu").hidden = !$("#session-menu").hidden; };
document.addEventListener("click", () => { $("#session-menu").hidden = true; });
$("#btn-save-session").onclick = () => { if (!A.img) return toast("Open an image first"); saveSession(); };
$("#btn-load-session").onclick = () => $("#session-input").click();
$("#session-input").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const ses = JSON.parse(await f.text());
    if (ses.app !== "cartilage-if-analyzer") throw new Error("Not an analyzer session file");
    if (!A.img) { mergeInto(S, ses.settings || {}); syncControls(document, S); toast(`Settings loaded. Open ${ses.image?.name || "the image"} to apply the ROI.`); A.pendingSession = ses; return; }
    applySession(ses); toast("Session applied");
  } catch (err) { banner("session", `<b>Could not load session:</b> ${esc(err.message)}`, "error"); }
};
$("#btn-reset-settings").onclick = () => { mergeInto(S, clone(DEFAULTS)); saveSettings(S); syncControls(document, S); updateDependentUI(); updateWindowUI(); scheduleAnalysis(0); toast("Settings reset"); };

function snapshot() { return JSON.stringify({ ann: A.ann, win: { s: S.window.startUm, e: S.window.endUm } }); }
function pushHistory() {
  const s = snapshot();
  if (A.history[A.history.length - 1] === s) return;
  A.history.push(s); if (A.history.length > 100) A.history.shift(); A.future = [];
  updateUndoButtons();
}
function restore(s) { const o = JSON.parse(s); A.ann = o.ann; S.window.startUm = o.win.s; S.window.endUm = o.win.e; saveSettings(S); updateRoiStatus(); updateWindowUI(); viewer.requestRender(); runAnalysis(); updateUndoButtons(); }
function undo() { if (A.history.length < 2) return; A.future.push(A.history.pop()); restore(A.history[A.history.length - 1]); }
function redo() { if (!A.future.length) return; const s = A.future.pop(); A.history.push(s); restore(s); }
function updateUndoButtons() { $("#btn-undo").disabled = A.history.length < 2; $("#btn-redo").disabled = !A.future.length; }
$("#btn-undo").onclick = undo; $("#btn-redo").onclick = redo;

// ------------------------------------------------------------------ keyboard, zoom, help
$("#btn-zoom-in").onclick = () => viewer.zoomBy(1.25);
$("#btn-zoom-out").onclick = () => viewer.zoomBy(0.8);
$("#btn-zoom-fit").onclick = () => viewer.fit();
$("#btn-help").onclick = () => { $("#help").hidden = false; };
$("#help-close").onclick = () => { $("#help").hidden = true; };
$("#help").onclick = (e) => { if (e.target.id === "help") $("#help").hidden = true; };
$$(".step > header").forEach(h => h.addEventListener("click", () => h.parentElement.classList.toggle("collapsed")));

const TOOL_KEYS = { r: "rect", p: "poly", x: "exclude", b: "deep", e: "pickEnd" };
window.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== "range" && e.target.type !== "checkbox";
  if (e.key === "Escape") { if (!$("#help").hidden) { $("#help").hidden = true; return; } if (!viewer.cancelPending()) viewer.setTool("select"); return; }
  if (typing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
  if (mod) return;
  if (!A.img || A.tab === "batch") return;
  if (e.key === "Enter") { viewer.finishPending(); return; }
  if (e.key === "Backspace") { if (viewer.removeLastPoint()) e.preventDefault(); return; }
  if (e.key === " " && document.activeElement === viewer.cv) { e.preventDefault(); viewer.space = true; viewer.cv.style.cursor = "grab"; return; }
  if (e.key === "+" || e.key === "=") { viewer.zoomBy(1.25); return; }
  if (e.key === "-" || e.key === "_") { viewer.zoomBy(0.8); return; }
  if (e.key === "0") { viewer.fit(); return; }
  if (e.key.startsWith("Arrow") && document.activeElement === viewer.cv) {
    e.preventDefault(); const k = e.shiftKey ? 10 : 1;
    viewer.nudge(e.key === "ArrowLeft" ? -k : e.key === "ArrowRight" ? k : 0, e.key === "ArrowUp" ? -k : e.key === "ArrowDown" ? k : 0); return;
  }
  const t = TOOL_KEYS[e.key.toLowerCase()];
  if (t) { if (t === "pickEnd" && !A.result) return; viewer.setTool(viewer.tool === t ? "select" : t); }
});
window.addEventListener("keyup", (e) => { if (e.key === " ") { viewer.space = false; viewer.cv.style.cursor = viewer.tool === "select" ? "default" : "crosshair"; } });

// ------------------------------------------------------------------ banners, toast, helpers
const banners = new Map();
export function banner(key, html, type = "warn", actions = []) {
  let el = banners.get(key);
  if (!el) { el = document.createElement("div"); el.innerHTML = `<div class="msg"></div><div class="acts"></div><button class="x" aria-label="Dismiss">✕</button>`; el.querySelector(".x").onclick = () => clearBanner(key); $("#banners").appendChild(el); banners.set(key, el); }
  el.className = `banner ${type}`; el.querySelector(".msg").innerHTML = html;
  const acts = el.querySelector(".acts"); acts.innerHTML = "";
  for (const a of actions) { const b = document.createElement("button"); b.className = "btn small"; b.textContent = a.label; b.onclick = a.fn; acts.appendChild(b); }
}
export function clearBanner(key) { const el = banners.get(key); if (el) { el.remove(); banners.delete(key); } }
export function toast(msg, ms = 2600) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms); }
export function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
export function fmtNum(v) { if (v == null || !Number.isFinite(v)) return "—"; const a = Math.abs(v); return a >= 1000 ? v.toFixed(0) : a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : a === 0 ? "0" : v.toPrecision(3); }
function stepState(step, st) { const el = document.querySelector(`.step[data-step="${step}"]`); el.classList.toggle("done", st === "done"); el.classList.toggle("warn", st === "warn"); }

// ------------------------------------------------------------------ batch
const batch = initBatch({
  S, A, toast, banner, clearBanner, esc, fmtNum, buildParams, metricOpts, metricsRows, currentSession, rawRGBA, exportGraph,
  openEntry: async (entry) => {
    setTab("profile");
    if (!entry.file) return toast("The image file for this sample is not loaded — add it again to re-open it");
    await openFile(entry.file, { session: entry.session, batchId: entry.id, autoRoi: false });
  },
  getCurrentResult: () => A.result && A.metrics ? { result: A.result, metrics: A.metrics } : null,
});
$("#btn-add-batch").onclick = () => batch.addCurrent($("#batch-group").value.trim());

// ------------------------------------------------------------------ init
updateDependentUI(); updateWindowUI(); updateUndoButtons(); clearResult();
emptyPlot($("#plot"), "Open an image and draw a region of interest");
if (location.hash === "#3d") setTab("3d"); else if (location.hash === "#batch") setTab("batch");
window.__app = { S, A, viewer, setImage, openFile, runAnalysis };    // for debugging / tests
