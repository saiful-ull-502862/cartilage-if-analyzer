// The depth-profile pipeline. Pure function of (image, params) → result. DOM-free.
import { rasterizePolygon, polygonBBox, polylineAtColumns, distanceTransform, curveSeeds,
         closeMask, fillHoles } from "./geometry.js";
import { detectSurface } from "./surface.js";
import { blur2D, otsu, robustStats } from "./util.js";

export const LABEL = { OUTSIDE: 0, INCLUDED: 1, BEYOND_END: 2, BEFORE_START: 3, EXCLUDED: 4, ABOVE_SURFACE: 5 };

export const DEFAULT_PARAMS = {
  roi: null,                       // {type:'rect',x,y,w,h} | {type:'poly',points:[{x,y}]}
  exclusions: [],                  // [[{x,y},...], ...] polygons removed from analysis
  signalChannel: 0,
  umPerPx: null,                   // null → results in px (labelled as such)
  surface: { mode: "auto", channel: null, threshold: null, minRun: 5, smoothSigma: 15, line: null },
  deepLine: null,                  // drawn cartilage/bone boundary (tidemark) polyline
  depthMode: "normal",             // "normal" (distance to surface) | "vertical"
  window: { startUm: 0, endUm: null },
  mask: { mode: "geometric", channel: 2, threshold: null, closeRadius: 3 },
  excludeWhite: true,              // drop burned-in scale bars / text (8-bit RGB only)
  binUm: null,                     // depth bin width; null → 1 px
  nNormBins: 100,
  minPixelsPerBin: 20,
  background: { mode: "auto", value: 0, region: null },
  want3D: false, latBinPx: 4, depBinUm: null,
};

