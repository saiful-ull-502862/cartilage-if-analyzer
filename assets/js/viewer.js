// Zoomable image viewer with annotation tools (ROI, exclusions, surface / bone lines, background, calibration).

export const TOOLS = {
  select:  { name: "Select / move",        hint: "Drag on empty image to draw a rectangle ROI · drag handles or points to edit · Alt-click a point to delete it" },
  rect:    { name: "Rectangle ROI",        hint: "Drag to draw the region of interest" },
  poly:    { name: "Polygon ROI",          hint: "Click to add points · double-click, Enter or click the first point to close · ⌫ removes the last point" },
  exclude: { name: "Exclude area",         hint: "Click around the crack/fold/debris · double-click or Enter to finish" },
  surface: { name: "Draw surface line",    hint: "Click along the articular surface · double-click or Enter to finish" },
  deep:    { name: "Draw bone boundary",   hint: "Click along the cartilage–bone boundary (tidemark) · double-click or Enter to finish" },
  bg:      { name: "Background region",    hint: "Drag a rectangle over empty slide" },
  cal:     { name: "Measure two points",   hint: "Click both ends of the scale bar or another feature of known length" },
  pickEnd: { name: "Pick end depth",       hint: "Click where the subchondral bone starts — that depth becomes the End limit" },
};
const POLY_TOOLS = new Set(["poly", "exclude", "surface", "deep"]);
const CLOSED = new Set(["poly", "exclude"]);
const HIT = 8;

export class Viewer {
  constructor(canvas, hooks) {
    this.cv = canvas; this.ctx = canvas.getContext("2d");
    this.h = hooks;
    this.W = 0; this.H = 0; this.img = null;
    this.overlay = null; this.overlayAt = { x: 0, y: 0 }; this.showOverlay = true;
    this.view = { s: 1, tx: 0, ty: 0 };
    this.tool = "select";
    this.pending = null;            // {tool, points:[]}
    this.drag = null;
    this.cursor = null;             // image coords
    this.space = false;
    this.dpr = window.devicePixelRatio || 1;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener("pointerdown", e => this.down(e));
    canvas.addEventListener("pointermove", e => this.move(e));
    canvas.addEventListener("pointerup", e => this.up(e));
    canvas.addEventListener("pointercancel", e => this.up(e));
    canvas.addEventListener("pointerleave", () => { this.cursor = null; this.h.onCursor(null); this.requestRender(); });
    canvas.addEventListener("wheel", e => this.wheel(e), { passive: false });
    canvas.addEventListener("contextmenu", e => e.preventDefault());
    canvas.addEventListener("dblclick", e => { e.preventDefault(); if (this.pending) this.finishPending(); });
    this.resize();
  }

