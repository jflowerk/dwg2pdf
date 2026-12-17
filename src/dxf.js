// Flattened DXF writer (AutoCAD R12 / AC1009 ASCII), streaming.
// Writes the already-expanded drawing items (blocks and external references exploded into world
// coordinates, XCLIP applied) with their layer names, colours and text. R12 needs no handles or
// object tables, so it opens in AutoCAD and in DXF libraries (ezdxf etc.) alike.
// Text is stored in the Korean code page (ANSI_949 / CP949, declared in $DWGCODEPAGE) — the way R12 files carry
// Korean, read correctly by AutoCAD and by ezdxf. Characters outside CP949 (emoji etc.) fall back to \U+XXXX.
//
// Memory: output goes straight into fixed 4 MB byte chunks (never one big string), so a 300 MB DXF
// needs ~300 MB of chunks and nothing else. The caller receives the chunk list and builds a Blob.
import { ACI } from './aci.js';

const n = v => { const r = Math.round(v * 1000) / 1000; return Object.is(r, -0) ? '0' : String(r); };

// CP949 encoder built once from the decoder (TextEncoder only does UTF-8)
let cpMap = null;
function cp949Map() {
  if (cpMap) return cpMap;
  cpMap = new Map(); const dec = new TextDecoder('euc-kr'); const b = new Uint8Array(2);
  for (let hi = 0x81; hi <= 0xfe; hi++) for (let lo = 0x41; lo <= 0xfe; lo++) {
    b[0] = hi; b[1] = lo; const ch = dec.decode(b); if (ch.length === 1 && ch !== '�' && !cpMap.has(ch)) cpMap.set(ch, (hi << 8) | lo);
  }
  return cpMap;
}

