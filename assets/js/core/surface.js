// Articular-surface detection: robust per-column top edge of the tissue inside the ROI.
import { blur2D, smoothNaN, fillGaps, median, slideThreshold } from "./util.js";

/**
 * @param {ArrayLike<number>} chan   full-image channel used for detection
 * @param {number} W                 image width
 * @param {{x0:number,y0:number,w:number,h:number}} box  ROI bounding box (integers)
 * @param {Uint8Array|null} region   w×h mask of the ROI shape (null = whole box)
 * @param {object} o  { threshold: number|null (null = slide-relative auto), minRun, preSigma, smoothSigma, outlierPx }
 * @returns {{ y: Float64Array, threshold: number, raw: Float64Array }}  y in image rows, NaN where none
 */
export function detectSurface(chan, W, box, region, o = {}) {
  const { x0, y0, w, h } = box;
  const minRun = o.minRun ?? 5;
  const sub = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sub[y * w + x] = chan[(y0 + y) * W + x0 + x];
  const bl = blur2D(sub, w, h, o.preSigma ?? 1.5);
  const thr = o.threshold ?? autoEdgeThreshold(bl, w, h, region);

  // A column's surface counts only if slide is visible above it (>= 3 sub-threshold pixels inside the
  // region before the tissue run); otherwise the surface there is hidden (e.g. under an excluded
  // scale-bar box) and the column is left out rather than given a false surface.
  const raw = new Float64Array(w).fill(NaN), hidden = new Float64Array(w).fill(NaN);
  let nHidden = 0, nFound = 0;
  for (let x = 0; x < w; x++) {
    let run = 0, slideSeen = 0;
    for (let y = 0; y < h; y++) {
      const i = y * w + x;
      if (region && !region[i]) { run = 0; continue; }
      if (bl[i] > thr) {
        run++;
        if (run >= minRun) {
          const r0 = y - minRun + 1;
          if (slideSeen >= 3) { raw[x] = refineEdge(bl, w, h, x, r0) + y0; nFound++; }
          else { hidden[x] = r0 + y0; nHidden++; }
          break;
        }
      } else { run = 0; slideSeen++; }
    }
  }
  let roiInsideTissue = false;
  if (nFound < 0.2 * (nFound + nHidden)) {       // ROI drawn inside the tissue: use its top edge as before
    roiInsideTissue = nHidden > 0;
    for (let x = 0; x < w; x++) if (Number.isNaN(raw[x]) && !Number.isNaN(hidden[x])) raw[x] = hidden[x];
  }

  // Outlier rejection: compare each column with a running median; replace spikes (debris, folds).
  const half = Math.max(7, Math.round((o.smoothSigma ?? 15) * 1.5));
  const tol = o.outlierPx ?? 6;
  // robust local-line prediction: local slope = median of first differences, prediction = median of
  // the window's points projected to x along that slope (unbiased for sloped surfaces and at the edges)
  const med = new Float64Array(w).fill(NaN);
  for (let x = 0; x < w; x++) {
    if (Number.isNaN(raw[x])) continue;
    const a = Math.max(0, x - half), b = Math.min(w - 1, x + half);
    const diffs = [];
    for (let j = a; j < b; j++) if (!Number.isNaN(raw[j]) && !Number.isNaN(raw[j + 1])) diffs.push(raw[j + 1] - raw[j]);
    const slope = diffs.length ? median(diffs) : 0;
    const proj = [];
    for (let j = a; j <= b; j++) if (!Number.isNaN(raw[j])) proj.push(raw[j] + slope * (x - j));
    med[x] = median(proj);
  }
  const clean = Float64Array.from(raw);
  for (let x = 0; x < w; x++) if (!Number.isNaN(raw[x]) && Math.abs(raw[x] - med[x]) > tol) clean[x] = med[x];

  fillGaps(clean, Math.max(30, 4 * half));
  const y = smoothEdgeAware(clean, o.smoothSigma ?? 15);
  return { y, threshold: thr, raw, roiInsideTissue };
}

