// Normalization of profiles and penetration metrics. DOM-free.
import { smoothNaN, erfc } from "./util.js";

export const Y_MODES = {
  minmax:  { label: "Min–max scaled (0–1)",               axis: "Normalized intensity (0–1)" },
  surface: { label: "Relative to surface (I / I₀)",        axis: "Relative intensity (I / I₀)" },
  peak:    { label: "Relative to peak (I / I_max)",        axis: "Relative intensity (I / I_max)" },
  bgsub:   { label: "Raw, background-subtracted",          axis: "Intensity − background (a.u.)" },
  raw:     { label: "Raw (no background subtraction)",     axis: "Intensity (a.u.)" },
};

/** Surface reference I₀: mean of bg-subtracted bins within the first `surfaceUm` of depth. */
export function surfaceValue(x, v, surfaceUm) {
  let s = 0, n = 0;
  for (let i = 0; i < x.length; i++) if (x[i] <= surfaceUm && !Number.isNaN(v[i])) { s += v[i]; n++; }
  if (n) return s / n;
  for (let i = 0; i < v.length; i++) if (!Number.isNaN(v[i])) return v[i];
  return NaN;
}

/**
 * Transform a profile {x, mean, sd} into the chosen y-mode.
 * ref: { bg: number|0, I0: number, peak: number } computed on the µm profile so every view of one
 * sample uses the same references.
 */
export function normalizeProfile(prof, mode, ref) {
  const bg = mode === "raw" ? 0 : (ref.bg || 0);
  const v = prof.mean.map(m => m - bg);
  let a = 0, s = 1;                         // y = (v - a) / s
  if (mode === "surface") s = ref.I0;
  else if (mode === "peak") s = ref.peak;
  else if (mode === "minmax") {
    let lo = Infinity, hi = -Infinity;
    for (const t of v) if (!Number.isNaN(t)) { lo = Math.min(lo, t); hi = Math.max(hi, t); }
    a = lo; s = hi - lo;
  }
  if (!(Math.abs(s) > 1e-12)) s = 1;
  return {
    x: prof.x,
    y: v.map(t => (t - a) / s),
    sd: prof.sd.map(t => t / Math.abs(s)),
    n: prof.n,
  };
}

function firstBelow(x, y, startIdx, level, endX = Infinity) {
  for (let i = startIdx; i < y.length && x[i] <= endX; i++) {
    if (Number.isNaN(y[i])) continue;
    if (y[i] <= level) {
      // linear interpolation between i-1 and i
      const j = i - 1;
      if (j >= startIdx && !Number.isNaN(y[j]) && y[j] !== y[i]) return x[j] + (level - y[j]) * (x[i] - x[j]) / (y[i] - y[j]);
      return x[i];
    }
  }
  return null;
}

/**
 * Penetration metrics on the µm profile (and zone means on the normalized profile).
 * opts: { bg: {mean, sd}|null, surfaceUm, smoothBins, zones: [z1, z2] (%), timeH }
 */
