// DWG database -> flat drawing primitives in world coordinates.
// Primitive kinds (kept in draw order):
//  S: stroke polyline  {k,pts:Float64Array,closed,lw,c,lt,bb}
//  F: fill paths       {k,paths:[Float64Array],c,white,bb}
//  H: pattern hatch    {k,paths,segs:Float64Array,c,bb}
//  T: text             {k,s,m:[a,b,c,d,e,f],c,bb}  (m maps text space(em units) -> world)
import { ACI } from './aci.js';

const TAU = Math.PI * 2;
const MS = '*MODEL_SPACE';

// ---------- affine helpers: m=[a,b,c,d,e,f]  x'=a x + c y + e, y'=b x + d y + f
export const I = [1, 0, 0, 1, 0, 0];
export function mul(m, n) { // m*n (apply n first)
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
const tr = (x, y) => [1, 0, 0, 1, x, y];
const rot = a => { const c = Math.cos(a), s = Math.sin(a); return [c, s, -s, c, 0, 0]; };
const sc = (x, y) => [x, 0, 0, y, 0, 0];
const MIRX = [-1, 0, 0, 1, 0, 0];
function ocs(e) { const z = e && e.extrusionDirection; return z && z.z < -0.5 ? MIRX : null; }
function withOcs(m, e) { const o = ocs(e); return o ? mul(m, o) : m; }

// ---------- color
const aciCache = new Map();
function aciRgb(i) {
  if (aciCache.has(i)) return aciCache.get(i);
  const v = ACI[i] ?? 0;
  const r = [(v >> 16) & 255, (v >> 8) & 255, v & 255]; aciCache.set(i, r); return r;
}
function entColor(e, ctx, layer, parent) {
  // returns [r,g,b] ; 7/white handled by renderer
  if (e.color != null && e.colorIndex == null) return [(e.color >> 16) & 255, (e.color >> 8) & 255, e.color & 255];
  let ci = e.colorIndex ?? 256;
  if (ci === 0) return parent.c; // BYBLOCK
  if (ci === 256) { const L = ctx.layers.get(layer); if (L) { if (L.color != null && L.colorIndex == null) return [(L.color >> 16) & 255, (L.color >> 8) & 255, L.color & 255]; ci = Math.abs(L.colorIndex ?? 7); } else ci = 7; }
  if (ci === 7) return [0, 0, 0];
  return aciRgb(ci);
}

// ---------- text helpers
export function cleanMText(s) {
  return String(s || '')
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\S([^;]*?)[\^/#]([^;]*?);/g, '$1/$2')
    .replace(/\\P/g, '\n').replace(/\\N/g, '\n')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\[Ff][^;]*;/g, '')
    .replace(/\\[HhWwTtQqAaCcpX][^;\\]*;/g, '')
    .replace(/\\~/g, ' ')
    .replace(/\\\\/g, '\\').replace(/\\\{/g, '{').replace(/\\\}/g, '}')
    .replace(/(?<!\\)[{}]/g, '');
}
export function cleanText(s) {
  return String(s || '')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±')
    .replace(/%%[uUoOkK]/g, '').replace(/%%%/g, '%')
    .replace(/%%(\d{3})/g, (_, n) => String.fromCharCode(+n))
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

// ---------- geometry
function arcPts(cx, cy, r, a0, a1, out) {
  let sweep = a1 - a0; while (sweep <= 0) sweep += TAU; if (sweep > TAU) sweep = TAU;
  const n = Math.max(4, Math.min(256, Math.ceil(sweep / (Math.PI / 36))));
  for (let i = 0; i <= n; i++) { const a = a0 + sweep * i / n; out.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
}
function bulgePts(x0, y0, x1, y1, b, out) { // append points after (x0,y0) up to (x1,y1)
  if (!b || Math.abs(b) < 1e-9) { out.push(x1, y1); return; }
  const th = 4 * Math.atan(b), dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy);
  if (d < 1e-12) { out.push(x1, y1); return; }
  const r = d / (2 * Math.sin(th / 2));
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2; const h = r * Math.cos(th / 2);
  const nx = -dy / d, ny = dx / d; const cx = mx + nx * h, cy = my + ny * h;
  const a0 = Math.atan2(y0 - cy, x0 - cx); const n = Math.max(2, Math.min(128, Math.ceil(Math.abs(th) / (Math.PI / 36))));
  const rr = Math.hypot(x0 - cx, y0 - cy);
  for (let i = 1; i <= n; i++) { const a = a0 + th * i / n; out.push(cx + rr * Math.cos(a), cy + rr * Math.sin(a)); }
}
function polyBulge(verts, closed) {
  const out = []; const n = verts.length; if (!n) return out;
  out.push(verts[0].x, verts[0].y);
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) { const a = verts[i], b = verts[(i + 1) % n]; bulgePts(a.x, a.y, b.x, b.y, a.bulge || 0, out); }
  return out;
}
function ellPts(cx, cy, mx, my, ratio, t0, t1, out) {
  let sweep = t1 - t0; while (sweep <= 0) sweep += TAU; if (sweep > TAU + 1e-9) sweep = TAU;
  const nx = -my * ratio, ny = mx * ratio; const n = Math.max(8, Math.min(256, Math.ceil(sweep / (Math.PI / 36))));
  for (let i = 0; i <= n; i++) { const t = t0 + sweep * i / n, c = Math.cos(t), s = Math.sin(t); out.push(cx + mx * c + nx * s, cy + my * c + ny * s); }
}
function deBoor(deg, pts, knots, weights, t) {
  const n = pts.length; let k = deg; while (k < n - 1 && t >= knots[k + 1]) k++;
  const d = []; for (let j = 0; j <= deg; j++) { const p = pts[j + k - deg], w = weights ? (weights[j + k - deg] || 1) : 1; d.push([p.x * w, p.y * w, w]); }
  for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
    const i = j + k - deg; const den = knots[i + deg - r + 1] - knots[i]; const a = den ? (t - knots[i]) / den : 0;
    for (let q = 0; q < 3; q++) d[j][q] = (1 - a) * d[j - 1][q] + a * d[j][q];
  }
  return [d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]];
}
function splinePts(deg, cps, knots, weights, fit) {
  const out = [];
  if (cps && cps.length > deg && knots && knots.length >= cps.length + deg + 1 && deg >= 1) {
    const t0 = knots[deg], t1 = knots[cps.length]; const n = Math.min(400, Math.max(16, cps.length * 8));
    for (let i = 0; i <= n; i++) { const t = t0 + (t1 - t0) * i / n; const p = deBoor(deg, cps, knots, weights, Math.min(t, t1 - 1e-12 * Math.abs(t1 || 1))); out.push(p[0], p[1]); }
  } else if (fit && fit.length) for (const p of fit) out.push(p.x, p.y);
  else if (cps) for (const p of cps) out.push(p.x, p.y);
  return out;
}
function xf(m, arr) { const o = new Float64Array(arr.length); for (let i = 0; i < arr.length; i += 2) { const x = arr[i], y = arr[i + 1]; o[i] = m[0] * x + m[2] * y + m[4]; o[i + 1] = m[1] * x + m[3] * y + m[5]; } return o; }
function bbOf(a, bb) { bb = bb || [Infinity, Infinity, -Infinity, -Infinity]; for (let i = 0; i < a.length; i += 2) { const x = a[i], y = a[i + 1]; if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x > bb[2]) bb[2] = x; if (y > bb[3]) bb[3] = y; } return bb; }
const scaleOf = m => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

