/* =========================================================================
 * Cartilage IF — 3D Surface page
 *   Lateral position × depth from articular surface × red intensity.
 *   Mirrors the construction in Geiger et al. Sci. Transl. Med. 2018, Fig. 4C.
 *
 *   The image / ROI / scale-bar / surface-detection logic is the same as the
 *   2D-profile page and is duplicated here so each page is self-contained.
 * ========================================================================= */

const state = {
  image: null, imgW: 0, imgH: 0, imgData: null,
  umPerPx: null, calBar: null,
  roi: null, surfaceY: null,
  surface3d: null,                  // { lat, dep, Z (raw 8-bit), W, H, ww, hh }
  manualCal: { active: false, points: [] },
  calLengthUm: 500,
  bgThreshold: 25,
  surfaceSmooth: 15,
  filename: null,
};

const els = {
  fileInput:    document.getElementById("file-input"),
  dropzone:     document.getElementById("dropzone"),
  imgCanvas:    document.getElementById("image-canvas"),
  ovCanvas:     document.getElementById("overlay-canvas"),
  stageEmpty:   document.getElementById("stage-empty"),
  cursorInfo:   document.getElementById("cursor-info"),
  imageMeta:    document.getElementById("image-meta"),

  calStatus:    document.getElementById("cal-status"),
  calUmPx:      document.getElementById("cal-um-px"),
  calLength:    document.getElementById("cal-length"),
  btnAutoCal:   document.getElementById("btn-auto-cal"),
  btnManualCal: document.getElementById("btn-manual-cal"),

  roiStatus:    document.getElementById("roi-status"),
  roiCoords:    document.getElementById("roi-coords"),
  btnAutoRoi:   document.getElementById("btn-auto-roi"),
  btnClearRoi:  document.getElementById("btn-clear-roi"),

  surfaceMode:      document.getElementById("surface-mode"),
  surfaceSmooth:    document.getElementById("surface-smooth"),
  surfaceSmoothVal: document.getElementById("surface-smooth-val"),
  bgThreshold:      document.getElementById("bg-threshold"),
  bgThresholdVal:   document.getElementById("bg-threshold-val"),

  btnCompute: document.getElementById("btn-compute"),
  autoUpdate: document.getElementById("auto-update"),

  plot: document.getElementById("plot"),
  plotMeta: document.getElementById("plot-meta"),
  plotTitle: document.getElementById("plot-title"),
  xLabel: document.getElementById("x-label"),
  yLabel: document.getElementById("y-label"),
  zLabel: document.getElementById("z-label"),
  fontSize: document.getElementById("font-size"),
  fontSizeVal: document.getElementById("font-size-val"),

  cmap: document.getElementById("cmap"),
  latSigma: document.getElementById("lat-sigma"),
  latSigmaVal: document.getElementById("lat-sigma-val"),
  depSigma: document.getElementById("dep-sigma"),
  depSigmaVal: document.getElementById("dep-sigma-val"),
  zMode: document.getElementById("z-mode"),
  xMode: document.getElementById("x-mode"),
  yMode: document.getElementById("y-mode"),
  plotType: document.getElementById("plot-type"),
  downsample: document.getElementById("downsample"),
  showCbar: document.getElementById("show-cbar"),
  invertY:  document.getElementById("invert-y"),
  showAxes: document.getElementById("show-axes"),
  showGrid: document.getElementById("show-grid"),

  elev: document.getElementById("elev"),
  elevVal: document.getElementById("elev-val"),
  azim: document.getElementById("azim"),
  azimVal: document.getElementById("azim-val"),
  zasp: document.getElementById("zasp"),
  zaspVal: document.getElementById("zasp-val"),

  btnPng:  document.getElementById("btn-export-png"),
  btnHtml: document.getElementById("btn-export-html"),
  btnXlsx: document.getElementById("btn-export-xlsx"),
  btnCsv:  document.getElementById("btn-export-csv"),
  btnMeta: document.getElementById("btn-export-meta"),

  toast: document.getElementById("toast"),
};

const imgCtx = els.imgCanvas.getContext("2d", { willReadFrequently: true });
const ovCtx  = els.ovCanvas.getContext("2d");

// ---------------- helpers ----------------
function showToast(m, ms = 2200) {
  els.toast.textContent = m;
  els.toast.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => els.toast.classList.add("hidden"), ms);
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function debounce(fn, ms = 80) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ---------------- image load ----------------
els.dropzone.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", e => { const f = e.target.files[0]; if (f) loadFile(f); });
["dragover","dragenter"].forEach(evt => els.dropzone.addEventListener(evt, e => { e.preventDefault(); els.dropzone.classList.add("dragover"); }));
["dragleave","drop"].forEach(evt => els.dropzone.addEventListener(evt, e => { e.preventDefault(); els.dropzone.classList.remove("dragover"); }));
els.dropzone.addEventListener("drop", e => { const f = e.dataTransfer.files[0]; if (f) loadFile(f); });

