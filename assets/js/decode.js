// Image decoding: raw pixel values, no colour management.
// TIFF (incl. BigTIFF, tiled, planar, LZW/Deflate/JPEG/PackBits/Zstd/LERC, predictors, 8/16/32-bit,
// multi-page channels) goes through geotiff.js; 8/16-bit PNG through a small built-in decoder so
// 16-bit values survive; everything else through the browser, with fallbacks.
import { unzlibSync } from "../vendor/fflate.mjs";

const PROPRIETARY = {
  czi: "Zeiss CZI", nd2: "Nikon ND2", lif: "Leica LIF", lof: "Leica LOF", oib: "Olympus OIB", oif: "Olympus OIF",
  vsi: "Olympus VSI", ims: "Imaris IMS", sld: "SlideBook", ndpi: null, svs: null, dv: "DeltaVision", lei: "Leica LEI", zvi: "Zeiss ZVI",
};
const EXPORT_HINT = "Open it in Fiji/ImageJ (File › Open, via Bio-Formats) and save it with File › Save As › Tiff. " +
  "That keeps the 16-bit values, all channels and the pixel size, and the analyzer reads it directly.";

export async function sha256Hex(buf) {
  if (!crypto?.subtle) return null;
  try { const h = await crypto.subtle.digest("SHA-256", buf); return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, "0")).join(""); }
  catch { return null; }
}

/**
 * @returns {Promise<{name, W, H, channels: TypedArray[], channelNames: string[], bitDepth, maxVal,
 *   isRGB8, umPerPxMeta: number|null, metaSource: string|null, notes: string[], sha256, sizeBytes}>}
 */
export async function decodeFile(file) {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (ext in PROPRIETARY && PROPRIETARY[ext]) throw new Error(`${PROPRIETARY[ext]} files cannot be read in a browser. ${EXPORT_HINT}`);
  if (!file.size) throw new Error("The file is empty (0 bytes). If it is in iCloud/OneDrive, download it to this computer first.");
  let buf;
  try { buf = await file.arrayBuffer(); }
  catch { throw new Error("The browser could not read the file. If it lives in a cloud-synced folder, make it available offline and try again."); }
  const sha256 = await sha256Hex(buf);
  const h = new Uint8Array(buf, 0, Math.min(16, buf.byteLength));
  const isTiff = (h[0] === 0x49 && h[1] === 0x49 && (h[2] === 42 || h[2] === 43)) || (h[0] === 0x4d && h[1] === 0x4d && (h[3] === 42 || h[3] === 43));
  const isPng = h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47;
  let res = null, firstErr = null;
  if (isTiff) {
    try { res = await decodeTiff(buf); } catch (e) { firstErr = e; console.warn("TIFF decoder failed, trying the browser", e); }
  } else if (isPng) {
    try { res = decodePng(buf); } catch (e) { console.warn("PNG decoder fell back to the browser", e); }
  }
  if (!res) {
    try { res = await decodeBitmap(file); }
    catch (e) {
      if (firstErr) throw new Error(`This TIFF could not be decoded (${firstErr.message}). ${EXPORT_HINT}`);
      throw new Error(`This file type is not supported${ext ? ` (.${ext})` : ""}. Use TIFF, PNG or JPEG. ${EXPORT_HINT}`);
    }
  }
  return { ...res, name: file.name, sha256, sizeBytes: file.size };
}