// ---------- context
export function makeCtx(db, opts = {}) {
  const layers = new Map(db.tables.LAYER.entries.map(l => [l.name, l]));
  const blocks = new Map(db.tables.BLOCK_RECORD.entries.map(b => [b.name, b]));
  const ltypes = new Map(db.tables.LTYPE.entries.map(l => [l.name.toUpperCase(), l]));
  const ms = [...blocks.values()].find(b => (b.name || '').toUpperCase() === MS);
  const objs = db.objects || {};
  const dicts = new Map((objs.DICTIONARY || []).map(d => [d.handle, d]));
  const filters = new Map((objs.SPATIAL_FILTER || []).map(f => [f.ownerHandle, f]));
  return { db, ms, dicts, filters, layers, blocks, ltypes, ltscale: db.header?.LTSCALE || 1, opts, xrefs: opts.xrefs || new Map(), xrefPacks: opts.xrefPacks || new Map(), missingXrefs: new Set(), stats: { skipped: {} }, measure: opts.measure };
}

function layerVisible(ctx, name) {
  const L = ctx.layers.get(name); if (!L) return true;
  if (L.off || L.frozen) return false; if ((L.colorIndex ?? 1) < 0) return false;
  if (L.plotFlag === 0 || /^defpoints$/i.test(name)) return false;
  return true;
}
function effLayer(e, parent) { return (e.layer === '0' && parent.layer) ? parent.layer : e.layer; }