function loadFile(f) {
  state.filename = f.name;
  const r = new FileReader();
  r.onload = ev => {
    const img = new Image();
    img.onload = () => onImageLoaded(img);
    img.src = ev.target.result;
  };
  r.readAsDataURL(f);
}

function onImageLoaded(img) {
  state.image = img;
  state.imgW = img.naturalWidth;
  state.imgH = img.naturalHeight;
  state.roi = null; state.surfaceY = null; state.surface3d = null;
  state.umPerPx = null; state.calBar = null;
  els.imgCanvas.width = state.imgW; els.imgCanvas.height = state.imgH;
  els.ovCanvas.width = state.imgW;  els.ovCanvas.height = state.imgH;
  document.getElementById("stage-wrap").style.aspectRatio = `${state.imgW}/${state.imgH}`;
  imgCtx.drawImage(img, 0, 0);
  state.imgData = imgCtx.getImageData(0, 0, state.imgW, state.imgH);
  els.stageEmpty.classList.add("hidden");
  els.imageMeta.textContent = `${state.filename} · ${state.imgW} × ${state.imgH} px`;
  autoCalibrate(true);
  renderOverlay();
  updateExportButtons();
  showToast("Image loaded");
}

// ---------------- calibration ----------------
els.btnAutoCal.addEventListener("click", () => autoCalibrate(false));
els.calLength.addEventListener("change", () => {
  state.calLengthUm = Number(els.calLength.value) || 500;
  if (state.calBar) updateCalibrationFromBar();
});
els.btnManualCal.addEventListener("click", () => {
  if (!state.image) return showToast("Load an image first");
  state.manualCal.active = true; state.manualCal.points = [];
  showToast("Click the two endpoints of a known-length feature");
});
function autoCalibrate(silent) {
  if (!state.image) return;
  const bar = detectScaleBar(state.imgData);
  if (!bar) { if (!silent) showToast("No scale bar detected — use Pick two points"); return; }
  state.calBar = bar; updateCalibrationFromBar();
}
function updateCalibrationFromBar() {
  state.umPerPx = state.calLengthUm / state.calBar.lengthPx;
  els.calUmPx.textContent = state.umPerPx.toFixed(4);
  els.calStatus.textContent = `${state.calBar.kind} · ${state.calBar.lengthPx} px`;
  renderOverlay();
}

function detectScaleBar(imgData) {
  const W = imgData.width, H = imgData.height, d = imgData.data;
  const isWhite = i => d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220;
  let best = { len: 0 };
  for (let r = Math.floor(H * 0.85); r < H; r++) {
    let runLen = 0, runStart = 0, lo = 0, hi = -1;
    for (let c = 0; c < W; c++) {
      const i = (r * W + c) * 4;
      if (isWhite(i)) { if (runLen === 0) runStart = c; runLen++; }
      else if (runLen) { if (runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; } runLen = 0; }
    }
    if (runLen && runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; }
    if (hi - lo > best.len) best = { kind: "bottom", row: r, p0: lo, p1: hi, len: hi - lo };
  }
  for (let c = Math.floor(W * 0.85); c < W; c++) {
    let runLen = 0, runStart = 0, lo = 0, hi = -1;
    for (let r = 0; r < H; r++) {
      const i = (r * W + c) * 4;
      if (isWhite(i)) { if (runLen === 0) runStart = r; runLen++; }
      else if (runLen) { if (runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; } runLen = 0; }
    }
    if (runLen && runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; }
    if (hi - lo > best.len) best = { kind: "right", col: c, p0: lo, p1: hi, len: hi - lo };
  }
  if (best.len < 30) return null;
  return { kind: best.kind, row: best.row, col: best.col, p0: best.p0, p1: best.p1, lengthPx: best.len };
}

