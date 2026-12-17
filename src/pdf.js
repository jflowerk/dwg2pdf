import { PDFDocument, PDFName } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { mul } from './scene.js';
import { patchFontkit } from './fontfix.js';

export const PAPERS = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] };
const PT = 72 / 25.4;
const f = v => { const r = Math.round(v * 100) / 100; return Object.is(r, -0) ? '0' : String(r); };
const lum = c => (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;

function col(c, mode, kind) {
  if (mode === 'color') {
    let [r, g, b] = c; const L = lum(c);
    if (kind !== 'fill' && L > 0.8) { r *= 0.6; g *= 0.6; b *= 0.6; } // very light lines -> darken for paper
    return `${f(r / 255)} ${f(g / 255)} ${f(b / 255)}`;
  }
  if (kind === 'fill') { const L = lum(c); const g = c[0] === 255 && c[1] === 255 && c[2] === 255 ? 1 : Math.min(0.92, L * 0.9); return `${f(g)} ${f(g)} ${f(g)}`; }
  const L = lum(c); const grayish = Math.abs(c[0] - c[1]) < 14 && Math.abs(c[1] - c[2]) < 14;
  if (grayish && L > 0.25 && L < 0.97) return '0.6 0.6 0.6'; // gray layers (background architecture) stay gray
  return '0 0 0';
}

export async function makePdf({ items, frames, title, fontBytes, paper = 'A3', mode = 'mono', onPage }) {
  patchFontkit(fontBytes);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(title || 'drawing'); doc.setCreator('DWG→PDF 변환기 (전인CM)');
  const font = await doc.embedFont(fontBytes, { subset: true });
  const [PA, PB] = PAPERS[paper] || PAPERS.A3;
  const lwFactor = PA / 841; // lineweights authored for A1
  let pageNo = 0;
  for (const fr of frames) {
    pageNo++;
    const fw = fr[2] - fr[0], fh = fr[3] - fr[1];
    const land = fw >= fh; const W = (land ? PA : PB) * PT, H = (land ? PB : PA) * PT;
    const mg = 4 * PT; const s = Math.min((W - 2 * mg) / fw, (H - 2 * mg) / fh);
    const ox = (W - fw * s) / 2, oy = (H - fh * s) / 2;
    const Pg = [s, 0, 0, s, ox - s * fr[0], oy - s * fr[1]];
    const page = doc.addPage([W, H]);
    const fkey = page.node.newFontDictionary('F', font.ref);
    const o = [];
    o.push('q', `${f(ox)} ${f(oy)} ${f(fw * s)} ${f(fh * s)} re W n`, '1 J 1 j');
    let cw = -1, cc = '', cd = '', cf = '';
    const X = (x) => f(Pg[0] * x + Pg[4]), Y = (y) => f(Pg[3] * y + Pg[5]);
    const path = (a, closed) => { let str = `${X(a[0])} ${Y(a[1])} m`; for (let i = 2; i < a.length; i += 2) str += ` ${X(a[i])} ${Y(a[i + 1])} l`; if (closed) str += ' h'; return str; };
    const setW = w => { if (Math.abs(w - cw) > 1e-3) { o.push(`${f(w)} w`); cw = w; } };
    const setS = c => { if (c !== cc) { o.push(`${c} RG`); cc = c; } };
    const setF = c => { if (c !== cf) { o.push(`${c} rg`); cf = c; } };
    const setD = d => { if (d !== cd) { o.push(`${d} d`); cd = d; } };
    // When a page holds several sheets shrunk together, text gets tiny; shrink line widths by the same ratio
    // (down to hairlines) so the drawing stays readable when zoomed in.
    const hs = []; for (const it of items) { if (it.k !== 'T') continue; const b = it.bb; if (b[2] < fr[0] || b[0] > fr[2] || b[3] < fr[1] || b[1] > fr[3]) continue; hs.push(Math.hypot(it.m[2], it.m[3]) / 1.1); if (hs.length > 4000) break; }
    hs.sort((a, b) => a - b); const medMm = hs.length ? hs[hs.length >> 1] * s / PT : 2.5;
    const k = Math.max(0.03, Math.min(1, medMm / (2.5 * lwFactor * 1.4)));
    const thin = 0.1 * PT * lwFactor * 1.6 * k; // ~0.11mm on A3 at normal scale
    const hair = w => (w < 0.05 * PT ? 0 : w);
    const clipStack = []; let skipping = 0;
    for (const it of items) {
      const b = it.bb;
      const out = b[2] < fr[0] || b[0] > fr[2] || b[3] < fr[1] || b[1] > fr[3];
      if (it.k === 'Cq') { // XCLIP group start
        const on = !skipping && !out; clipStack.push(on);
        if (on) { o.push('q', it.paths.map(p => path(p, true)).join(' ') + ' W n'); cw = -1; cc = ''; cd = ''; cf = ''; } else skipping++;
        continue;
      }
      if (it.k === 'CQ') { const on = clipStack.pop(); if (on) { o.push('Q'); cw = -1; cc = ''; cd = ''; cf = ''; } else if (on === false) skipping--; continue; }
      if (skipping || out) continue;
      if (it.k === 'S') {
        let w = it.lw > 0 ? Math.max(thin, it.lw * PT * lwFactor * k) : thin;
        if (it.wW) w = Math.max(w, it.wW * s);
        setW(hair(w)); setS(col(it.c, mode, 'line'));
        if (it.lt) { const arr = it.lt.pat.map(v => Math.max(0.3, v * it.lt.ms * s)); const tot = arr.reduce((a, b) => a + b, 0); setD(tot > 1.5 && tot < (fw * s) ? `[${arr.map(f).join(' ')}] 0` : '[] 0'); } else setD('[] 0');
        o.push(path(it.pts, it.closed) + ' S');
      } else if (it.k === 'F') {
        setF(it.light ? (mode === 'color' ? col(it.c.map(v => 255 - (255 - v) * 0.25), mode, 'fill') : '0.88 0.88 0.88') : (it.grad ? '0.9 0.9 0.9' : col(it.c, mode, 'fill')));
        o.push(it.paths.map(p => path(p, true)).join(' ') + ' f*');
      } else if (it.k === 'H') {
        o.push('q', it.paths.map(p => path(p, true)).join(' ') + ' W* n');
        const sw = hair(thin * 0.6); o.push(`${f(sw)} w`, `${col(it.c, mode, 'line')} RG`, '[] 0 d');
        const sg = it.segs; let str = '';
        for (let i = 0; i < sg.length; i += 4) { str += `${X(sg[i])} ${Y(sg[i + 1])} m ${X(sg[i + 2])} ${Y(sg[i + 3])} l `; if (str.length > 60000) { o.push(str); str = ''; } }
        str += 'S'; o.push(str, 'Q'); cw = -1; cc = ''; cd = '';
      } else if (it.k === 'T') {
        const M = mul(Pg, it.m);
        const hex = font.encodeText(it.s).toString();
        setF(col(it.c, mode, 'text'));
        o.push(`BT /${fkey.asString().slice(1)} 1 Tf ${M.map(f6).join(' ')} Tm ${hex} Tj ET`);
      }
    }
    while (clipStack.length) { if (clipStack.pop()) o.push('Q'); }
    o.push('Q');
    const stream = doc.context.flateStream(o.join('\n'));
    page.node.addContentStream(doc.context.register(stream));
    if (onPage) onPage(pageNo, frames.length);
  }
  return await doc.save({ useObjectStreams: true });
}
function f6(v) { const r = Math.round(v * 10000) / 10000; return Object.is(r, -0) ? '0' : String(r); }