export function computeMetrics(profUm, profNorm, opts = {}) {
  const bg = opts.bg ? opts.bg.mean : 0;
  const bgSd = opts.bg && opts.bg.sd != null ? opts.bg.sd : null;
  const x = profUm.x;
  const v = profUm.mean.map(m => m - bg);
  const vs = smoothNaN(v, opts.smoothBins ?? 2);
  const out = { bgMean: opts.bg ? opts.bg.mean : null, bgSd };
  if (!x.length) return out;

  out.maxDepth = x[x.length - 1];
  out.I0 = surfaceValue(x, v, opts.surfaceUm ?? 10);
  // Penetration is measured from the near-surface peak: search the first part of the profile only,
  // so bright bone / calcified cartilage at depth cannot become "the peak".
  const span = x[x.length - 1] - x[0];
  const searchTo = x[0] + (opts.peakSearchUm > 0 ? opts.peakSearchUm : 0.3 * span);
  let pk = -Infinity, pi = 0;
  for (let i = 0; i < vs.length && (x[i] <= searchTo || i < 3); i++) if (vs[i] > pk) { pk = vs[i]; pi = i; }
  out.peak = pk; out.peakDepth = x[pi]; out.peakSearchUm = searchTo - x[0];
  // does the signal climb again deeper down? (typical when subchondral bone is inside the window)
  let gk = -Infinity, gi = pi;
  for (let i = pi; i < vs.length; i++) if (vs[i] > gk) { gk = vs[i]; gi = i; }
  if (gi > pi) {
    let vk = Infinity, vi = pi;
    for (let i = pi; i <= gi; i++) if (vs[i] < vk) { vk = vs[i]; vi = i; }
    const rise = gk - vk, ref = Math.max(Math.abs(pk), 1e-9);
    // onset of the rise: walk back from the deep maximum to where it is within 15 % of the valley
    let on = gi;
    while (on > vi && vs[on - 1] > vk + 0.15 * rise) on--;
    const steep = x[gi] - x[on] < 0.3 * span;      // a step (bone / calcified cartilage), not a gradual trend
    if (rise > 0.25 * ref && gk > 0.6 * pk && vi < gi && steep)
      out.deepRise = { depth: x[gi], value: gk, onsetDepth: x[on], valleyDepth: x[vi], valley: vk };
  }
  const floor = opts.bg ? 0 : Math.min(...Array.from(vs).filter(t => !Number.isNaN(t)));
  const stopAt = out.deepRise ? out.deepRise.onsetDepth : Infinity;     // never "reach" a level inside bone
  out.halfMaxDepth = firstBelow(x, vs, pi, floor + 0.5 * (pk - floor), stopAt);
  out.eDepth = firstBelow(x, vs, pi, floor + (pk - floor) / Math.E, stopAt);
  out.lodDepth = bgSd ? firstBelow(x, vs, pi, 3 * bgSd, stopAt) : null;

  // mean over the analysed window, area under profile
  let s = 0, n = 0, auc = 0;
  for (let i = 0; i < v.length; i++) {
    if (!Number.isNaN(v[i])) { s += v[i]; n++; }
    if (i && !Number.isNaN(v[i]) && !Number.isNaN(v[i - 1])) auc += 0.5 * (v[i] + v[i - 1]) * (x[i] - x[i - 1]);
  }
  out.meanIntensity = n ? s / n : NaN;
  out.auc = auc;

  // Decay fits from the peak to the end of the window, each with a constant baseline C
  // (tissue autofluorescence / unbound background):  I = A·exp(−x/λ) + C  and  I = C0·erfc(x/L) + C.
  const fx = [], fy = [];
  const fitEnd = out.deepRise ? out.deepRise.onsetDepth : Infinity;     // do not fit through a deep rise
  for (let i = pi; i < v.length && x[i] <= fitEnd; i++) if (!Number.isNaN(v[i])) { fx.push(x[i] - x[pi]); fy.push(v[i]); }
  const xmax = fx.length ? fx[fx.length - 1] : 0;
  if (fx.length >= 6 && xmax > 0) {
    const e = fitBasis(fx, fy, (t, k) => Math.exp(-t / k), xmax);
    if (e && e.a > 0 && e.k <= 3 * xmax) { out.expLambda = e.k; out.expR2 = e.r2; out.expA = e.a; out.expC = e.c; }
    else out.expNoDecay = true;               // decay length far beyond the window: not identifiable
  }
  const ex = [], ey = [];
  for (let i = 0; i < v.length && x[i] <= fitEnd; i++) if (!Number.isNaN(v[i])) { ex.push(x[i]); ey.push(v[i]); }
  if (ex.length >= 6 && pk > 0) {
    const f = fitBasis(ex, ey, (t, k) => erfc(t / k), ex[ex.length - 1]);
    if (f && f.a > 0 && f.k <= 3 * ex[ex.length - 1]) {
      out.erfcL = f.k; out.erfcC0 = f.a; out.erfcC = f.c; out.erfcR2 = f.r2;
      if (opts.timeH > 0) out.Deff = (f.k * f.k) / (4 * opts.timeH * 3600);   // µm²/s
    }
  }

  // zones (% of local thickness) from the normalized profile
  if (profNorm && profNorm.x.length) {
    const z = [0, ...(opts.zones || [20, 60]), 100];
    out.zones = [];
    for (let k = 0; k + 1 < z.length; k++) {
      let zs = 0, zn = 0;
      for (let i = 0; i < profNorm.x.length; i++) {
        const pct = 100 * profNorm.x[i];
        if (pct >= z[k] && pct < z[k + 1] && !Number.isNaN(profNorm.mean[i])) { zs += (profNorm.mean[i] - bg) * profNorm.n[i]; zn += profNorm.n[i]; }
      }
      out.zones.push({ from: z[k], to: z[k + 1], mean: zn ? zs / zn : NaN, n: zn });
    }
  }
  return out;
}

export function linfit(x, y) {
  const n = x.length; let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { sx += x[i]; sy += y[i]; sxx += x[i] * x[i]; sxy += x[i] * y[i]; syy += y[i] * y[i]; }
  const den = n * sxx - sx * sx;
  const slope = den ? (n * sxy - sx * sy) / den : 0;
  const intercept = (sy - slope * sx) / n;
  const ssTot = syy - sy * sy / n;
  let ssRes = 0; for (let i = 0; i < n; i++) { const r = y[i] - (intercept + slope * x[i]); ssRes += r * r; }
  return { slope, intercept, r2: ssTot > 0 ? 1 - ssRes / ssTot : 1 };
}

/**
 * Fit y ≈ a·basis(x, k) + c: grid search over the length scale k (log-spaced, then refined) with a
 * closed-form linear least-squares solve for (a, c) at each k. Lengths beyond 20× the data span are
 * not identifiable and are rejected.
 */
export function fitBasis(x, y, basis, span) {
  const n = x.length; let best = null;
  const solve = (k) => {
    let sb = 0, sbb = 0, sy = 0, sby = 0;
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) { b[i] = basis(x[i], k); sb += b[i]; sbb += b[i] * b[i]; sy += y[i]; sby += b[i] * y[i]; }
    const den = n * sbb - sb * sb; if (!(Math.abs(den) > 1e-12)) return;
    const a = (n * sby - sb * sy) / den, c = (sy - a * sb) / n;
    let rss = 0; for (let i = 0; i < n; i++) { const r = y[i] - a * b[i] - c; rss += r * r; }
    if (!best || rss < best.rss) best = { k, a, c, rss };
  };
  const lo = Math.max(span, 1e-6) * 1e-3, hi = Math.max(span, 1e-6) * 20;
  for (let j = 0; j <= 240; j++) solve(lo * Math.pow(hi / lo, j / 240));
  if (!best) return null;
  const k0 = best.k;
  for (let j = -60; j <= 60; j++) solve(k0 * Math.pow(10, j / 3000));
  if (best.k >= hi * 0.999) return null;
  const mean = y.reduce((p, q) => p + q, 0) / n, tss = y.reduce((p, q) => p + (q - mean) ** 2, 0);
  return { ...best, r2: tss > 0 ? 1 - best.rss / tss : 1 };
}
