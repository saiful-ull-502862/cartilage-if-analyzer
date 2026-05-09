/* =========================================================================
 * Cartilage IF — Depth-Profile Analyzer
 *   - Image loaded onto canvas
 *   - Interactive ROI rectangle (drag, resize, move)
 *   - Auto / manual scale-bar calibration
 *   - Auto articular-surface detection inside ROI
 *   - Live red-channel intensity-vs-depth profile (Plotly)
 *   - Excel / CSV / PNG / SVG / metadata exports
 *
 *  All processing runs client-side. No server, no upload.
 * ========================================================================= */

// =========================================================================
// 1. Application state
// =========================================================================
const state = {
  image: null,           // HTMLImageElement
  imgW: 0, imgH: 0,      // natural image dimensions (px)
  imgData: null,         // ImageData (RGBA, full image)
  scale: 1,              // displayCanvas/imageNatural scaling factor
  umPerPx: null,         // calibration
  calBar: null,          // calibration bar info {kind, p0, p1, lengthPx, lengthUm}
  roi: null,             // {x, y, w, h} in image-natural pixel coords
  surfaceY: null,        // Float32Array of length = roi.w (image rows of surface)
  profile: null,         // {depthUm, raw, norm, smoothed, nCols, surfaceMeanY}
  manualCal: { active: false, points: [] },
  calLengthUm: 500,
  bgThreshold: 25,
  surfaceSmooth: 15,
  smoothSigma: 3,
  filename: null,
};

// =========================================================================
// 2. DOM references
// =========================================================================
const els = {
  fileInput:    document.getElementById("file-input"),
  dropzone:     document.getElementById("dropzone"),
  stageWrap:    document.getElementById("stage-wrap"),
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
  surfaceMode:  document.getElementById("surface-mode"),
  surfaceSmooth:document.getElementById("surface-smooth"),
  surfaceSmoothVal: document.getElementById("surface-smooth-val"),
  bgThreshold:  document.getElementById("bg-threshold"),
  bgThresholdVal: document.getElementById("bg-threshold-val"),
  btnCompute:   document.getElementById("btn-compute"),
  autoUpdate:   document.getElementById("auto-update"),

  plot:         document.getElementById("plot"),
  plotMeta:     document.getElementById("plot-meta"),
  plotTitle:    document.getElementById("plot-title"),
  xLabel:       document.getElementById("x-label"),
  yLabel:       document.getElementById("y-label"),
  fontSize:     document.getElementById("font-size"),
  fontSizeVal:  document.getElementById("font-size-val"),
  smoothSigma:  document.getElementById("smooth-sigma"),
  smoothVal:    document.getElementById("smooth-val"),
  lineColor:    document.getElementById("line-color"),
  yScale:       document.getElementById("y-scale"),
  showRaw:      document.getElementById("show-raw"),
  showSmoothed: document.getElementById("show-smoothed"),
  showGrid:     document.getElementById("show-grid"),
  showFill:     document.getElementById("show-fill"),
  legendPos:    document.getElementById("legend-pos"),
  legendFont:   document.getElementById("legend-font"),
  legendFontVal:document.getElementById("legend-font-val"),
  xMode:        document.getElementById("x-mode"),

  btnXlsx:      document.getElementById("btn-export-xlsx"),
  btnCsv:       document.getElementById("btn-export-csv"),
  btnPng:       document.getElementById("btn-export-png"),
  btnSvg:       document.getElementById("btn-export-svg"),
  btnRoi:       document.getElementById("btn-export-roi"),
  btnMeta:      document.getElementById("btn-export-meta"),

  mSize:    document.getElementById("m-size"),
  mCal:     document.getElementById("m-cal"),
  mRoi:     document.getElementById("m-roi"),
  mDepth:   document.getElementById("m-depth"),
  mSurface: document.getElementById("m-surface"),
  mPeak:    document.getElementById("m-peak"),
  mPeakd:   document.getElementById("m-peakd"),
  mHalf:    document.getElementById("m-half"),
  mAup:     document.getElementById("m-aup"),

  btnHelp:   document.getElementById("btn-help"),
  helpModal: document.getElementById("help-modal"),
  helpClose: document.getElementById("help-close"),
  toast:     document.getElementById("toast"),
};

const imgCtx = els.imgCanvas.getContext("2d", { willReadFrequently: true });
const ovCtx  = els.ovCanvas.getContext("2d");

// =========================================================================
// 3. Utility helpers
// =========================================================================
function showToast(msg, ms = 2200) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => els.toast.classList.add("hidden"), ms);
}

function debounce(fn, ms = 80) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function fmt(n, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return Number(n).toFixed(d);
}

// =========================================================================
// 4. Image loading
// =========================================================================
els.dropzone.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", e => {
  const f = e.target.files[0];
  if (f) loadFile(f);
});

["dragover","dragenter"].forEach(evt =>
  els.dropzone.addEventListener(evt, e => { e.preventDefault(); els.dropzone.classList.add("dragover"); }));
["dragleave","drop"].forEach(evt =>
  els.dropzone.addEventListener(evt, e => { e.preventDefault(); els.dropzone.classList.remove("dragover"); }));
els.dropzone.addEventListener("drop", e => {
  const f = e.dataTransfer.files[0];
  if (f) loadFile(f);
});