// ---------------- ROI ----------------
const ROI = { drag: null };
const HANDLE_PX = 9;
function imgScale() {
  const rect = els.ovCanvas.getBoundingClientRect();
  return { sx: state.imgW / rect.width, sy: state.imgH / rect.height, rect };
}
function mouseToImage(ev) {
  const { sx, sy, rect } = imgScale();
  return { x: clamp((ev.clientX - rect.left) * sx, 0, state.imgW - 1),
           y: clamp((ev.clientY - rect.top)  * sy, 0, state.imgH - 1) };
}
function detectHandle(p) {
  if (!state.roi) return null;
  const { sx, sy } = imgScale();
  const px = HANDLE_PX * sx, py = HANDLE_PX * sy;
  const r = state.roi;
  const within = (cx, cy) => Math.abs(p.x - cx) <= px && Math.abs(p.y - cy) <= py;
  if (within(r.x, r.y)) return "nw";
  if (within(r.x + r.w, r.y)) return "ne";
  if (within(r.x, r.y + r.h)) return "sw";
  if (within(r.x + r.w, r.y + r.h)) return "se";
  if (within(r.x + r.w / 2, r.y)) return "n";
  if (within(r.x + r.w / 2, r.y + r.h)) return "s";
  if (within(r.x, r.y + r.h / 2)) return "w";
  if (within(r.x + r.w, r.y + r.h / 2)) return "e";
  if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) return "inside";
  return null;
}
els.ovCanvas.addEventListener("mousedown", ev => {
  if (!state.image) return;
  const p = mouseToImage(ev);
  if (state.manualCal.active) {
    state.manualCal.points.push(p);
    if (state.manualCal.points.length === 2) {
      const [a, b] = state.manualCal.points;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      state.calBar = { kind: "manual", p0: 0, p1: len|0, lengthPx: Math.round(len), points: [a, b] };
      state.manualCal.active = false;
      updateCalibrationFromBar();
      showToast(`Calibration set: ${len.toFixed(1)} px = ${state.calLengthUm} µm`);
    }
    renderOverlay(); return;
  }
  const h = detectHandle(p);
  if (h) ROI.drag = { mode: h === "inside" ? "move" : "resize", handle: h, start: { ...p, roi: { ...state.roi } } };
  else { ROI.drag = { mode: "create", start: { ...p } }; state.roi = { x: p.x, y: p.y, w: 0, h: 0 }; }
});
els.ovCanvas.addEventListener("mousemove", ev => {
  if (!state.image) return;
  const p = mouseToImage(ev);
  els.cursorInfo.textContent = state.umPerPx
    ? `Pixel (${Math.round(p.x)}, ${Math.round(p.y)})  ·  µm (${(p.x * state.umPerPx).toFixed(0)}, ${(p.y * state.umPerPx).toFixed(0)})`
    : `Pixel (${Math.round(p.x)}, ${Math.round(p.y)})`;
  if (state.manualCal.active) { renderOverlay({ guidePoint: p }); return; }
  if (!ROI.drag) return;
  const r = state.roi, s = ROI.drag.start;
  if (ROI.drag.mode === "create") {
    r.x = Math.min(s.x, p.x); r.y = Math.min(s.y, p.y);
    r.w = Math.abs(p.x - s.x); r.h = Math.abs(p.y - s.y);
  } else if (ROI.drag.mode === "move") {
    const dx = p.x - s.x, dy = p.y - s.y;
    r.x = clamp(s.roi.x + dx, 0, state.imgW - r.w);
    r.y = clamp(s.roi.y + dy, 0, state.imgH - r.h);
  } else {
    const o = s.roi;
    let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
    const h = ROI.drag.handle;
    if (h.includes("n")) y0 = clamp(p.y, 0, state.imgH - 1);
    if (h.includes("s")) y1 = clamp(p.y, 0, state.imgH - 1);
    if (h.includes("w")) x0 = clamp(p.x, 0, state.imgW - 1);
    if (h.includes("e")) x1 = clamp(p.x, 0, state.imgW - 1);
    r.x = Math.min(x0, x1); r.y = Math.min(y0, y1);
    r.w = Math.abs(x1 - x0); r.h = Math.abs(y1 - y0);
  }
  renderOverlay(); updateRoiUi();
  if (els.autoUpdate.checked) recomputeIfLive();
});
window.addEventListener("mouseup", () => {
  if (!ROI.drag) return;
  if (state.roi && (state.roi.w < 4 || state.roi.h < 4)) state.roi = null;
  ROI.drag = null; renderOverlay(); updateRoiUi();
  if (els.autoUpdate.checked) buildSurface();
});

function updateRoiUi() {
  if (!state.roi) { els.roiStatus.textContent = "No ROI"; els.roiCoords.textContent = "—"; return; }
  const r = state.roi, u = state.umPerPx;
  els.roiStatus.textContent = "Active";
  els.roiCoords.textContent = `[${Math.round(r.x)}, ${Math.round(r.y)}] → [${Math.round(r.x + r.w)}, ${Math.round(r.y + r.h)}]` +
    (u ? `   (${(r.w * u).toFixed(0)} × ${(r.h * u).toFixed(0)} µm)` : "");
}

els.btnAutoRoi.addEventListener("click", () => {
  if (!state.imgData) return showToast("Load an image first");
  state.roi = autoDetectRoi(state.imgData, state.calBar);
  renderOverlay(); updateRoiUi(); buildSurface();
});
els.btnClearRoi.addEventListener("click", () => {
  state.roi = null; state.surface3d = null; state.surfaceY = null;
  renderOverlay(); updateRoiUi(); plotEmpty();
});

