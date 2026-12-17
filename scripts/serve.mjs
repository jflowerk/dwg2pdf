// 로컬 확인용 정적 서버: http://localhost:8080  (wasm MIME 지정) — 빌드 결과 폴더(docs/, OUT으로 변경 가능)를 서비스
import http from 'http'; import fs from 'fs'; import path from 'path';
const ROOT = path.resolve(process.env.OUT || 'docs');
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm', '.ttf': 'font/ttf' };
http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  const p = path.join(ROOT, u === '/' ? 'index.html' : u);
  if (!p.startsWith(ROOT + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r);
}).listen(8080, () => console.log(`http://localhost:8080  (${path.relative(process.cwd(), ROOT) || '.'}/)`));
