// Synthetic cartilage IF section for trying the tool: wavy surface, signal decaying with depth,
// DAPI-like nuclei, leftover subchondral bone below the cartilage and a burned-in 500 µm scale bar.
export function makeDemoImage() {
  const W = 1400, H = 1000, UM = 1.25;                 // 1.25 µm/px → 500 µm bar = 400 px
  const R = new Uint8Array(W * H), G = new Uint8Array(W * H), B = new Uint8Array(W * H);
  let s = 20240611;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  const gn = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(6.283185307 * u());
  const surf = (x) => 150 + 38 * Math.sin(x / 260) + 14 * Math.sin(x / 71 + 1.3);
  const thick = (x) => 470 + 35 * Math.sin(x / 330 + 0.7);          // px; ~590 µm of cartilage
  const boneEnd = (x) => 880 + 25 * Math.sin(x / 150);
  const clamp = (v) => v < 0 ? 0 : v > 255 ? 255 : v;
  // trabecular texture for the bone
  const tex = (x, y) => Math.sin(x / 23 + Math.sin(y / 31) * 2) * Math.sin(y / 19 + Math.cos(x / 41) * 2);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const inX = x > 40 && x < W - 40;
    const d = y - surf(x), T = thick(x);
    let r = 7 + 2.5 * gn(), g = 6 + 2 * gn(), b = 9 + 2.5 * gn();
    if (inX && d >= 0 && d < T) {                                   // cartilage
      const dum = d * UM;
      r = 14 + 190 * Math.exp(-dum / 140) + 6 * gn();
      g = 18 + 4 * gn(); b = 16 + 4 * gn();
    } else if (inX && d >= T && y < boneEnd(x)) {                   // subchondral bone + marrow
      const t = tex(x, y);
      if (t > -0.15) { r = 95 + 45 * t + 10 * gn(); g = 70 + 30 * t + 8 * gn(); b = 40 + 6 * gn(); }
      else { r = 30 + 8 * gn(); g = 22 + 6 * gn(); b = 55 + 15 * gn(); }
    }
    R[i] = clamp(Math.round(r)); G[i] = clamp(Math.round(g)); B[i] = clamp(Math.round(b));
  }
  // nuclei (blue) in cartilage
  for (let k = 0; k < 420; k++) {
    const cx = 60 + u() * (W - 120), dd = u() * thick(cx) * 0.95, cy = surf(cx) + dd;
    const rad = 3 + u() * 2.5;
    for (let y = Math.floor(cy - rad); y <= cy + rad; y++) for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > rad * rad || y < 0 || y >= H) continue;
      const i = y * W + x; B[i] = clamp(B[i] + 120); G[i] = clamp(G[i] + 10);
    }
  }
  // 500 µm scale bar
  for (let y = 945; y < 953; y++) for (let x = 940; x < 1340; x++) { const i = y * W + x; R[i] = G[i] = B[i] = 255; }
  return {
    name: "demo_cartilage.png", W, H, channels: [R, G, B], channelNames: ["Red (signal)", "Green", "Blue (DAPI)"],
    bitDepth: 8, maxVal: 255, isRGB8: true, umPerPxMeta: null, metaSource: null, sha256: null, sizeBytes: 0,
    notes: ["Synthetic demo image (1.25 µm/px, 500 µm scale bar). Cartilage is ~590 µm thick and sits on subchondral bone — use the depth range to cut the bone."],
  };
}