function loadFile(file) {
  state.filename = file.name;
  const reader = new FileReader();
  reader.onload = ev => {
    const img = new Image();
    img.onload = () => onImageLoaded(img);
    img.onerror = () => showToast("Could not decode image");
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function onImageLoaded(img) {
  state.image = img;
  state.imgW = img.naturalWidth;
  state.imgH = img.naturalHeight;
  state.roi = null;
  state.surfaceY = null;
  state.profile = null;
  state.umPerPx = null;
  state.calBar = null;

  // size canvases at natural resolution; CSS scales them visually
  els.imgCanvas.width = state.imgW;
  els.imgCanvas.height = state.imgH;
  els.ovCanvas.width = state.imgW;
  els.ovCanvas.height = state.imgH;
  els.stageWrap.style.aspectRatio = `${state.imgW}/${state.imgH}`;

  imgCtx.drawImage(img, 0, 0);
  state.imgData = imgCtx.getImageData(0, 0, state.imgW, state.imgH);
  els.stageEmpty.classList.add("hidden");

  els.imageMeta.textContent = `${file_basename(state.filename)} · ${state.imgW} × ${state.imgH} px`;
  els.mSize.textContent = `${state.imgW} × ${state.imgH} px`;

  // try to auto-calibrate immediately
  autoCalibrate(true);
  renderOverlay();
  updateExportButtons();
  showToast("Image loaded");
}

function file_basename(p) { return (p || "").replace(/\\/g, "/").split("/").pop(); }

// =========================================================================
// 5. Calibration
// =========================================================================
els.btnAutoCal.addEventListener("click", () => autoCalibrate(false));
els.calLength.addEventListener("change", () => {
  state.calLengthUm = Number(els.calLength.value) || 500;
  if (state.calBar) updateCalibrationFromBar();
});

els.btnManualCal.addEventListener("click", () => {
  if (!state.image) return showToast("Load an image first");
  state.manualCal.active = true;
  state.manualCal.points = [];
  showToast("Click the two endpoints of a known-length feature");
  els.ovCanvas.style.cursor = "crosshair";
});

function autoCalibrate(silent) {
  if (!state.image) return;
  const bar = detectScaleBar(state.imgData);
  if (!bar) {
    if (!silent) showToast("No scale bar detected — use Pick two points");
    els.calStatus.textContent = "Not set";
    return;
  }
  state.calBar = bar;
  updateCalibrationFromBar();
}

function updateCalibrationFromBar() {
  const len = state.calBar.lengthPx;
  state.umPerPx = state.calLengthUm / len;
  els.calUmPx.textContent = state.umPerPx.toFixed(4);
  els.mCal.textContent = state.umPerPx.toFixed(4);
  els.calStatus.textContent = `${state.calBar.kind} · ${len} px`;
  renderOverlay();
  recomputeIfLive();
}

/**
 * detectScaleBar(imageData)
 * Look for the longest run of "near-white" pixels along a single row in the
 * lower 15 % of the image and along a single column in the right-most 15 %.
 * Whichever is longest is taken as the scale bar's spine.
 */
function detectScaleBar(imgData) {
  const W = imgData.width, H = imgData.height, d = imgData.data;
  const isWhite = (i) => d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220;

  let best = { len: 0 };

  // bottom rows (last 15 %)
  const rowStart = Math.floor(H * 0.85);
  for (let r = rowStart; r < H; r++) {
    let runLen = 0, runStart = 0, lo = 0, hi = -1;
    for (let c = 0; c < W; c++) {
      const idx = (r * W + c) * 4;
      if (isWhite(idx)) {
        if (runLen === 0) runStart = c;
        runLen++;
      } else if (runLen > 0) {
        if (runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; }
        runLen = 0;
      }
    }
    if (runLen > 0 && runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; }
    if (hi - lo > best.len) best = { kind: "bottom", row: r, p0: lo, p1: hi, len: hi - lo };
  }

  // right columns (last 15 %)
  const colStart = Math.floor(W * 0.85);
  for (let c = colStart; c < W; c++) {
    let runLen = 0, runStart = 0, lo = 0, hi = -1;
    for (let r = 0; r < H; r++) {
      const idx = (r * W + c) * 4;
      if (isWhite(idx)) {
        if (runLen === 0) runStart = r;
        runLen++;
      } else if (runLen > 0) {
        if (runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; }
        runLen = 0;
      }
    }
    if (runLen > 0 && runLen > hi - lo) { lo = runStart; hi = runStart + runLen - 1; }
    if (hi - lo > best.len) best = { kind: "right", col: c, p0: lo, p1: hi, len: hi - lo };
  }

  if (best.len < 30) return null;
  return { kind: best.kind, row: best.row, col: best.col, p0: best.p0, p1: best.p1, lengthPx: best.len };
}

// =========================================================================
// 6. ROI interaction
// =========================================================================
const ROI = {
  drag: null,        // {mode: 'create' | 'move' | 'resize', handle: 'nw'|..|'n'|.., start: {x,y,roi}}
  hover: null,       // current handle under mouse
};

const HANDLE_PX = 9;

function imgToCanvasScale() {
  // The canvas internal size = natural size; CSS may scale it. We map mouse
  // coordinates (CSS px) back to natural px using getBoundingClientRect.
  const rect = els.ovCanvas.getBoundingClientRect();
  return { sx: state.imgW / rect.width, sy: state.imgH / rect.height, rect };
}
function mouseToImagePx(ev) {
  const { sx, sy, rect } = imgToCanvasScale();
  const x = (ev.clientX - rect.left) * sx;
  const y = (ev.clientY - rect.top)  * sy;
  return { x: clamp(x, 0, state.imgW - 1), y: clamp(y, 0, state.imgH - 1) };
}

els.ovCanvas.addEventListener("mousedown", onMouseDown);
els.ovCanvas.addEventListener("mousemove", onMouseMove);
window.addEventListener("mouseup", onMouseUp);

function detectHandle(p) {
  if (!state.roi) return null;
  const { sx, sy } = imgToCanvasScale();
  const px = HANDLE_PX * sx, py = HANDLE_PX * sy;
  const r = state.roi;
  const within = (cx, cy) => Math.abs(p.x - cx) <= px && Math.abs(p.y - cy) <= py;

  // corners
  if (within(r.x, r.y))                 return "nw";
  if (within(r.x + r.w, r.y))           return "ne";
  if (within(r.x, r.y + r.h))           return "sw";
  if (within(r.x + r.w, r.y + r.h))     return "se";
  // edges
  if (within(r.x + r.w / 2, r.y))       return "n";
  if (within(r.x + r.w / 2, r.y + r.h)) return "s";
  if (within(r.x,     r.y + r.h / 2))   return "w";
  if (within(r.x + r.w, r.y + r.h / 2)) return "e";

  // inside
  if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) return "inside";
  return null;
}

function setCursorForHandle(h) {
  const c = els.ovCanvas;
  c.classList.remove("cursor-ew", "cursor-ns", "cursor-nwse", "cursor-nesw", "cursor-move");
  switch (h) {
    case "n": case "s": c.classList.add("cursor-ns"); break;
    case "e": case "w": c.classList.add("cursor-ew"); break;
    case "nw": case "se": c.classList.add("cursor-nwse"); break;
    case "ne": case "sw": c.classList.add("cursor-nesw"); break;
    case "inside": c.classList.add("cursor-move"); break;
    default: c.style.cursor = "crosshair";
  }
}

function onMouseDown(ev) {
  if (!state.image) return;
  const p = mouseToImagePx(ev);

  // Manual calibration mode?
  if (state.manualCal.active) {
    state.manualCal.points.push(p);
    if (state.manualCal.points.length === 2) {
      const [a, b] = state.manualCal.points;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      state.calBar = { kind: "manual", p0: 0, p1: len | 0, lengthPx: Math.round(len), points: [a, b] };
      state.manualCal.active = false;
      els.ovCanvas.style.cursor = "crosshair";
      updateCalibrationFromBar();
      showToast(`Calibration set: ${len.toFixed(1)} px = ${state.calLengthUm} µm`);
    }
    renderOverlay();
    return;
  }

  const h = detectHandle(p);
  if (h) {
    ROI.drag = { mode: h === "inside" ? "move" : "resize", handle: h, start: { ...p, roi: { ...state.roi } } };
  } else {
    ROI.drag = { mode: "create", handle: null, start: { ...p } };
    state.roi = { x: p.x, y: p.y, w: 0, h: 0 };
  }
  ev.preventDefault();
}

function onMouseMove(ev) {
  if (!state.image) return;
  const p = mouseToImagePx(ev);

  // cursor info
  if (state.umPerPx) {
    els.cursorInfo.textContent =
      `Pixel (${Math.round(p.x)}, ${Math.round(p.y)})  ·  ` +
      `µm (${(p.x * state.umPerPx).toFixed(0)}, ${(p.y * state.umPerPx).toFixed(0)})`;
  } else {
    els.cursorInfo.textContent = `Pixel (${Math.round(p.x)}, ${Math.round(p.y)})`;
  }

  if (state.manualCal.active) {
    renderOverlay({ guidePoint: p });
    return;
  }

  if (!ROI.drag) {
    const h = detectHandle(p);
    setCursorForHandle(h);
    return;
  }

  const r = state.roi;
  const s = ROI.drag.start;

  if (ROI.drag.mode === "create") {
    r.x = Math.min(s.x, p.x);
    r.y = Math.min(s.y, p.y);
    r.w = Math.abs(p.x - s.x);
    r.h = Math.abs(p.y - s.y);
  } else if (ROI.drag.mode === "move") {
    const dx = p.x - s.x, dy = p.y - s.y;
    r.x = clamp(s.roi.x + dx, 0, state.imgW - r.w);
    r.y = clamp(s.roi.y + dy, 0, state.imgH - r.h);
  } else if (ROI.drag.mode === "resize") {
    const orig = s.roi;
    let x0 = orig.x, y0 = orig.y, x1 = orig.x + orig.w, y1 = orig.y + orig.h;
    const h = ROI.drag.handle;
    if (h.includes("n")) y0 = clamp(p.y, 0, state.imgH - 1);
    if (h.includes("s")) y1 = clamp(p.y, 0, state.imgH - 1);
    if (h.includes("w")) x0 = clamp(p.x, 0, state.imgW - 1);
    if (h.includes("e")) x1 = clamp(p.x, 0, state.imgW - 1);
    r.x = Math.min(x0, x1); r.y = Math.min(y0, y1);
    r.w = Math.abs(x1 - x0); r.h = Math.abs(y1 - y0);
  }

  renderOverlay();
  updateRoiUi();
  if (els.autoUpdate.checked) recomputeIfLive();
}

function onMouseUp() {
  if (!ROI.drag) return;
  if (state.roi && (state.roi.w < 4 || state.roi.h < 4)) state.roi = null;
  ROI.drag = null;
  renderOverlay();
  updateRoiUi();
  if (els.autoUpdate.checked) recomputeProfile();
}

function updateRoiUi() {
  if (!state.roi) {
    els.roiStatus.textContent = "No ROI";
    els.roiCoords.textContent = "—";
    els.mRoi.textContent = "—";
    return;
  }
  const r = state.roi;
  const u = state.umPerPx;
  els.roiStatus.textContent = "Active";
  els.roiCoords.textContent =
    `[${Math.round(r.x)}, ${Math.round(r.y)}] → [${Math.round(r.x + r.w)}, ${Math.round(r.y + r.h)}] px` +
    (u ? `   (${(r.w * u).toFixed(0)} × ${(r.h * u).toFixed(0)} µm)` : "");
  els.mRoi.textContent = u
    ? `${(r.w * u).toFixed(0)} × ${(r.h * u).toFixed(0)} µm`
    : `${Math.round(r.w)} × ${Math.round(r.h)} px`;
}

els.btnAutoRoi.addEventListener("click", () => {
  if (!state.imgData) return showToast("Load an image first");
  state.roi = autoDetectRoi(state.imgData, state.calBar);
  renderOverlay();
  updateRoiUi();
  recomputeProfile();
});
els.btnClearRoi.addEventListener("click", () => {
  state.roi = null; state.profile = null; state.surfaceY = null;
  renderOverlay(); updateRoiUi(); resetMetrics(); plotEmpty();
});

function autoDetectRoi(imgData, calBar) {
  // build tissue mask (R+G+B > threshold AND not white) and find bbox of largest connected blob
  const W = imgData.width, H = imgData.height, d = imgData.data;
  const T = state.bgThreshold;
  let xMin = W, yMin = H, xMax = 0, yMax = 0;
  // exclusion zone for scale bar overlay
  let exclTop = H, exclLeft = W;
  if (calBar) {
    if (calBar.kind === "bottom") exclTop  = Math.max(0, calBar.row - 60);
    if (calBar.kind === "right")  exclLeft = Math.max(0, calBar.col - 60);
  }

  let count = 0;
  for (let y = 0; y < H; y++) {
    if (y >= exclTop) continue;
    for (let x = 0; x < W; x++) {
      if (x >= exclLeft) continue;
      const i = (y * W + x) * 4;
      const sum = d[i] + d[i + 1] + d[i + 2];
      const isWhite = d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220;
      if (sum > T && !isWhite) {
        if (x < xMin) xMin = x;
        if (y < yMin) yMin = y;
        if (x > xMax) xMax = x;
        if (y > yMax) yMax = y;
        count++;
      }
    }
  }
  if (count < 100) return null;
  return { x: xMin, y: yMin, w: xMax - xMin, h: yMax - yMin };
}

// =========================================================================
// 7. Render overlay (ROI + handles + scale bar + surface)
// =========================================================================
function renderOverlay(extra = {}) {
  ovCtx.clearRect(0, 0, state.imgW, state.imgH);

  // Scale-bar marker
  if (state.calBar) {
    ovCtx.save();
    ovCtx.strokeStyle = "rgba(56, 189, 248, 0.95)";
    ovCtx.lineWidth = 3;
    ovCtx.beginPath();
    if (state.calBar.kind === "bottom") {
      ovCtx.moveTo(state.calBar.p0, state.calBar.row);
      ovCtx.lineTo(state.calBar.p1, state.calBar.row);
    } else if (state.calBar.kind === "right") {
      ovCtx.moveTo(state.calBar.col, state.calBar.p0);
      ovCtx.lineTo(state.calBar.col, state.calBar.p1);
    } else if (state.calBar.kind === "manual" && state.calBar.points) {
      const [a, b] = state.calBar.points;
      ovCtx.moveTo(a.x, a.y); ovCtx.lineTo(b.x, b.y);
    }
    ovCtx.stroke();
    ovCtx.restore();
  }

  // Manual cal preview
  if (state.manualCal.active && state.manualCal.points.length === 1 && extra.guidePoint) {
    const a = state.manualCal.points[0], b = extra.guidePoint;
    ovCtx.save();
    ovCtx.strokeStyle = "rgba(56, 189, 248, 0.85)";
    ovCtx.setLineDash([6, 6]);
    ovCtx.lineWidth = 3;
    ovCtx.beginPath();
    ovCtx.moveTo(a.x, a.y); ovCtx.lineTo(b.x, b.y);
    ovCtx.stroke();
    ovCtx.restore();
  }

  // ROI
  if (state.roi) {
    const r = state.roi;
    ovCtx.save();
    ovCtx.strokeStyle = "rgba(56, 189, 248, 0.9)";
    ovCtx.lineWidth = 3;
    ovCtx.setLineDash([10, 5]);
    ovCtx.strokeRect(r.x, r.y, r.w, r.h);
    ovCtx.setLineDash([]);

    // Handles
    const hx = HANDLE_PX, sx = imgToCanvasScale().sx;
    const handleSize = HANDLE_PX * sx; // in image px
    ovCtx.fillStyle = "white";
    ovCtx.strokeStyle = "rgba(15, 23, 42, 0.9)";
    ovCtx.lineWidth = 1.5;
    const corners = [
      [r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h],
      [r.x + r.w / 2, r.y], [r.x + r.w / 2, r.y + r.h],
      [r.x, r.y + r.h / 2], [r.x + r.w, r.y + r.h / 2]
    ];
    for (const [hx2, hy] of corners) {
      ovCtx.fillRect(hx2 - handleSize / 2, hy - handleSize / 2, handleSize, handleSize);
      ovCtx.strokeRect(hx2 - handleSize / 2, hy - handleSize / 2, handleSize, handleSize);
    }
    ovCtx.restore();
  }

  // Surface curve
  if (state.surfaceY && state.roi) {
    ovCtx.save();
    ovCtx.strokeStyle = "rgba(250, 204, 21, 0.95)";
    ovCtx.lineWidth = 2.5;
    ovCtx.beginPath();
    const r = state.roi;
    let started = false;
    for (let i = 0; i < state.surfaceY.length; i++) {
      const y = state.surfaceY[i];
      if (y < 0) { started = false; continue; }
      const x = r.x + i;
      if (!started) { ovCtx.moveTo(x, y); started = true; }
      else ovCtx.lineTo(x, y);
    }
    ovCtx.stroke();
    ovCtx.restore();
  }
}

// =========================================================================
// 8. Profile computation
// =========================================================================
els.btnCompute.addEventListener("click", recomputeProfile);
els.surfaceMode.addEventListener("change", recomputeProfile);
els.surfaceSmooth.addEventListener("input", () => {
  state.surfaceSmooth = +els.surfaceSmooth.value;
  els.surfaceSmoothVal.textContent = state.surfaceSmooth;
});
els.surfaceSmooth.addEventListener("change", recomputeProfile);
els.bgThreshold.addEventListener("input", () => {
  state.bgThreshold = +els.bgThreshold.value;
  els.bgThresholdVal.textContent = state.bgThreshold;
});
els.bgThreshold.addEventListener("change", recomputeProfile);

const recomputeIfLive = debounce(() => { if (els.autoUpdate.checked) recomputeProfile(); }, 60);

function recomputeProfile() {
  if (!state.imgData || !state.roi) return;
  const r = state.roi;
  const W = state.imgW;
  const data = state.imgData.data;
  const T = state.bgThreshold;

  const x0 = Math.round(r.x), y0 = Math.round(r.y);
  const x1 = Math.round(r.x + r.w), y1 = Math.round(r.y + r.h);
  const ww = x1 - x0, hh = y1 - y0;
  if (ww < 4 || hh < 4) return;

  // ---------- 8.1 Tissue mask within ROI ----------
  // We re-evaluate (R+G+B > T) AND not near-white
  // ---------- 8.2 Surface row per column ----------
  const surface = new Int32Array(ww);
  if (els.surfaceMode.checked) {
    for (let cx = 0; cx < ww; cx++) {
      let found = -1;
      for (let cy = 0; cy < hh; cy++) {
        const i = ((y0 + cy) * W + (x0 + cx)) * 4;
        const sum = data[i] + data[i + 1] + data[i + 2];
        const isWhite = data[i] > 220 && data[i + 1] > 220 && data[i + 2] > 220;
        if (sum > T && !isWhite) { found = y0 + cy; break; }
      }
      surface[cx] = found;
    }
    smoothSurface(surface, state.surfaceSmooth);
  } else {
    // use top of ROI as a flat surface
    for (let cx = 0; cx < ww; cx++) surface[cx] = y0;
  }
  state.surfaceY = surface;

  // ---------- 8.3 Depth-aligned column-wise red average ----------
  const profSum = new Float64Array(hh);
  const profN   = new Float64Array(hh);
  for (let cx = 0; cx < ww; cx++) {
    const sy = surface[cx];
    if (sy < 0) continue;
    const offset = sy - y0; // 0 at top of ROI for this column
    for (let cy = offset; cy < hh; cy++) {
      const yy = y0 + cy;
      if (yy >= state.imgH) break;
      const i = (yy * W + (x0 + cx)) * 4;
      const sum = data[i] + data[i + 1] + data[i + 2];
      const isWhite = data[i] > 220 && data[i + 1] > 220 && data[i + 2] > 220;
      if (sum > T && !isWhite) {
        const d = cy - offset;
        if (d >= 0 && d < hh) {
          profSum[d] += data[i];
          profN  [d] += 1;
        }
      }
    }
  }

  // ---------- 8.4 Build output series ----------
  const um = state.umPerPx || 1;
  let validMax = 0;
  let nMax = 0;
  for (let i = 0; i < hh; i++) if (profN[i] > nMax) nMax = profN[i];
  const minN = Math.max(50, nMax * 0.25);
  for (let i = 0; i < hh; i++) if (profN[i] >= minN) validMax = i;

  const len = validMax + 1;
  const depth = new Float64Array(len);
  const raw   = new Float64Array(len);
  const nCols = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    depth[i] = i * um;
    raw[i]   = profN[i] > 0 ? profSum[i] / profN[i] : 0;
    nCols[i] = profN[i];
  }

  // 0–1 normalize
  let pMin = +Infinity, pMax = -Infinity;
  for (let i = 0; i < len; i++) { if (raw[i] < pMin) pMin = raw[i]; if (raw[i] > pMax) pMax = raw[i]; }
  const norm = new Float64Array(len);
  const den = Math.max(pMax - pMin, 1e-6);
  for (let i = 0; i < len; i++) norm[i] = (raw[i] - pMin) / den;

  // smoothed (Gaussian σ in samples)
  const smoothed = gaussianFilter1D(norm, +els.smoothSigma.value);

  state.profile = { depth, raw, norm, smoothed, nCols, pMin, pMax };
  drawPlot();
  updateMetrics();
  updateExportButtons();
}

