// Image decoding: raw pixel values, no colour management. TIFF keeps 16-bit / multi-page channels.
import { unzlibSync } from "../vendor/fflate.mjs";

// UTIF expects pako.inflate for Deflate-compressed TIFFs; fflate provides the same zlib stream.
if (!self.pako) self.pako = { inflate: (d) => unzlibSync(d) };

export async function sha256Hex(buf) {
  if (!crypto?.subtle) return null;
  const h = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @returns {Promise<{name, W, H, channels: TypedArray[], channelNames: string[], bitDepth, maxVal,
 *   isRGB8, umPerPxMeta: number|null, metaSource: string|null, notes: string[], sha256, sizeBytes}>}
 */
export async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  const sha256 = await sha256Hex(buf);
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const isTiff = (head[0] === 0x49 && head[1] === 0x49 && head[2] === 42) || (head[0] === 0x4d && head[1] === 0x4d && head[3] === 42);
  const res = isTiff ? decodeTiff(buf) : await decodeBitmap(file);
  return { ...res, name: file.name, sha256, sizeBytes: file.size };
}

async function decodeBitmap(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  } catch (e) {
    throw new Error("This browser cannot decode the file. Use PNG, JPEG or TIFF.");
  }
  const W = bmp.width, H = bmp.height;
  const R = new Uint8Array(W * H), G = new Uint8Array(W * H), B = new Uint8Array(W * H);
  const T = 2048;                                           // tile to stay under canvas size limits
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
  for (let ty = 0; ty < H; ty += T) for (let tx = 0; tx < W; tx += T) {
    const tw = Math.min(T, W - tx), th = Math.min(T, H - ty);
    cv.width = tw; cv.height = th;
    ctx.clearRect(0, 0, tw, th);
    ctx.drawImage(bmp, tx, ty, tw, th, 0, 0, tw, th);
    const d = ctx.getImageData(0, 0, tw, th).data;
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const s = (y * tw + x) * 4, o = (ty + y) * W + tx + x;
      R[o] = d[s]; G[o] = d[s + 1]; B[o] = d[s + 2];
    }
  }
  bmp.close?.();
  const notes = [];
  if (/\.jpe?g$/i.test(file.name)) notes.push("JPEG is lossy — compression artefacts change intensities. Prefer the original TIFF for quantification.");
  if (/\.png$/i.test(file.name)) notes.push("PNG decoded at 8 bits. If the original is a 16-bit file, load the TIFF to keep full precision.");
  let gray = true;
  for (let i = 0; i < W * H; i += 97) if (R[i] !== G[i] || R[i] !== B[i]) { gray = false; break; }
  return {
    W, H, channels: gray ? [R] : [R, G, B], channelNames: gray ? ["Gray"] : ["Red", "Green", "Blue"],
    bitDepth: 8, maxVal: 255, isRGB8: !gray, umPerPxMeta: null, metaSource: null, notes,
  };
}