function lineweight(e, ctx, layer, parent) {
  let w = e.lineweight;
  if (w == null || w === -1) { const L = ctx.layers.get(layer); w = L ? L.lineweight : -3; }
  if (w === -2) return parent.lw;
  if (w == null || w < 0) return 0; // default
  return w / 100; // mm
}
function linetype(e, ctx, layer, parent, m) {
  let n = (e.lineType || 'BYLAYER').toUpperCase();
  if (n === 'BYLAYER') { const L = ctx.layers.get(layer); n = (L && L.lineType || 'CONTINUOUS').toUpperCase(); }
  if (n === 'BYBLOCK') return parent.lt;
  if (n === 'CONTINUOUS') return null;
  const lt = ctx.ltypes.get(n); if (!lt || !lt.pattern || !lt.pattern.length) return null;
  const s = ctx.ltscale * (e.lineTypeScale || 1) * (parent.lts || 1);
  const pat = lt.pattern.map(p => Math.abs(p.elementLength) * s);
  if (!pat.some(v => v > 0)) return null;
  return { pat, ms: scaleOf(m) };
}

// ---------- flatten
export function flatten(ctx) {
  const out = []; const tops = [];
  const ms = ctx.ms;
  if (!ms) return { items: out, tops };
  const root = { m: I, layer: null, c: [0, 0, 0], lw: 0, lt: null, lts: 1, depth: 0, ctx };
  for (const e of ms.entities) {
    if (e.isInPaperSpace) continue;
    const start = out.length;
    emit(e, root, out);
    if (out.length > start) {
      const bb = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = start; i < out.length; i++) { const b = out[i].bb; if (b[0] < bb[0]) bb[0] = b[0]; if (b[1] < bb[1]) bb[1] = b[1]; if (b[2] > bb[2]) bb[2] = b[2]; if (b[3] > bb[3]) bb[3] = b[3]; }
      let rbb = bb;
      if (e.type === 'INSERT' && out.length - start >= 8) rbb = robustBox(out, start, out.length) || bb;
      tops.push({ type: e.type, name: e.name, layer: e.layer, bb: rbb, fullBb: bb, n: out.length - start, closedRect: isRect(e) });
    }
  }
  return { items: out, tops };
}
// bbox of a block's drawn items ignoring stray far-away pieces:
// start from the dense core (2–98 percentile of item centres) and grow by every item whose box touches it.
// Frame border lines touch the core (title block) and pull the box out to the full sheet; isolated strays never do.
function robustBox(out, a, b) {
  const xs = [], ys = [];
  for (let i = a; i < b; i++) { const q = out[i].bb; xs.push((q[0] + q[2]) / 2); ys.push((q[1] + q[3]) / 2); }
  xs.sort((m, n) => m - n); ys.sort((m, n) => m - n);
  const Q = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
  const bb = [Q(xs, 0.02), Q(ys, 0.02), Q(xs, 0.98), Q(ys, 0.98)];
  const used = new Uint8Array(b - a);
  for (let pass = 0; pass < 12; pass++) {
    const tol = Math.max(bb[2] - bb[0], bb[3] - bb[1]) * 0.005;
    let grew = false;
    for (let i = a; i < b; i++) {
      if (used[i - a]) continue; const q = out[i].bb;
      if (q[2] < bb[0] - tol || q[0] > bb[2] + tol || q[3] < bb[1] - tol || q[1] > bb[3] + tol) continue;
      used[i - a] = 1;
      if (q[0] < bb[0]) { bb[0] = q[0]; grew = true; } if (q[1] < bb[1]) { bb[1] = q[1]; grew = true; }
      if (q[2] > bb[2]) { bb[2] = q[2]; grew = true; } if (q[3] > bb[3]) { bb[3] = q[3]; grew = true; }
    }
    if (!grew) break;
  }
  return isFinite(bb[0]) ? bb : null;
}
// XCLIP: INSERT → extension dictionary → ACAD_FILTER dictionary → SPATIAL_FILTER.
// Boundary vertices are in the clip coordinate system; invertBlockMatrix (3x4, row-major) maps them to block coordinates.
function xclipOf(e, ctx) {
  if (!e.ownerDictionaryHardId || !ctx.dicts) return null;
  const d = ctx.dicts.get(e.ownerDictionaryHardId); const fh = d && d.entries && d.entries.ACAD_FILTER; if (!fh) return null;
  const sf = ctx.filters.get(fh); if (!sf || !sf.vertices || sf.vertices.length < 2) return null;
  const A = sf.matrix && sf.matrix.length >= 12 ? sf.matrix : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const B = sf.invertBlockMatrix && sf.invertBlockMatrix.length >= 12 ? sf.invertBlockMatrix : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  let v = sf.vertices;
  if (v.length === 2) v = [{ x: v[0].x, y: v[0].y }, { x: v[1].x, y: v[0].y }, { x: v[1].x, y: v[1].y }, { x: v[0].x, y: v[1].y }];
  const out = [];
  for (const p of v) {
    const x1 = A[0] * p.x + A[1] * p.y + A[3], y1 = A[4] * p.x + A[5] * p.y + A[7];
    out.push(B[0] * x1 + B[1] * y1 + B[3], B[4] * x1 + B[5] * y1 + B[7]);
  }
  return out;
}
function isRect(e) {
  if (e.type !== 'LWPOLYLINE') return false;
  const v = e.vertices; if (!(v.length === 4 || (v.length === 5 && Math.hypot(v[0].x - v[4].x, v[0].y - v[4].y) < 1e-6))) return false;
  if (v.length === 4 && !(e.flag & 1) && !(e.flag & 0x200)) return false;
  for (let i = 0; i < 4; i++) { const a = v[i], b = v[(i + 1) % 4], c = v[(i + 2) % 4]; const d = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y); if (Math.abs(d) > 1e-6 * (Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y) + 1e-9)) return false; if (a.bulge) return false; }
  return true;
}