// Smooth 1-D array of integers (with -1 for missing) using moving average
function smoothSurface(arr, sigma) {
  const W = arr.length;
  if (sigma <= 0) return;
  // forward fill missing values via linear interpolation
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
      const ya = arr[a], yb = arr[b];
      tmp[i] = a === b ? ya : ya + (yb - ya) * ((i - a) / (b - a));
    }
  }
  const sm = gaussianFilter1D(tmp, sigma);
  for (let i = 0; i < W; i++) arr[i] = arr[i] >= 0 ? Math.round(sm[i]) : -1;
}

function gaussianFilter1D(input, sigma) {
  const N = input.length;
  if (sigma <= 0) return Float64Array.from(input);
  const radius = Math.max(1, Math.ceil(sigma * 4));
  const kernel = new Float64Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v; sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const out = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let acc = 0, w = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + k;
      if (j >= 0 && j < N) { acc += input[j] * kernel[k + radius]; w += kernel[k + radius]; }
    }
    out[i] = acc / w;
  }
  return out;
}

// =========================================================================
// 9. Plot (Plotly)
// =========================================================================
els.plotTitle.addEventListener("input", drawPlot);
els.xLabel.addEventListener("input", drawPlot);
els.yLabel.addEventListener("input", drawPlot);
els.fontSize.addEventListener("input", () => { els.fontSizeVal.textContent = els.fontSize.value; drawPlot(); });
els.smoothSigma.addEventListener("input", () => {
  els.smoothVal.textContent = els.smoothSigma.value;
  if (state.profile) {
    state.profile.smoothed = gaussianFilter1D(state.profile.norm, +els.smoothSigma.value);
    drawPlot();
  }
});
els.lineColor.addEventListener("input", drawPlot);
els.yScale.addEventListener("change", drawPlot);
els.showRaw.addEventListener("change", drawPlot);
els.showSmoothed.addEventListener("change", drawPlot);
els.showGrid.addEventListener("change", drawPlot);
els.showFill.addEventListener("change", drawPlot);
els.legendPos.addEventListener("change", drawPlot);
els.legendFont.addEventListener("input", () => { els.legendFontVal.textContent = els.legendFont.value; drawPlot(); });
els.xMode.addEventListener("change", () => {
  // Auto-update the x-axis label to a sensible default when the user switches units,
  // unless they've already typed a custom one.
  const labelDefaults = {
    "um":   "Depth from articular surface (µm)",
    "norm": "Normalized depth (0 = articular surface, 1 = deep edge)",
    "pct":  "Normalized depth (% of cartilage thickness)"
  };
  const defaults = Object.values(labelDefaults);
  if (defaults.includes(els.xLabel.value) || els.xLabel.value === "") {
    els.xLabel.value = labelDefaults[els.xMode.value];
  }
  drawPlot();
});