function autoDetectRoi(imgData, calBar) {
  const W = imgData.width, H = imgData.height, d = imgData.data;
  const T = state.bgThreshold;
  let xMin = W, yMin = H, xMax = 0, yMax = 0, cnt = 0;
  let exclTop = H, exclLeft = W;
  if (calBar) {
    if (calBar.kind === "bottom") exclTop = Math.max(0, calBar.row - 60);
    if (calBar.kind === "right")  exclLeft = Math.max(0, calBar.col - 60);
  }
  for (let y = 0; y < H; y++) if (y < exclTop) {
    for (let x = 0; x < W; x++) if (x < exclLeft) {
      const i = (y * W + x) * 4;
      const sum = d[i] + d[i + 1] + d[i + 2];
      const isWhite = d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220;
      if (sum > T && !isWhite) {
        if (x < xMin) xMin = x; if (y < yMin) yMin = y;
        if (x > xMax) xMax = x; if (y > yMax) yMax = y;
        cnt++;
      }
    }
  }
  if (cnt < 100) return null;
  return { x: xMin, y: yMin, w: xMax - xMin, h: yMax - yMin };
}

// ---------------- overlay rendering ----------------
function renderOverlay(extra = {}) {
  ovCtx.clearRect(0, 0, state.imgW, state.imgH);
  if (state.calBar) {
    ovCtx.save(); ovCtx.strokeStyle = "rgba(56,189,248,0.95)"; ovCtx.lineWidth = 3; ovCtx.beginPath();
    if (state.calBar.kind === "bottom") { ovCtx.moveTo(state.calBar.p0, state.calBar.row); ovCtx.lineTo(state.calBar.p1, state.calBar.row); }
    else if (state.calBar.kind === "right") { ovCtx.moveTo(state.calBar.col, state.calBar.p0); ovCtx.lineTo(state.calBar.col, state.calBar.p1); }
    else if (state.calBar.kind === "manual" && state.calBar.points) {
      const [a, b] = state.calBar.points; ovCtx.moveTo(a.x, a.y); ovCtx.lineTo(b.x, b.y);
    }
    ovCtx.stroke(); ovCtx.restore();
  }
  if (state.manualCal.active && state.manualCal.points.length === 1 && extra.guidePoint) {
    const a = state.manualCal.points[0], b = extra.guidePoint;
    ovCtx.save(); ovCtx.strokeStyle = "rgba(56,189,248,0.85)"; ovCtx.setLineDash([6, 6]); ovCtx.lineWidth = 3;
    ovCtx.beginPath(); ovCtx.moveTo(a.x, a.y); ovCtx.lineTo(b.x, b.y); ovCtx.stroke(); ovCtx.restore();
  }
  if (state.roi) {
    const r = state.roi;
    ovCtx.save(); ovCtx.strokeStyle = "rgba(56,189,248,0.9)"; ovCtx.lineWidth = 3; ovCtx.setLineDash([10, 5]);
    ovCtx.strokeRect(r.x, r.y, r.w, r.h); ovCtx.setLineDash([]);
    const sx = imgScale().sx, sz = HANDLE_PX * sx;
    ovCtx.fillStyle = "white"; ovCtx.strokeStyle = "rgba(15,23,42,0.9)"; ovCtx.lineWidth = 1.5;
    [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h],
     [r.x + r.w / 2, r.y], [r.x + r.w / 2, r.y + r.h],
     [r.x, r.y + r.h / 2], [r.x + r.w, r.y + r.h / 2]
    ].forEach(([cx, cy]) => { ovCtx.fillRect(cx - sz / 2, cy - sz / 2, sz, sz); ovCtx.strokeRect(cx - sz / 2, cy - sz / 2, sz, sz); });
    ovCtx.restore();
  }
  if (state.surfaceY && state.roi) {
    ovCtx.save(); ovCtx.strokeStyle = "rgba(250,204,21,0.95)"; ovCtx.lineWidth = 2.5;
    ovCtx.beginPath();
    let started = false;
    for (let i = 0; i < state.surfaceY.length; i++) {
      const y = state.surfaceY[i];
      if (y < 0) { started = false; continue; }
      const x = state.roi.x + i;
      if (!started) { ovCtx.moveTo(x, y); started = true; } else ovCtx.lineTo(x, y);
    }
    ovCtx.stroke(); ovCtx.restore();
  }
}

// ---------------- 1-D Gaussian + 2-D smoothing ----------------
function gaussian1D(input, sigma) {
  const N = input.length;
  if (sigma <= 0) return Float64Array.from(input);
  const radius = Math.max(1, Math.ceil(sigma * 4));
  const k = new Float64Array(2 * radius + 1);
  let s = 0;
  for (let i = -radius; i <= radius; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k[i + radius] = v; s += v; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const out = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let acc = 0, w = 0;
    for (let kk = -radius; kk <= radius; kk++) {
      const j = i + kk;
      if (j >= 0 && j < N) { acc += input[j] * k[kk + radius]; w += k[kk + radius]; }
    }
    out[i] = acc / w;
  }
  return out;
}

