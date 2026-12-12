// Run with:  node --test tests/
// Synthetic cartilage images with known answers check the analysis core end to end.
import test from "node:test";
import assert from "node:assert/strict";
import { analyze } from "../assets/js/core/analysis.js";
import { computeMetrics } from "../assets/js/core/metrics.js";
import { detectScaleBar, autoTissueBox } from "../assets/js/core/calibration.js";
import { rasterizePolygon } from "../assets/js/core/geometry.js";
import { erfc } from "../assets/js/core/util.js";

function rng(seed = 1) {
  let s = seed >>> 0;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/**
 * Cartilage on a slide: surface at y = top + amp·sin(), cartilage of `thick` px (normal distance),
 * then subchondral bone (bright, `boneI`) below. Signal = f(depth) + noise. Single channel, 16-bit.
 */
function makeImage({ W = 420, H = 420, top = 60, amp = 0, thick = 220, f = d => 120 * Math.exp(-d / 40),
  noise = 8, boneI = 90, tiltDeg = 0, seed = 7, offset = 0 } = {}) {
  const g = rng(seed);
  const ch = new Uint16Array(W * H);
  const tan = Math.tan(tiltDeg * Math.PI / 180), cos = Math.cos(tiltDeg * Math.PI / 180);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = top + amp * Math.sin(2 * Math.PI * x / W) + tan * (x - W / 2);
    const d = (y + 0.5 - s) * cos;                    // pixel-centre sampling                          // normal distance for a planar tilted surface
    let v = d < 0 ? 4 + 2 * g() : d < thick ? f(d) + noise * g() : boneI + noise * g();
    ch[y * W + x] = Math.max(0, Math.min(65535, Math.round(v + offset)));
  }
  return { W, H, channels: [ch], maxVal: 65535, isRGB8: false };
}
const nearest = (prof, depth) => { let b = 0; for (let i = 0; i < prof.x.length; i++) if (Math.abs(prof.x[i] - depth) < Math.abs(prof.x[b] - depth)) b = i; return b; };
const valueAt = (prof, depth) => prof.mean[nearest(prof, depth)];

test("geometric mask gives an unbiased profile through the dim deep zone", () => {
  const img = makeImage({ amp: 12, offset: 100 });      // camera dark offset keeps noise unclipped
  const r = analyze(img, { roi: { type: "rect", x: 20, y: 20, w: 380, h: 250 }, umPerPx: 1,
    window: { startUm: 0, endUm: 215 }, depthMode: "vertical" });
  const truth = d => 120 * Math.exp(-d / 40);
  for (const d of [10, 40, 80, 120, 160, 200]) {
    const b = nearest(r.profileUm, d), xc = r.profileUm.x[b];
    const got = r.profileUm.mean[b] - 100;
    assert.ok(Math.abs(got - truth(xc)) < Math.max(1.5, 0.03 * truth(xc)), `depth ${xc}: got ${got.toFixed(1)} vs ${truth(xc).toFixed(1)}`);
  }
  assert.ok(r.profileUm.x.at(-1) > 210, "profile reaches the depth limit");
});

test("depth window end removes subchondral bone; full window would include it", () => {
  const img = makeImage({ amp: 10, boneI: 150 });
  const roi = { type: "rect", x: 20, y: 30, w: 380, h: 370 };
  const full = analyze(img, { roi, umPerPx: 2 });
  const cut = analyze(img, { roi, umPerPx: 2, window: { startUm: 0, endUm: 430 } });
  assert.ok(full.maxDepthUm > 600, `available depth ${full.maxDepthUm}`);
  assert.ok(valueAt(full.profileUm, 520) > 120, "bone visible without a limit");
  assert.ok(cut.profileUm.x.at(-1) <= 432, "profile stops at the limit");
  assert.ok(Math.max(...cut.profileUm.mean.slice(-20)) < 20, "no bone values inside the window");
});

test("drawn bone boundary excludes bone and sets 100 % thickness", () => {
  const img = makeImage({ amp: 0, boneI: 150 });
  const deepLine = [{ x: 0, y: 60 + 220 }, { x: 420, y: 60 + 220 }];
  const r = analyze(img, { roi: { type: "rect", x: 10, y: 30, w: 400, h: 370 }, umPerPx: 1, deepLine });
  assert.ok(Math.abs(r.profileUm.x.at(-1) - 220) < 3, `ends at ${r.profileUm.x.at(-1)}`);
  assert.ok(r.profileNorm.x.at(-1) > 0.98);
  assert.ok(r.profileNorm.mean.at(-1) < 15, "deepest normalized bin is cartilage, not bone");
});