function roiBox(roi, W, H) {
  const bb = roi.type === "poly" ? polygonBBox(roi.points) : roi;
  const x0 = Math.max(0, Math.floor(bb.x)), y0 = Math.max(0, Math.floor(bb.y));
  const x1 = Math.min(W, Math.ceil(bb.x + bb.w)), y1 = Math.min(H, Math.ceil(bb.y + bb.h));
  return { x0, y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

export function analyze(img, userParams) {
  const p = mergeParams(userParams);
  const { W, H, channels } = img;
  const warnings = [];
  if (!p.roi) throw new Error("No ROI");
  const box = roiBox(p.roi, W, H);
  const { x0, y0, w, h } = box;
  if (w < 3 || h < 3) throw new Error("ROI too small");
  const N = w * h;
  const um = p.umPerPx || 1;
  const sig = channels[Math.min(p.signalChannel, channels.length - 1)];

  // ---- region & exclusions ------------------------------------------------------------
  const region = p.roi.type === "poly" ? rasterizePolygon(p.roi.points, x0, y0, w, h) : new Uint8Array(N).fill(1);
  const excl = new Uint8Array(N);
  for (const poly of p.exclusions || []) rasterizePolygon(poly, x0, y0, w, h, excl, 1);
  if (p.excludeWhite && img.isRGB8 && channels.length >= 3) {
    const [r, g, b] = channels;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y0 + y) * W + x0 + x;
      if (r[i] > 220 && g[i] > 220 && b[i] > 220) excl[y * w + x] = 1;
    }
  }

  // ---- articular surface (rows, image coords) ------------------------------------------
  let surf, surfThreshold = null;
  const sm = p.surface.mode;
  if (sm === "manual" && p.surface.line && p.surface.line.length >= 2) {
    surf = polylineAtColumns(p.surface.line, x0, w);
  } else if (sm === "flat") {
    // top edge of the ROI shape, sub-pixel: the upper envelope of the polygon (or the rectangle top)
    surf = new Float64Array(w).fill(NaN);
    if (p.roi.type === "poly") {
      const P = p.roi.points;
      for (let x = 0; x < w; x++) {
        const cx = x0 + x + 0.5; let top = Infinity;
        for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
          const a = P[j], b = P[i];
          if ((a.x <= cx && b.x > cx) || (b.x <= cx && a.x > cx)) top = Math.min(top, a.y + (cx - a.x) * (b.y - a.y) / (b.x - a.x));
        }
        if (Number.isFinite(top)) surf[x] = Math.max(top, y0);
      }
    } else surf.fill(p.roi.y);
  } else {
    if (sm === "manual") warnings.push("Surface line not drawn — using auto-detection.");
    const ch = channels[Math.min(p.surface.channel ?? p.signalChannel, channels.length - 1)];
    // exclusions (e.g. a scale-bar box) hide the surface: detect only where the ROI is not excluded
    let surfRegion = null;
    if (p.roi.type === "poly" || excl.some(v => v)) { surfRegion = new Uint8Array(N); for (let i = 0; i < N; i++) surfRegion[i] = region[i] && !excl[i] ? 1 : 0; }
    const det = detectSurface(ch, W, box, surfRegion, p.surface);
    surf = det.y; surfThreshold = det.threshold;
    if (det.roiInsideTissue) warnings.push("The ROI starts inside the tissue, so its top edge was used as the surface. Extend the ROI upward to include some empty slide.");
  }
  // columns with no ROI pixels have no surface
  for (let x = 0; x < w; x++) { let any = 0; for (let y = 0; y < h && !any; y++) any = region[y * w + x]; if (!any) surf[x] = NaN; }
  const deep = p.deepLine && p.deepLine.length >= 2 ? polylineAtColumns(p.deepLine, x0, w) : null;

  // ---- depth maps (µm) ------------------------------------------------------------------
  const ds = new Float32Array(N).fill(NaN);
  const db = deep ? new Float32Array(N).fill(NaN) : null;
  if (p.depthMode === "normal") {
    const sRows = Float64Array.from(surf, v => v - y0);
    const dist = distanceTransform(curveSeeds(sRows, w, h), w, h);
    // seed pixel of column x sits at row round(s); its centre is (round(s) - s) below the true line
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = sRows[x]; if (Number.isNaN(s)) continue;
      const d = dist[y * w + x] + (Math.round(s) - s);
      if (y + 0.5 < s || d < 0) continue;
      ds[y * w + x] = d * um;
    }
    if (deep) {
      const dRows = Float64Array.from(deep, v => v - y0);
      const dd = distanceTransform(curveSeeds(dRows, w, h), w, h);
      for (let i = 0; i < N; i++) db[i] = dd[i] * um;
    }
  } else {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = surf[x]; if (Number.isNaN(s) || y0 + y + 0.5 < s) continue;   // pixel centre above the surface
      ds[y * w + x] = (y0 + y + 0.5 - s) * um;
      if (deep) db[y * w + x] = (deep[x] - (y0 + y + 0.5)) * um;
    }
  }

  // ---- tissue mask ----------------------------------------------------------------------
  let tissue = null, maskThreshold = null;
  if (p.mask.mode === "channel" || p.mask.mode === "signal") {
    const mch = p.mask.mode === "signal" ? sig : channels[Math.min(p.mask.channel, channels.length - 1)];
    const sub = new Float32Array(N);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sub[y * w + x] = mch[(y0 + y) * W + x0 + x];
    const bl = p.mask.mode === "channel" ? blur2D(sub, w, h, 1.5) : sub;
    const sel = new Uint8Array(N);
    for (let i = 0; i < N; i++) sel[i] = region[i] && !excl[i] ? 1 : 0;
    maskThreshold = p.mask.threshold ?? otsu(bl, sel);
    tissue = new Uint8Array(N);
    for (let i = 0; i < N; i++) tissue[i] = bl[i] > maskThreshold ? 1 : 0;
    if (p.mask.mode === "channel") {
      tissue = fillHoles(closeMask(tissue, w, h, p.mask.closeRadius ?? 3), w, h);
    } else {
      warnings.push("Signal-threshold mask is biased: dim tissue is dropped and deep values read high. Use for legacy comparison only.");
    }
  }

  // ---- labels + depth extent ------------------------------------------------------------
  const start = p.window.startUm || 0;
  const end = p.window.endUm == null || p.window.endUm === "" ? Infinity : +p.window.endUm;
  const labels = new Uint8Array(N);
  const colMax = new Float64Array(w).fill(0);   // deepest tissue depth per column (pre-window)
  let maxDepthUm = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!region[i]) { labels[i] = LABEL.OUTSIDE; continue; }
    if (excl[i]) { labels[i] = LABEL.EXCLUDED; continue; }
    const d = ds[i];
    if (Number.isNaN(d)) { labels[i] = Number.isNaN(surf[x]) ? LABEL.EXCLUDED : LABEL.ABOVE_SURFACE; continue; }
    if (deep && y0 + y + 0.5 > deep[x]) { labels[i] = LABEL.BEYOND_END; continue; }   // below the drawn bone line
    if (tissue && !tissue[i]) { labels[i] = LABEL.EXCLUDED; continue; }
    if (d > colMax[x]) colMax[x] = d;
    if (d > maxDepthUm) maxDepthUm = d;
    labels[i] = d < start ? LABEL.BEFORE_START : d > end ? LABEL.BEYOND_END : LABEL.INCLUDED;
  }

  // ---- accumulate profiles --------------------------------------------------------------
  const binUm = Math.max(p.binUm || um, 1e-9);
  const nbU = Math.max(1, Math.ceil(Math.min(maxDepthUm, end) / binUm) + 1);
  const uS = new Float64Array(nbU), uQ = new Float64Array(nbU), uN = new Float64Array(nbU);
  const nbN = p.nNormBins;
  const nS = new Float64Array(nbN), nQ = new Float64Array(nbN), nN = new Float64Array(nbN);
  const maxVal = img.maxVal ?? 255;
  let nInc = 0, nSat = 0;
  const want3D = p.want3D;
  const latBin = Math.max(1, p.latBinPx | 0), depBin = p.depBinUm || binUm;
  const nLat = Math.ceil(w / latBin), nDep3 = Math.max(1, Math.ceil(Math.min(maxDepthUm, end) / depBin) + 1);
  const m3S = want3D ? new Float64Array(nLat * nDep3) : null, m3N = want3D ? new Float64Array(nLat * nDep3) : null;

  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (labels[i] !== LABEL.INCLUDED) continue;
    const v = sig[(y0 + y) * W + x0 + x];
    const d = ds[i];
    nInc++; if (v >= maxVal) nSat++;
    const bu = Math.min(nbU - 1, Math.floor(d / binUm));
    uS[bu] += v; uQ[bu] += v * v; uN[bu]++;
    let T = deep ? (p.depthMode === "normal" ? d + db[i] : (deep[x] - surf[x]) * um) : colMax[x];
    T = Math.min(T, end);
    const xi = T > 0 ? Math.min(1, d / T) : 0;
    const bn = Math.min(nbN - 1, Math.floor(xi * nbN));
    nS[bn] += v; nQ[bn] += v * v; nN[bn]++;
    if (want3D) {
      const k = Math.min(nDep3 - 1, Math.floor(d / depBin)) * nLat + Math.floor(x / latBin);
      m3S[k] += v; m3N[k]++;
    }
  }
  const minN = p.minPixelsPerBin;
  const profileUm = finishProfile(uS, uQ, uN, minN, b => (b + 0.5) * binUm);
  const profileNorm = finishProfile(nS, nQ, nN, minN, b => (b + 0.5) / nbN, false);
  if (!profileUm.x.length) warnings.push("No depth bin has enough pixels — enlarge the ROI or lower 'min pixels per bin'.");

  // ---- background -----------------------------------------------------------------------
  let background = null;
  const bg = p.background;
  if (bg.mode === "auto") {
    const vals = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (labels[i] === LABEL.ABOVE_SURFACE && y0 + y < surf[x] - 2) vals.push(sig[(y0 + y) * W + x0 + x]);
    }
    if (vals.length >= 50) { const r = robustStats(vals); background = { mean: r.median, sd: r.sd, n: r.n, source: "auto (slide above surface)" }; }
    else warnings.push("Background: not enough slide above the surface inside the ROI (need ≥50 px). Extend the ROI upward, draw a background region, or enter a value.");
  } else if (bg.mode === "region" && bg.region) {
    const r = bg.region, vals = [];
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(H, Math.ceil(r.y + r.h)); y++)
      for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(W, Math.ceil(r.x + r.w)); x++) vals.push(sig[y * W + x]);
    if (vals.length) { const s = robustStats(vals); background = { mean: s.median, sd: s.sd, n: s.n, source: "drawn region" }; }
  } else if (bg.mode === "manual") {
    background = { mean: +bg.value || 0, sd: null, n: 0, source: "manual" };
  }

  if (nInc && nSat / nInc > 0.001) warnings.push(`${(100 * nSat / nInc).toFixed(2)}% of analysed pixels are saturated (= ${maxVal}). Peak values are underestimated; reduce exposure/gain if possible.`);

  let matrix3D = null;
  if (want3D) {
    const Z = new Float64Array(nLat * nDep3);
    for (let k = 0; k < Z.length; k++) Z[k] = m3N[k] ? m3S[k] / m3N[k] : NaN;
    matrix3D = { Z, nLat, nDep: nDep3, latStepUm: latBin * um, depStepUm: depBin };
  }

  return {
    box, labels, depthMap: ds, surfaceY: surf, deepY: deep,
    surfaceThreshold: surfThreshold, maskThreshold,
    profileUm, profileNorm, binUm, maxDepthUm,
    window: { startUm: start, endUm: Number.isFinite(end) ? end : null },
    background, saturation: { count: nSat, fraction: nInc ? nSat / nInc : 0, maxVal },
    nIncluded: nInc, calibrated: !!p.umPerPx, umPerPx: um, matrix3D, warnings,
  };
}

function finishProfile(S, Q, Nn, minN, xOf, trimLeading = true) {
  let first = -1, last = -1;
  for (let b = 0; b < S.length; b++) if (Nn[b] >= minN) { if (first < 0) first = b; last = b; }
  const x = [], mean = [], sd = [], n = [];
  if (last < 0) return { x, mean, sd, n };
  for (let b = trimLeading ? 0 : 0; b <= last; b++) {
    const ok = Nn[b] >= minN;
    const m = ok ? S[b] / Nn[b] : NaN;
    x.push(xOf(b)); n.push(Nn[b]);
    mean.push(m);
    sd.push(ok && Nn[b] > 1 ? Math.sqrt(Math.max(0, (Q[b] - Nn[b] * m * m) / (Nn[b] - 1))) : NaN);
  }
  return { x, mean, sd, n };
}

export function mergeParams(u = {}) {
  const d = DEFAULT_PARAMS;
  return {
    ...d, ...u,
    surface: { ...d.surface, ...(u.surface || {}) },
    window: { ...d.window, ...(u.window || {}) },
    mask: { ...d.mask, ...(u.mask || {}) },
    background: { ...d.background, ...(u.background || {}) },
  };
}