function plotEmpty() {
  Plotly.newPlot(els.plot, [], {
    margin: { l: 60, r: 20, t: 30, b: 50 },
    xaxis: { title: "Depth from articular surface (µm)", showgrid: true },
    yaxis: { title: "Normalized red intensity (0–1)", showgrid: true, range: [0, 1] },
    annotations: [{
      text: "Load an image and draw an ROI to compute a profile",
      showarrow: false,
      font: { color: "#94a3b8", size: 14 },
      x: 0.5, y: 0.5, xref: "paper", yref: "paper"
    }]
  }, { responsive: true, displaylogo: false });
}

function drawPlot() {
  const p = state.profile;
  if (!p) { plotEmpty(); return; }

  const fs = +els.fontSize.value;
  const color = els.lineColor.value;
  const showRaw = els.showRaw.checked;
  const showSm  = els.showSmoothed.checked;
  const yLog    = els.yScale.value === "log";
  const fill    = els.showFill.checked;

  // Build x-axis values according to the selected mode
  const mode = els.xMode.value;            // "um" | "norm" | "pct"
  const dArr = Array.from(p.depth);
  const dMax = dArr.length ? dArr[dArr.length - 1] : 1;
  let x;
  if (mode === "norm")      x = dArr.map(v => dMax > 0 ? v / dMax : 0);
  else if (mode === "pct")  x = dArr.map(v => dMax > 0 ? 100 * v / dMax : 0);
  else                       x = dArr;
  const yRaw = Array.from(p.norm);
  const ySm  = Array.from(p.smoothed);
  const xUnit = mode === "um" ? "µm" : (mode === "pct" ? "%" : "");
  const xRange = mode === "um" ? [0, dArr[dArr.length - 1]] : (mode === "pct" ? [0, 100] : [0, 1]);

  const xFmt = mode === "um" ? ".1f" : (mode === "pct" ? ".1f" : ".3f");
  const xLabelHover = mode === "um" ? "Depth %{x:" + xFmt + "} µm"
                    : mode === "pct" ? "Depth %{x:" + xFmt + "} %"
                    : "Depth %{x:" + xFmt + "} (norm)";

  const traces = [];
  if (showRaw) {
    traces.push({
      x, y: yRaw, mode: "lines", name: "Raw normalized",
      line: { color: hexWithAlpha(color, 0.55), width: 1.2 },
      hovertemplate: xLabelHover + "<br>Iₙ = %{y:.3f}<extra>raw</extra>"
    });
  }
  if (showSm) {
    traces.push({
      x, y: ySm, mode: "lines", name: "Smoothed",
      line: { color: color, width: 2.6 },
      fill: fill ? "tozeroy" : "none",
      fillcolor: hexWithAlpha(color, 0.12),
      hovertemplate: xLabelHover + "<br>Iₙ (sm) = %{y:.3f}<extra></extra>"
    });
  }

  const legendCfg = legendConfig(els.legendPos.value, +els.legendFont.value);

  const layout = {
    title: { text: els.plotTitle.value, font: { size: fs + 2 } },
    margin: legendCfg.margin || { l: 70, r: 25, t: 50, b: 60 },
    xaxis: {
      title: { text: els.xLabel.value, font: { size: fs } },
      showgrid: els.showGrid.checked, gridcolor: "#e2e8f0",
      tickfont: { size: fs - 1 },
      zeroline: false,
      range: xRange
    },
    yaxis: {
      title: { text: els.yLabel.value, font: { size: fs } },
      showgrid: els.showGrid.checked, gridcolor: "#e2e8f0",
      tickfont: { size: fs - 1 },
      type: yLog ? "log" : "linear",
      range: yLog ? undefined : [-0.02, 1.05]
    },
    showlegend: legendCfg.show,
    legend: legendCfg.legend,
    plot_bgcolor: "#ffffff",
    paper_bgcolor: "#ffffff",
    hoverlabel: { bgcolor: "#ffffff", font: { size: fs - 1 } }
  };

  Plotly.react(els.plot, traces, layout, { responsive: true, displaylogo: false });
  els.plotMeta.textContent = `${p.depth.length} pts · max depth ${(p.depth[p.depth.length - 1] || 0).toFixed(0)} µm`;
}

