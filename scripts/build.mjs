// 브라우저용 산출물 생성: web/ + src/ → docs/  (저장소에는 올리지 않음. main 푸시 시 GitHub Actions가 빌드·배포 — .github/workflows/pages.yml)
//   docs/index.html, worker.js, Pretendard-Regular.ttf, libredwg-web.wasm(통파일) + libredwg-web.wasm.part0~3(3.5MB 조각), .nojekyll
// index.html은 통파일을 먼저 찾고, 없으면 조각을 받아 합친다. GitHub 웹 업로드 등 파일 크기 제한이 있는 곳은 조각만 올리면 된다.
// 출력 폴더를 바꾸려면: OUT=dist npm run build  (워크허브 등 다른 곳에 배치할 때)
import { build } from 'esbuild';
import fs from 'fs';
const OUT = process.env.OUT || 'docs';
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
await build({ entryPoints: ['src/worker.js'], bundle: true, format: 'esm', platform: 'browser', external: ['node:*'], minify: true, outfile: `${OUT}/worker.js` });
const wasm = fs.readFileSync('node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm');
fs.writeFileSync(`${OUT}/libredwg-web.wasm`, wasm);
const PART = 3500000; const n = Math.ceil(wasm.length / PART);
for (let i = 0; i < n; i++) fs.writeFileSync(`${OUT}/libredwg-web.wasm.part${i}`, wasm.subarray(i * PART, (i + 1) * PART));
const html = fs.readFileSync('web/index.html', 'utf8');
if (!html.includes(`const WASM_PARTS = ${n};`)) console.warn(`경고: web/index.html의 WASM_PARTS 값을 ${n}으로 맞추세요`);
fs.writeFileSync(`${OUT}/index.html`, html);
fs.copyFileSync('assets/Pretendard-Regular.ttf', `${OUT}/Pretendard-Regular.ttf`);
fs.writeFileSync(`${OUT}/.nojekyll`, ''); // GitHub Pages: Jekyll 처리 건너뛰고 파일 그대로 배포
console.log(`${OUT}/ ready:`, fs.readdirSync(OUT).filter(f => !f.startsWith('.')).map(f => `${f} ${(fs.statSync(`${OUT}/` + f).size / 1e6).toFixed(1)}MB`).join(', '));