function stroke(out, pts, closed, e, P, layer, m) {
  if (pts.length < 4) return;
  const w = xf(m, pts);
  out.push({ k: 'S', ly: layer, pts: w, closed, lw: lineweight(e, P.ctx, layer, P), c: entColor(e, P.ctx, layer, P), lt: linetype(e, P.ctx, layer, P, m), bb: bbOf(w) });
}
function fill(out, paths, e, P, layer, m, white) {
  const ws = paths.filter(p => p.length >= 6).map(p => xf(m, p)); if (!ws.length) return;
  let bb; for (const w of ws) bb = bbOf(w, bb);
  out.push({ k: 'F', ly: layer, paths: ws, c: white ? [255, 255, 255] : entColor(e, P.ctx, layer, P), white: !!white, bb });
}

function emitText(out, s, x, y, h, rotA, wf, obl, halign, valign, x2, y2, e, P, layer, m) {
  s = cleanText(s); if (!s.trim() || !(h > 0)) return;
  const ctx = P.ctx; const em = h * 1.1; wf = wf || 1;
  const wEm = ctx.measure ? ctx.measure(s) : s.length * 0.7;
  let ax = x, ay = y, sx = wf;
  if (halign || valign) {
    const hasAlign = (x2 != null && (x2 !== 0 || y2 !== 0));
    if (halign === 3 || halign === 5) { // aligned / fit between x,y and x2,y2
      const d = Math.hypot(x2 - x, y2 - y); if (d > 0 && wEm > 0) { sx = d / (wEm * em); rotA = Math.atan2(y2 - y, x2 - x); }
    } else if (hasAlign) {
      const W = wEm * em * sx; let dx = 0, dy = 0;
      if (halign === 1) dx = -W / 2; else if (halign === 2) dx = -W; else if (halign === 4) { dx = -W / 2; dy = -h / 2; }
      if (halign !== 4) { if (valign === 1) dy = h * 0.2; else if (valign === 2) dy = -h / 2; else if (valign === 3) dy = -h; }
      const c = Math.cos(rotA), sn = Math.sin(rotA); ax = x2 + dx * c - dy * sn; ay = y2 + dx * sn + dy * c;
    }
  }
  const c = Math.cos(rotA), sn = Math.sin(rotA), k = Math.tan(obl || 0);
  // text space: X in em*sx along rot, Y in em along rot+90 with oblique
  let tm = [em * sx * c, em * sx * sn, em * (k * c - sn), em * (k * sn + c), ax, ay];
  if (e.generationFlag & 2) tm = mul(tm, [-1, 0, 0, 1, wEm, 0]);
  if (e.generationFlag & 4) tm = mul(tm, [1, 0, 0, -1, 0, 0.8]);
  const M = mul(m, tm);
  const corners = xf(M, [0, -0.25, wEm, -0.25, wEm, 0.95, 0, 0.95]);
  out.push({ k: 'T', ly: layer, s, m: M, c: entColor(e, ctx, layer, P), bb: bbOf(corners) });
}

