// Articular-surface detection: robust per-column top edge of the tissue inside the ROI.
import { blur2D, otsu, smoothNaN, fillGaps, median } from "./util.js";

/**
 * @param {ArrayLike<number>} chan   full-image channel used for detection
 * @param {number} W                 image width
 * @param {{x0:number,y0:number,w:number,h:number}} box  ROI bounding box (integers)
 * @param {Uint8Array|null} region   w×h mask of the ROI shape (null = whole box)
 * @param {object} o  { threshold: number|null (null = Otsu), minRun, preSigma, smoothSigma, outlierPx }
 * @returns {{ y: Float64Array, threshold: number, raw: Float64Array }}  y in image rows, NaN where none
 */
export function detectSurface(chan, W, box, region, o = {}) {
  const { x0, y0, w, h } = box;
  const minRun = o.minRun ?? 5;
  const sub = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sub[y * w + x] = chan[(y0 + y) * W + x0 + x];
  const bl = blur2D(sub, w, h, o.preSigma ?? 1.5);
  const thr = o.threshold ?? otsu(bl, region);

  const raw = new Float64Array(w).fill(NaN);
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y < h; y++) {
      const i = y * w + x;
      if (region && !region[i]) { run = 0; continue; }
      if (bl[i] > thr) { run++; if (run >= minRun) { raw[x] = refineEdge(bl, w, h, x, y - minRun + 1) + y0; break; } }
      else run = 0;
    }
  }

  // Outlier rejection: compare each column with a running median; replace spikes (debris, folds).
  const half = Math.max(7, Math.round((o.smoothSigma ?? 15) * 1.5));
  const tol = o.outlierPx ?? 6;
  const med = new Float64Array(w).fill(NaN);
  for (let x = 0; x < w; x++) {
    if (Number.isNaN(raw[x])) continue;
    med[x] = median(raw.subarray(Math.max(0, x - half), Math.min(w, x + half + 1)));
  }
  const clean = Float64Array.from(raw);
  for (let x = 0; x < w; x++) if (!Number.isNaN(raw[x]) && Math.abs(raw[x] - med[x]) > tol) clean[x] = med[x];

  fillGaps(clean, Math.max(30, 4 * half));
  const y = smoothNaN(clean, o.smoothSigma ?? 15);
  return { y, threshold: thr, raw };
}

/**
 * Sub-pixel edge: where the blurred column crosses half-way between the slide level just above
 * the edge and the tissue level just below it. Returns the row coordinate of the boundary in
 * pixel-edge units (pixel r spans [r, r+1), centre r + 0.5), relative to the box.
 */
function refineEdge(bl, w, h, x, r) {
  const at = (y) => bl[Math.max(0, Math.min(h - 1, y)) * w + x];
  let outside = Infinity;
  for (let y = r - 8; y <= r - 3; y++) if (y >= 0) outside = Math.min(outside, at(y));
  if (!Number.isFinite(outside)) return r;
  let inside = -Infinity;
  for (let y = r; y <= r + 4 && y < h; y++) inside = Math.max(inside, at(y));
  const L = 0.5 * (outside + inside);
  for (let y = Math.max(1, r - 4); y <= Math.min(h - 1, r + 4); y++) {
    const a = at(y - 1), b = at(y);
    if (a < L && b >= L) return (y - 1) + 0.5 + (L - a) / (b - a);
  }
  return r;
}