test("narrow ROI (40 px) still yields a full profile", () => {
  const img = makeImage();
  const r = analyze(img, { roi: { type: "rect", x: 200, y: 30, w: 40, h: 240 }, umPerPx: 1, window: { endUm: 200 } });
  assert.ok(r.profileUm.x.length > 150, `points: ${r.profileUm.x.length}`);
});

test("surface detection rejects a debris speck above the surface", () => {
  const img = makeImage({ amp: 0 });
  const ch = img.channels[0];
  for (let y = 40; y < 44; y++) for (let x = 150; x < 154; x++) ch[y * img.W + x] = 300;
  const r = analyze(img, { roi: { type: "rect", x: 20, y: 20, w: 380, h: 250 }, umPerPx: 1 });
  for (let c = 125; c < 140; c++) assert.ok(Math.abs(r.surfaceY[c] - 60) < 2.5, `col ${c + 20}: ${r.surfaceY[c]}`);
});

test("normal-to-surface depth is correct on a tilted surface; vertical depth is stretched", () => {
  const img = makeImage({ tiltDeg: 30, amp: 0, top: 160, thick: 400, boneI: 0, noise: 3, H: 560 });
  const roi = { type: "rect", x: 60, y: 20, w: 300, h: 520 };
  const opts = { roi, umPerPx: 1, window: { endUm: 150 }, background: { mode: "manual", value: 0 } };
  const nm = analyze(img, { ...opts, depthMode: "normal" });
  const vt = analyze(img, { ...opts, depthMode: "vertical" });
  const mN = computeMetrics(nm.profileUm, nm.profileNorm, { bg: { mean: 0, sd: 3 } });
  const mV = computeMetrics(vt.profileUm, vt.profileNorm, { bg: { mean: 0, sd: 3 } });
  assert.ok(Math.abs(mN.expLambda - 40) < 3, `normal λ=${mN.expLambda}`);
  assert.ok(mV.expLambda > 44, `vertical λ=${mV.expLambda} should exceed 40/cos30≈46`);
});

test("erfc diffusion fit recovers the penetration length", () => {
  const L = 90;
  const x = [], mean = [], sd = [], n = [];
  for (let d = 0.5; d < 300; d += 1) { x.push(d); mean.push(100 * erfc(d / L)); sd.push(0); n.push(100); }
  const m = computeMetrics({ x, mean, sd, n }, null, { bg: { mean: 0, sd: 1 }, timeH: 24 });
  assert.ok(Math.abs(m.erfcL - L) / L < 0.01, `L=${m.erfcL}`);
  assert.ok(Math.abs(m.Deff - L * L / (4 * 24 * 3600)) / m.Deff < 0.03);
});

test("legacy signal-threshold mask is flagged", () => {
  const img = makeImage();
  const r = analyze(img, { roi: { type: "rect", x: 20, y: 20, w: 380, h: 250 }, umPerPx: 1, mask: { mode: "signal", threshold: 25 } });
  assert.ok(r.warnings.some(w => /biased/.test(w)));
});

test("scale bar length counts both end pixels", () => {
  const W = 300, H = 200, rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 185; y < 189; y++) for (let x = 200; x < 290; x++) { const i = (y * W + x) * 4; rgba[i] = rgba[i + 1] = rgba[i + 2] = 255; }
  const b = detectScaleBar(rgba, W, H);
  assert.equal(b.lengthPx, 90);
  assert.equal(b.thicknessPx, 4);
});

test("auto tissue box covers the dim deep zone", () => {
  const img = makeImage({ boneI: 0, thick: 220, noise: 3, f: d => 20 + 120 * Math.exp(-d / 40) });  // cartilage autofluorescence > slide
  const b = autoTissueBox(img.channels[0], img.W, img.H);
  assert.ok(b.y + b.h > 60 + 200, `box bottom ${b.y + b.h}`);
});

test("polygon rasterization area", () => {
  const m = rasterizePolygon([{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 40 }, { x: 10, y: 40 }], 0, 0, 100, 100);
  assert.equal(m.reduce((a, b) => a + b, 0), 50 * 30);
});

test("exponential fit with a baseline recovers λ despite tissue autofluorescence", () => {
  const x = [], mean = [], sd = [], n = [];
  for (let d = 0.5; d < 500; d += 2) { x.push(d); mean.push(50 * Math.exp(-d / 80) + 20); sd.push(0); n.push(100); }
  const m = computeMetrics({ x, mean, sd, n }, null, { bg: { mean: 0, sd: 1 } });
  assert.ok(Math.abs(m.expLambda - 80) < 1, `λ=${m.expLambda}`);
  assert.ok(Math.abs(m.expC - 20) < 0.5);
});

