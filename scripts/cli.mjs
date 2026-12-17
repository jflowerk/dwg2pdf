// 서버/배치용 CLI:  node --max-old-space-size=6000 scripts/cli.mjs <DWG 또는 폴더> [--out 출력폴더] [--paper A3] [--mode mono|color] [--key B:블록명|EXTENTS|CLUSTER] [--no-xref]
// 같은 폴더(하위 포함)의 DWG를 외부참조 후보로 사용한다. 결과: <출력폴더>/<파일명>.pdf + <파일명>.json(진단)
import { LibreDwg } from '@mlightcad/libredwg-web';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { readDwg, analyse, render, makeMeasure, baseName } from '../src/convert.js';
import { packXref } from '../src/scene.js';

const args = process.argv.slice(2); const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const input = args.find(a => !a.startsWith('--') && !['--out', '--paper', '--mode', '--key'].includes(args[args.indexOf(a) - 1]));
if (!input) { console.error('사용법: node scripts/cli.mjs <DWG|폴더> [--out dir] [--paper A3] [--mode mono|color] [--key ...] [--no-xref]'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url));
const lib = await LibreDwg.create(path.join(here, '../node_modules/@mlightcad/libredwg-web/wasm'));
const fontBytes = fs.readFileSync(path.join(here, '../assets/Pretendard-Regular.ttf')); const measure = makeMeasure(fontBytes);
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const isDir = fs.statSync(input).isDirectory();
const pool = (isDir ? walk(input) : walk(path.dirname(input))).filter(f => /\.dwg$/i.test(f));
const targets = isDir ? pool.filter(f => !/^xr?[-_ ]/i.test(path.basename(f))) : [input];
const outDir = opt('--out', isDir ? path.join(input, 'PDF') : path.dirname(input)); fs.mkdirSync(outDir, { recursive: true });
const XREF_LIMIT = 90 * 1024 * 1024; const cache = new Map(); // file -> pack (flattened external reference)
const norm = s => String(s || '').normalize('NFC').toLowerCase().trim();
// external references are flattened once into light 'packs'; the parsed database is released right after
function packs(r, stack, rep) {
  const m = new Map(); if (args.includes('--no-xref')) return m;
  for (const [name, p] of r.xrefPaths) {
    const hit = pool.find(f => norm(baseName(f)) === norm(baseName(p))) || pool.find(f => norm(baseName(f)) === norm(name));
    if (!hit) { rep.missing.push({ name, path: baseName(p) }); continue; }
    if (stack.includes(hit)) continue;
    if (fs.statSync(hit).size > XREF_LIMIT) { rep.tooBig.push({ name, file: path.basename(hit) }); continue; }
    if (!cache.has(hit)) { const x = readDwg(lib, fs.readFileSync(hit)); cache.set(hit, packXref(x.db, { measure, xrefPacks: packs(x, [...stack, hit], rep) })); }
    m.set(name, cache.get(hit));
  }
  return m;
}
for (const f of targets) {
  const t0 = Date.now();
  try {
    const r = readDwg(lib, fs.readFileSync(f)); const rep = { missing: [], tooBig: [] };
    const an = analyse(r.db, { measure, xrefPacks: packs(r, [f], rep) });
    const key = opt('--key', an.info.best || 'EXTENTS');
    const out = await render(an, { key, fontBytes, paper: opt('--paper', 'A3'), mode: opt('--mode', 'mono'), title: baseName(f) });
    const o = path.join(outDir, baseName(f) + '.pdf'); fs.writeFileSync(o, out.bytes);
    const diag = { file: path.basename(f), version: r.version, pages: out.pages, key, groups: an.info.groups.slice(0, 8).map(g => ({ key: g.key, label: g.label, count: g.frames.length, cover: +g.cover.toFixed(3) })), missingXrefs: rep.missing, tooBigXrefs: rep.tooBig, skippedEntities: an.skipped, seconds: (Date.now() - t0) / 1000 };
    fs.writeFileSync(path.join(outDir, baseName(f) + '.json'), JSON.stringify(diag, null, 2));
    console.log(`OK  ${path.basename(f)} → ${out.pages}쪽 (${key}) ${diag.seconds}s${rep.missing.length ? ' · 외부참조 누락 ' + rep.missing.map(x => x.name).join(', ') : ''}`);
  } catch (e) { console.log(`ERR ${path.basename(f)}: ${e.message}`); }
}