function mtextLayout(out, raw, ip, h, rotA, attach, rectW, lineSp, e, P, layer, m) {
  const ctx = P.ctx; let text = cleanMText(raw);
  text = cleanText(text);
  const em = h * 1.1; const lines = [];
  for (const para of text.split('\n')) {
    if (rectW > 0 && ctx.measure) {
      let cur = '';
      for (const ch of para) {
        const t = cur + ch;
        if (cur && ctx.measure(t) * em > rectW * 1.02) {
          const sp = cur.lastIndexOf(' ');
          if (sp > 0 && /\S/.test(ch)) { lines.push(cur.slice(0, sp)); cur = cur.slice(sp + 1) + ch; } else { lines.push(cur); cur = ch.trimStart(); }
        } else cur = t;
      }
      lines.push(cur);
    } else lines.push(para);
  }
  const gap = h * (5 / 3) * (lineSp || 1);
  const totalH = h + gap * (lines.length - 1);
  const col = ((attach || 1) - 1) % 3, row = Math.floor(((attach || 1) - 1) / 3);
  let top = 0; if (row === 1) top = totalH / 2; else if (row === 2) top = totalH;
  const c = Math.cos(rotA), sn = Math.sin(rotA);
  lines.forEach((ln, i) => {
    if (!ln.trim()) return;
    const W = (ctx.measure ? ctx.measure(ln) : ln.length * 0.7) * em;
    let dx = 0; if (col === 1) dx = -W / 2; else if (col === 2) dx = -W;
    const dy = top - h - gap * i;
    const x = ip.x + dx * c - dy * sn, y = ip.y + dx * sn + dy * c;
    emitText(out, ln, x, y, h, rotA, 1, 0, 0, 0, null, null, e, P, layer, m);
  });
}

function hatch(out, e, P, layer, m) {
  const paths = [];
  for (const bp of e.boundaryPaths || []) {
    const pts = [];
    if (bp.vertices) { const v = bp.vertices; if (v.length) { const a = polyBulge(v, true); pts.push(...a); } }
    else if (bp.edges) {
      for (const ed of bp.edges) {
        const seg = [];
        if (ed.type === 1) seg.push(ed.start.x, ed.start.y, ed.end.x, ed.end.y);
        else if (ed.type === 2) { if (ed.isCCW === false) { const tmp = []; arcPts(ed.center.x, ed.center.y, ed.radius, -ed.endAngle, -ed.startAngle, tmp); for (let i = tmp.length - 2; i >= 0; i -= 2) seg.push(tmp[i], tmp[i + 1]); } else arcPts(ed.center.x, ed.center.y, ed.radius, ed.startAngle, ed.endAngle, seg); }
        else if (ed.type === 3) { const mx = ed.end.x, my = ed.end.y, ratio = ed.lengthOfMinorAxis; if (ed.isCCW === false) { const tmp = []; ellPts(ed.center.x, ed.center.y, mx, my, ratio, -ed.endAngle, -ed.startAngle, tmp); for (let i = tmp.length - 2; i >= 0; i -= 2) seg.push(tmp[i], tmp[i + 1]); } else ellPts(ed.center.x, ed.center.y, mx, my, ratio, ed.startAngle, ed.endAngle, seg); }
        else if (ed.type === 4) seg.push(...splinePts(ed.degree, ed.controlPoints, ed.knots, ed.controlPoints.map(p => p.weight || 1), ed.fitDatum));
        pts.push(...seg);
      }
    }
    if (pts.length >= 6) paths.push(pts);
  }
  if (!paths.length) return;
  const M = withOcs(m, e);
  const isSolid = e.solidFill === 1 || /^SOLID$/i.test(e.patternName || '');
  if (isSolid || e.gradientFlag === 1) { fill(out, paths, e, P, layer, M, false); if (e.gradientFlag === 1) out[out.length - 1].grad = true; return; }
  // pattern hatch: generate lines in local space across bbox
  let lb; for (const p of paths) lb = bbOf(p, lb);
  const segs = []; let budget = 6000;
  for (const dl of e.definitionLines || []) {
    const ang = dl.angle || 0, ca = Math.cos(ang), sa = Math.sin(ang);
    const off = dl.offset || { x: 0, y: 0 };
    // perpendicular spacing
    const perp = -off.x * sa + off.y * ca; const along = off.x * ca + off.y * sa;
    if (Math.abs(perp) < 1e-9) continue;
    const corners = [[lb[0], lb[1]], [lb[2], lb[1]], [lb[0], lb[3]], [lb[2], lb[3]]];
    let pmin = Infinity, pmax = -Infinity, amin = Infinity, amax = -Infinity;
    for (const [x, y] of corners) { const dx = x - dl.base.x, dy = y - dl.base.y; const p = -dx * sa + dy * ca, a = dx * ca + dy * sa; pmin = Math.min(pmin, p); pmax = Math.max(pmax, p); amin = Math.min(amin, a); amax = Math.max(amax, a); }
    const i0 = Math.ceil(pmin / perp), i1 = Math.floor(pmax / perp); const lo = Math.min(i0, i1), hi = Math.max(i0, i1);
    if (hi - lo > budget) { segs.length = 0; budget = -1; break; }
    const dashes = (dl.dashLengths || []).filter(v => v != null);
    const plen = dashes.reduce((s, v) => s + Math.abs(v), 0);
    for (let i = lo; i <= hi; i++) {
      budget--;
      const ox = dl.base.x + i * (off.x), oy = dl.base.y + i * (off.y); // origin on this line
      // param along line from origin
      const oa = (ox - dl.base.x) * ca + (oy - dl.base.y) * sa; const ta = amin - oa - 1, tb = amax - oa + 1;
      if (!dashes.length || plen <= 0) { segs.push(ox + ca * ta, oy + sa * ta, ox + ca * tb, oy + sa * tb); continue; }
      let t = Math.floor(ta / plen) * plen; let guard = 0;
      while (t < tb && guard++ < 4000) {
        for (const d of dashes) {
          const L = Math.abs(d);
          if (d > 0) segs.push(ox + ca * t, oy + sa * t, ox + ca * (t + L), oy + sa * (t + L));
          else if (d === 0) segs.push(ox + ca * t, oy + sa * t, ox + ca * (t + 1e-6), oy + sa * (t + 1e-6));
          t += L;
        }
      }
      if (segs.length > 400000) { segs.length = 0; budget = -1; break; }
    }
    if (budget < 0) break;
  }
  const ws = paths.map(p => xf(M, p)); let bb; for (const w of ws) bb = bbOf(w, bb);
  if (budget < 0 || !segs.length) { out.push({ k: 'F', ly: layer, paths: ws, c: entColor(e, P.ctx, layer, P), bb, light: true }); return; }
  out.push({ k: 'H', ly: layer, paths: ws, segs: xf(M, segs), c: entColor(e, P.ctx, layer, P), bb });
}