function smoothMatrix2D(Z, NaNmask, sigmaR, sigmaC) {
  // Z is a flat Float64Array of size R*C with NaN allowed; NaNmask same shape (1 if NaN).
  const R = Z.length, C = Z[0].length;
  // first along columns (depth), then along rows (lateral)
  const tmp = new Array(R);
  for (let r = 0; r < R; r++) tmp[r] = new Float64Array(C);
  // depth direction (per column)
  for (let c = 0; c < C; c++) {
    const col = new Float64Array(R), msk = new Float64Array(R);
    for (let r = 0; r < R; r++) { col[r] = NaNmask[r][c] ? 0 : Z[r][c]; msk[r] = NaNmask[r][c] ? 0 : 1; }
    const sm = gaussian1D(col, sigmaR), wm = gaussian1D(msk, sigmaR);
    for (let r = 0; r < R; r++) tmp[r][c] = wm[r] > 1e-3 ? sm[r] / wm[r] : NaN;
  }
  // lateral direction (per row)
  const out = new Array(R);
  for (let r = 0; r < R; r++) {
    const row = tmp[r];
    const masked = new Float64Array(C), msk = new Float64Array(C);
    for (let c = 0; c < C; c++) { masked[c] = isNaN(row[c]) ? 0 : row[c]; msk[c] = isNaN(row[c]) ? 0 : 1; }
    const sm = gaussian1D(masked, sigmaC), wm = gaussian1D(msk, sigmaC);
    out[r] = new Float64Array(C);
    for (let c = 0; c < C; c++) out[r][c] = wm[c] > 1e-3 ? sm[c] / wm[c] : NaN;
  }
  return out;
}

// ---------------- surface computation ----------------
els.btnCompute.addEventListener("click", buildSurface);
els.surfaceMode.addEventListener("change", buildSurface);
els.surfaceSmooth.addEventListener("input", () => {
  state.surfaceSmooth = +els.surfaceSmooth.value;
  els.surfaceSmoothVal.textContent = state.surfaceSmooth;
});
els.surfaceSmooth.addEventListener("change", buildSurface);
els.bgThreshold.addEventListener("input", () => {
  state.bgThreshold = +els.bgThreshold.value;
  els.bgThresholdVal.textContent = state.bgThreshold;
});
els.bgThreshold.addEventListener("change", buildSurface);
const recomputeIfLive = debounce(() => { if (els.autoUpdate.checked) buildSurface(); }, 80);

function smoothSurfaceLine(arr, sigma) {
  const W = arr.length;
  if (sigma <= 0) return;
  const valid = [];
  for (let i = 0; i < W; i++) if (arr[i] >= 0) valid.push(i);
  if (valid.length < 2) return;
  const tmp = new Float64Array(W);
  let ptr = 0;
  for (let i = 0; i < W; i++) {
    if (arr[i] >= 0) tmp[i] = arr[i];
    else {
      while (ptr + 1 < valid.length && valid[ptr + 1] < i) ptr++;
      const a = valid[ptr], b = valid[Math.min(ptr + 1, valid.length - 1)];
      tmp[i] = a === b ? arr[a] : arr[a] + (arr[b] - arr[a]) * ((i - a) / (b - a));
    }
  }
  const sm = gaussian1D(tmp, sigma);
  for (let i = 0; i < W; i++) arr[i] = arr[i] >= 0 ? Math.round(sm[i]) : -1;
}

function buildSurface() {
  if (!state.imgData || !state.roi) return;
  const r = state.roi;
  const W = state.imgW, H = state.imgH;
  const data = state.imgData.data;
  const T = state.bgThreshold;

  const x0 = Math.round(r.x), y0 = Math.round(r.y);
  const x1 = Math.round(r.x + r.w), y1 = Math.round(r.y + r.h);
  const ww = x1 - x0, hh = y1 - y0;
  if (ww < 6 || hh < 6) return;

  // surface row per column
  const surface = new Int32Array(ww);
  if (els.surfaceMode.checked) {
    for (let cx = 0; cx < ww; cx++) {
      let f = -1;
      for (let cy = 0; cy < hh; cy++) {
        const i = ((y0 + cy) * W + (x0 + cx)) * 4;
        const sum = data[i] + data[i + 1] + data[i + 2];
        const isWhite = data[i] > 220 && data[i + 1] > 220 && data[i + 2] > 220;
        if (sum > T && !isWhite) { f = y0 + cy; break; }
      }
      surface[cx] = f;
    }
    smoothSurfaceLine(surface, state.surfaceSmooth);
  } else {
    for (let cx = 0; cx < ww; cx++) surface[cx] = y0;
  }
  state.surfaceY = surface;

  // 2-D matrix Rt[d][cx] of red values, NaN where outside ROI
  const Rt = new Array(hh);
  const NaNmask = new Array(hh);
  for (let d = 0; d < hh; d++) {
    Rt[d] = new Float64Array(ww);
    NaNmask[d] = new Uint8Array(ww);
  }
  for (let cx = 0; cx < ww; cx++) {
    const sy = surface[cx];
    if (sy < 0) {
      for (let d = 0; d < hh; d++) NaNmask[d][cx] = 1;
      continue;
    }
    const dMaxAvail = Math.min(H - sy, hh);
    for (let d = 0; d < hh; d++) {
      if (d >= dMaxAvail) { NaNmask[d][cx] = 1; continue; }
      const yy = sy + d;
      const i = (yy * W + (x0 + cx)) * 4;
      const sum = data[i] + data[i + 1] + data[i + 2];
      const isWhite = data[i] > 220 && data[i + 1] > 220 && data[i + 2] > 220;
      if (sum > T && !isWhite) { Rt[d][cx] = data[i]; }
      else { NaNmask[d][cx] = 1; }
    }
  }

  state.surface3d = { Rt, NaNmask, ww, hh };
  drawPlot();
  updateExportButtons();
}

