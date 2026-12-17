// One job per worker: the page starts a fresh worker for every step and terminates it afterwards,
// so the WebAssembly heap (which never shrinks) is returned to the OS after each file.
// Jobs:
//   probe   {file}                    → {type:'probe', xrefs:[{name,path}]}
//   pack    {file, packs}             → {type:'pack', pack:{items, base, missing}}       (external reference, flattened)
//   convert {file, packs|null, key, opts} → {type:'needXrefs', xrefs} | {type:'done', pdf, ...}
import { LibreDwg, createModule } from '@mlightcad/libredwg-web';
import { readDwg, probeDwg, analyse, render, makeMeasure, baseName } from './convert.js';
import { packXref } from './scene.js';
import { makeDxf } from './dxf.js';

const post = (m, t) => self.postMessage(m, t || []);
const base = new URL('./', self.location.href).href;
let fontPromise = null;
const getFont = () => fontPromise || (fontPromise = fetch(base + 'Pretendard-Regular.ttf').then(r => { if (!r.ok) throw new Error('글꼴 파일을 불러오지 못했습니다'); return r.arrayBuffer(); }).then(b => new Uint8Array(b)));

async function getLib(wasmModule) {
  let inst;
  if (wasmModule) {
    inst = await createModule({
      print: () => { }, printErr: () => { },
      instantiateWasm(imports, done) { WebAssembly.instantiate(wasmModule, imports).then(i => done(i, wasmModule)); return {}; },
    });
  } else {
    const r = await fetch(base + 'libredwg-web.wasm'); if (!r.ok) throw new Error('엔진 파일을 불러오지 못했습니다');
    inst = await createModule({ wasmBinary: await r.arrayBuffer(), print: () => { }, printErr: () => { } });
  }
  return LibreDwg.createByWasmInstance(inst);
}
const toMap = o => new Map(Object.entries(o || {}));

self.onmessage = async ev => {
  const msg = ev.data;
  try {
    const lib = await getLib(msg.wasmModule);
    const bytes = new Uint8Array(await msg.file.arrayBuffer());

    if (msg.type === 'probe') {
      const x = probeDwg(lib, bytes);
      post({ type: 'probe', xrefs: [...x].map(([name, path]) => ({ name, path: baseName(path) })) });
      return;
    }

    const fontBytes = await getFont(); const measure = makeMeasure(fontBytes);

    if (msg.type === 'pack') {
      post({ type: 'progress', step: '외부참조 읽는 중' });
      const r = readDwg(lib, bytes);
      const pack = packXref(r.db, { measure, xrefPacks: toMap(msg.packs) });
      post({ type: 'pack', pack });
      return;
    }

    if (msg.type === 'convert') {
      const t0 = performance.now();
      post({ type: 'progress', step: 'DWG 읽는 중' });
      const r = readDwg(lib, bytes);
      if (msg.opts.xref && msg.packs == null && r.xrefPaths.size) {
        post({ type: 'needXrefs', xrefs: [...r.xrefPaths].map(([name, path]) => ({ name, path: baseName(path) })) });
        return;
      }
      post({ type: 'progress', step: '도곽 찾는 중' });
      const an = analyse(r.db, { measure, xrefPacks: toMap(msg.packs) });
      const key = msg.key || an.info.best || 'EXTENTS';
      const fmt = msg.opts.format || 'pdf'; const transfer = []; let pdf = null, pages = 0, dxf = null, dxfInfo = null;
      if (fmt !== 'dxf') {
        post({ type: 'progress', step: 'PDF 만드는 중' });
        const out = await render(an, { key, fontBytes, paper: msg.opts.paper, mode: msg.opts.mode, title: baseName(msg.file.name), onPage: (p, n) => post({ type: 'progress', step: `PDF 만드는 중 ${p}/${n}쪽` }) });
        pdf = out.bytes.buffer.slice(out.bytes.byteOffset, out.bytes.byteOffset + out.bytes.byteLength); pages = out.pages; transfer.push(pdf);
      }
      if (fmt !== 'pdf') {
        post({ type: 'progress', step: 'DXF 만드는 중' });
        const d = makeDxf(an.items, { title: baseName(msg.file.name), onProgress: (a, b) => post({ type: 'progress', step: `DXF 만드는 중 ${Math.round(a / b * 100)}%` }) });
        an.items.length = 0; // release drawing items before handing the chunks over
        dxf = d.chunks.map(c => c.buffer.byteLength === c.byteLength ? c.buffer : c.slice().buffer); transfer.push(...dxf);
        dxfInfo = { layers: d.layers, entities: d.entities, bytes: d.bytes };
      }
      if (!pages) pages = (an.info.groups.find(g => g.key === key) || { frames: [1] }).frames.length;
      post({
        type: 'done', pdf, dxf, dxfInfo, pages, key,
        groups: an.info.groups.slice(0, 8).map(g => ({ key: g.key, label: g.label, count: g.frames.length })),
        xrefNames: [...r.xrefPaths].map(([name, path]) => ({ name, path: baseName(path) })),
        version: r.version, ms: Math.round(performance.now() - t0),
      }, transfer);
    }
  } catch (e) {
    post({ type: 'error', message: String(e && e.message || e) });
  }
};
