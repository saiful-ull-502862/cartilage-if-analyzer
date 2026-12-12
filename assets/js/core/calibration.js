// Scale-bar detection and tissue auto-ROI. DOM-free.
import { otsu, blur2D } from "./util.js";
import { largestComponent, closeMask, fillHoles } from "./geometry.js";

/**
 * Find a burned-in white scale bar: the longest horizontal run of near-white pixels in the bottom
 * 20 % or vertical run in the right 20 % of an 8-bit RGBA buffer. Returns its length in px
 * (inclusive of both end pixels) or null.
 */
export function detectScaleBar(rgba, W, H) {
  const white = (i) => rgba[i] > 220 && rgba[i + 1] > 220 && rgba[i + 2] > 220;
  let best = null;
  const consider = (cand) => {
    if (cand.lengthPx < 20 || cand.lengthPx > 0.9 * (cand.kind === "bottom" ? W : H)) return;
    if (!best || cand.lengthPx > best.lengthPx) best = cand;
  };
  for (let r = Math.floor(H * 0.8); r < H; r++) {
    let run = 0, st = 0;
    for (let c = 0; c <= W; c++) {
      if (c < W && white((r * W + c) * 4)) { if (!run) st = c; run++; }
      else if (run) { consider({ kind: "bottom", row: r, p0: st, p1: st + run - 1, lengthPx: run }); run = 0; }
    }
  }
  for (let c = Math.floor(W * 0.8); c < W; c++) {
    let run = 0, st = 0;
    for (let r = 0; r <= H; r++) {
      if (r < H && white((r * W + c) * 4)) { if (!run) st = r; run++; }
      else if (run) { consider({ kind: "right", col: c, p0: st, p1: st + run - 1, lengthPx: run }); run = 0; }
    }
  }
  if (!best) return null;
  // bar thickness (rows/cols sharing the same run) — rejects 1-px text strokes
  let thick = 0;
  if (best.kind === "bottom") {
    for (let r = best.row; r < H && white((r * W + ((best.p0 + best.p1) >> 1)) * 4); r++) thick++;
    for (let r = best.row - 1; r >= 0 && white((r * W + ((best.p0 + best.p1) >> 1)) * 4); r--) thick++;
  } else {
    for (let c = best.col; c < W && white((((best.p0 + best.p1) >> 1) * W + c) * 4); c++) thick++;
    for (let c = best.col - 1; c >= 0 && white((((best.p0 + best.p1) >> 1) * W + c) * 4); c--) thick++;
  }
  best.thicknessPx = thick;
  return best;
}

/**
 * Auto-detect the cartilage: Otsu on a blurred, downsampled signal → close, fill holes →
 * largest component → bounding box (image px). Scale-bar area is ignored.
 */
export function autoTissueBox(chan, W, H, opts = {}) {
  const f = Math.max(1, Math.ceil(Math.max(W, H) / 1024));
  const w = Math.floor(W / f), h = Math.floor(H / f);
  const small = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += chan[(y * f + j) * W + x * f + i];
    small[y * w + x] = s / (f * f);
  }
  const bl = blur2D(small, w, h, 2);
  const sel = new Uint8Array(w * h).fill(1);
  if (opts.exclude) {   // {x,y,w,h} in image px (e.g. scale bar region)
    const e = opts.exclude;
    for (let y = Math.floor(e.y / f); y < Math.min(h, Math.ceil((e.y + e.h) / f)); y++)
      for (let x = Math.floor(e.x / f); x < Math.min(w, Math.ceil((e.x + e.w) / f)); x++) if (x >= 0 && y >= 0) sel[y * w + x] = 0;
  }
  // Otsu splits bright signal from everything else; dim deep tissue sits just above the slide, so
  // move the cut down toward the background class mean to keep the whole cartilage.
  let t = opts.threshold;
  if (t == null) {
    const to = otsu(bl, sel);
    // slide statistics from the darkest 20 % of pixels
    const vals = [];
    for (let i = 0; i < w * h; i++) if (sel[i]) vals.push(bl[i]);
    vals.sort((a, b) => a - b);
    const dark = vals.slice(0, Math.max(10, Math.floor(vals.length * 0.2)));
    const bgMed = dark[dark.length >> 1];
    const bgSd = 1.4826 * dark.map(v => Math.abs(v - bgMed)).sort((a, b) => a - b)[dark.length >> 1];
    t = bgMed + Math.max(6 * bgSd, 0.15 * (to - bgMed));
  }
  let m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) m[i] = sel[i] && bl[i] > t ? 1 : 0;
  m = fillHoles(closeMask(m, w, h, 3), w, h);
  const { mask, size } = largestComponent(m, w, h);
  if (size < 50) return null;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  // pad upward a little so the ROI contains slide above the surface (used for background)
  const pad = Math.round(0.04 * H);
  const bx = x0 * f, by = Math.max(0, y0 * f - pad);
  return { x: bx, y: by, w: Math.min(W, (x1 + 1) * f) - bx, h: Math.min(H, (y1 + 1) * f) - by };
}