/**
 * Sub-pixel edge: where the blurred column crosses half-way between the slide level just above
 * the edge and the tissue level just below it. Returns the row coordinate of the boundary in
 * pixel-edge units (pixel r spans [r, r+1), centre r + 0.5), relative to the box.
 */
function refineEdge(bl, w, h, x, r) {
  const at = (y) => bl[Math.max(0, Math.min(h - 1, y)) * w + x];
  const outs = [];
  for (let y = r - 8; y <= r - 3; y++) if (y >= 0) outs.push(at(y));
  if (!outs.length) return r;
  outs.sort((a, b) => a - b);
  const outside = outs[outs.length >> 1];
  let inside = -Infinity;
  for (let y = r; y <= r + 4 && y < h; y++) inside = Math.max(inside, at(y));
  const L = 0.5 * (outside + inside);
  for (let y = Math.max(1, r - 4); y <= Math.min(h - 1, r + 4); y++) {
    const a = at(y - 1), b = at(y);
    if (a < L && b >= L) return (y - 1) + 0.5 + (L - a) / (b - a);
  }
  return r;
}

/**
 * Automatic edge threshold. The slide level is read from the top strip of the ROI (which should be
 * empty slide above the cartilage); the cut is slide + max(5·SD, 25 % of the way to the ROI median).
 * If the strip is not darker than the ROI as a whole (ROI drawn inside tissue), fall back to the
 * darkest pixels of the ROI.
 */
export function autoEdgeThreshold(bl, w, h, region) {
  const k = Math.max(3, Math.round(0.03 * h));
  const top = [], all = [];
  for (let x = 0; x < w; x++) {
    let seen = 0;
    for (let y = 0; y < h; y++) {
      const i = y * w + x;
      if (region && !region[i]) continue;
      if (seen < k) top.push(bl[i]);
      seen++;
    }
  }
  for (let i = 0; i < w * h; i += Math.max(1, Math.floor(w * h / 300000))) if (!region || region[i]) all.push(bl[i]);
  if (!top.length || !all.length) return slideThreshold(bl, region).t;
  top.sort((a, b) => a - b); all.sort((a, b) => a - b);
  const slide = top[top.length >> 1];
  const sd = 1.4826 * top.map(v => Math.abs(v - slide)).sort((a, b) => a - b)[top.length >> 1];
  const p90 = all[Math.floor(all.length * 0.9)];
  // the strip is slide only if the ROI holds signal clearly brighter than it
  if (!(p90 > slide + Math.max(6 * sd, 0.1 * Math.abs(slide) + 1))) return slideThreshold(bl, region).t;
  return slide + Math.max(5 * sd, 0.15 * (p90 - slide));
}

/** Gaussian smoothing with point-symmetric padding at both ends, so a sloped surface is not bent at the ROI edges. */
function smoothEdgeAware(a, sigma) {
  if (!(sigma > 0)) return Float64Array.from(a);
  const idx = []; for (let i = 0; i < a.length; i++) if (!Number.isNaN(a[i])) idx.push(i);
  if (idx.length < 3) return smoothNaN(a, sigma);
  const f = idx[0], l = idx[idx.length - 1], R = Math.min(Math.ceil(3 * sigma), l - f);
  const n = a.length, padded = new Float64Array(n + 2 * R).fill(NaN);
  for (let i = 0; i < n; i++) padded[i + R] = a[i];
  for (let k = 1; k <= R; k++) {
    if (f - k + R >= 0 && !Number.isNaN(a[f + k])) padded[f - k + R] = 2 * a[f] - a[f + k];
    if (l + k + R < padded.length && !Number.isNaN(a[l - k])) padded[l + k + R] = 2 * a[l] - a[l - k];
  }
  const sm = smoothNaN(padded, sigma), out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = Number.isNaN(a[i]) ? NaN : sm[i + R];
  return out;
}
