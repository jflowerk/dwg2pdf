import { Dwg_File_Type, Dwg_Object_Type } from '@mlightcad/libredwg-web';
import fontkit from '@pdf-lib/fontkit';
import { makeCtx, flatten } from './scene.js';
import { findFrameGroups, framesFor } from './frames.js';
import { makePdf } from './pdf.js';

export function makeMeasure(fontBytes) {
  const fk = fontkit.create(fontBytes); const upm = fk.unitsPerEm; const cache = new Map();
  return s => {
    let w = 0;
    for (const ch of s) {
      let a = cache.get(ch);
      if (a == null) { const g = fk.glyphForCodePoint(ch.codePointAt(0)); a = g && g.id ? g.advanceWidth / upm : 0.6; cache.set(ch, a); }
      w += a;
    }
    return w;
  };
}

const toAB = bytes => bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

// DWG files start with a version tag such as "AC1015" / "AC1032". Anything else (empty, truncated, renamed file)
// is rejected before parsing — otherwise the engine returns an empty drawing and a blank PDF page.
export function assertDwg(bytes) {
  const u = bytes instanceof ArrayBuffer ? new Uint8Array(bytes, 0, Math.min(6, bytes.byteLength)) : bytes.subarray(0, 6);
  if (u.length < 6 || !/^AC\d{4}$/.test(String.fromCharCode(...u))) throw new Error('DWG 파일이 아니거나 손상된 파일입니다');
}

// external references: BLOCK_HEADER with flag&4 → { blockName: savedPath }  (must run before dwg_free)
function xrefList(lib, data) {
  const xrefPaths = new Map();
  try {
    const n = lib.dwg_get_num_objects(data);
    for (let i = 0; i < n; i++) {
      const obj = lib.dwg_get_object(data, i); if (!obj) continue;
      if (lib.dwg_object_get_fixedtype(obj) !== Dwg_Object_Type.DWG_TYPE_BLOCK_HEADER) continue;
      const tio = lib.dwg_object_to_object_tio(obj);
      const fl = lib.dwg_dynapi_entity_value(tio, 'flag');
      if (!fl.success || !(fl.data & 4)) continue;
      const nm = lib.dwg_dynapi_entity_value(tio, 'name'); const p = lib.dwg_dynapi_entity_value(tio, 'xref_pname');
      if (nm.success) xrefPaths.set(nm.data, p.success ? p.data : '');
    }
  } catch { }
  return xrefPaths;
}

// cheap probe: only the external-reference list (no JS conversion of the drawing)
export function probeDwg(lib, bytes) {
  assertDwg(bytes);
  const data = lib.dwg_read_data(toAB(bytes), Dwg_File_Type.DWG);
  if (!data) throw new Error('DWG 파일을 읽지 못했습니다');
  const xrefPaths = xrefList(lib, data); lib.dwg_free(data);
  return xrefPaths;
}

// read DWG -> { db, xrefPaths: Map(blockName -> path), version }
export function readDwg(lib, bytes) {
  assertDwg(bytes);
  const data = lib.dwg_read_data(toAB(bytes), Dwg_File_Type.DWG);
  if (!data) throw new Error('DWG 파일을 읽지 못했습니다');
  let version = ''; try { version = lib.dwg_get_version_type(data)?.description || ''; } catch { }
  const xrefPaths = xrefList(lib, data);
  const db = lib.convert(data);
  lib.dwg_free(data);
  return { db, xrefPaths, version };
}

export const baseName = p => String(p || '').split(/[\\/]/).pop().replace(/\.dwg$/i, '');

// analyse: build scene + frame candidates.
//  xrefPacks: Map(blockName -> {items, base})  (preferred, low memory — see scene.packXref)
//  xrefs:     Map(blockName -> {ctx, base})    (legacy: whole parsed xref kept in memory)
export function analyse(db, { measure, xrefs, xrefPacks }) {
  const ctx = makeCtx(db, { measure, xrefs, xrefPacks });
  const { items, tops } = flatten(ctx);
  const info = findFrameGroups(tops);
  return { ctx, items, tops, info, missing: [...ctx.missingXrefs], skipped: ctx.stats.skipped };
}

export async function render(an, { key, fontBytes, paper, mode, title, onPage }) {
  const frames = framesFor(an.info, key ?? an.info.best);
  const bytes = await makePdf({ items: an.items, frames, title, fontBytes, paper, mode, onPage });
  return { bytes, pages: frames.length };
}