function decodeTiff(buf) {
  const UTIF = self.UTIF;
  if (!UTIF) throw new Error("TIFF decoder not loaded");
  const ifds = UTIF.decode(buf).filter(f => f.t256 && !(f.t254 && f.t254[0] === 1));
  if (!ifds.length) throw new Error("No image found in TIFF");
  const first = ifds[0];
  const desc = first.t270 ? String(first.t270[0] ?? first.t270) : "";
  const notes = [];

  // which pages are channels?
  let pages = [first];
  const ijCh = /channels=(\d+)/.exec(desc);
  const same = ifds.filter(f => f.t256[0] === first.t256[0] && f.t257[0] === first.t257[0] && (f.t277 ? f.t277[0] : 1) === 1);
  if (ijCh) pages = same.slice(0, +ijCh[1]);
  else if ((first.t277 ? first.t277[0] : 1) === 1 && same.length > 1 && same.length <= 6) pages = same;
  else if (same.length > 6) notes.push(`TIFF has ${ifds.length} pages; only the first is used (stack/time series?).`);
  if (/slices=(\d+)/.exec(desc) && +/slices=(\d+)/.exec(desc)[1] > 1) notes.push("Z-stack detected: the first slice of each channel is used. Export a single slice or max projection if needed.");

  const channels = [], names = [];
  let bitDepth = 8, isRGB8 = false, W = 0, H = 0;
  for (const ifd of pages) {
    UTIF.decodeImage(buf, ifd, ifds);
    W = ifd.width; H = ifd.height;
    const bps = ifd.t258 ? ifd.t258[0] : 1, spp = ifd.t277 ? ifd.t277[0] : 1;
    const fmt = ifd.t339 ? ifd.t339[0] : 1, photo = ifd.t262 ? ifd.t262[0] : 1;
    const planar = ifd.t284 ? ifd.t284[0] : 1;
    const data = ifd.data, n = W * H;
    const supported = (bps === 8 || bps === 16 || (bps === 32 && fmt === 3)) && planar === 1 && photo !== 3 && photo !== 6;
    if (!supported) {
      // fall back to UTIF's 8-bit RGBA rendering
      const rgba = UTIF.toRGBA8(ifd);
      const R = new Uint8Array(n), G = new Uint8Array(n), B = new Uint8Array(n);
      for (let i = 0; i < n; i++) { R[i] = rgba[4 * i]; G[i] = rgba[4 * i + 1]; B[i] = rgba[4 * i + 2]; }
      channels.push(R, G, B); names.push("Red", "Green", "Blue"); isRGB8 = true;
      notes.push(`TIFF variant (bps=${bps}, photometric=${photo}) converted to 8-bit RGB.`);
      continue;
    }
    bitDepth = bps;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let s = 0; s < Math.min(spp, 4); s++) {
      if (spp === 4 && s === 3) break;                         // alpha
      let arr;
      if (bps === 8) { arr = new Uint8Array(n); for (let i = 0; i < n; i++) arr[i] = data[i * spp + s]; }
      else if (bps === 16) { arr = new Uint16Array(n); for (let i = 0; i < n; i++) arr[i] = dv.getUint16((i * spp + s) * 2, true); }
      else { arr = new Float32Array(n); for (let i = 0; i < n; i++) arr[i] = dv.getFloat32((i * spp + s) * 4, ifd.isLE); }
      channels.push(arr);
      names.push(spp >= 3 ? ["Red", "Green", "Blue"][s] : pages.length > 1 ? `Channel ${channels.length}` : "Gray");
    }
    if (spp >= 3 && bps === 8) isRGB8 = true;
  }

  let maxVal = 255;
  if (bitDepth === 16) {
    let mx = 0; for (const c of channels) for (let i = 0; i < c.length; i += 3) if (c[i] > mx) mx = c[i];
    maxVal = Math.max(255, 2 ** Math.ceil(Math.log2(mx + 1)) - 1);   // e.g. 12-bit camera → 4095
  } else if (bitDepth === 32) { maxVal = Infinity; notes.push("32-bit float image: saturation cannot be checked."); }

  // physical pixel size from metadata
  let um = null, src = null;
  const xres = first.t282 ? +first.t282[0] : null, unit = first.t296 ? first.t296[0] : 2;
  const ome = /PhysicalSizeX="([\d.eE+-]+)"(?:[^>]*PhysicalSizeXUnit="([^"]+)")?/.exec(desc);
  if (ome) { um = +ome[1] * ({ nm: 1e-3, mm: 1e3 }[ome[2]] || 1); src = "OME-XML metadata"; }
  else if (/ImageJ=/.test(desc) && /unit=(micron|µm|um|\\u00B5m)/.test(desc) && xres > 0) { um = 1 / xres; src = "ImageJ metadata"; }
  else if (unit === 3 && xres > 0) { um = 1e4 / xres; src = "TIFF resolution (cm)"; }
  if (um && !(um > 1e-4 && um < 1e3)) { um = null; src = null; }

  return { W, H, channels, channelNames: names, bitDepth, maxVal, isRGB8, umPerPxMeta: um, metaSource: src, notes };
}

/** 8-bit RGBA view for display (auto-contrast for >8-bit data; analysis uses the raw values). */
export function makeDisplayRGBA(img, opts = {}) {
  const { W, H, channels } = img;
  const n = W * H, out = new Uint8ClampedArray(n * 4);
  const gain = opts.gain ?? 1;
  const ranges = channels.map(c => {
    if (img.bitDepth === 8 && !opts.autoContrast8) return [0, 255];
    const s = [];
    for (let i = 0; i < c.length; i += Math.max(1, Math.floor(c.length / 200000))) s.push(c[i]);
    s.sort((a, b) => a - b);
    return [s[Math.floor(s.length * 0.001)], s[Math.floor(s.length * 0.999)] || 1];
  });
  const map = channels.length === 1 ? [[0, 1, 2]] : [[0], [1], [2]];
  for (let k = 0; k < Math.min(3, channels.length); k++) {
    const c = channels[k], [lo, hi] = ranges[k], sc = 255 * gain / Math.max(1e-9, hi - lo);
    for (let i = 0; i < n; i++) {
      const v = (c[i] - lo) * sc;
      for (const t of map[k]) out[i * 4 + t] = v;
    }
  }
  for (let i = 0; i < n; i++) out[i * 4 + 3] = 255;
  return new ImageData(out, W, H);
}