/**
 * Translate the legend-position dropdown into a Plotly legend configuration.
 * "outside" positions also widen the relevant chart margin so the legend
 * doesn't overlap the axes / title.
 */
function legendConfig(pos, fontSize) {
  if (pos === "hidden") return { show: false, legend: {}, margin: null };
  const base = {
    bgcolor: "rgba(255,255,255,0.85)",
    bordercolor: "#e2e8f0",
    borderwidth: 1,
    font: { size: fontSize }
  };
  switch (pos) {
    case "top-right":
      return { show: true, legend: { ...base, orientation: "v", x: 0.99, y: 0.99, xanchor: "right", yanchor: "top" } };
    case "top-left":
      return { show: true, legend: { ...base, orientation: "v", x: 0.01, y: 0.99, xanchor: "left",  yanchor: "top" } };
    case "top-center":
      return { show: true, legend: { ...base, orientation: "h", x: 0.5, y: 0.99, xanchor: "center", yanchor: "top" } };
    case "top-outside":
      return {
        show: true,
        legend: { ...base, orientation: "h", x: 0.5, y: 1.16, xanchor: "center", yanchor: "bottom" },
        margin: { l: 70, r: 25, t: 90, b: 60 }
      };
    case "bottom-right":
      return { show: true, legend: { ...base, orientation: "v", x: 0.99, y: 0.02, xanchor: "right", yanchor: "bottom" } };
    case "bottom-left":
      return { show: true, legend: { ...base, orientation: "v", x: 0.01, y: 0.02, xanchor: "left",  yanchor: "bottom" } };
    case "bottom-center":
      return { show: true, legend: { ...base, orientation: "h", x: 0.5, y: 0.02, xanchor: "center", yanchor: "bottom" } };
    case "bottom-outside":
      return {
        show: true,
        legend: { ...base, orientation: "h", x: 0.5, y: -0.22, xanchor: "center", yanchor: "top" },
        margin: { l: 70, r: 25, t: 50, b: 110 }
      };
    case "right-outside":
      return {
        show: true,
        legend: { ...base, orientation: "v", x: 1.02, y: 1, xanchor: "left", yanchor: "top" },
        margin: { l: 70, r: 150, t: 50, b: 60 }
      };
    default:
      return { show: true, legend: { ...base, orientation: "v", x: 0.99, y: 0.99, xanchor: "right", yanchor: "top" } };
  }
}

