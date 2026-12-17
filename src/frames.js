// Detect title-block frames (도곽) among top-level model-space objects.
const SQ2 = Math.SQRT2;
function aspectOk(w, h, tol) { if (!(w > 0 && h > 0)) return false; const r = Math.max(w, h) / Math.min(w, h); return Math.abs(r - SQ2) / SQ2 < tol; }
const area = b => (b[2] - b[0]) * (b[3] - b[1]);
const inside = (b, x, y) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
const nameHint = /(도곽|도각|form|frame|border|title|sheet|box|양식)/i;

// returns { groups:[{key,label,frames:[bb],score}], best:key|null, extents }
export function findFrameGroups(tops) {
  const centers = new Float64Array(tops.length * 2);
  tops.forEach((t, i) => { const b = t.bb; centers[i * 2] = (b[0] + b[2]) / 2; centers[i * 2 + 1] = (b[1] + b[3]) / 2; });
  // robust extents: ignore far-away stray objects
  const xs = tops.map((_, i) => centers[i * 2]).sort((a, b) => a - b), ys = tops.map((_, i) => centers[i * 2 + 1]).sort((a, b) => a - b);
  const q = (a, p) => a.length ? a[Math.min(a.length - 1, Math.max(0, Math.floor(a.length * p)))] : 0;
  const x0 = q(xs, 0.005), x1 = q(xs, 0.995), y0 = q(ys, 0.005), y1 = q(ys, 0.995);
  const padX = (x1 - x0) * 0.05 + 1e-9, padY = (y1 - y0) * 0.05 + 1e-9;
  const ext = [Infinity, Infinity, -Infinity, -Infinity];
  tops.forEach((t, i) => { const cx = centers[i * 2], cy = centers[i * 2 + 1]; if (cx < x0 - padX || cx > x1 + padX || cy < y0 - padY || cy > y1 + padY) return; const b = t.bb; ext[0] = Math.min(ext[0], b[0]); ext[1] = Math.min(ext[1], b[1]); ext[2] = Math.max(ext[2], b[2]); ext[3] = Math.max(ext[3], b[3]); });
  if (!isFinite(ext[0])) { ext[0] = 0; ext[1] = 0; ext[2] = 1; ext[3] = 1; }
  const extW = ext[2] - ext[0], extH = ext[3] - ext[1];
  const minSide = Math.max(extW, extH) * 0.004;
  const cand = new Map();
  tops.forEach((t, i) => {
    const b = t.bb, w = b[2] - b[0], h = b[3] - b[1];
    if (Math.min(w, h) < minSide) return;
    const r = Math.max(w, h) / Math.min(w, h); if (r > 3.2) return;
    const a2 = aspectOk(w, h, 0.06);
    let key = null, label = null;
    if (t.type === 'INSERT') { key = 'B:' + t.name; label = `블록 "${t.name}"`; }
    else if (t.closedRect) { key = 'R:' + t.layer; label = `사각형(레이어 ${t.layer})`; }
    if (!key) return;
    if (!cand.has(key)) cand.set(key, { key, label, frames: [], idx: [] });
    const g = cand.get(key); g.frames.push(b.slice()); g.idx.push(i); g.a2 = g.a2 || []; g.a2.push(a2);
  });
  const groups = [];
  for (const g0 of cand.values()) {
    let g = g0;
    if (!g.a2.every(Boolean)) {
      // non-A-series boxes count only when the same size repeats (a sheet set)
      const sizes = g.frames.map(b => [b[2] - b[0], b[3] - b[1]]);
      let bestSet = [];
      for (const [w, h] of sizes) { const set = g.frames.filter(b => Math.abs((b[2] - b[0]) - w) / w < 0.03 && Math.abs((b[3] - b[1]) - h) / h < 0.03); if (set.length > bestSet.length) bestSet = set; }
      const a2frames = g.frames.filter((b, j) => g.a2[j]);
      const pick = bestSet.length >= 2 ? bestSet : a2frames;
      if (!pick.length) continue;
      g = { ...g, frames: pick, relaxed: pick !== a2frames };
    }
    // remove frames nested inside another of the same group, and duplicates
    const fr = g.frames.map((b, j) => ({ b, j })).sort((a, c) => area(c.b) - area(a.b));
    const keep = [];
    for (const f of fr) {
      const cx = (f.b[0] + f.b[2]) / 2, cy = (f.b[1] + f.b[3]) / 2;
      if (keep.some(k => inside(k.b, cx, cy))) continue;
      keep.push(f);
    }
    let contained = 0;
    for (const f of keep) {
      let n = 0; for (let i = 0; i < tops.length; i++) if (inside(f.b, centers[i * 2], centers[i * 2 + 1])) n++;
      f.n = n; contained += n;
    }
    const good = keep.filter(f => f.n >= 3);
    if (!good.length) continue;
    let score = good.reduce((s, f) => s + f.n, 0); const cover = score / Math.max(1, tops.length);
    if (nameHint.test(g.key)) score *= 1.5;
    groups.push({ key: g.key, label: g.label, frames: good.map(f => f.b), score, cover, relaxed: !!g.relaxed });
  }
  groups.sort((a, b) => b.score - a.score);
  const okG = groups.find(g => g.cover >= (g.relaxed ? 0.6 : 0.3));
  let best = okG ? okG.key : null;
  const clusters = clusterSheets(tops, centers, ext);
  if (clusters.length >= 2) {
    groups.push({ key: 'CLUSTER', label: '빈 공간으로 나눈 도면 덩어리', frames: clusters, score: 0, cover: 1 });
    if (!best) best = 'CLUSTER';
  }
  return { groups, best, extents: ext };
}