// ---------------- plot ----------------
els.plotTitle.addEventListener("input", drawPlot);
els.xLabel.addEventListener("input", drawPlot);
els.yLabel.addEventListener("input", drawPlot);
els.zLabel.addEventListener("input", drawPlot);
els.fontSize.addEventListener("input", () => { els.fontSizeVal.textContent = els.fontSize.value; drawPlot(); });
els.cmap.addEventListener("change", drawPlot);
els.zMode.addEventListener("change", drawPlot);
els.xMode.addEventListener("change", drawPlot);
els.yMode.addEventListener("change", drawPlot);
els.plotType.addEventListener("change", drawPlot);
els.downsample.addEventListener("change", drawPlot);
els.showCbar.addEventListener("change", drawPlot);
els.invertY.addEventListener("change", drawPlot);
els.showAxes.addEventListener("change", drawPlot);
els.showGrid.addEventListener("change", drawPlot);
els.elev.addEventListener("input", () => { els.elevVal.textContent = els.elev.value; drawPlot(); });
els.azim.addEventListener("input", () => { els.azimVal.textContent = els.azim.value; drawPlot(); });
els.zasp.addEventListener("input", () => { els.zaspVal.textContent = (+els.zasp.value).toFixed(2); drawPlot(); });
els.latSigma.addEventListener("input", () => { els.latSigmaVal.textContent = els.latSigma.value; drawPlot(); });
els.depSigma.addEventListener("input", () => { els.depSigmaVal.textContent = els.depSigma.value; drawPlot(); });

function plotEmpty() {
  Plotly.newPlot(els.plot, [], {
    margin: { l: 0, r: 0, t: 30, b: 0 },
    annotations: [{
      text: "Load an image, draw an ROI, then click \"Build 3D surface\".",
      showarrow: false, font: { color: "#94a3b8", size: 14 },
      x: 0.5, y: 0.5, xref: "paper", yref: "paper"
    }]
  }, { responsive: true, displaylogo: false });
}

function buildPlotData() {
  const s = state.surface3d;
  if (!s) return null;
  const { Rt, NaNmask, ww, hh } = s;

  // Smooth
  const sigmaR = +els.depSigma.value, sigmaC = +els.latSigma.value;
  const Z = (sigmaR > 0 || sigmaC > 0) ? smoothMatrix2D(Rt, NaNmask, sigmaR, sigmaC) : Rt.map(row => Float64Array.from(row));

  // Mask
  for (let r = 0; r < hh; r++) for (let c = 0; c < ww; c++) if (NaNmask[r][c]) Z[r][c] = NaN;

  // Downsample
  const ds = +els.downsample.value;
  const hh2 = Math.floor(hh / ds), ww2 = Math.floor(ww / ds);
  const Zds = new Array(hh2);
  for (let r = 0; r < hh2; r++) {
    Zds[r] = new Array(ww2);
    for (let c = 0; c < ww2; c++) Zds[r][c] = Z[r * ds][c * ds];
  }

  const um = state.umPerPx || 1;
  const lat = new Array(ww2), dep = new Array(hh2);
  for (let c = 0; c < ww2; c++) lat[c] = c * ds * um;
  for (let r = 0; r < hh2; r++) dep[r] = r * ds * um;

  // X / Y normalisation
  const xMode = els.xMode.value, yMode = els.yMode.value;
  const latMax = lat[lat.length - 1] || 1, depMax = dep[dep.length - 1] || 1;
  const X = xMode === "norm" ? lat.map(v => v / latMax) :
            xMode === "pct"  ? lat.map(v => 100 * v / latMax) : lat;
  const Y = yMode === "norm" ? dep.map(v => v / depMax) :
            yMode === "pct"  ? dep.map(v => 100 * v / depMax) : dep;

  // Z scaling
  let zMin = +Infinity, zMax = -Infinity;
  for (let r = 0; r < hh2; r++) for (let c = 0; c < ww2; c++) {
    const v = Zds[r][c]; if (!isNaN(v)) { if (v < zMin) zMin = v; if (v > zMax) zMax = v; }
  }
  const zMode = els.zMode.value;
  let Zout = Zds, zUnit = "8-bit";
  if (zMode === "norm" || zMode === "pct") {
    const den = Math.max(zMax - zMin, 1e-6), s = zMode === "pct" ? 100 : 1;
    Zout = Zds.map(row => row.map(v => isNaN(v) ? NaN : s * (v - zMin) / den));
    zUnit = zMode === "pct" ? "%" : "0–1";
  }

  return { X, Y, Z: Zout, zUnit, latMax, depMax, ww2, hh2, ds, zMin, zMax };
}

