// Work around fontkit TTF subset bug: odd-length glyph records break 'loca' when short format is chosen.
import fontkit from '@pdf-lib/fontkit';
let done = false;
export function patchFontkit(fontBytes) {
  if (done) return; done = true;
  const f = fontkit.create(fontBytes); const sub = f.createSubset(); const proto = Object.getPrototypeOf(sub);
  const orig = proto._addGlyph;
  proto._addGlyph = function (gid) {
    const r = orig.call(this, gid);
    const b = this.glyf[this.glyf.length - 1];
    if (b.length % 2) { const C = b.constructor; const nb = C.alloc ? C.alloc(b.length + 1) : new C(b.length + 1); for (let i = 0; i < b.length; i++) nb[i] = b[i]; nb[b.length] = 0; this.glyf[this.glyf.length - 1] = nb; this.offset += 1; }
    return r;
  };
}