class Sink {
  constructor(size = 4 << 20) { this.size = size; this.chunks = []; this.buf = new Uint8Array(size); this.k = 0; this.total = 0; }
  byte(v) { if (this.k === this.buf.length) this.flush(); this.buf[this.k++] = v; }
  flush() { if (this.k) { this.chunks.push(this.k === this.buf.length ? this.buf : this.buf.slice(0, this.k)); this.total += this.k; } this.buf = new Uint8Array(this.size); this.k = 0; }
  ascii(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  text(s) { // any string → CP949 (fallback \U+XXXX), control chars dropped
    for (const ch of String(s)) {
      const c = ch.codePointAt(0);
      if (c < 128) { if (c >= 32) this.byte(c); continue; }
      const m = cp949Map().get(ch);
      if (m != null) { this.byte(m >> 8); this.byte(m & 255); continue; }
      if (c <= 0xffff) this.ascii('\\U+' + c.toString(16).toUpperCase().padStart(4, '0'));
      else { const h = Math.floor((c - 0x10000) / 0x400) + 0xd800, l = (c - 0x10000) % 0x400 + 0xdc00; this.ascii('\\U+' + h.toString(16).toUpperCase() + '\\U+' + l.toString(16).toUpperCase()); }
    }
  }
  g(code, value) { this.ascii(String(code)); this.byte(13); this.byte(10); if (typeof value === 'number') this.ascii(n(value)); else this.text(value); this.byte(13); this.byte(10); }
  done() { this.flush(); this.buf = null; return this.chunks; }
}

// layer names: '|' is reserved for live external references in AutoCAD → use the bind convention NAME$0$LAYER
const layerName = s => String(s == null || s === '' ? '0' : s).replace(/\|/g, '$0$').replace(/[<>\/\\":;?*=`,\x00-\x1f]/g, '_').slice(0, 255);

const aciCache = new Map();
function toAci(c) {
  if (!c) return 7;
  const key = (c[0] << 16) | (c[1] << 8) | c[2]; if (aciCache.has(key)) return aciCache.get(key);
  if ((c[0] < 8 && c[1] < 8 && c[2] < 8) || (c[0] > 247 && c[1] > 247 && c[2] > 247)) { aciCache.set(key, 7); return 7; }
  let best = 7, bd = Infinity;
  for (let i = 1; i < 256; i++) { const v = ACI[i]; if (v == null) continue; const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255; const d = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2; if (d < bd) { bd = d; best = i; if (!d) break; } }
  aciCache.set(key, best); return best;
}

// returns { chunks: Uint8Array[] (header first), bytes, layers, entities }
export function makeDxf(items, { title = '', onProgress } = {}) {
  const E = new Sink(); const layers = new Map(); const ext = [Infinity, Infinity, -Infinity, -Infinity];
  let count = 0;
  const L = it => { const nm = layerName(it.ly); if (!layers.has(nm)) layers.set(nm, toAci(it.c)); return nm; };
  const grow = b => { if (b[0] < ext[0]) ext[0] = b[0]; if (b[1] < ext[1]) ext[1] = b[1]; if (b[2] > ext[2]) ext[2] = b[2]; if (b[3] > ext[3]) ext[3] = b[3]; };
  const poly = (ly, col, a, closed, width) => {
    count++;
    if (a.length === 4 && !closed) { E.g(0, 'LINE'); E.g(8, ly); E.g(62, String(col)); E.g(10, a[0]); E.g(20, a[1]); E.g(30, '0'); E.g(11, a[2]); E.g(21, a[3]); E.g(31, '0'); return; }
    E.g(0, 'POLYLINE'); E.g(8, ly); E.g(62, String(col)); E.g(66, '1'); E.g(10, '0'); E.g(20, '0'); E.g(30, '0'); E.g(70, closed ? '1' : '0');
    if (width) { E.g(40, width); E.g(41, width); }
    for (let i = 0; i < a.length; i += 2) { E.g(0, 'VERTEX'); E.g(8, ly); E.g(10, a[i]); E.g(20, a[i + 1]); E.g(30, '0'); }
    E.g(0, 'SEQEND'); E.g(8, ly);
  };
  let i = 0;
  for (const it of items) {
    if ((++i & 0x3fff) === 0 && onProgress) onProgress(i, items.length);
    if (it.k === 'Cq' || it.k === 'CQ') continue;
    const col = toAci(it.c);
    if (it.k === 'S') { if (it.pts.length < 4) continue; grow(it.bb); poly(L(it), col, it.pts, it.closed, it.wW); }
    else if (it.k === 'F' || it.k === 'H') {
      if (it.white) continue; // wipeouts: nothing to show
      grow(it.bb); const ly = L(it);
      for (const p of it.paths) {
        if (it.k === 'F' && !it.light && (p.length === 6 || p.length === 8)) {
          const q = p.length === 6 ? [p[0], p[1], p[2], p[3], p[4], p[5], p[4], p[5]] : [p[0], p[1], p[2], p[3], p[6], p[7], p[4], p[5]];
          count++; E.g(0, 'SOLID'); E.g(8, ly); E.g(62, String(col));
          E.g(10, q[0]); E.g(20, q[1]); E.g(30, '0'); E.g(11, q[2]); E.g(21, q[3]); E.g(31, '0'); E.g(12, q[4]); E.g(22, q[5]); E.g(32, '0'); E.g(13, q[6]); E.g(23, q[7]); E.g(33, '0');
        } else poly(ly, col, p, true, 0);
      }
    } else if (it.k === 'T') {
      const m = it.m; const ex = Math.hypot(m[0], m[1]), ey = Math.hypot(m[2], m[3]); if (!(ey > 0)) continue;
      const h = ey / 1.1, rot = Math.atan2(m[1], m[0]) * 180 / Math.PI, wf = ex / ey, mirrored = (m[0] * m[3] - m[1] * m[2]) < 0;
      grow(it.bb); count++;
      E.g(0, 'TEXT'); E.g(8, L(it)); E.g(62, String(col)); E.g(10, m[4]); E.g(20, m[5]); E.g(30, '0'); E.g(40, h); E.g(1, it.s); E.g(50, rot);
      if (Math.abs(wf - 1) > 1e-3) E.g(41, wf);
      if (mirrored) E.g(71, '2');
      E.g(7, 'STANDARD');
    }
  }
  E.g(0, 'ENDSEC'); E.g(0, 'EOF');
  const body = E.done();
  if (!isFinite(ext[0])) { ext[0] = ext[1] = 0; ext[2] = ext[3] = 1; }
  if (!layers.has('0')) layers.set('0', 7);

  const H = new Sink(1 << 20);
  H.g(999, `DWG -> DXF (flattened) ${title}`);
  H.g(0, 'SECTION'); H.g(2, 'HEADER');
  H.g(9, '$ACADVER'); H.g(1, 'AC1009');
  H.g(9, '$DWGCODEPAGE'); H.g(3, 'ANSI_949');
  H.g(9, '$INSBASE'); H.g(10, '0'); H.g(20, '0'); H.g(30, '0');
  H.g(9, '$EXTMIN'); H.g(10, ext[0]); H.g(20, ext[1]); H.g(30, '0');
  H.g(9, '$EXTMAX'); H.g(10, ext[2]); H.g(20, ext[3]); H.g(30, '0');
  H.g(9, '$LIMMIN'); H.g(10, ext[0]); H.g(20, ext[1]);
  H.g(9, '$LIMMAX'); H.g(10, ext[2]); H.g(20, ext[3]);
  H.g(0, 'ENDSEC');
  H.g(0, 'SECTION'); H.g(2, 'TABLES');
  H.g(0, 'TABLE'); H.g(2, 'LTYPE'); H.g(70, '1');
  H.g(0, 'LTYPE'); H.g(2, 'CONTINUOUS'); H.g(70, '0'); H.g(3, 'Solid line'); H.g(72, '65'); H.g(73, '0'); H.g(40, '0.0');
  H.g(0, 'ENDTAB');
  H.g(0, 'TABLE'); H.g(2, 'LAYER'); H.g(70, String(layers.size));
  for (const [nm, c] of layers) { H.g(0, 'LAYER'); H.g(2, nm); H.g(70, '0'); H.g(62, String(c || 7)); H.g(6, 'CONTINUOUS'); }
  H.g(0, 'ENDTAB');
  H.g(0, 'TABLE'); H.g(2, 'STYLE'); H.g(70, '1');
  H.g(0, 'STYLE'); H.g(2, 'STANDARD'); H.g(70, '0'); H.g(40, '0.0'); H.g(41, '1.0'); H.g(50, '0.0'); H.g(71, '0'); H.g(42, '2.5'); H.g(3, 'txt'); H.g(4, '');
  H.g(0, 'ENDTAB');
  H.g(0, 'ENDSEC');
  H.g(0, 'SECTION'); H.g(2, 'BLOCKS'); H.g(0, 'ENDSEC');
  H.g(0, 'SECTION'); H.g(2, 'ENTITIES');
  const head = H.done();
  const chunks = [...head, ...body];
  return { chunks, bytes: chunks.reduce((s, c) => s + c.byteLength, 0), layers: layers.size, entities: count };
}