// ---------------------------------------------------------------- browser-decoded formats
async function toBitmap(file) {
  try { return await createImageBitmap(file, { colorSpaceConversion: "none", premultiplyAlpha: "none" }); } catch { }
  try { return await createImageBitmap(file); } catch { }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.decoding = "async"; img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

async function decodeBitmap(file) {
  const bmp = await toBitmap(file);
  const W = bmp.width || bmp.naturalWidth, H = bmp.height || bmp.naturalHeight;
  if (!W || !H) throw new Error("no pixels");
  const R = new Uint8Array(W * H), G = new Uint8Array(W * H), B = new Uint8Array(W * H);
  const T = 2048;                                           // tile to stay under canvas size limits
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d", { willReadFrequently: true });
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
  if (/\.jpe?g$/i.test(file.name)) notes.push("JPEG is lossy — compression changes intensities. Prefer the original TIFF for quantification.");
  return pack8(W, H, R, G, B, notes);
}

function pack8(W, H, R, G, B, notes) {
  let gray = true;
  for (let i = 0; i < W * H; i += 97) if (R[i] !== G[i] || R[i] !== B[i]) { gray = false; break; }
  return {
    W, H, channels: gray ? [R] : [R, G, B], channelNames: gray ? ["Gray"] : ["Red", "Green", "Blue"],
    bitDepth: 8, maxVal: 255, isRGB8: !gray, umPerPxMeta: null, metaSource: null, notes,
  };
}

// ---------------------------------------------------------------- PNG (8/16-bit, exact values)
function decodePng(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let p = 8, W = 0, H = 0, depth = 0, ctype = 0, interlace = 0;
  const idat = [];
  while (p + 8 <= u8.length) {
    const len = dv.getUint32(p), type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
    const data = u8.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { W = dv.getUint32(p + 8); H = dv.getUint32(p + 12); depth = u8[p + 16]; ctype = u8[p + 17]; interlace = u8[p + 20]; }
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const spp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
  if (!W || !spp || interlace || (depth !== 8 && depth !== 16)) throw new Error("PNG variant handled by the browser");
  let total = 0; for (const c of idat) total += c.length;
  const z = new Uint8Array(total); { let o = 0; for (const c of idat) { z.set(c, o); o += c.length; } }
  const raw = unzlibSync(z);
  const bpp = spp * depth / 8, stride = W * bpp;
  const out = new Uint8Array(H * stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride, prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0, b = y ? out[prev + x] : 0, c = x >= bpp && y ? out[prev + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[dst + x] = v;
    }
  }
  const n = W * H, nCol = ctype === 0 || ctype === 4 ? 1 : 3;
  const chans = Array.from({ length: nCol }, () => depth === 16 ? new Uint16Array(n) : new Uint8Array(n));
  for (let i = 0; i < n; i++) for (let k = 0; k < nCol; k++) {
    const o = i * bpp + k * (depth / 8);
    chans[k][i] = depth === 16 ? (out[o] << 8) | out[o + 1] : out[o];
  }
  if (depth === 8) return pack8(W, H, chans[0], chans[nCol - 1 >= 1 ? 1 : 0] ?? chans[0], chans[nCol - 1 >= 2 ? 2 : 0] ?? chans[0], []);
  const names = nCol === 1 ? ["Gray"] : ["Red", "Green", "Blue"];
  return { W, H, channels: chans, channelNames: names, bitDepth: 16, maxVal: maxValFor(chans), isRGB8: false, umPerPxMeta: null, metaSource: null, notes: [] };
}

function maxValFor(chans) {
  let mx = 0; for (const c of chans) for (let i = 0; i < c.length; i += 3) if (c[i] > mx) mx = c[i];
  return Math.max(255, 2 ** Math.ceil(Math.log2(mx + 1)) - 1);   // e.g. 12-bit camera → 4095
}

// ---------------------------------------------------------------- TIFF via geotiff.js
async function tag(img, name) {
  const fd = img.fileDirectory;
  if (!fd) return undefined;
  if (typeof fd.getValue !== "function") return fd[name];
  try { return await fd.getValue(name); }
  catch (e) {                       // large tags (e.g. OME-XML descriptions) are read lazily
    if (typeof fd.loadValue === "function") { try { return await fd.loadValue(name); } catch { return undefined; } }
    return undefined;
  }
}
const num = (v) => (Array.isArray(v) || ArrayBuffer.isView(v)) ? (v.length >= 2 ? v[0] / v[1] : +v[0]) : +v;   // TIFF RATIONAL = [num, den]

async function decodeTiff(buf) {
  const GT = self.GeoTIFF;
  if (!GT) throw new Error("TIFF decoder not loaded");
  const tiff = await GT.fromArrayBuffer(buf);
  const count = await tiff.getImageCount();
  const first = await tiff.getImage(0);
  const W = first.getWidth(), H = first.getHeight();
  const spp = first.getSamplesPerPixel(), bps = first.getBitsPerSample(0);
  const photo = await tag(first, "PhotometricInterpretation");
  const fmt = first.getSampleFormat ? first.getSampleFormat(0) : 1;
  const descRaw = await tag(first, "ImageDescription");
  const desc = descRaw ? String(descRaw) : "";
  const notes = [];
  const channels = [], names = [];
  let bitDepth = bps, isRGB8 = false;

  if (photo === 3 || photo === 5 || photo === 6) {
    // palette / CMYK / YCbCr → 8-bit RGB
    const rgb = await first.readRGB({ interleave: false });
    const [R, G, B] = rgb.length === 3 ? rgb : [rgb[0], rgb[1], rgb[2]];
    return { ...pack8(W, H, Uint8Array.from(R), Uint8Array.from(G), Uint8Array.from(B), notes), ...(await tiffCal(first, desc)) };
  }
  if (spp >= 3) {
    const r = await first.readRasters({ interleave: false, samples: [0, 1, 2] });
    channels.push(...r.slice(0, 3)); names.push("Red", "Green", "Blue");
    isRGB8 = bps === 8;
  } else {
    // single-sample pages: ImageJ / OME channels, or a plain multi-page stack
    const ijCh = /channels=(\d+)/.exec(desc), ijSl = /slices=(\d+)/.exec(desc), ijFr = /frames=(\d+)/.exec(desc);
    const omeC = /SizeC="(\d+)"/.exec(desc);
    let pages = [0];
    const sameSize = async (i) => { const im = await tiff.getImage(i); return im.getWidth() === W && im.getHeight() === H && im.getSamplesPerPixel() === 1; };
    const nCh = ijCh ? +ijCh[1] : omeC ? +omeC[1] : 0;
    if (nCh > 1) pages = Array.from({ length: Math.min(nCh, count, 8) }, (_, i) => i);
    else if (!ijSl && !ijFr && count > 1 && count <= 6) {
      pages = [];
      for (let i = 0; i < count; i++) { const im = await tiff.getImage(i); const sub = await tag(im, "NewSubfileType"); if (!(sub & 1) && await sameSize(i)) pages.push(i); }
    } else if (count > 1) notes.push(`TIFF has ${count} pages (stack/time series); only the first is used. Save one slice or a projection to choose another.`);
    if ((ijSl && +ijSl[1] > 1) || (ijFr && +ijFr[1] > 1)) notes.push("Z-stack / time series: the first slice of each channel is used. Save a single slice or a max projection to analyse another.");
    for (const i of pages) {
      const im = i === 0 ? first : await tiff.getImage(i);
      const [r] = await im.readRasters({ interleave: false, samples: [0] });
      channels.push(r);
      names.push(pages.length > 1 ? `Channel ${names.length + 1}` : "Gray");
    }
  }
  // normalise array types: keep 8/16-bit unsigned, convert anything else to Float32
  for (let k = 0; k < channels.length; k++) {
    const c = channels[k];
    if (!(c instanceof Uint8Array || c instanceof Uint16Array || c instanceof Float32Array)) channels[k] = Float32Array.from(c);
  }
  let maxVal;
  if (bitDepth === 8 && fmt === 1) maxVal = 255;
  else if (bitDepth === 16 && fmt === 1) maxVal = maxValFor(channels);
  else { maxVal = Infinity; notes.push(`${bitDepth}-bit ${fmt === 3 ? "floating-point" : "integer"} image: saturation cannot be checked.`); }
  if (photo === 0) notes.push("TIFF is stored as 'white is zero'; values are used as stored.");
  return { W, H, channels, channelNames: names, bitDepth, maxVal, isRGB8, notes, ...(await tiffCal(first, desc)) };
}

/** Physical pixel size from OME-XML, ImageJ, or TIFF resolution in cm. Screen dpi (inch) is ignored. */
async function tiffCal(im, desc) {
  let um = null, src = null;
  const xr = await tag(im, "XResolution"), unit = (await tag(im, "ResolutionUnit")) ?? 2;
  const xres = xr == null ? null : num(xr);
  const ome = /PhysicalSizeX="([\d.eE+-]+)"(?:[^>]*?PhysicalSizeXUnit="([^"]+)")?/.exec(desc);
  if (ome) { um = +ome[1] * ({ nm: 1e-3, mm: 1e3 }[ome[2]] || 1); src = "OME-XML metadata"; }
  else if (/ImageJ=/.test(desc) && /unit=(micron|µm|um|\\u00B5m)/.test(desc) && xres > 0) { um = 1 / xres; src = "ImageJ metadata"; }
  else if (unit === 3 && xres > 0) { um = 1e4 / xres; src = "TIFF resolution (cm)"; }
  if (um && !(um > 1e-4 && um < 1e3)) { um = null; src = null; }
  return { umPerPxMeta: um, metaSource: src };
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