function hexWithAlpha(hex, a) {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

// =========================================================================
// 10. Metrics + summary
// =========================================================================
function updateMetrics() {
  const p = state.profile;
  if (!p) { resetMetrics(); return; }

  // surface intensity = mean raw across first 20 µm
  const um = state.umPerPx || 1;
  let surfSum = 0, surfN = 0;
  for (let i = 0; i < p.depth.length && p.depth[i] < 20; i++) {
    surfSum += p.raw[i]; surfN++;
  }
  const surfMean = surfN ? surfSum / surfN : NaN;

  // peak (smoothed raw, not normalized — better behaviour)
  const rawSm = gaussianFilter1D(p.raw, 3);
  let peakIdx = 0, peakVal = -Infinity;
  for (let i = 0; i < rawSm.length; i++) if (rawSm[i] > peakVal) { peakVal = rawSm[i]; peakIdx = i; }
  const peakDepth = p.depth[peakIdx];

  // half max from peak
  const baseMin = Math.min(...rawSm);
  const halfLvl = baseMin + 0.5 * (peakVal - baseMin);
  let halfDepth = null;
  for (let i = peakIdx; i < rawSm.length; i++) {
    if (rawSm[i] <= halfLvl) { halfDepth = p.depth[i]; break; }
  }

  // AUP raw (8-bit · µm) via trapezoid
  let aup = 0;
  for (let i = 1; i < p.depth.length; i++) {
    aup += 0.5 * (p.raw[i] + p.raw[i - 1]) * (p.depth[i] - p.depth[i - 1]);
  }

  els.mDepth.textContent   = `${p.depth[p.depth.length - 1].toFixed(0)} µm`;
  els.mSurface.textContent = `${surfMean.toFixed(1)} (8-bit)`;
  els.mPeak.textContent    = `${peakVal.toFixed(1)}`;
  els.mPeakd.textContent   = `${peakDepth.toFixed(0)} µm`;
  els.mHalf.textContent    = halfDepth ? `${halfDepth.toFixed(0)} µm` : "n/a (no decay)";
  els.mAup.textContent     = aup.toFixed(0);

  state.profile.summary = { surfMean, peakVal, peakDepth, halfDepth, aup, baseMin };
}

function resetMetrics() {
  els.mDepth.textContent = "—";
  els.mSurface.textContent = "—";
  els.mPeak.textContent = "—";
  els.mPeakd.textContent = "—";
  els.mHalf.textContent = "—";
  els.mAup.textContent = "—";
}

// =========================================================================
// 11. Exports
// =========================================================================
function updateExportButtons() {
  const ok = !!state.profile;
  [els.btnXlsx, els.btnCsv, els.btnPng, els.btnSvg, els.btnRoi, els.btnMeta].forEach(b => {
    b.disabled = !ok;
    b.toggleAttribute("disabled", !ok);
  });
}

function safeStem() {
  return (state.filename || "image").replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "_");
}