function emit(e, P, out) {
  const ctx = P.ctx;
  if (e.isVisible === false) return;
  const layer = effLayer(e, P);
  if (!layerVisible(ctx, layer)) return;
  const m = P.m;
  try {
    switch (e.type) {
      case 'LINE': stroke(out, [e.startPoint.x, e.startPoint.y, e.endPoint.x, e.endPoint.y], false, e, P, layer, m); break;
      case 'LWPOLYLINE': {
        const closed = !!(e.flag & 1) || !!(e.flag & 0x200);
        const pts = polyBulge(e.vertices, closed); const M = withOcs(m, e);
        stroke(out, pts, closed, e, P, layer, M);
        if (e.constantWidth > 0 && out.length && out[out.length - 1].k === 'S') out[out.length - 1].wW = e.constantWidth * scaleOf(M);
        break;
      }
      case 'POLYLINE2D': {
        const v = (e.vertices || []).filter(q => !(q.flag & 16)); const closed = !!(e.flag & 1);
        const M = withOcs(m, e); stroke(out, polyBulge(v, closed), closed, e, P, layer, M);
        if (e.startWidth > 0 && out.length && out[out.length - 1].k === 'S') out[out.length - 1].wW = e.startWidth * scaleOf(M);
        break;
      }
      case 'POLYLINE3D': { const pts = []; for (const q of e.vertices || []) pts.push(q.x, q.y); stroke(out, pts, !!(e.flag & 1), e, P, layer, m); break; }
      case 'CIRCLE': { const p = []; arcPts(e.center.x, e.center.y, e.radius, 0, TAU, p); stroke(out, p, true, e, P, layer, withOcs(m, e)); break; }
      case 'ARC': { const p = []; arcPts(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle, p); stroke(out, p, false, e, P, layer, withOcs(m, e)); break; }
      case 'ELLIPSE': { const p = []; ellPts(e.center.x, e.center.y, e.majorAxisEndPoint.x, e.majorAxisEndPoint.y, e.axisRatio, e.startAngle, e.endAngle, p); stroke(out, p, false, e, P, layer, m); break; }
      case 'SPLINE': { const p = splinePts(e.degree, e.controlPoints, e.knots, e.weights && e.weights.length ? e.weights : null, e.fitPoints); stroke(out, p, !!(e.flag & 1), e, P, layer, m); break; }
      case 'SOLID': case 'TRACE': {
        const a = e.corner1, b = e.corner2, c = e.corner3, d = e.corner4 || e.corner3;
        fill(out, [[a.x, a.y, b.x, b.y, d.x, d.y, c.x, c.y]], e, P, layer, withOcs(m, e)); break;
      }
      case '3DFACE': { const cs = [e.firstCorner, e.secondCorner, e.thirdCorner, e.fourthCorner].filter(Boolean); const p = []; for (const q of cs) p.push(q.x, q.y); stroke(out, p, true, e, P, layer, m); break; }
      case 'HATCH': hatch(out, e, P, layer, m); break;
      case 'WIPEOUT': {
        const u = e.uPixel, v = e.vPixel, o = e.position, sx = e.imageSize?.x || 1, sy = e.imageSize?.y || 1; const p = [];
        for (const q of e.clippingBoundaryPath || []) { const px = (q.x + 0.5) * sx, py = (0.5 - q.y) * sy; p.push(o.x + u.x * px + v.x * py, o.y + u.y * px + v.y * py); }
        if (p.length === 4) { const [x0, y0, x1, y1] = p; p.length = 0; p.push(x0, y0, x1, y0, x1, y1, x0, y1); }
        fill(out, [p], e, P, layer, m, true); break;
      }
      case 'TEXT': {
        const M = withOcs(m, e);
        emitText(out, e.text, e.startPoint.x, e.startPoint.y, e.textHeight, e.rotation || 0, e.xScale, e.obliqueAngle, e.halign, e.valign, e.endPoint?.x, e.endPoint?.y, e, P, layer, M); break;
      }
      case 'ATTRIB': case 'ATTDEF': {
        if (e.type === 'ATTRIB' && (e.flags & 1)) break;
        if (e.type === 'ATTDEF' && P.depth > 0) break;
        const t = e.text || {}; const str = e.type === 'ATTDEF' ? (e.tag || '') : t.text;
        if (e.mtextFlag && e.mtext && e.mtext.text) { mtextLayout(out, e.mtext.text, e.mtext.insertionPoint, t.textHeight, t.rotation || 0, e.mtext.attachmentPoint || 1, e.mtext.rectWidth, 1, e, P, layer, m); break; }
        const ap = e.alignmentPoint || t.endPoint;
        emitText(out, str, t.startPoint.x, t.startPoint.y, t.textHeight, t.rotation || 0, t.xScale, t.obliqueAngle, t.halign, t.valign, ap?.x, ap?.y, e, P, layer, withOcs(m, e)); break;
      }
      case 'MTEXT': {
        let r = e.rotation || 0; if (e.direction && (e.direction.x || e.direction.y)) r = Math.atan2(e.direction.y, e.direction.x);
        mtextLayout(out, e.text, e.insertionPoint, e.textHeight, r, e.attachmentPoint, e.rectWidth, e.lineSpacing, e, P, layer, withOcs(m, e)); break;
      }
      case 'DIMENSION': {
        const b = ctx.blocks.get(e.name); if (!b) break;
        expandBlock(b, I, e, P, layer, out); break;
      }
      case 'LEADER': { const p = []; for (const q of e.vertices || []) p.push(q.x, q.y); stroke(out, p, false, e, P, layer, m); break; }
      case 'MULTILEADER': {
        const c = e.contextData || e.ctx; if (!c) break;
        const mt = c.mtext || c.content?.mtext; if (mt && mt.text) mtextLayout(out, mt.text, mt.location || mt.insertionPoint, c.textHeight || mt.textHeight || 1, 0, 1, mt.width || 0, 1, e, P, layer, m);
        for (const ld of c.leaders || []) for (const ln of ld.lines || []) { const p = []; for (const q of ln.points || ln.vertices || []) p.push(q.x, q.y); if (ld.lastLeaderLinePoint) p.push(ld.lastLeaderLinePoint.x, ld.lastLeaderLinePoint.y); stroke(out, p, false, e, P, layer, m); }
        break;
      }
      case 'INSERT': {
        const b = ctx.blocks.get(e.name);
        const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
        const clipLocal = xclipOf(e, ctx); // XCLIP boundary in block coordinates (or null)
        for (let r = 0; r < rows; r++) for (let cI = 0; cI < cols; cI++) {
          let M = mul(tr(e.insertionPoint.x, e.insertionPoint.y), rot(e.rotation || 0));
          if (r || cI) M = mul(M, tr(cI * (e.columnSpacing || 0), r * (e.rowSpacing || 0)));
          M = mul(M, sc(e.xScale || 1, e.yScale || 1));
          const o = ocs(e); if (o) M = mul(o, M);
          const isX = !!(b && (b.flags & 4));
          const xr = isX ? ctx.xrefs.get(e.name) : null;
          const xp = isX ? ctx.xrefPacks.get(e.name) : null;
          const bp = (isX ? (xp || xr || {}).base : b && b.basePoint) || { x: 0, y: 0 };
          const Mb = mul(M, tr(-bp.x, -bp.y));           // block coords -> parent coords
          let clip = null, start = out.length;
          if (clipLocal) {
            const w = xf(mul(m, Mb), clipLocal); const cb = bbOf(w);
            clip = { poly: w, bb: cb };
            out.push({ k: 'Cq', paths: [w], bb: cb });
            start = out.length;
          }
          if (isX && xp) {
            const MM = mul(m, Mb);
            for (const it of xp.items) {
              if (clip) { const q = it.bb; const c4 = xf(MM, [q[0], q[1], q[2], q[1], q[2], q[3], q[0], q[3]]); const qb = bbOf(c4); if (qb[2] < clip.bb[0] || qb[0] > clip.bb[2] || qb[3] < clip.bb[1] || qb[1] > clip.bb[3]) continue; }
              const o2 = xformItem(it, MM); if (o2.ly != null && !String(o2.ly).includes('|')) o2.ly = e.name + '|' + o2.ly; out.push(o2);
            }
          } else if (isX) {
            if (xr && xr.ctx && P.depth < 6) {
              const xms = xr.ctx.ms; if (xms) {
                const Q = { m: mul(m, Mb), layer, c: entColor(e, ctx, layer, P), lw: lineweight(e, ctx, layer, P), lt: null, lts: (P.lts || 1) * Math.abs(e.xScale || 1), depth: P.depth + 1, ctx: xr.ctx };
                for (const s of xms.entities) if (!s.isInPaperSpace) emit(s, Q, out);
              }
            } else ctx.missingXrefs.add(e.name);
          } else if (b) {
            expandBlock(b, Mb, e, P, layer, out);
          }
          if (clip) {
            // drop what lies completely outside the clip window, then close the clip group
            let k = start;
            for (let i = start; i < out.length; i++) { const q = out[i].bb; if (q[2] < clip.bb[0] || q[0] > clip.bb[2] || q[3] < clip.bb[1] || q[1] > clip.bb[3]) continue; out[k++] = out[i]; }
            out.length = k;
            if (k === start) out.length = start - 1; else out.push({ k: 'CQ', bb: clip.bb });
          }
        }
        for (const a of e.attribs || []) emit(a, P, out);
        break;
      }
      case 'POINT': case 'VIEWPORT': case 'XLINE': case 'RAY': case 'IMAGE': case 'OLE2FRAME': case 'OLEFRAME': case 'ATTDEF_': break;
      default: ctx.stats.skipped[e.type] = (ctx.stats.skipped[e.type] || 0) + 1;
    }
  } catch (err) { ctx.stats.skipped['ERR:' + e.type] = (ctx.stats.skipped['ERR:' + e.type] || 0) + 1; }
}
function expandBlock(b, M, e, P, layer, out) {
  if (P.depth > 12) return;
  const ctx = P.ctx;
  const Q = { m: mul(P.m, M), layer, c: entColor(e, ctx, layer, P), lw: lineweight(e, ctx, layer, P), lt: linetype(e, ctx, layer, P, P.m), lts: (P.lts || 1) * Math.abs(e.xScale || 1), depth: P.depth + 1, ctx };
  for (const s of b.entities) emit(s, Q, out);
}