function drawPlot() {
  const data = buildPlotData();
  if (!data) { plotEmpty(); return; }
  const { X, Y, Z, zUnit, ww2, hh2 } = data;
  const fs = +els.fontSize.value;
  const cmap = els.cmap.value;
  const showCbar = els.showCbar.checked;

  const xMode = els.xMode.value, yMode = els.yMode.value, zMode = els.zMode.value;
  const xUnitLabel = xMode === "um" ? "µm" : (xMode === "pct" ? "%" : "");
  const yUnitLabel = yMode === "um" ? "µm" : (yMode === "pct" ? "%" : "");
  const zUnitLabel = zMode === "raw" ? "8-bit" : (zMode === "pct" ? "%" : "0–1");

  const isHeat = els.plotType.value === "heatmap";
  const trace = {
    x: X, y: Y, z: Z,
    colorscale: cmap, showscale: showCbar,
    colorbar: { title: { text: els.zLabel.value, font: { size: fs - 1 } }, tickfont: { size: fs - 2 } },
    hovertemplate: `lat=%{x:.1f} ${xUnitLabel}<br>depth=%{y:.1f} ${yUnitLabel}<br>I=%{z:.2f} ${zUnitLabel}<extra></extra>`,
  };
  trace.type = isHeat ? "heatmap" : "surface";
  if (!isHeat) {
    trace.contours = { z: { show: false } };
    trace.lighting = { ambient: 0.65, diffuse: 0.5, specular: 0.18, roughness: 0.5 };
    trace.lightposition = { x: 50, y: 200, z: 1000 };
  }

  const elev = +els.elev.value, azim = +els.azim.value, zasp = +els.zasp.value;
  // Convert (elev, azim) to Plotly camera eye
  const radE = elev * Math.PI / 180, radA = azim * Math.PI / 180;
  const r = 2.0;
  const eye = { x: r * Math.cos(radE) * Math.sin(radA), y: -r * Math.cos(radE) * Math.cos(radA), z: r * Math.sin(radE) };

  const layout = {
    title: { text: els.plotTitle.value, font: { size: fs + 2 } },
    margin: { l: isHeat ? 70 : 0, r: 0, t: 50, b: isHeat ? 60 : 0 },
    paper_bgcolor: "#ffffff",
    plot_bgcolor: "#ffffff",
  };
  if (isHeat) {
    layout.xaxis = {
      title: { text: els.xLabel.value, font: { size: fs } },
      tickfont: { size: fs - 1 }, showgrid: els.showGrid.checked
    };
    layout.yaxis = {
      title: { text: els.yLabel.value, font: { size: fs } },
      tickfont: { size: fs - 1 }, showgrid: els.showGrid.checked,
      autorange: els.invertY.checked ? "reversed" : true
    };
  } else {
    layout.scene = {
      camera: { eye },
      aspectmode: "manual",
      aspectratio: { x: 1.4, y: 1.4, z: zasp },
      xaxis: {
        title: { text: els.xLabel.value, font: { size: fs } },
        showgrid: els.showGrid.checked, gridcolor: "#cbd5e1",
        showticklabels: els.showAxes.checked,
        tickfont: { size: fs - 2 }
      },
      yaxis: {
        title: { text: els.yLabel.value, font: { size: fs } },
        showgrid: els.showGrid.checked, gridcolor: "#cbd5e1",
        showticklabels: els.showAxes.checked,
        tickfont: { size: fs - 2 },
        autorange: els.invertY.checked ? "reversed" : true
      },
      zaxis: {
        title: { text: els.zLabel.value, font: { size: fs } },
        showgrid: els.showGrid.checked, gridcolor: "#cbd5e1",
        showticklabels: els.showAxes.checked,
        tickfont: { size: fs - 2 }
      }
    };
  }

  Plotly.react(els.plot, [trace], layout, { responsive: true, displaylogo: false });
  els.plotMeta.textContent = `${ww2} × ${hh2} grid · ds=${data.ds}× · raw range ${data.zMin.toFixed(1)}–${data.zMax.toFixed(1)}`;
}

