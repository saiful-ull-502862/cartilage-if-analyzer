// Scale-bar detection and tissue auto-ROI. DOM-free.
import { blur2D, slideThreshold } from "./util.js";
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
  refineRuler(best, white, W, H);
  best.box = overlayBox(rgba, W, H, best);
  return best;
}

/**
 * Ruler-style bars ("0 µm 500" with tick marks): measure centre-to-centre between the first and last
 * tick instead of the outer extent of the white line, which includes half a tick width at each end.
 */
function refineRuler(b, white, W, H) {
  const horiz = b.kind === "bottom";
  const along = (k) => b.p0 + k;
  const L = b.p1 - b.p0 + 1;
  const reach = Math.max(4, Math.round(L * 0.012) + b.thicknessPx);
  const count = (pos, side) => {     // white pixels on one side of the bar, perpendicular to it
    let n = 0;
    for (let d = 1; d <= reach; d++) {
      const off = side * (d + Math.floor(b.thicknessPx / 2));
      const x = horiz ? pos : b.col + off, y = horiz ? b.row + off : pos;
      if (x < 0 || y < 0 || x >= W || y >= H) break;
      if (white((y * W + x) * 4)) n++; else break;
    }
    return n;
  };
  for (const side of [-1, 1]) {
    const ticks = []; let run = null;
    for (let k = 0; k < L; k++) {
      const isTick = count(along(k), side) >= Math.max(3, reach * 0.5);
      if (isTick) { if (!run) run = { a: k, b: k }; else run.b = k; }
      else if (run) { ticks.push((run.a + run.b) / 2); run = null; }
    }
    if (run) ticks.push((run.a + run.b) / 2);
    if (ticks.length >= 2 && ticks[0] <= 0.03 * L && ticks[ticks.length - 1] >= 0.97 * L) {
      b.lengthPxOuter = b.lengthPx;
      b.lengthPx = ticks[ticks.length - 1] - ticks[0];
      b.ticks = ticks.length; b.tickA = b.p0 + ticks[0]; b.tickB = b.p0 + ticks[ticks.length - 1];
      return;
    }
  }
}

/** The dark label box drawn behind the bar (achromatic pixels around it), so it can be excluded. */
function overlayBox(rgba, W, H, b) {
  const over = (x, y) => {
    const i = (y * W + x) * 4, r = rgba[i], g = rgba[i + 1], bl = rgba[i + 2];
    const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
    return mx - mn <= 8;            // achromatic: black box, white or anti-aliased grey text
  };
  const L = b.p1 - b.p0 + 1, pad = Math.round(0.08 * L);
  let x0, x1, y0, y1;
  if (b.kind === "bottom") { x0 = b.p0; x1 = b.p1; y0 = b.row - b.thicknessPx; y1 = b.row + b.thicknessPx; }
  else { y0 = b.p0; y1 = b.p1; x0 = b.col - b.thicknessPx; x1 = b.col + b.thicknessPx; }
  const lim = { x0: Math.max(0, x0 - Math.round(0.35 * L)), x1: Math.min(W - 1, x1 + Math.round(0.35 * L)),
    y0: Math.max(0, y0 - Math.round(0.35 * L)), y1: Math.min(H - 1, y1 + Math.round(0.35 * L)) };
  const frac = (xa, ya, xb, yb) => { let n = 0, t = 0; for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) { t++; if (over(x, y)) n++; } return t ? n / t : 0; };
  // Grow each edge while the next row/column is mostly overlay AND about as "overlay-like" as the
  // current edge: inside the box text rows stay high, while at the box's straight edge the fraction
  // drops sharply (to slide or tissue), even when the slide itself is black.
  const last = { l: 1, r: 1, t: 1, b: 1 };
  const ok = (f, k) => f > 0.6 && f >= 0.75 * last[k];
  let grew = true;
  while (grew) {
    grew = false;
    let f;
    if (x0 > lim.x0 && ok(f = frac(x0 - 1, y0, x0 - 1, y1), "l")) { x0--; last.l = f; grew = true; }
    if (x1 < lim.x1 && ok(f = frac(x1 + 1, y0, x1 + 1, y1), "r")) { x1++; last.r = f; grew = true; }
    if (y0 > lim.y0 && ok(f = frac(x0, y0 - 1, x1, y0 - 1), "t")) { y0--; last.t = f; grew = true; }
    if (y1 < lim.y1 && ok(f = frac(x0, y1 + 1, x1, y1 + 1), "b")) { y1++; last.b = f; grew = true; }
  }
  // a small safety margin for anti-aliased edges
  x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2); x1 = Math.min(W - 1, x1 + 2); y1 = Math.min(H - 1, y1 + 2);
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, pad };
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
  // slide-relative threshold: dim deep tissue stays above the slide even when the surface or bone is bright
  const t = opts.threshold ?? slideThreshold(bl, sel).t;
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