els.btnXlsx.addEventListener("click", () => {
  if (!state.profile) return;
  const p = state.profile;
  const dMax = p.depth[p.depth.length - 1] || 1;
  const data = [["depth_um", "depth_normalized_0_1", "depth_percent",
                 "red_raw_mean", "red_norm_0_1", "red_norm_smoothed", "n_columns"]];
  for (let i = 0; i < p.depth.length; i++) {
    const dn = dMax > 0 ? p.depth[i] / dMax : 0;
    data.push([+p.depth[i].toFixed(3), +dn.toFixed(6), +(100 * dn).toFixed(4),
               +p.raw[i].toFixed(4),
               +p.norm[i].toFixed(6), +p.smoothed[i].toFixed(6),
               +p.nCols[i]]);
  }
  const ws = XLSX.utils.aoa_to_sheet(data);
  const wsMeta = XLSX.utils.aoa_to_sheet(metadataRows());
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws,     "profile");
  XLSX.utils.book_append_sheet(wb, wsMeta, "metadata");
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  saveAs(new Blob([buf], { type: "application/octet-stream" }), `${safeStem()}_profile.xlsx`);
});

els.btnCsv.addEventListener("click", () => {
  if (!state.profile) return;
  const p = state.profile;
  const dMax = p.depth[p.depth.length - 1] || 1;
  let txt = "depth_um,depth_normalized_0_1,depth_percent,red_raw_mean,red_norm_0_1,red_norm_smoothed,n_columns\n";
  for (let i = 0; i < p.depth.length; i++) {
    const dn = dMax > 0 ? p.depth[i] / dMax : 0;
    txt += `${p.depth[i].toFixed(3)},${dn.toFixed(6)},${(100*dn).toFixed(4)},${p.raw[i].toFixed(4)},${p.norm[i].toFixed(6)},${p.smoothed[i].toFixed(6)},${p.nCols[i]}\n`;
  }
  saveAs(new Blob([txt], { type: "text/csv" }), `${safeStem()}_profile.csv`);
});