// ---------------- exports ----------------
function updateExportButtons() {
  const ok = !!state.surface3d;
  [els.btnPng, els.btnHtml, els.btnXlsx, els.btnCsv, els.btnMeta].forEach(b => {
    b.disabled = !ok;
    b.toggleAttribute("disabled", !ok);
  });
}
function safeStem() {
  return (state.filename || "image").replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "_");
}

els.btnPng.addEventListener("click", () => {
  Plotly.downloadImage(els.plot, { format: "png", filename: `${safeStem()}_surface3d`, width: 1600, height: 1100, scale: 2 });
});

els.btnHtml.addEventListener("click", () => {
  // Get the current plot data + layout and embed in a self-contained HTML that loads Plotly from CDN
  const gd = els.plot;
  const data = JSON.stringify(gd.data);
  const layout = JSON.stringify(gd.layout);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
  <title>${safeStem()} — 3D surface</title>
  <script src="https://cdn.plot.ly/plotly-2.35.2.min.js"><\/script></head>
  <body style="margin:0;padding:0">
  <div id="p" style="width:100vw;height:100vh"></div>
  <script>Plotly.newPlot("p", ${data}, ${layout}, {responsive:true, displaylogo:false});<\/script>
  </body></html>`;
  saveAs(new Blob([html], { type: "text/html" }), `${safeStem()}_surface3d.html`);
});

els.btnCsv.addEventListener("click", () => {
  if (!state.surface3d) return;
  const d = buildPlotData(); if (!d) return;
  const um = state.umPerPx || 1;
  // Header: lateral coordinates as columns
  let txt = "depth_um";
  for (const x of d.X) txt += "," + x.toFixed(3);
  txt += "\n";
  for (let r = 0; r < d.hh2; r++) {
    txt += d.Y[r].toFixed(3);
    for (let c = 0; c < d.ww2; c++) txt += "," + (isNaN(d.Z[r][c]) ? "" : d.Z[r][c].toFixed(3));
    txt += "\n";
  }
  saveAs(new Blob([txt], { type: "text/csv" }), `${safeStem()}_surface3d.csv`);
});

els.btnXlsx.addEventListener("click", () => {
  if (!state.surface3d) return;
  const d = buildPlotData(); if (!d) return;
  const aoa = [["depth\\lateral", ...d.X.map(v => +v.toFixed(3))]];
  for (let r = 0; r < d.hh2; r++) {
    const row = [+d.Y[r].toFixed(3)];
    for (let c = 0; c < d.ww2; c++) row.push(isNaN(d.Z[r][c]) ? "" : +d.Z[r][c].toFixed(3));
    aoa.push(row);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "surface");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ["Field", "Value"],
    ["Filename", state.filename || ""],
    ["Image (px)", `${state.imgW} × ${state.imgH}`],
    ["µm / pixel", state.umPerPx || ""],
    ["ROI (px)", state.roi ? `${state.roi.x|0}, ${state.roi.y|0}, ${state.roi.w|0}, ${state.roi.h|0}` : ""],
    ["Depth smoothing σ (px)", +els.depSigma.value],
    ["Lateral smoothing σ (px)", +els.latSigma.value],
    ["Downsample", +els.downsample.value],
    ["Z mode", els.zMode.value],
    ["X mode", els.xMode.value],
    ["Y mode", els.yMode.value],
    ["Generated", new Date().toISOString()]
  ]), "metadata");
  saveAs(new Blob([XLSX.write(wb, { bookType: "xlsx", type: "array" })], { type: "application/octet-stream" }),
         `${safeStem()}_surface3d.xlsx`);
});

els.btnMeta.addEventListener("click", () => {
  const meta = {
    filename: state.filename,
    image_size_px: { W: state.imgW, H: state.imgH },
    um_per_pixel: state.umPerPx,
    roi_px: state.roi,
    surface_smoothing_px: state.surfaceSmooth,
    bg_threshold: state.bgThreshold,
    matrix_shape_after_downsample: state.surface3d ? [Math.floor(state.surface3d.hh / +els.downsample.value), Math.floor(state.surface3d.ww / +els.downsample.value)] : null,
    settings: {
      lat_sigma_px: +els.latSigma.value, dep_sigma_px: +els.depSigma.value,
      downsample: +els.downsample.value,
      x_mode: els.xMode.value, y_mode: els.yMode.value, z_mode: els.zMode.value,
      cmap: els.cmap.value, plot_type: els.plotType.value,
      camera: { elev: +els.elev.value, azim: +els.azim.value, z_aspect: +els.zasp.value }
    },
    generated_at: new Date().toISOString()
  };
  saveAs(new Blob([JSON.stringify(meta, null, 2)], { type: "application/json" }),
         `${safeStem()}_surface3d_metadata.json`);
});

plotEmpty();
updateExportButtons();
console.log("Cartilage IF 3D Surface page ready.");