// ---------- external-reference packs: a referenced drawing flattened once (in its own coordinates)
// so the heavy parsed database can be thrown away; instances are placed by transforming the items.
export function packXref(db, opts = {}) {
  const ctx = makeCtx(db, opts);
  const { items } = flatten(ctx);
  return { items, base: db.header?.INSBASE || { x: 0, y: 0 }, missing: [...ctx.missingXrefs] };
}
export function xformItem(it, M) {
  const sM = scaleOf(M);
  switch (it.k) {
    case 'S': { const pts = xf(M, it.pts); return { k: 'S', ly: it.ly, pts, closed: it.closed, lw: it.lw, wW: it.wW ? it.wW * sM : it.wW, c: it.c, lt: it.lt ? { pat: it.lt.pat, ms: it.lt.ms * sM } : null, bb: bbOf(pts) }; }
    case 'F': { const paths = it.paths.map(p => xf(M, p)); let bb; for (const p of paths) bb = bbOf(p, bb); return { ...it, paths, bb }; }
    case 'H': { const paths = it.paths.map(p => xf(M, p)); let bb; for (const p of paths) bb = bbOf(p, bb); return { ...it, paths, segs: xf(M, it.segs), bb }; }
    case 'Cq': { const paths = it.paths.map(p => xf(M, p)); let bb; for (const p of paths) bb = bbOf(p, bb); return { k: 'Cq', paths, bb }; }
    case 'CQ': { const b = it.bb; const c4 = xf(M, [b[0], b[1], b[2], b[1], b[2], b[3], b[0], b[3]]); return { k: 'CQ', bb: bbOf(c4) }; }
    case 'T': { const m = mul(M, it.m); const b = it.bb; const corners = xf(M, [b[0], b[1], b[2], b[1], b[2], b[3], b[0], b[3]]); return { k: 'T', ly: it.ly, s: it.s, m, c: it.c, bb: bbOf(corners) }; }
  }
  return it;
}
export function packBytes(pack) {
  let n = 0; for (const it of pack.items) { if (it.pts) n += it.pts.byteLength; if (it.paths) for (const p of it.paths) n += p.byteLength; if (it.segs) n += it.segs.byteLength; n += 120; }
  return n;
}