test("ruler scale bar: tick-centre length and the black label box (with coloured text fringes) are found", () => {
  const W = 600, H = 400, rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { rgba[4 * i] = 120; rgba[4 * i + 3] = 255; }           // red tissue everywhere
  const put = (x, y, r, g, b) => { const i = (y * W + x) * 4; rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; };
  for (let y = 300; y < 400; y++) for (let x = 330; x < 600; x++) put(x, y, 0, 0, 0);      // label box
  for (let y = 385; y < 388; y++) for (let x = 345; x < 590; x++) put(x, y, 255, 255, 255); // bar line
  for (const cx of [346, 394.6, 443.2, 491.8, 540.4, 588]) for (let y = 377; y < 385; y++) for (let dx = -1; dx <= 1; dx++) put(Math.round(cx) + dx, y, 255, 255, 255);
  for (let y = 320; y < 350; y++) for (let x = 340; x < 590; x += 9) { put(x, y, 230, 230, 230); put(x + 1, y, 40, 130, 200); put(x + 2, y, 230, 200, 150); } // text with fringes
  const b = detectScaleBar(rgba, W, H);
  assert.equal(b.ticks, 6);
  assert.ok(Math.abs(b.lengthPx - 242) <= 1, `len ${b.lengthPx}`);
  assert.ok(b.box.x <= 331 && b.box.y <= 301 && b.box.x + b.box.w >= 599 && b.box.y + b.box.h >= 399, JSON.stringify(b.box));
  assert.ok(b.box.x >= 326 && b.box.y >= 296, "box does not leak into tissue");
});

test("a polygon ROI whose top edge follows the surface gives the same profile as auto-detection", () => {
  const img = makeImage({ amp: 15, offset: 100 });
  const roi = { type: "rect", x: 20, y: 20, w: 380, h: 250 };
  const auto = analyze(img, { roi, umPerPx: 1, window: { endUm: 200 }, depthMode: "vertical" });
  const top = []; for (let x = 20; x <= 400; x += 8) top.push({ x, y: 60 + 15 * Math.sin(2 * Math.PI * x / 420) });
  const poly = { type: "poly", points: [...top, { x: 400, y: 270 }, { x: 20, y: 270 }] };
  const fit = analyze(img, { roi: poly, umPerPx: 1, window: { endUm: 200 }, depthMode: "vertical", surface: { mode: "flat" }, background: { mode: "manual", value: 104 } });
  for (const d of [5, 40, 120]) {
    const a = valueAt(auto.profileUm, d), b = valueAt(fit.profileUm, d);
    assert.ok(Math.abs(a - b) < Math.max(1.5, 0.03 * (a - 100)), `depth ${d}: auto ${a.toFixed(1)} vs polygon ${b.toFixed(1)}`);
  }
});

test("xlsx writer: graph export has a chart sheet referencing the data sheet", async () => {
  const { makeXlsx, graphSheets } = await import("../assets/js/xlsx.js");
  const { unzipSync, strFromU8 } = await import("../assets/vendor/fflate.mjs");
  const tr = [{ name: "A", x: [0, 1, 2], y: [1, 2, 3], color: "#0072B2", dash: "dash", width: 2 },
              { name: "B's", x: [0, 1], y: [3, 1], color: "rgba(230,159,0,0.5)", dash: "solid", width: 1, legend: false }];
  const blob = makeXlsx(graphSheets(tr, { title: "T", xTitle: "Depth (µm)", yTitle: "I", y: { min: 0 } }));
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const chart = strFromU8(files["xl/charts/chart1.xml"]);
  assert.ok(chart.includes("'graph data'!$A$2:$A$4") && chart.includes("'graph data'!$D$2:$D$3"));
  assert.ok(chart.includes('val="0072B2"') && chart.includes('val="E69F00"') && chart.includes('<a:prstDash val="dash"/>'));
  assert.ok(chart.includes('<c:legendEntry><c:idx val="1"/><c:delete val="1"/>'));
  assert.ok(strFromU8(files["xl/worksheets/sheet1.xml"]).includes('<drawing r:id="rId1"/>'));
  assert.ok(strFromU8(files["[Content_Types].xml"]).includes("/xl/charts/chart1.xml"));
});
