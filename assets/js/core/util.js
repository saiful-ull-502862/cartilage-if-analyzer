// Small numeric helpers shared by the analysis core. DOM-free (runs in a worker and in Node tests).

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function gaussianKernel(sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float64Array(2 * radius + 1);
  let s = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + radius] = v; s += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return { k, radius };
}

/** 1-D Gaussian smoothing that ignores NaN (normalized convolution). NaN stays NaN. */
export function smoothNaN(input, sigma) {
  const N = input.length;
  const out = new Float64Array(N);
  if (!(sigma > 0)) { for (let i = 0; i < N; i++) out[i] = input[i]; return out; }
  const { k, radius } = gaussianKernel(sigma);
  for (let i = 0; i < N; i++) {
    if (Number.isNaN(input[i])) { out[i] = NaN; continue; }
    let acc = 0, w = 0;
    for (let j = -radius; j <= radius; j++) {
      const t = i + j;
      if (t < 0 || t >= N) continue;
      const v = input[t];
      if (Number.isNaN(v)) continue;
      acc += v * k[j + radius]; w += k[j + radius];
    }
    out[i] = w > 0 ? acc / w : NaN;
  }
  return out;
}

/** Separable Gaussian blur of a w×h Float32Array (edge-normalized). */
export function blur2D(src, w, h, sigma) {
  if (!(sigma > 0)) return Float32Array.from(src);
  const { k, radius } = gaussianKernel(sigma);
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0, ws = 0;
      for (let j = -radius; j <= radius; j++) {
        const xx = x + j; if (xx < 0 || xx >= w) continue;
        acc += src[row + xx] * k[j + radius]; ws += k[j + radius];
      }
      tmp[row + x] = acc / ws;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let acc = 0, ws = 0;
      for (let j = -radius; j <= radius; j++) {
        const yy = y + j; if (yy < 0 || yy >= h) continue;
        acc += tmp[yy * w + x] * k[j + radius]; ws += k[j + radius];
      }
      out[y * w + x] = acc / ws;
    }
  }
  return out;
}

/** Otsu threshold of the values in `vals` (array-like), optionally only where sel[i] is truthy. */
export function otsu(vals, sel = null, nbins = 256) {
  let lo = Infinity, hi = -Infinity, n = 0;
  for (let i = 0; i < vals.length; i++) {
    if (sel && !sel[i]) continue;
    const v = vals[i]; if (v < lo) lo = v; if (v > hi) hi = v; n++;
  }
  if (!n || hi <= lo) return lo;
  const hist = new Float64Array(nbins), scale = (nbins - 1) / (hi - lo);
  for (let i = 0; i < vals.length; i++) {
    if (sel && !sel[i]) continue;
    hist[Math.round((vals[i] - lo) * scale)]++;
  }
  let sumAll = 0; for (let b = 0; b < nbins; b++) sumAll += b * hist[b];
  let wB = 0, sumB = 0, best = -1, bestT = 0;
  for (let b = 0; b < nbins; b++) {
    wB += hist[b]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sumB += b * hist[b];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; bestT = b; }
  }
  return lo + (bestT + 0.5) / scale;
}

export function median(arr) {
  const a = Array.from(arr).filter(v => !Number.isNaN(v)).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : 0.5 * (a[m - 1] + a[m]);
}

/** Robust location / scale: median and 1.4826·MAD. */
export function robustStats(values) {
  const med = median(values);
  const dev = Array.from(values, v => Math.abs(v - med));
  return { median: med, sd: 1.4826 * median(dev), n: values.length };
}

/** Linear interpolation of NaN gaps no longer than maxGap; leading/trailing NaN are left. */
export function fillGaps(arr, maxGap = Infinity) {
  const N = arr.length;
  let last = -1;
  for (let i = 0; i < N; i++) {
    if (Number.isNaN(arr[i])) continue;
    if (last >= 0 && i - last > 1 && i - last - 1 <= maxGap) {
      const a = arr[last], b = arr[i];
      for (let j = last + 1; j < i; j++) arr[j] = a + (b - a) * (j - last) / (i - last);
    }
    last = i;
  }
  return arr;
}

/** Abramowitz & Stegun 7.1.26 complementary error function (|err| < 1.5e-7). */
export function erfc(x) {
  if (x < 0) return 2 - erfc(-x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return y * Math.exp(-x * x);
}

/**
 * Slide-relative tissue threshold. The slide is estimated from the darkest 3 % of values (median and
 * robust SD); tissue autofluorescence sits above it, so the cut is slide + max(5·SD, 25 % of the way
 * to the median, 3). Unlike Otsu this does not jump to the brightest structure (e.g. bone) when the
 * surface signal is dim.
 */
export function slideThreshold(vals, sel = null) {
  const v = [];
  const step = Math.max(1, Math.floor(vals.length / 400000));
  for (let i = 0; i < vals.length; i += step) if (!sel || sel[i]) v.push(vals[i]);
  if (!v.length) return { t: 0, slide: 0, sd: 0, med: 0 };
  v.sort((a, b) => a - b);
  const n = Math.max(Math.min(50, v.length), Math.floor(v.length * 0.03));
  const low = v.slice(0, n), slide = low[low.length >> 1];
  const dev = low.map(x => Math.abs(x - slide)).sort((a, b) => a - b);
  const sd = 1.4826 * dev[dev.length >> 1];
  const med = v[v.length >> 1];
  const range = (v[v.length - 1] - v[0]) || 1;
  const t = slide + Math.max(5 * sd, 0.25 * (med - slide), 0.012 * range);
  return { t, slide, sd, med };
}