  // ---------- setup ----------
  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.cv.width = Math.max(1, Math.round(r.width * this.dpr));
    this.cv.height = Math.max(1, Math.round(r.height * this.dpr));
    this.cw = r.width; this.ch = r.height;
    if (this.img && !this.userZoomed) this.fit(); else this.requestRender();
  }
  setImage(source, W, H) { this.img = source; this.W = W; this.H = H; this.overlay = null; this.userZoomed = false; this.fit(); }
  setOverlay(canvas, x, y) { this.overlay = canvas; this.overlayAt = { x, y }; this.requestRender(); }
  fit() {
    if (!this.W) return;
    const s = Math.min(this.cw / this.W, this.ch / this.H) * 0.98;
    this.view = { s, tx: (this.cw - this.W * s) / 2, ty: (this.ch - this.H * s) / 2 };
    this.userZoomed = false; this.zoomChanged(); this.requestRender();
  }
  zoomBy(f, cx = this.cw / 2, cy = this.ch / 2) {
    const v = this.view, s2 = Math.min(64, Math.max(0.02, v.s * f));
    v.tx = cx - (cx - v.tx) * (s2 / v.s); v.ty = cy - (cy - v.ty) * (s2 / v.s); v.s = s2;
    this.userZoomed = true; this.zoomChanged(); this.requestRender();
  }
  zoomChanged() { this.h.onZoom?.(this.view.s); }
  toImg(e) { const r = this.cv.getBoundingClientRect(); return { x: (e.clientX - r.left - this.view.tx) / this.view.s, y: (e.clientY - r.top - this.view.ty) / this.view.s }; }
  toScr(p) { return { x: p.x * this.view.s + this.view.tx, y: p.y * this.view.s + this.view.ty }; }
  clampPt(p) { return { x: Math.max(0, Math.min(this.W, p.x)), y: Math.max(0, Math.min(this.H, p.y)) }; }

  setTool(t) {
    if (this.pending && this.pending.tool !== t) this.pending = null;
    this.tool = t; this.drag = null;
    this.cv.style.cursor = t === "select" ? "default" : "crosshair";
    this.h.onToolChange(t);
    this.requestRender();
  }

  // ---------- pointer ----------
  down(e) {
    if (!this.img) return;
    this.cv.focus({ preventScroll: true });
    this.cv.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2 || this.space) {
      this.drag = { kind: "pan", sx: e.clientX, sy: e.clientY, tx: this.view.tx, ty: this.view.ty };
      this.cv.style.cursor = "grabbing"; return;
    }
    const p = this.clampPt(this.toImg(e));
    const ann = this.h.getAnn();
    const t = this.tool;

    if (POLY_TOOLS.has(t)) {
      if (!this.pending) this.pending = { tool: t, points: [] };
      const pts = this.pending.points;
      if (CLOSED.has(t) && pts.length >= 3 && this.near(pts[0], e)) { this.finishPending(); return; }
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(last.x - p.x, last.y - p.y) * this.view.s > 2) pts.push(p);
      this.requestRender(); return;
    }
    if (t === "cal") {
      if (!this.pending) this.pending = { tool: t, points: [] };
      this.pending.points.push(p);
      if (this.pending.points.length === 2) { const [a, b] = this.pending.points; this.pending = null; this.h.onCalPoints(a, b); this.setTool("select"); }
      this.requestRender(); return;
    }
    if (t === "pickEnd") { this.h.onPickEnd(p); this.setTool("select"); return; }
    if (t === "rect" || t === "bg") { this.startRect(t === "bg" ? "bgRegion" : "roi", p); return; }

    // ----- select: vertex → handle → inside → new rectangle -----
    const v = this.hitVertex(e, ann);
    if (v) {
      if (e.altKey) { this.deleteVertex(ann, v); return; }
      this.drag = { kind: "vertex", ...v }; return;
    }
    const roi = ann.roi;
    if (roi && roi.type === "rect") {
      const hd = this.hitHandle(e, roi);
      if (hd) { this.drag = { kind: "resize", handle: hd, orig: { ...roi }, target: "roi" }; return; }
    }
    if (roi && this.inside(roi, p)) { this.drag = { kind: "move", target: "roi", start: p, orig: JSON.parse(JSON.stringify(roi)) }; return; }
    if (ann.bgRegion && this.inside({ type: "rect", ...ann.bgRegion }, p)) { this.drag = { kind: "move", target: "bgRegion", start: p, orig: { ...ann.bgRegion } }; return; }
    this.startRect("roi", p);
  }

  startRect(target, p) {
    const ann = this.h.getAnn();
    this.drag = { kind: "create", target, start: p, prev: ann[target] ? JSON.parse(JSON.stringify(ann[target])) : null };
    ann[target] = target === "roi" ? { type: "rect", x: p.x, y: p.y, w: 0, h: 0 } : { x: p.x, y: p.y, w: 0, h: 0 };
  }

  move(e) {
    if (!this.img) return;
    const raw = this.toImg(e);
    this.cursor = raw;
    this.h.onCursor(raw.x >= 0 && raw.y >= 0 && raw.x < this.W && raw.y < this.H ? raw : null);
    const d = this.drag;
    if (!d) { this.hoverCursor(e); if (this.pending) this.requestRender(); return; }
    if (d.kind === "pan") { this.view.tx = d.tx + e.clientX - d.sx; this.view.ty = d.ty + e.clientY - d.sy; this.userZoomed = true; this.requestRender(); return; }
    const p = this.clampPt(raw), ann = this.h.getAnn();
    if (d.kind === "create") {
      const r = ann[d.target];
      r.x = Math.min(d.start.x, p.x); r.y = Math.min(d.start.y, p.y); r.w = Math.abs(p.x - d.start.x); r.h = Math.abs(p.y - d.start.y);
    } else if (d.kind === "resize") {
      const o = d.orig; let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
      if (d.handle.includes("n")) y0 = p.y; if (d.handle.includes("s")) y1 = p.y;
      if (d.handle.includes("w")) x0 = p.x; if (d.handle.includes("e")) x1 = p.x;
      Object.assign(ann.roi, { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) });
    } else if (d.kind === "move") {
      const dx = p.x - d.start.x, dy = p.y - d.start.y, o = d.orig, tgt = ann[d.target];
      if (o.points) tgt.points = o.points.map(q => ({ x: q.x + dx, y: q.y + dy }));
      else { tgt.x = Math.max(0, Math.min(this.W - o.w, o.x + dx)); tgt.y = Math.max(0, Math.min(this.H - o.h, o.y + dy)); }
    } else if (d.kind === "vertex") {
      const list = this.vertexList(ann, d.owner, d.index);
      if (list) list[d.i] = p;
    }
    this.h.onAnnChange(false);
    this.requestRender();
  }

  up(e) {
    const d = this.drag; this.drag = null;
    if (this.cv.hasPointerCapture?.(e.pointerId)) this.cv.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.kind === "pan") { this.cv.style.cursor = this.tool === "select" ? "default" : "crosshair"; return; }
    const ann = this.h.getAnn();
    if (d.kind === "create") {
      const r = ann[d.target];
      if (r.w * this.view.s < 5 || r.h * this.view.s < 5) { ann[d.target] = d.prev; this.requestRender(); return; }   // a click, not a drag
      if (d.target === "bgRegion") this.h.onBgRegion?.();
      if (this.tool !== "select") this.setTool("select");
    }
    this.h.onAnnChange(true);
    this.requestRender();
  }

  wheel(e) {
    if (!this.img) return;
    e.preventDefault();
    const r = this.cv.getBoundingClientRect();
    const f = Math.pow(1.0018, -(e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY));
    this.zoomBy(f, e.clientX - r.left, e.clientY - r.top);
  }

  // ---------- pending shapes ----------
  finishPending() {
    const pd = this.pending; if (!pd) return;
    this.pending = null;
    const pts = pd.points;
    const ann = this.h.getAnn();
    const need = CLOSED.has(pd.tool) ? 3 : 2;
    if (pts.length < need) { this.h.toast?.(`Need at least ${need} points`); this.requestRender(); return; }
    if (pd.tool === "poly") ann.roi = { type: "poly", points: pts };
    else if (pd.tool === "exclude") ann.exclusions = [...(ann.exclusions || []), pts];
    else if (pd.tool === "surface") { ann.surfaceLine = pts; this.h.onSurfaceDrawn?.(); }
    else if (pd.tool === "deep") ann.deepLine = pts;
    this.setTool("select");
    this.h.onAnnChange(true);
  }
  cancelPending() { if (this.pending) { this.pending = null; this.requestRender(); return true; } return false; }
  removeLastPoint() { if (this.pending && this.pending.points.length) { this.pending.points.pop(); this.requestRender(); return true; } return false; }

  nudge(dx, dy) {
    const ann = this.h.getAnn(), r = ann.roi; if (!r) return;
    if (r.type === "rect") { r.x = Math.max(0, Math.min(this.W - r.w, r.x + dx)); r.y = Math.max(0, Math.min(this.H - r.h, r.y + dy)); }
    else r.points = r.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
    this.h.onAnnChange(true); this.requestRender();
  }

  // ---------- hit testing ----------
  near(p, e) { const r = this.cv.getBoundingClientRect(), s = this.toScr(p); return Math.hypot(s.x - (e.clientX - r.left), s.y - (e.clientY - r.top)) <= HIT; }
  vertexList(ann, owner, index) {
    if (owner === "roi") return ann.roi?.points;
    if (owner === "exclusion") return ann.exclusions?.[index];
    if (owner === "surface") return ann.surfaceLine;
    if (owner === "deep") return ann.deepLine;
    return null;
  }
  hitVertex(e, ann) {
    const groups = [];
    if (ann.deepLine) groups.push(["deep", 0, ann.deepLine]);
    if (ann.surfaceLine && this.h.surfaceManual()) groups.push(["surface", 0, ann.surfaceLine]);
    (ann.exclusions || []).forEach((poly, k) => groups.push(["exclusion", k, poly]));
    if (ann.roi?.type === "poly") groups.push(["roi", 0, ann.roi.points]);
    for (const [owner, index, pts] of groups) for (let i = 0; i < pts.length; i++) if (this.near(pts[i], e)) return { owner, index, i };
    return null;
  }
  deleteVertex(ann, v) {
    const list = this.vertexList(ann, v.owner, v.index);
    const min = v.owner === "roi" || v.owner === "exclusion" ? 3 : 2;
    if (list.length > min) list.splice(v.i, 1);
    else if (v.owner === "exclusion") ann.exclusions.splice(v.index, 1);
    else if (v.owner === "deep") ann.deepLine = null;
    else if (v.owner === "surface") ann.surfaceLine = null;
    this.h.onAnnChange(true); this.requestRender();
  }
  handles(r) {
    return { nw: [r.x, r.y], n: [r.x + r.w / 2, r.y], ne: [r.x + r.w, r.y], e: [r.x + r.w, r.y + r.h / 2],
      se: [r.x + r.w, r.y + r.h], s: [r.x + r.w / 2, r.y + r.h], sw: [r.x, r.y + r.h], w: [r.x, r.y + r.h / 2] };
  }
  hitHandle(e, r) { for (const [k, [x, y]] of Object.entries(this.handles(r))) if (this.near({ x, y }, e)) return k; return null; }
  inside(r, p) {
    if (r.type === "poly") {
      let c = false; const pts = r.points;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
        if ((pts[i].y > p.y) !== (pts[j].y > p.y) && p.x < (pts[j].x - pts[i].x) * (p.y - pts[i].y) / (pts[j].y - pts[i].y) + pts[i].x) c = !c;
      return c;
    }
    return p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
  }
  hoverCursor(e) {
    if (this.space) { this.cv.style.cursor = "grab"; return; }
    if (this.tool !== "select") return;
    const ann = this.h.getAnn();
    if (this.hitVertex(e, ann)) { this.cv.style.cursor = "pointer"; return; }
    const r = ann.roi;
    if (r?.type === "rect") {
      const hd = this.hitHandle(e, r);
      if (hd) { this.cv.style.cursor = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize" }[hd]; return; }
    }
    const p = this.toImg(e);
    this.cv.style.cursor = r && this.inside(r, p) ? "move" : "crosshair";
  }

  // ---------- render ----------
  requestRender() { if (this._raf) return; this._raf = requestAnimationFrame(() => { this._raf = 0; this.render(); }); }
  render() {
    const c = this.ctx, dpr = this.dpr, v = this.view;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = "#0b0f19"; c.fillRect(0, 0, this.cv.width, this.cv.height);
    if (!this.img) return;
    c.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * v.tx, dpr * v.ty);
    c.imageSmoothingEnabled = v.s < 2;
    c.drawImage(this.img, 0, 0);
    if (this.overlay && this.showOverlay) c.drawImage(this.overlay, this.overlayAt.x, this.overlayAt.y);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const ann = this.h.getAnn(), res = this.h.getResult(), cal = this.h.getCal();

    // calibration bar
    if (cal?.bar) {
      const b = cal.bar;
      const [a, z] = b.kind === "bottom" ? [{ x: b.p0, y: b.row + 0.5 }, { x: b.p1 + 1, y: b.row + 0.5 }]
        : b.kind === "right" ? [{ x: b.col + 0.5, y: b.p0 }, { x: b.col + 0.5, y: b.p1 + 1 }] : [b.a, b.b];
      this.line([a, z], "#38bdf8", 3); this.dot(a, "#38bdf8", 4); this.dot(z, "#38bdf8", 4);
    }
    // exclusions
    for (const poly of ann.exclusions || []) { this.poly(poly, true, "rgba(148,163,184,.95)", 1.5, [5, 4], "rgba(100,116,139,.25)"); poly.forEach(p => this.dot(p, "#cbd5e1", 3)); }
    // background region
    if (ann.bgRegion && ann.bgRegion.w) {
      const r = ann.bgRegion;
      this.poly([{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }], true, "#7dd3fc", 1.5, [4, 3]);
      const s = this.toScr({ x: r.x, y: r.y }); this.label("BG", s.x + 4, s.y + 14, "#7dd3fc");
    }
    // surface (detected / used)
    if (res?.surfaceY && ann.roi) {
      const pts = [], x0 = res.box.x0;
      for (let i = 0; i < res.surfaceY.length; i++) {
        const y = res.surfaceY[i];
        if (Number.isNaN(y)) { if (pts.length > 1) this.line(pts, "#facc15", 2.2); pts.length = 0; continue; }
        pts.push({ x: x0 + i + 0.5, y });
      }
      if (pts.length > 1) this.line(pts, "#facc15", 2.2);
    }
    if (ann.surfaceLine && this.h.surfaceManual()) { this.line(ann.surfaceLine, "#fde047", 1.2, [4, 3]); ann.surfaceLine.forEach(p => this.dot(p, "#facc15", 4)); }
    // bone boundary
    if (ann.deepLine) { this.line(ann.deepLine, "#fb923c", 2.4); ann.deepLine.forEach(p => this.dot(p, "#fb923c", 4)); }
    // ROI
    const r = ann.roi;
    if (r) {
      if (r.type === "poly") { this.poly(r.points, true, "#22d3ee", 2, [8, 5]); r.points.forEach(p => this.dot(p, "#fff", 4, "#0e7490")); }
      else {
        this.poly([{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }], true, "#22d3ee", 2, [8, 5]);
        if (this.tool === "select") for (const [x, y] of Object.values(this.handles(r))) {
          const s = this.toScr({ x, y }); c.fillStyle = "#fff"; c.strokeStyle = "#0e7490"; c.lineWidth = 1.5;
          c.fillRect(s.x - 4.5, s.y - 4.5, 9, 9); c.strokeRect(s.x - 4.5, s.y - 4.5, 9, 9);
        }
      }
    }
    // pending
    if (this.pending) {
      const pts = [...this.pending.points]; if (this.cursor) pts.push(this.clampPt(this.cursor));
      const col = { poly: "#22d3ee", exclude: "#cbd5e1", surface: "#facc15", deep: "#fb923c", cal: "#38bdf8" }[this.pending.tool];
      this.line(pts, col, 2, [6, 4]);
      this.pending.points.forEach((p, i) => this.dot(p, i === 0 && CLOSED.has(this.pending.tool) ? "#fff" : col, i === 0 ? 5 : 3.5));
      if (this.pending.tool === "cal" && pts.length === 2) {
        const L = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y), s = this.toScr(pts[1]);
        this.label(`${L.toFixed(1)} px`, s.x + 8, s.y - 8, "#38bdf8");
      }
    }
    // end-depth label next to the ROI
    if (res && res.window.endUm != null && r) {
      const s = this.toScr({ x: r.type === "poly" ? Math.max(...r.points.map(p => p.x)) : r.x + r.w, y: r.type === "poly" ? Math.min(...r.points.map(p => p.y)) : r.y });
      const t = `End ${fmtDepth(res.window.endUm, res.calibrated)}`;
      this.ctx.font = "600 12px system-ui, sans-serif";
      const tw = this.ctx.measureText(t).width;
      const lx = Math.min(s.x + 6, this.cw - tw - 8), ly = Math.max(16, s.y + 16);
      this.label(t, lx < s.x ? s.x - tw - 8 : lx, ly, "#fca5a5");
    }
  }
  line(pts, color, w, dash = []) {
    if (pts.length < 2) return;
    const c = this.ctx; c.save(); c.strokeStyle = color; c.lineWidth = w; c.setLineDash(dash); c.lineJoin = "round";
    c.beginPath(); pts.forEach((p, i) => { const s = this.toScr(p); i ? c.lineTo(s.x, s.y) : c.moveTo(s.x, s.y); }); c.stroke(); c.restore();
  }
  poly(pts, closed, color, w, dash = [], fill = null) {
    if (pts.length < 2) return;
    const c = this.ctx; c.save(); c.strokeStyle = color; c.lineWidth = w; c.setLineDash(dash);
    c.beginPath(); pts.forEach((p, i) => { const s = this.toScr(p); i ? c.lineTo(s.x, s.y) : c.moveTo(s.x, s.y); }); if (closed) c.closePath();
    if (fill) { c.fillStyle = fill; c.fill(); } c.stroke(); c.restore();
  }
  dot(p, color, r, stroke = "#0b0f19") { const c = this.ctx, s = this.toScr(p); c.beginPath(); c.arc(s.x, s.y, r, 0, 7); c.fillStyle = color; c.fill(); c.lineWidth = 1.2; c.strokeStyle = stroke; c.stroke(); }
  label(t, x, y, color) { const c = this.ctx; c.save(); c.font = "600 12px system-ui, sans-serif"; const w = c.measureText(t).width; c.fillStyle = "rgba(11,15,25,.78)"; c.fillRect(x - 3, y - 12, w + 6, 16); c.fillStyle = color; c.fillText(t, x, y); c.restore(); }
}

export function fmtDepth(um, calibrated) { return calibrated ? `${Math.round(um)} µm` : `${Math.round(um)} px`; }
