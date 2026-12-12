// Batch analysis and group comparison. n = samples (images), never pixels or columns.
import { decodeFile } from "./decode.js";
import { detectScaleBar } from "./core/calibration.js";
import { computeMetrics, normalizeProfile, Y_MODES } from "./core/metrics.js";
import { drawCompare, drawSampleCompare, watchEdits, GROUP_COLORS, SAMPLE_COLORS, SAMPLE_DASHES, downloadPlot, xAxisLabel } from "./plots.js";
import { makeXlsx, makeCsv, download } from "./xlsx.js";
import { APP_VERSION, clone, saveSettings, syncControls } from "./settings.js";

export function initBatch(ctx) {
  const { S, A, toast, banner, esc, fmtNum } = ctx;
  const $ = (s) => document.querySelector(s);
  let entries = [], nextId = 1, lastCompare = null;

  // ---- private worker for bulk analysis (does not disturb the open image) ----
  let w2 = null, w2id = 0; const w2wait = new Map();
  function w2call(msg) {
    if (!w2) {
      w2 = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
      w2.onmessage = (ev) => { const m = ev.data, p = w2wait.get(m.id); if (!p) return; w2wait.delete(m.id); m.type === "error" ? p.reject(new Error(m.message)) : p.resolve(m); };
    }
    const id = ++w2id; return new Promise((resolve, reject) => { w2wait.set(id, { resolve, reject }); w2.postMessage({ ...msg, id }); });
  }

  const slim = (r) => ({ profileUm: r.profileUm, profileNorm: r.profileNorm, background: r.background, window: r.window, maxDepthUm: r.maxDepthUm,
    nIncluded: r.nIncluded, binUm: r.binUm, calibrated: r.calibrated, umPerPx: r.umPerPx, saturation: r.saturation, warnings: r.warnings });
  const groupOf = (e) => e.group || "Ungrouped";

  function addCurrent(group) {
    const cur = ctx.getCurrentResult();
    if (!cur) return toast("Nothing to add yet — draw a ROI first");
    const data = { name: A.img.name, sha256: A.img.sha256, group: group || "", file: A.file, session: ctx.currentSession(),
      result: slim(cur.result), metrics: cur.metrics, source: "manual" };
    const existing = entries.find(e => e.id === A.batchCurrentId);
    if (existing) { Object.assign(existing, data, { group: group || existing.group }); toast(`Updated “${data.name}” in the batch`); }
    else { const e = { id: nextId++, color: nextColor(), ...data }; entries.push(e); A.batchCurrentId = e.id; toast(`Added “${data.name}” to the batch (${entries.length})`); }
    $("#btn-add-batch").textContent = "↻ Update batch entry";
    changed();
  }

  async function addFiles(files) {
    files = [...files]; if (!files.length) return;
    const prog = $("#batch-progress"); prog.hidden = false;
    const fails = [];
    const group = $("#batch-group").value.trim();
    for (let k = 0; k < files.length; k++) {
      const f = files[k];
      prog.querySelector("div").style.width = `${(100 * k / files.length).toFixed(0)}%`;
      prog.querySelector("span").textContent = `Analysing ${k + 1} / ${files.length}: ${f.name}`;
      try {
        const img = await decodeFile(f);
        // calibration
        let um = null, src = null, bar = null;
        if (img.bitDepth === 8) bar = detectScaleBar(ctx.rawRGBA(img), img.W, img.H);
        if (S.batch.calMode === "current") { um = A.cal.umPerPx; src = "current image"; }
        else {
          if (img.umPerPxMeta) { um = img.umPerPxMeta; src = img.metaSource; }
          else if (img.bitDepth === 8) {
            bar = detectScaleBar(ctx.rawRGBA(img), img.W, img.H);
            if (bar) { um = A.cal.lengthUm / bar.lengthPx; src = `scale bar (${(+bar.lengthPx).toFixed(1)} px = ${A.cal.lengthUm} µm)`; }
          }
          if (!um && A.cal.umPerPx) { um = A.cal.umPerPx; src = "current image (no calibration in file)"; }
        }
        await w2call({ type: "setImage", img: { W: img.W, H: img.H, channels: img.channels, maxVal: img.maxVal, isRGB8: img.isRGB8 } });
        let roi = null;
        if (S.batch.roiMode === "same" && A.ann.roi) roi = clone(A.ann.roi);
        else {
          const exclude = bar && bar.box ? bar.box : null;
          const m = await w2call({ type: "autoRoi", channel: "sum", exclude });
          if (m.box) roi = { type: "rect", ...m.box };
        }
        if (!roi) throw new Error("no tissue found for the ROI");
        const bx = bar && bar.box;
        const ann = { roi, exclusions: bx ? [[{ x: bx.x, y: bx.y }, { x: bx.x + bx.w, y: bx.y }, { x: bx.x + bx.w, y: bx.y + bx.h }, { x: bx.x, y: bx.y + bx.h }]] : [],
          surfaceLine: null, deepLine: null, bgRegion: S.bg.mode === "region" ? A.ann.bgRegion : null };
        const settings = clone(S);
        if (settings.surface.mode === "manual") settings.surface.mode = "auto";
        if (settings.signalChannel >= img.channels.length) settings.signalChannel = 0;
        const res = (await w2call({ type: "analyze", params: ctx.buildParams(settings, ann, um) })).result;
        const metrics = computeMetrics(res.profileUm, res.profileNorm, ctx.metricOpts(settings, res));
        entries.push({ id: nextId++, color: nextColor(), name: img.name, sha256: img.sha256, group, file: f, source: "auto",
          session: { app: "cartilage-if-analyzer", version: APP_VERSION, image: { name: img.name, sha256: img.sha256, W: img.W, H: img.H },
            calibration: { umPerPx: um, source: src, lengthUm: A.cal.lengthUm, bar }, annotations: ann, settings },
          result: slim(res), metrics });
      } catch (e) { fails.push(`${esc(f.name)}: ${esc(e.message)}`); }
    }
    prog.hidden = true;
    if (fails.length) banner("batch", `<b>${fails.length} image(s) could not be analysed:</b><br>${fails.join("<br>")}`, "error");
    toast(`${files.length - fails.length} image(s) added — review each with Open`);
    changed();
  }

  function changed() {
    $("#batch-count").textContent = entries.length;
    const groups = [...new Set(entries.map(e => e.group).filter(Boolean))];
    $("#group-list").innerHTML = groups.map(g => `<option value="${esc(g)}">`).join("");
    render();
  }

  // each sample keeps its own colour (editable in the table); new samples take the next unused one
  function nextColor() {
    const used = new Set(entries.map(e => (e.color || "").toLowerCase()));
    return SAMPLE_COLORS.find(c => !used.has(c.toLowerCase())) || SAMPLE_COLORS[entries.length % SAMPLE_COLORS.length];
  }
  const dashOf = (e) => SAMPLE_DASHES[Math.floor(entries.indexOf(e) / SAMPLE_COLORS.length) % SAMPLE_DASHES.length];
  function colorMode() {
    const m = S.cmp.colorBy || "auto";
    if (m !== "auto") return m;
    const counts = new Map(); for (const e of entries) counts.set(groupOf(e), (counts.get(groupOf(e)) || 0) + 1);
    const allUngrouped = entries.every(e => !e.group);
    return allUngrouped || [...counts.values()].every(n => n <= 1) ? "sample" : "group";
  }
  function groupColors() {
    const gs = [...new Set(entries.map(groupOf))];
    return new Map(gs.map((g, i) => [g, GROUP_COLORS[i % GROUP_COLORS.length]]));
  }

  function render() {
    const t = $("#batch-table"), colors = groupColors(), bySample = colorMode() === "sample";
    $("#batch-meta").textContent = entries.length ? `${entries.length} sample(s) · ${colors.size} group(s)` : "";
    if (!entries.length) { t.innerHTML = `<tr><td class="hint" style="padding:16px">No samples yet.</td></tr>`; drawCompareNow(); return; }
    const d = (v, e) => v == null || !Number.isFinite(v) ? "—" : `${fmtNum(v)}`;
    t.innerHTML = `<thead><tr><th></th><th>Sample</th><th>Group</th><th>µm/px</th><th>Depth range</th><th>I₀</th><th>Half-max</th><th>1/e</th><th>λ</th><th>D_eff</th><th></th></tr></thead><tbody>` +
      entries.map(e => {
        const r = e.result, m = e.metrics, u = r.calibrated ? "µm" : "px";
        const warn = r.warnings && r.warnings.length ? ` <span title="${esc(r.warnings.join("\n"))}">⚠</span>` : "";
        return `<tr data-id="${e.id}" class="${e.id === A.batchCurrentId ? "current" : ""}">
          <td>${bySample ? `<input type="color" class="color-pick" data-color value="${e.color}" title="Colour of this sample in the comparison plot">`
            : `<span class="swatch" style="background:${colors.get(groupOf(e))}" title="Coloured by group. Choose 'Colour by: Sample' to give each sample its own colour."></span>`}</td>
          <td title="${esc(e.name)}">${esc(e.name.length > 34 ? e.name.slice(0, 32) + "…" : e.name)}${warn}${e.source === "auto" ? ' <small class="hint">auto</small>' : ""}</td>
          <td><input value="${esc(e.group)}" data-group placeholder="Ungrouped" list="group-list" /></td>
          <td class="num">${r.umPerPx && r.calibrated ? r.umPerPx.toFixed(4) : "—"}</td>
          <td class="num">${Math.round(r.window.startUm)}–${r.window.endUm != null ? Math.round(r.window.endUm) : Math.round(r.maxDepthUm)} ${u}</td>
          <td class="num">${d(m.I0)}</td><td class="num">${d(m.halfMaxDepth)}</td><td class="num">${d(m.eDepth)}</td><td class="num">${d(m.expLambda)}</td>
          <td class="num">${m.Deff ? fmtNum(m.Deff) : "—"}</td>
          <td><button class="btn small" data-open ${e.file ? "" : "disabled title='Image not loaded'"}>Open</button> <button class="btn subtle small" data-remove title="Remove">✕</button></td></tr>`;
      }).join("") + "</tbody>";
    t.querySelectorAll("tr[data-id]").forEach(tr => {
      const e = entries.find(x => x.id === +tr.dataset.id);
      tr.querySelector("[data-group]").addEventListener("change", (ev) => { e.group = ev.target.value.trim(); changed(); });
      const cp = tr.querySelector("[data-color]");
      if (cp) cp.addEventListener("input", (ev) => { e.color = ev.target.value; drawCompareNow(); });
      tr.querySelector("[data-open]").addEventListener("click", () => ctx.openEntry(e));
      tr.querySelector("[data-remove]").addEventListener("click", () => { entries = entries.filter(x => x !== e); if (A.batchCurrentId === e.id) A.batchCurrentId = null; changed(); });
    });
    drawCompareNow();
  }

  // ---- comparison ----
  function sampleCurve(e, xMode, yMode) {
    const r = e.result, m = e.metrics;
    const prof = xMode === "pct" ? r.profileNorm : r.profileUm;
    const np = normalizeProfile(prof, yMode, { bg: r.background ? r.background.mean : 0, I0: m.I0, peak: m.peak });
    return { x: prof.x.map(v => xMode === "pct" ? 100 * v : v), y: np.y };
  }
  function interp(x, y, xq) {
    if (!x.length || xq < x[0] - 1e-9 || xq > x[x.length - 1] + 1e-9) return NaN;
    let i = 1; while (i < x.length && x[i] < xq) i++;
    if (i >= x.length) return y[x.length - 1];
    const a = x[i - 1], b = x[i]; if (b === a) return y[i];
    const t = (xq - a) / (b - a); return y[i - 1] + t * (y[i] - y[i - 1]);
  }
  function computeCompare() {
    const P = S.cmp, colors = groupColors();
    if (!entries.length) return null;
    const curves = entries.map(e => ({ e, ...sampleCurve(e, P.xMode, P.yMode) }));
    let grid;
    if (P.xMode === "pct") grid = Array.from({ length: 100 }, (_, i) => i + 0.5);
    else {
      const step = Math.max(...entries.map(e => e.result.binUm)), xmax = Math.max(...curves.map(c => c.x[c.x.length - 1] || 0));
      grid = []; for (let v = step / 2; v <= xmax + 1e-9; v += step) grid.push(v);
    }
    const series = [];
    for (const [g, color] of colors) {
      const cs = curves.filter(c => groupOf(c.e) === g);
      const ys = cs.map(c => grid.map(x => interp(c.x, c.y, x)));
      const mean = [], sd = [], sem = [], n = [];
      grid.forEach((_, j) => {
        const v = ys.map(y => y[j]).filter(Number.isFinite);
        const k = v.length, mu = k ? v.reduce((a, b) => a + b, 0) / k : NaN;
        const s = k > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mu) ** 2, 0) / (k - 1)) : 0;
        mean.push(mu); sd.push(s); sem.push(k ? s / Math.sqrt(k) : NaN); n.push(k);
      });
      series.push({ group: g, color, x: grid, mean, sd, sem, n, band: P.band === "sem" ? sem : sd,
        samples: cs.map(c => ({ name: c.e.name, x: c.x, y: c.y })) });
    }
    return { series, grid, curves };
  }
  function drawCompareNow() {
    const P = S.cmp;
    lastCompare = computeCompare();
    const anyCal = entries.some(e => e.result.calibrated), allCal = entries.every(e => e.result.calibrated);
    if (P.xMode === "um" && anyCal && !allCal) banner("cmp-cal", "Some batch samples are not calibrated — their depths are in px and cannot be mixed with µm. Use % of thickness or calibrate them.", "warn");
    const xLabel = xAxisLabel(P.xMode, allCal), yLabel = Y_MODES[P.yMode].axis;
    if (colorMode() === "sample") {
      const list = (lastCompare ? lastCompare.curves : []).map(c => ({ key: "sample:" + c.e.id, label: c.e.label, name: c.e.name.replace(/\.[^.]+$/, ""), group: c.e.group, color: c.e.color || nextColor(), dash: dashOf(c.e), x: c.x, y: c.y }));
      drawSampleCompare($("#plot-cmp"), list, P, xLabel, yLabel);
      $("#cmp-meta").textContent = lastCompare ? `${list.length} sample(s), each in its own colour` : "";
    } else {
      drawCompare($("#plot-cmp"), lastCompare ? lastCompare.series : [], P, xLabel, yLabel);
      $("#cmp-meta").textContent = lastCompare ? `${lastCompare.series.map(s => `${s.group}: n = ${s.samples.length}`).join(" · ")}` : "";
    }
    watchEdits($("#plot-cmp"), S.cmp, () => { saveSettings(S); syncControls(document, S); }, (key, name) => {
      if (key.startsWith("sample:")) { const e = entries.find(x => x.id === +key.slice(7)); if (e) e.label = name; }
      else if (key.startsWith("group:")) { S.cmp.groupLabels = { ...(S.cmp.groupLabels || {}), [key.slice(6)]: name }; saveSettings(S); }
    });
    $("#cmp-band").closest("label").hidden = colorMode() === "sample";
    $("#cmp-show-samples").hidden = colorMode() === "sample";
  }

  // ---- exports ----
  function tidyRows() {
    const P = S.cmp, rows = [["sample", "group", "file_sha256", "x_mode", "x", "y_mode", "y", "raw_mean", "sd_pixels", "n_pixels"]];
    for (const e of entries) {
      const r = e.result, prof = P.xMode === "pct" ? r.profileNorm : r.profileUm, c = sampleCurve(e, P.xMode, P.yMode);
      const xm = P.xMode === "pct" ? "pct_thickness" : r.calibrated ? "depth_um" : "depth_px";
      c.x.forEach((x, i) => rows.push([e.name, groupOf(e), e.sha256 || "", xm, +x.toFixed(4), P.yMode, fin(c.y[i]), fin(prof.mean[i]), fin(prof.sd[i]), prof.n[i]]));
    }
    return rows;
  }
  const fin = (v) => Number.isFinite(v) ? +v.toPrecision(7) : null;
  function metricsTable() {
    const zoneHeads = (entries[0]?.metrics.zones || []).map(z => `zone_${z.from}_${z.to}_pct`);
    const rows = [["sample", "group", "um_per_px", "start_depth", "end_depth", "max_tissue_depth", "background_mean", "background_sd", "surface_I0", "peak", "peak_depth",
      "half_max_depth", "one_over_e_depth", "detection_limit_depth", "exp_decay_length", "exp_R2", "erfc_L", "erfc_R2", "D_eff_um2_per_s", "mean_in_window", "saturated_fraction", ...zoneHeads]];
    for (const e of entries) {
      const r = e.result, m = e.metrics;
      rows.push([e.name, groupOf(e), r.calibrated ? r.umPerPx : null, r.window.startUm, r.window.endUm ?? "full", fin(r.maxDepthUm), fin(r.background?.mean), fin(r.background?.sd),
        fin(m.I0), fin(m.peak), fin(m.peakDepth), fin(m.halfMaxDepth), fin(m.eDepth), fin(m.lodDepth), fin(m.expLambda), fin(m.expR2), fin(m.erfcL), fin(m.erfcR2),
        r.calibrated ? fin(m.Deff) : null, fin(m.meanIntensity), fin(r.saturation.fraction), ...(m.zones || []).map(z => fin(z.mean))]);
    }
    return rows;
  }
  function groupRows() {
    const rows = [["group", "x", "mean", "sd", "sem", "n_samples"]];
    if (!lastCompare) return rows;
    for (const s of lastCompare.series) s.x.forEach((x, i) => { if (s.n[i]) rows.push([s.group, +x.toFixed(4), fin(s.mean[i]), fin(s.sd[i]), fin(s.sem[i]), s.n[i]]); });
    return rows;
  }
  $("#btn-cmp-csv").onclick = () => { if (!entries.length) return toast("Batch is empty"); download(makeCsv(tidyRows()), "batch_profiles_tidy.csv"); };
  $("#btn-cmp-xlsx").onclick = () => {
    if (!entries.length) return toast("Batch is empty");
    download(makeXlsx([{ name: "tidy_profiles", rows: tidyRows() }, { name: "metrics_per_sample", rows: metricsTable() }, { name: "group_summary", rows: groupRows() },
      { name: "about", rows: [["key", "value"], ["app", `Cartilage IF Depth-Profile Analyzer v${APP_VERSION}`], ["generated_at", new Date().toISOString()],
        ["x_mode", S.cmp.xMode], ["y_mode", S.cmp.yMode], ["note", "n = samples. Each sample's profile is averaged over its pixels first; group SD/SEM are across samples."]] }]), "batch_comparison.xlsx");
  };
  $("#btn-cmp-graph").onclick = () => {
    if (!entries.length) return toast("Batch is empty");
    ctx.exportGraph($("#plot-cmp"), "batch_comparison_graph.xlsx", [["samples", entries.length], ["colour by", colorMode()], ["x axis", S.cmp.xMode === "pct" ? "% of thickness" : "depth"], ["y axis", Y_MODES[S.cmp.yMode].label],
      ...(colorMode() === "group" ? [["band", S.cmp.band === "sem" ? "± SEM across samples" : S.cmp.band === "sd" ? "± SD across samples" : "none"]] : []),
      ...entries.map(e => [`sample: ${e.label || e.name}`, `group: ${e.group || "Ungrouped"} · colour ${e.color}`])],
      { xMin: S.cmp.xMin ?? (S.cmp.xMax != null ? 0 : null), xMax: S.cmp.xMax, yMin: S.cmp.yMin, yMax: S.cmp.yMax });
  };
  $("#btn-cmp-reset-edits").onclick = () => {
    Object.assign(S.cmp, { title: "", xLabel: "", yLabel: "", legend: "", legendXY: null, xMin: null, xMax: null, yMin: null, yMax: null, groupLabels: {} });
    for (const e of entries) delete e.label;
    saveSettings(S); syncControls(document, S); drawCompareNow();
  };
  $("#btn-cmp-png").onclick = () => downloadPlot($("#plot-cmp"), "png", "batch_comparison", S.export);
  $("#btn-cmp-svg").onclick = () => downloadPlot($("#plot-cmp"), "svg", "batch_comparison", S.export);

  // ---- persistence ----
  $("#btn-batch-add-files").onclick = () => $("#batch-files").click();
  $("#batch-files").onchange = (e) => { const fs = [...e.target.files]; e.target.value = ""; addFiles(fs); };
  $("#btn-batch-save").onclick = () => {
    if (!entries.length) return toast("Batch is empty");
    const data = { app: "cartilage-if-analyzer", kind: "batch", version: APP_VERSION, savedAt: new Date().toISOString(),
      entries: entries.map(({ file, ...rest }) => rest) };
    download(new Blob([JSON.stringify(data)], { type: "application/json" }), "batch.json");
  };
  $("#btn-batch-load").onclick = () => $("#batch-json").click();
  $("#batch-json").onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.kind !== "batch") throw new Error("Not a batch file");
      for (const x of d.entries) entries.push({ ...x, id: nextId++, file: null, color: x.color || nextColor() });
      changed(); toast(`Loaded ${d.entries.length} sample(s). Re-add the image files to open them.`);
    } catch (err) { banner("batch", `<b>Could not load batch:</b> ${esc(err.message)}`, "error"); }
  };
  $("#btn-batch-clear").onclick = () => { if (entries.length && !confirm(`Remove all ${entries.length} samples from the batch?`)) return; entries = []; A.batchCurrentId = null; changed(); };

  changed();
  return { addCurrent, addFiles, render, drawCompare: drawCompareNow, entries: () => entries };
}
