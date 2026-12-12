// Geometry helpers: polygon rasterization, polyline → per-column y, Euclidean distance transform.

/** Even-odd scanline fill of a polygon into a w×h Uint8Array whose origin is (x0, y0) in image px. */
export function rasterizePolygon(points, x0, y0, w, h, out = null, value = 1) {
  const mask = out || new Uint8Array(w * h);
  const n = points.length;
  if (n < 3) return mask;
  const xs = [];
  for (let y = 0; y < h; y++) {
    const py = y0 + y + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = points[i], b = points[j];
      if ((a.y > py) !== (b.y > py)) xs.push(a.x + (py - a.y) * (b.x - a.x) / (b.y - a.y));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k] - x0 - 0.5));
      const xb = Math.min(w - 1, Math.floor(xs[k + 1] - x0 - 0.5));
      for (let x = xa; x <= xb; x++) mask[y * w + x] = value;
    }
  }
  return mask;
}

export function polygonBBox(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Evaluate an open polyline (drawn left→right or right→left) at integer columns x0..x0+w-1.
 * Columns outside the polyline's x-extent take the nearest end value (flat extrapolation).
 */
export function polylineAtColumns(points, x0, w) {
  const out = new Float64Array(w).fill(NaN);
  if (!points || points.length < 2) return out;
  const pts = points.slice().sort((a, b) => a.x - b.x);
  for (let c = 0; c < w; c++) {
    const x = x0 + c + 0.5;
    if (x <= pts[0].x) { out[c] = pts[0].y; continue; }
    if (x >= pts[pts.length - 1].x) { out[c] = pts[pts.length - 1].y; continue; }
    for (let i = 1; i < pts.length; i++) {
      if (x <= pts[i].x) {
        const a = pts[i - 1], b = pts[i];
        const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
        out[c] = a.y + t * (b.y - a.y);
        break;
      }
    }
  }
  return out;
}

// --- Felzenszwalb & Huttenlocher exact squared Euclidean distance transform -----------------
const INF = 1e20;
function edt1d(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** Distance (in px) from every cell of a w×h grid to the nearest seed (seed[i] = 1). */
export function distanceTransform(seed, w, h) {
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = seed[i] ? 0 : INF;
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
  }
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = Math.sqrt(grid[i]);
  return out;
}

/**
 * Rasterize a per-column curve (rows in grid coords, NaN = absent) as a connected 8-neighbour line
 * of seed pixels. Adjacent columns are joined vertically so steep curves have no holes.
 */
export function curveSeeds(curveRows, w, h) {
  const seed = new Uint8Array(w * h);
  let prev = null;
  for (let c = 0; c < w; c++) {
    const r = curveRows[c];
    if (Number.isNaN(r)) { prev = null; continue; }
    const y = Math.round(r);
    // join to the previous column so steep curves leave no gaps in the seed line
    const lo = prev == null ? y : Math.min(y, prev);
    const hi = prev == null ? y : Math.max(y, prev);
    for (let yy = Math.max(0, lo); yy <= Math.min(h - 1, hi); yy++) seed[yy * w + c] = 1;
    prev = y;
  }
  return seed;
}

/** Morphology on binary masks (square structuring element of radius r). */
export function dilate(mask, w, h, r) {
  if (r <= 0) return Uint8Array.from(mask);
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let count = 0;
    for (let x = -r; x < w; x++) {
      const add = x + r; if (add < w && mask[y * w + add]) count++;
      const rem = x - r - 1; if (rem >= 0 && mask[y * w + rem]) count--;
      if (x >= 0) tmp[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = -r; y < h; y++) {
      const add = y + r; if (add < h && tmp[add * w + x]) count++;
      const rem = y - r - 1; if (rem >= 0 && tmp[rem * w + x]) count--;
      if (y >= 0) out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}
export function erode(mask, w, h, r) {
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inv[i] = mask[i] ? 0 : 1;
  const d = dilate(inv, w, h, r);
  for (let i = 0; i < w * h; i++) d[i] = d[i] ? 0 : 1;
  return d;
}
export const closeMask = (m, w, h, r) => erode(dilate(m, w, h, r), w, h, r);
export const openMask = (m, w, h, r) => dilate(erode(m, w, h, r), w, h, r);

/** Fill holes: background regions not connected to the grid border become foreground. */
export function fillHoles(mask, w, h) {
  const out = Uint8Array.from(mask);
  const seen = new Uint8Array(w * h);
  const stack = [];
  const push = (i) => { if (!out[i] && !seen[i]) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) push(i - 1); if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w); if (y < h - 1) push(i + w);
  }
  for (let i = 0; i < w * h; i++) if (!out[i] && !seen[i]) out[i] = 1;
  return out;
}

/** Largest 4-connected component of a binary mask. */
export function largestComponent(mask, w, h) {
  const lab = new Int32Array(w * h);
  let best = 0, bestSize = 0, cur = 0;
  const stack = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || lab[s]) continue;
    cur++; let size = 0; lab[s] = cur; stack.push(s);
    while (stack.length) {
      const i = stack.pop(); size++;
      const x = i % w, y = (i / w) | 0;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && mask[j] && !lab[j]) { lab[j] = cur; stack.push(j); }
    }
    if (size > bestSize) { bestSize = size; best = cur; }
  }
  const out = new Uint8Array(w * h);
  if (best) for (let i = 0; i < w * h; i++) if (lab[i] === best) out[i] = 1;
  return { mask: out, size: bestSize };
}
