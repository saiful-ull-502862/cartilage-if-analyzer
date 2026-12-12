// Analysis worker: holds the decoded channels and runs the pipeline off the UI thread.
import { analyze } from "./core/analysis.js";
import { autoTissueBox } from "./core/calibration.js";

let img = null;

self.onmessage = (ev) => {
  const m = ev.data;
  try {
    if (m.type === "setImage") { img = m.img; self.postMessage({ type: "ready", id: m.id }); return; }
    if (!img) throw new Error("No image");
    if (m.type === "analyze") {
      const r = analyze(img, m.params);
      const transfer = [r.labels.buffer, r.depthMap.buffer];
      self.postMessage({ type: "result", id: m.id, result: r }, transfer);
    } else if (m.type === "autoRoi") {
      const ch = m.channel === "sum" ? sumChannels(img) : img.channels[Math.min(m.channel, img.channels.length - 1)];
      self.postMessage({ type: "roi", id: m.id, box: autoTissueBox(ch, img.W, img.H, { exclude: m.exclude }) });
    }
  } catch (e) {
    self.postMessage({ type: "error", id: m.id, message: e.message || String(e) });
  }
};

function sumChannels(im) {
  const n = im.W * im.H, out = new Float32Array(n);
  for (const c of im.channels) {
    let mx = 0; for (let i = 0; i < n; i += 7) if (c[i] > mx) mx = c[i];
    const s = mx > 0 ? 1 / mx : 1;
    for (let i = 0; i < n; i++) out[i] += c[i] * s;
  }
  return out;
}