els.btnPng.addEventListener("click", () => {
  Plotly.downloadImage(els.plot, { format: "png", filename: `${safeStem()}_profile`, width: 1400, height: 800, scale: 2 });
});
els.btnSvg.addEventListener("click", () => {
  Plotly.downloadImage(els.plot, { format: "svg", filename: `${safeStem()}_profile`, width: 1400, height: 800 });
});

els.btnRoi.addEventListener("click", () => {
  // composite image canvas + overlay canvas into a single export
  const out = document.createElement("canvas");
  out.width = state.imgW; out.height = state.imgH;
  const ctx = out.getContext("2d");
  ctx.drawImage(els.imgCanvas, 0, 0);
  ctx.drawImage(els.ovCanvas, 0, 0);
  out.toBlob(b => saveAs(b, `${safeStem()}_ROI.png`));
});

els.btnMeta.addEventListener("click", () => {
  const meta = {
    filename: state.filename,
    image_size_px: { W: state.imgW, H: state.imgH },
    um_per_pixel: state.umPerPx,
    scale_bar: state.calBar,
    bar_length_um: state.calLengthUm,
    roi_px: state.roi ? { x: state.roi.x, y: state.roi.y, w: state.roi.w, h: state.roi.h } : null,
    roi_um: state.roi && state.umPerPx ? {
      x: state.roi.x * state.umPerPx, y: state.roi.y * state.umPerPx,
      w: state.roi.w * state.umPerPx, h: state.roi.h * state.umPerPx
    } : null,
    surface_smoothing_px: state.surfaceSmooth,
    bg_threshold: state.bgThreshold,
    profile_smoothing_sigma_px: +els.smoothSigma.value,
    profile_summary: state.profile ? state.profile.summary : null,
    generated_at: new Date().toISOString(),
  };
  saveAs(new Blob([JSON.stringify(meta, null, 2)], { type: "application/json" }),
         `${safeStem()}_metadata.json`);
});

function metadataRows() {
  const m = [
    ["Field", "Value"],
    ["Filename", state.filename || ""],
    ["Image width (px)",  state.imgW],
    ["Image height (px)", state.imgH],
    ["µm / pixel", state.umPerPx ?? ""],
    ["Bar length (µm)", state.calLengthUm],
    ["Scale bar kind", state.calBar?.kind || ""],
    ["Scale bar length (px)", state.calBar?.lengthPx || ""],
    ["ROI x (px)", state.roi?.x ?? ""],
    ["ROI y (px)", state.roi?.y ?? ""],
    ["ROI w (px)", state.roi?.w ?? ""],
    ["ROI h (px)", state.roi?.h ?? ""],
    ["Surface smoothing (px)", state.surfaceSmooth],
    ["Background threshold", state.bgThreshold],
    ["Profile smoothing σ (px)", +els.smoothSigma.value],
    ["Generated at", new Date().toISOString()],
  ];
  if (state.profile?.summary) {
    const s = state.profile.summary;
    m.push(
      ["Surface mean (8-bit, top 20µm)", s.surfMean?.toFixed(2)],
      ["Peak intensity (8-bit, smoothed)", s.peakVal?.toFixed(2)],
      ["Peak depth (µm)", s.peakDepth?.toFixed(1)],
      ["Half-max depth (µm)", s.halfDepth ? s.halfDepth.toFixed(1) : "n/a"],
      ["AUP raw (8-bit · µm)", s.aup?.toFixed(0)]
    );
  }
  return m;
}

// =========================================================================
// 12. Help modal & init
// =========================================================================
els.btnHelp.addEventListener("click",   () => els.helpModal.classList.remove("hidden"));
els.helpClose.addEventListener("click", () => els.helpModal.classList.add("hidden"));
els.helpModal.addEventListener("click", e => { if (e.target === els.helpModal) els.helpModal.classList.add("hidden"); });

window.addEventListener("keydown", e => {
  if (e.key === "Escape") els.helpModal.classList.add("hidden");
  if (e.key === "Delete" || e.key === "Backspace") {
    if (state.roi && document.activeElement.tagName !== "INPUT") els.btnClearRoi.click();
  }
});

// initial empty plot
plotEmpty();
updateExportButtons();

console.log("Cartilage IF Analyzer ready.");