// Fallback: split by empty space. Rasterise object boxes on a coarse grid and take connected regions.
function clusterSheets(tops, centers, ext) {
  const W = ext[2] - ext[0], H = ext[3] - ext[1]; if (!(W > 0 && H > 0)) return [];
  const N = 320; const cell = Math.max(W, H) / N; const nx = Math.ceil(W / cell) + 1, ny = Math.ceil(H / cell) + 1;
  const g = new Uint8Array(nx * ny);
  const big = Math.max(W, H) * 0.45;
  for (const t of tops) {
    const b = t.bb; if (b[2] - b[0] > big || b[3] - b[1] > big) continue;
    if (b[2] < ext[0] || b[0] > ext[2] || b[3] < ext[1] || b[1] > ext[3]) continue;
    const x0 = Math.max(0, Math.floor((b[0] - ext[0]) / cell)), x1 = Math.min(nx - 1, Math.floor((b[2] - ext[0]) / cell));
    const y0 = Math.max(0, Math.floor((b[1] - ext[1]) / cell)), y1 = Math.min(ny - 1, Math.floor((b[3] - ext[1]) / cell));
    for (let y = y0; y <= y1; y++) g.fill(1, y * nx + x0, y * nx + x1 + 1);
  }
  // close small gaps (2 cells) so one sheet's pieces join
  const R = 2; const d = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (g[y * nx + x]) for (let yy = Math.max(0, y - R); yy <= Math.min(ny - 1, y + R); yy++) d.fill(1, yy * nx + Math.max(0, x - R), yy * nx + Math.min(nx - 1, x + R) + 1);
  const lab = new Int32Array(nx * ny); let n = 0; const boxes = [];
  const st = [];
  for (let i = 0; i < nx * ny; i++) {
    if (!d[i] || lab[i]) continue; n++; let bx = [Infinity, Infinity, -Infinity, -Infinity]; let cnt = 0; st.push(i); lab[i] = n;
    while (st.length) { const k = st.pop(); const x = k % nx, y = (k / nx) | 0; cnt++; if (x < bx[0]) bx[0] = x; if (y < bx[1]) bx[1] = y; if (x > bx[2]) bx[2] = x; if (y > bx[3]) bx[3] = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= nx || Y >= ny) continue; const j = Y * nx + X; if (d[j] && !lab[j]) { lab[j] = n; st.push(j); } } }
    boxes.push(bx);
  }
  // world boxes, count objects inside, drop crumbs
  let out = boxes.map(bx => [ext[0] + bx[0] * cell, ext[1] + bx[1] * cell, ext[0] + (bx[2] + 1) * cell, ext[1] + (bx[3] + 1) * cell]);
  const cnt = out.map(b => { let k = 0; for (let i = 0; i < tops.length; i++) if (inside(b, centers[i * 2], centers[i * 2 + 1])) k++; return k; });
  const maxA = Math.max(...out.map(area));
  out = out.filter((b, i) => cnt[i] >= Math.max(5, tops.length * 0.01) && area(b) >= maxA * 0.04);
  return out.map(b => { const p = Math.max(b[2] - b[0], b[3] - b[1]) * 0.015; return [b[0] - p, b[1] - p, b[2] + p, b[3] + p]; });
}

// order: rows top->bottom, then left->right
export function orderFrames(frames) {
  if (!frames.length) return frames;
  const hs = frames.map(b => b[3] - b[1]).sort((a, b) => a - b); const tol = hs[Math.floor(hs.length / 2)] * 0.5;
  const fs = frames.map(b => ({ b, cy: (b[1] + b[3]) / 2, cx: (b[0] + b[2]) / 2 })).sort((a, b) => b.cy - a.cy);
  const rows = []; for (const f of fs) { const r = rows.find(r => Math.abs(r.cy - f.cy) < tol); if (r) r.items.push(f); else rows.push({ cy: f.cy, items: [f] }); }
  rows.sort((a, b) => b.cy - a.cy);
  return rows.flatMap(r => r.items.sort((a, b) => a.cx - b.cx).map(f => f.b));
}

// choose frames given a group key (or 'ALL' for whole extents)
export function framesFor(info, key) {
  if (!key || key === 'EXTENTS') return [info.extents];
  const g = info.groups.find(g => g.key === key); if (!g) return [info.extents];
  return orderFrames(g.frames);
}
