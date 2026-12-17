# DWG 도곽 PDF 변환기 — 워크허브 탑재 인계서

> 작성: 2026-10-26 · v1.2 2026-11-04(외부참조 저메모리·XCLIP) · v1.3 2026-12-07(DXF 출력) · v1.4 2026-12-18(DXF 저메모리 기록·GitHub Pages 배포) · v1.5 2026-12-18(저장소 정리: 원본 관리 + GitHub Actions 자동 배포) · **v1.6 2026-12-18(PC UX 1차 개선)** · 전략기획실 · 원본 프로토타입: claude.ai 아티팩트 "DWG 도곽 PDF 변환기"
> 이 폴더 하나에 **동작이 검증된 소스 전체 + 빌드/실행 스크립트 + 이 인계서**가 들어 있다.
> 워크허브(Claude Code) 작업자는 이 문서의 **§9 함정**을 먼저 읽고 시작할 것. 대부분의 시행착오는 이미 해결해 두었다.

---

## 0. 한 줄 요약

폴더(또는 DWG 여러 개)를 받아 **모형 공간의 도곽 하나 = PDF 한 쪽**, **DWG 1개 = PDF 1개(여러 쪽)** 로 변환한다. PDF 안의 글자는 **검색·추출 가능한 텍스트**(도면검토 스킬이 `pdftotext`로 바로 읽음)로 들어간다.
변환은 **사용자 브라우저(Web Worker + WebAssembly) 안에서만** 처리하며, 같은 코드가 **Node.js에서도 그대로** 돈다(서버 배치용 CLI 포함).
**AI 토큰·외부 API 호출 없음.** 순수 규칙 기반 프로그램이다.
**운영 방식 확정: 방안 A(PC 변환) + 네이버클라우드 정적 배포**(§6-5). 사용자 수 제한 불필요.

**현재 운영 주소 (2026-12-18)**
- 외부·사내 공용(로그인 없음, 저장 가능): **https://jflowerk.github.io/dwg2pdf/** — 저장소 `jflowerk/dwg2pdf`(공개), `main` 푸시 시 GitHub Actions 자동 배포 (§6-6)
- 사내용(전인CM 조직 계정만 저장 가능): claude.ai 아티팩트 "DWG 도곽 PDF 변환기"
- **두 곳은 연동되지 않는 별개 사본.** 수정 시 둘 다 갱신해야 함. GitHub 쪽으로 일원화 검토 중.

---

## 1. 폴더 구성

```
dwg2pdf/
├─ HANDOFF.md              ← 이 문서
├─ package.json            ← 의존성 버전 고정(정확한 버전, ^ 없음) + package-lock.json
├─ src/                    ← 변환 엔진 (브라우저·Node 공용 ES 모듈)
│  ├─ convert.js           ← 진입 API: readDwg / analyse / render / makeMeasure / baseName
│  ├─ scene.js             ← DWG DB → 평면 도형 목록(선·채움·해치·문자) 변환, 블록/외부참조 전개
│  ├─ frames.js            ← 도곽 자동 인식, 빈 공간 기준 분할, 쪽 순서 정렬
│  ├─ pdf.js               ← 벡터 PDF 생성(쪽 단위 클리핑, 선굵기·색 규칙, 한글 텍스트 임베드)
│  ├─ fontfix.js           ← fontkit 서브셋 버그 패치 (필수! §9-1)
│  ├─ aci.js               ← AutoCAD 색상 인덱스(ACI 0~256) → RGB 표
│  ├─ dxf.js               ← DXF(R12) 출력 makeDxf (F16)
│  └─ worker.js            ← 브라우저 Web Worker 진입점(메시지 프로토콜 §5)
├─ web/index.html          ← 단독 실행 화면(완전한 HTML 문서). 워크허브 화면 설계 기준
├─ assets/Pretendard-Regular.ttf  ← PDF에 서브셋 임베드할 한글 글꼴(OFL)
├─ scripts/
│  ├─ build.mjs            ← docs/ 생성 (worker 번들 + wasm 통파일·조각 + 글꼴 + index.html + .nojekyll). OUT=dist 로 출력 폴더 변경 가능
│  ├─ serve.mjs            ← 로컬 확인용 정적 서버(:8080, docs/ 서비스, wasm MIME 지정)
│  └─ cli.mjs              ← Node 배치 변환 CLI (서버 탑재 시 그대로 사용 가능)
├─ .github/workflows/pages.yml ← main 푸시 → npm ci → npm run build → Pages 배포 (자동)
└─ docs/                   ← 빌드 결과(로컬 확인용, 저장소에 올리지 않음 — .gitignore)
```

빠른 확인:
```bash
npm install
npm run build          # docs/ 생성: index.html, worker.js(1.6MB), libredwg-web.wasm(10.8MB)+조각 4개, Pretendard-Regular.ttf(2.7MB)
npm run serve          # http://localhost:8080 → 폴더 선택 → 변환 → ZIP 저장
npm run convert -- "<DWG 또는 폴더>" --out "<출력폴더>"   # Node 배치 변환 (+ 파일별 진단 JSON)
```

---

## 2. 기능 요구사항 (구현 완료 · 검증 완료)

| ID | 요구사항 | 구현 위치 |
|---|---|---|
| F1 | 폴더 선택(하위 폴더 포함) · 다중 파일 선택 · 폴더 드래그앤드롭 | web/index.html |
| F2 | 모형 공간 도곽 자동 인식 → 도곽마다 PDF 1쪽 | frames.js `findFrameGroups` |
| F3 | DWG 1개 = PDF 1개(여러 쪽). 쪽 순서: 위→아래 행, 행 안에서 왼→오 | frames.js `orderFrames` |
| F4 | 도곽 못 찾으면 **빈 공간 기준으로 떨어진 도면 덩어리**마다 1쪽, 그것도 없으면 도면 전체 1쪽 | frames.js `clusterSheets` |
| F5 | 파일별로 도곽 기준을 바꿔 재변환(드롭다운: 후보 그룹 + "도면 전체를 한 쪽으로") | index.html / worker `key` |
| F6 | PDF 텍스트 검색·추출 가능(한글 포함, ToUnicode) | pdf.js + fontfix.js |
| F7 | 외부참조(XREF): 같은 선택 폴더에서 파일명으로 자동 매칭해 합침. 못 찾으면 경고 + 대체 파일 수동 지정. 외부참조는 **별도 엔진에서 1개씩 읽어 경량 도형 묶음(pack)으로 변환 후 엔진 종료**(§3, §9-16) | index.html `getPack`, scene.js `packXref` |
| F7-1 | **XCLIP(외부참조·블록 잘라내기) 반영** — 잘린 영역만 그리고 PDF 클리핑 | scene.js `xclipOf`, pdf.js `Cq/CQ` |
| F7-2 | 외부참조 pack 캐시: 세션 메모리(최대 6개) + 브라우저 IndexedDB(`dwg2pdf-xref`, 7일, 400MB 미만만) | index.html `idb` |
| F7-3 | 외부참조 합친 변환이 실패(메모리)하면 **외부참조 없이 자동 재시도** + "외부참조를 빼고 변환함" 표시 | index.html `convert` |
| F8 | 90MB 초과 외부참조는 합치지 않고 경고 | worker.js `XREF_LIMIT` |
| F9 | `X-`/`XR-`/`x_`/`xr_`로 시작하는 파일은 외부참조 배경으로 보고 일괄 변환에서 제외(행에서 "따로 변환" 가능) | index.html `/^xr?[-_ ]/i` |
| F10 | 용지 A4/A3(기본)/A2/A1, 선 색상 흑백(기본)/도면색 | pdf.js `PAPERS`, `col()` |
| F11 | 흑백 모드에서 회색 계열 선(건축 배경 등)은 연회색 유지 → 설비 내용이 묻히지 않음 | pdf.js `col()` |
| F12 | 한 쪽에 여러 장이 축소돼 들어가면 선굵기를 같은 비율로 가늘게(헤어라인까지) | pdf.js `k`, `hair()` |
| F13 | 개별 PDF 저장, 전체 ZIP 저장(UTF-8 파일명, 폴더 구조 유지) | index.html `makeZip` |
| F14 | 진행 상태 표시(DWG 읽는 중 → 외부참조 → 도곽 찾는 중 → PDF n/m쪽), 소요 시간 | worker progress 메시지 |
| F16 | **DXF 출력(AI 분석용)**: 출력 형식 PDF / DXF / PDF+DXF 선택. **DXF는 4MB 바이트 조각에 바로 기록**(큰 문자열 미생성)해 Blob으로 넘김, 좌표 소수 3자리. **PDF+DXF는 Worker를 두 번 따로 띄워** 한 번에 결과 하나만 메모리에 둠(v1.4). 블록·외부참조를 분해한 실제 좌표, 레이어 이름·색(ACI 근사)·문자 유지, XCLIP 반영. AutoCAD R12(AC1009) ASCII, `$DWGCODEPAGE=ANSI_949`로 한글을 CP949 바이트로 기록(브라우저 TextDecoder('euc-kr')로 역변환표 생성), CP949 밖 문자는 `\U+XXXX`. 원·호는 폴리라인, 해치는 경계선만, 외부참조 레이어는 `외부참조명$0$레이어` | src/dxf.js `makeDxf`, worker `opts.format` |
| F15 | 변환은 Worker에서 순차 처리(한 번에 1파일) — UI 멈춤 없음. **작업(probe/pack/convert)마다 새 Worker를 띄우고 끝나면 종료** → 엔진 메모리 매번 회수 | index.html `job()`, `next()` |

---

## 3. 아키텍처

```
[브라우저 메인 스레드: index.html]  ← 오케스트레이터
   getModule(): libredwg-web.wasm을 한 번만 WebAssembly.compile → 모든 Worker에 Module 전달(재컴파일 없음)
   job(msg): 작업 1건마다 새 Worker 생성 → 결과 수신 즉시 terminate()  (WASM 힙은 줄지 않으므로 '작업 단위 폐기'가 메모리 회수 수단)

   파일 1개 변환 흐름(convert):
   ① job{convert, packs:null}  → 외부참조가 없으면 그대로 완료(PDF)
                               → 있으면 {needXrefs:[{name,path}]} 반환하고 종료(무거운 변환 전 단계에서 멈춤)
   ② 각 외부참조마다 getPack(): 메모리 캐시 → IndexedDB 캐시 → 없으면
        job{probe}(중첩 외부참조 목록만, 가벼움) → 중첩 것부터 재귀 getPack → job{pack, packs:중첩}
        → pack = {items(경량 도형), base, missing}  ※ 원본 파싱 DB는 그 Worker와 함께 폐기
   ③ job{convert, packs:{이름:pack}} → PDF
      실패(메모리 등) 시 job{convert, packs:{}}로 외부참조 없이 재시도 + 표시
   → 메모리 최대치 = '가장 큰 파일 하나' (예전: 본 도면+외부참조 전부의 합)

[Worker: worker.js (ESM 번들, 1회용)]
   createModule({instantiateWasm: 전달받은 Module 사용}) → LibreDwg.createByWasmInstance()
   probe:   probeDwg(lib, bytes)             → 외부참조 목록 (lib.convert 생략)
   pack:    readDwg → packXref(db, {xrefPacks}) → items
   convert: readDwg → analyse(db,{xrefPacks}) → render → PDF(ArrayBuffer, transfer)
```

Node(서버)에서는 `scripts/cli.mjs`가 같은 엔진 함수를 호출한다(외부참조도 pack 방식, 프로세스 내 캐시). **엔진 코드는 브라우저/Node 구분 없음.**

---

## 4. 의존성 · 라이선스 (버전 정확히 고정할 것)

| 패키지 | 버전 | 용도 | 라이선스 |
|---|---|---|---|
| @mlightcad/libredwg-web | **0.8.2** | DWG 해석(LibreDWG → WASM) | **GPL-3.0** |
| pdf-lib | 1.17.1 | PDF 생성 | MIT |
| @pdf-lib/fontkit | 1.1.1 | 글꼴 서브셋 | MIT |
| esbuild (dev) | 0.28.2 | worker 번들 | MIT |
| Pretendard-Regular.ttf | 1.3.9 | PDF 한글 글꼴 | OFL-1.1 |

- 확인된 실행 환경: Node 22.x, Chromium 계열(크롬·엣지) 최신.
- ⚠ **GPL-3.0**: 사내 직원용 시스템으로만 쓰면 일반적으로 문제없음. 워크허브/지음(JIEUM)을 **외부 고객사에 제공·판매**하면 소스 공개 의무가 생길 수 있음 → 그 전에 법률 검토, 또는 상용 엔진(ODA Drawings SDK 등)으로 `readDwg` 계층만 교체(§6-4 인터페이스 유지).

---

## 5. 모듈 API · 데이터 구조

### 5-1. convert.js
```js
makeMeasure(fontBytes) → (str) => 폭(em 단위)      // 문자 정렬·MTEXT 줄바꿈용
readDwg(lib, bytes)   → { db, xrefPaths: Map<블록명, 저장경로>, version }
probeDwg(lib, bytes)  → Map<블록명, 저장경로>   // 외부참조 목록만(가벼움, convert 생략)
analyse(db, { measure, xrefPacks: Map<블록명,{items, base}> })   // (구버전 xrefs:{ctx,base}도 호환)
                      → { ctx, items, tops, info:{groups, best, extents}, missing:[블록명], skipped:{엔티티타입:개수} }
render(an, { key, fontBytes, paper:'A3', mode:'mono'|'color', title, onPage(p,n) })
                      → { bytes: Uint8Array(PDF), pages }
baseName(path)        → 확장자(.dwg) 뺀 파일명
// scene.js
packXref(db, { measure, xrefPacks }) → { items, base: INSBASE, missing }   // 외부참조 1개를 자기 좌표계로 평면화
xformItem(item, M)    → 변환행렬 M을 적용한 새 도형(배치용)
```
`key` 값: `'B:<블록명>'`(블록 도곽) · `'R:<레이어명>'`(사각형 도곽) · `'CLUSTER'`(빈 공간 분할) · `'EXTENTS'`(전체 1쪽). 생략 시 `info.best`.

### 5-2. scene.js — 도형 목록(items, 그리는 순서 유지)
| k | 의미 | 필드 |
|---|---|---|
| `S` | 선/폴리라인 | `pts:Float64Array[x,y,…]`, `closed`, `lw`(mm, 0=기본), `wW`(폴리라인 폭, 월드단위), `c:[r,g,b]`, `lt:{pat,ms}|null`, `bb` |
| `F` | 채움(솔리드 해치·SOLID·WIPEOUT) | `paths:[Float64Array]`, `c`, `white`, `light`(패턴 과다로 대체된 연한 채움), `grad`, `bb` |
| `H` | 패턴 해치 | `paths`(경계, even-odd 클립), `segs:Float64Array[x1,y1,x2,y2,…]`, `c`, `bb` |
| `T` | 문자 | `s`(문자열), `m:[a,b,c,d,e,f]`(문자공간 em → 월드 변환행렬), `c`, `bb` |
| `Cq` / `CQ` | XCLIP 클립 그룹 시작/끝(중첩 가능) | `Cq.paths:[다각형]`, `bb`(클립 범위) / `CQ.bb` — PDF에서 `q … W n` / `Q` |

`tops`(모형 공간 최상위 객체 1개당 1개): `{type, name, layer, bb(블록은 '견고한' 경계), fullBb, n(생성 도형 수), closedRect}` → 도곽 인식 입력.

지원 엔티티: LINE, LWPOLYLINE(벌지·폭), POLYLINE2D/3D, CIRCLE, ARC, ELLIPSE, SPLINE(de Boor, 가중치), SOLID/TRACE, 3DFACE(외곽), HATCH(솔리드/패턴/그라데이션), WIPEOUT, TEXT, MTEXT(서식코드 제거·폭 줄바꿈), ATTRIB/ATTDEF, DIMENSION(*D 블록 전개), LEADER, MULTILEADER(문자+지시선), INSERT(MINSERT 배열·OCS 미러·중첩 12단계), 외부참조.
미지원(의도적 제외): POINT, VIEWPORT, XLINE/RAY, IMAGE(래스터), OLE, 배치(Paper space) 탭 내용.

### 5-3. frames.js — 도곽 인식 알고리즘 (임계값 그대로 유지 권장)
1. **견고한 범위(extents)**: 최상위 객체 중심점의 0.5~99.5 백분위 ±5% 안에 있는 것만으로 범위 계산(멀리 떨어진 잔여 객체 무시).
2. **후보 수집**: 최상위 INSERT(블록 단위 그룹 `B:이름`) 또는 닫힌 직사각형 LWPOLYLINE(레이어 단위 그룹 `R:레이어`) 중
   - 짧은 변 ≥ 범위 긴 변의 0.4%, 장단비 ≤ 3.2
   - **A계열 비율(√2 ±6%)** 이면 무조건 후보
   - 아니면 **같은 크기(±3%)가 2개 이상 반복**될 때만 후보(`relaxed`)
3. 같은 그룹 내 **중첩 제거**(큰 것부터, 중심이 이미 채택된 틀 안이면 버림).
4. 각 틀이 감싸는 최상위 객체 수 `n` 계산, `n ≥ 3`만 유지. 그룹 점수 = Σn(이름에 도곽/도각/form/frame/border/title/sheet/box/양식 포함 시 ×1.5), `cover = Σn / 전체 객체 수`.
5. **best** = 점수순으로 `cover ≥ 0.3`(relaxed는 `≥ 0.6`)인 첫 그룹. 없으면 `CLUSTER`(덩어리 ≥2개일 때) → 없으면 `EXTENTS`.
6. **CLUSTER**: 범위 긴 변을 320칸 격자로 래스터화(범위의 45% 넘는 거대 객체 제외) → 2칸 팽창 → 4방향 연결 성분 → 객체 수 ≥ max(5, 1%) & 면적 ≥ 최대 덩어리의 4% → 각 덩어리 1.5% 여백.
7. **쪽 순서**: 틀 높이 중앙값의 50%를 허용오차로 같은 행 묶기 → 행은 위→아래, 행 안은 왼→오.

### 5-4. pdf.js — 출력 규칙
- 용지(mm): A4 297×210, A3 420×297, A2 594×420, A1 841×594, A0 1189×841. 도곽 방향 따라 가로/세로 자동, 여백 4mm, 비율 유지 맞춤, 쪽마다 도곽 사각형으로 **클리핑**.
- 기본 선굵기 ≈ 0.11mm(A3). 엔티티/레이어 선가중치(1/100mm)는 A1 기준으로 보고 `용지폭/841` 배율.
- **밀도 보정 `k`**: 쪽 안 문자높이 중앙값(mm, 종이 기준)/(2.5mm×용지배율×1.4)를 0.03~1로 제한해 선굵기에 곱함. 0.05mm 미만은 헤어라인(0).
- 색(흑백 모드): 선·문자 = 검정. 단 **회색 계열(R,G,B 차 <14, 밝기 0.25~0.97)은 0.6 회색**. 채움 = 밝기×0.9(최대 0.92), 흰색은 흰색(와이프아웃).
- 색(컬러 모드): 원색 사용, 밝기 >0.8인 선은 0.6배로 어둡게(흰 종이 대비).
- 선종류: LTYPE 패턴 × LTSCALE × 엔티티 축척 × 블록 축척 → PDF 대시 배열(0.3pt 미만은 0.3pt). 패턴 총길이가 너무 짧거나 쪽보다 길면 실선.
- 패턴 해치: 경계로 even-odd 클립 후 정의선 생성. 1개 해치당 정의선 6,000개/선분 40만 개 초과 시 연회색 채움으로 대체.
- 문자: em = 문자높이 × 1.1(한글 글리프 높이 ≈ 문자높이), 폭계수·기울기·회전·미러(생성플래그) 반영. 정렬(중앙/오른쪽/중간/맞춤/정렬)은 글꼴 폭 측정으로 계산.
- 글꼴: Pretendard 서브셋 임베드(쪽당이 아니라 문서당 1회). 콘텐츠 스트림은 직접 작성 후 Flate 압축.

---

## 6. 워크허브 탑재 방안

### 6-1. 방안 A — 정적 도구로 탑재 (권장 1단계, 반나절)
1. `OUT=dist npm run build`(또는 그냥 `npm run build` 후 `docs/`) → 빌드 결과 파일을 워크허브 정적 경로에 배치. 예(Next.js): `public/tools/dwg2pdf/`.
2. 메뉴에서 `/tools/dwg2pdf/index.html` 링크 또는 페이지 안 `<iframe>`.
3. 서버 설정 확인:
   - `.wasm` → `Content-Type: application/wasm` (지금 코드는 `wasmBinary`로 넘기므로 MIME가 틀려도 동작은 함. 그래도 지정 권장)
   - CSP를 쓴다면: `worker-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self'`, (화면 글꼴) `style-src fonts.googleapis.com`, `font-src fonts.gstatic.com`
   - Module Worker 사용(`new Worker(url, {type:'module'})`) → 크롬/엣지/최신 사파리 OK.
4. `index.html`의 저장 로직은 claude.ai 전용 `window.claude.use('downloads')`가 없으면 자동으로 일반 다운로드(`<a download>`)로 동작함. 워크허브에서는 claude 관련 코드 블록(`dlReady`)을 지워도 됨.

### 6-2. 방안 B — 워크허브 화면으로 통합 (1~2일)
- `src/`를 워크허브 소스(예: `lib/dwg2pdf/`)로 복사, `worker.js`를 번들러가 워커로 빌드하도록 설정:
  - Next.js/Webpack 5: `new Worker(new URL('../lib/dwg2pdf/worker.js', import.meta.url), { type: 'module' })`
  - Vite: 동일 구문 지원.
  - wasm·ttf는 `public/`에 두고 worker의 `init()`에서 `fetch('/tools/dwg2pdf/…')` 경로로 수정(현재는 worker 파일 기준 상대경로 `./`).
- `@mlightcad/libredwg-web` 번들 시 **`node:*` 모듈을 external 처리**(§9-9).
- 화면은 `web/index.html`의 구성·문구·상태를 워크허브 컴포넌트로 옮김(§7).
- 권장 추가: 변환 이력 테이블(사용자, 현장, 파일명, 쪽수, 도곽 기준, 누락 외부참조, 소요시간). 도면 파일 자체는 서버로 보내지 않는 원칙 유지.

### 6-3. 방안 C — 서버 자동 변환 (현장 업로드 → PDF 저장 → 도면검토 연계)
- `scripts/cli.mjs`의 로직을 작업 큐(예: BullMQ/단순 DB 큐) 워커로 감싸 사용. 입력 DWG 경로 + 같은 폴더 DWG 목록(외부참조 후보) → PDF + 진단 JSON 출력.
- **메모리**: 70MB급 DWG 처리 시 RSS 최대 약 4.7GB. 동시 처리 1건, `--max-old-space-size=6000`, 워커 프로세스는 N건마다 재시작(WASM 메모리는 줄지 않음 §9-10). 150MB DWG는 7GB 머신에서 메모리 부족으로 실패 → 업로드 상한(예: 100MB) 두고 초과 시 "PC에서 변환" 안내.
- 진단 JSON의 `missingXrefs`, `groups`, `pages`를 그대로 화면에 노출하면 사용자가 재변환 판단 가능.

**서버 변환 시 동시성 설계(필수)** — 제한 대상은 '사용자 수'가 아니라 '동시 작업 수'.
- 작업 대기열: 누구나 바로 맡기고, 서버는 감당 가능한 수만 동시 처리. **동시 처리 수 ≈ 서버 메모리 ÷ 6GB**(예: 16GB → 2건).
- 화면: "대기 n번째 · 예상 m분" 표시, 완료 시 알림(사용자는 화면을 떠나도 됨).
- 공정성: 사용자별 라운드로빈 처리 또는 1인당 동시 대기 상한(예: 10건) — 한 사람이 50개 올려도 다른 사람이 막히지 않게.
- 안전장치: 파일 크기 상한 100MB, 1건당 제한 시간 5분, 실패·시간초과 시 해당 작업 프로세스 재시작(WASM 메모리 정리), N건마다 정기 재시작.

### 6-4. 엔진 교체 가능 지점
`readDwg(lib, bytes)`가 `DwgDatabase`(libredwg-web의 `convert()` 결과 형태)를 반환하기만 하면 나머지는 그대로 동작. 상용 엔진으로 바꿀 때 이 함수만 어댑터로 교체.

### 6-5. 운영 방식 결정: **방안 A(PC 변환) + 네이버클라우드 정적 배포** ✅ 확정

**결정**: 워크허브 탑재 및 이후 네이버클라우드(NCP) 이전 후에도 **방안 A로 운영**한다. 서버 변환(C)은 "PC에서 실패한 큰 파일"이 실제로 자주 발생할 때 **큰 파일만** 서버 대기열로 넘기는 혼합 방식으로 추가 검토한다.

**근거 — A가 더 안정적인 이유**
| 항목 | 방안 A (PC 변환) | 방안 C (서버 변환) |
|---|---|---|
| 서버 역할 | 정적 파일 4개(≈15MB) 전달만 | DWG 해석·PDF 생성(1건 최대 4~5GB) |
| 동시 사용자 증가 | 각자 PC가 계산 → 서버 부하 거의 불변 | 동시 작업 수만큼 메모리 필요, 대기열 필수 |
| 장애 영향 | 큰 도면 실패는 그 사용자 PC에 국한 | 서버 메모리 고갈 시 워크허브 전체에 영향 가능 |
| 서버 부품 | 없음(정적 호스팅) | 작업 큐·워커 프로세스·재시작 관리 |
| 도면 보안 | **도면이 사용자 PC 밖으로 나가지 않음**(회사 서버에도 미저장) | 서버 업로드·보관 정책 필요 |
| 사용자 제한 | **불필요**(공유 자원 없음) | 동시 작업 수 제한 필요(§6-3) |

**NCP 배포 체크리스트**
1. **HTTPS 필수** — Module Worker·WASM은 보안 컨텍스트(HTTPS, 또는 localhost)에서만 동작.
2. **정적 호스팅** — 워크허브 서버의 정적 경로 또는 **Object Storage + CDN+** 에 빌드 결과(`docs/`, 또는 `OUT=dist`) 파일 배치.
3. **캐시** — `libredwg-web.wasm`, `worker.js`, 글꼴은 거의 안 바뀜 → 파일명에 버전(예: `worker.1.1.0.js`) 붙이고 `Cache-Control: public, max-age=31536000, immutable`. `index.html`(또는 워크허브 페이지)은 짧게 캐시.
4. **MIME** — `.wasm` → `application/wasm`, `.ttf` → `font/ttf`, `.js` → `text/javascript`.
5. **CSP(쓰는 경우)** — `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, `connect-src 'self'`(CDN 사용 시 CDN 도메인 추가).
6. **외부 글꼴 제거** — `web/index.html`의 Google Fonts(IBM Plex Sans KR / Mono) 링크를 삭제하고 워크허브 공통 글꼴 또는 자체 호스팅 글꼴 사용(사내망 외부 차단 대비). 기능에는 영향 없음.
7. **트래픽** — 신규 사용자 1인당 최초 ≈15MB, 이후 캐시. 100명 최초 접속 ≈1.5GB 수준.
8. **교육 등 동시 최초 접속** — 수십 명이 한꺼번에 처음 열면 사내 회선에서 첫 로딩이 느릴 수 있음 → 사전 1회 접속 안내.

**A 방식 보완 기능(권장)**
- **사전 경고**: 변환 전 파일 크기 확인, 70MB 초과 시 "이 PC에서 실패할 수 있음" 안내(WASM 메모리 한도 4GB는 PC 사양과 무관).
- **사용 기록(요약만 전송)**: 변환 완료/실패 시 워크허브 API로 요약만 기록 — `{사용자, 현장(선택), 파일명, 파일크기, 쪽수, 도곽기준, 누락외부참조, 소요시간, 결과(성공/실패), 실패사유}`. **도면 파일·PDF는 전송하지 않음.** 이 기록의 '실패(크기 초과)' 건수가 서버 변환(C) 도입 판단 지표.
- **메모리 정리**: v1.2부터 작업마다 Worker를 새로 띄우고 종료하는 방식이 기본(§3). 별도 옵션 불필요.

### 6-6. GitHub Pages 배포 (v1.5, 자동 배포)
- 저장소: `jflowerk/dwg2pdf` (공개 — 무료 Pages 조건. 도면은 사용자 PC에서만 처리되므로 코드 공개는 무방, GPL 조건에도 부합)
- **배포 방식: 원본만 커밋·푸시하면 끝.** `main`에 푸시되면 `.github/workflows/pages.yml`이 `npm ci` → `npm run build` → `docs/` 업로드 → Pages 배포를 자동으로 한다(1~2분). 진행 상황은 저장소 **Actions** 탭 "Pages 배포".
- 저장소 설정(최초 1회): Settings → Pages → Build and deployment → Source: **GitHub Actions**
  - v1.4까지는 Deploy from a branch → `main` / `(root)`(빌드 결과를 직접 커밋)였다.
- `docs/`는 빌드 결과라 저장소에 올리지 않는다(.gitignore). 로컬 확인: `npm run build && npm run serve`.
- 빌드 결과: `index.html`, `worker.js`, `Pretendard-Regular.ttf`, `libredwg-web.wasm`(통파일 10.8MB), `libredwg-web.wasm.part0~3`(3.5MB 조각), `.nojekyll`
  - `index.html`의 `fetchWasm()`이 통파일을 먼저 시도하고, 없으면 `WASM_PARTS`개 조각을 받아 합친 뒤 `WebAssembly.compile`. 조각은 파일 크기 제한이 있는 다른 호스팅용 예비.
  - 조각 수가 바뀌면 `web/index.html`의 `WASM_PARTS`를 맞출 것(빌드가 경고).
- 재현성: v1.5 정리 시 `npm ci && npm run build` 결과가 v1.4 배포 파일(`index.html`, `worker.js`, 글꼴, 조각 4개)과 **바이트 단위로 동일**함을 확인.

---

## 7. 화면(UI) 명세 — web/index.html 기준

- 상단: 제목 "DWG 도곽 PDF 변환기" + 설명 1문단(브라우저 안에서만 처리됨을 명시).
- 입력 상자: [폴더 선택](주 버튼, `webkitdirectory`) [DWG 파일 선택](`.dwg`, 다중) + 드래그앤드롭(폴더 재귀 읽기). 하위 폴더 포함, 경로는 `webkitRelativePath`.
- 설정 줄: 용지(A3 기본/A2/A1/A4), 선 색상(흑백·배경 회색(기본)/도면 색상 그대로), [✓] 외부참조 합치기, [변환 시작].
- 목록 표(열): DWG 파일(이름+상위경로+진행단계+경고) · 크기 · 상태 · 쪽수 · 도곽 기준(드롭다운) · [PDF 저장]
  - 상태 칩: 대기 / 변환 중 / 완료 / 완료·확인 필요(외부참조 누락·도곽 없음) / 실패 / 건너뜀(XR 파일, [따로 변환] 버튼)
  - 경고 상자: "외부참조를 찾지 못함 — <블록명>(<원래 파일명>.dwg)" + 같은 폴더 DWG 목록 드롭다운 → 고르면 그 파일만 재변환
  - "외부참조가 너무 큼 — 90MB 초과, 해당 부분 비어 있을 수 있음"
  - "도곽을 찾지 못함 — 도면 전체를 한 쪽으로 만들었습니다"
  - 도곽 기준 변경 → 그 파일만 재변환
- 요약 줄: "DWG n개 · 변환 완료 m개" + [PDF 전체를 ZIP으로 저장](압축 없음 저장 방식, UTF-8 플래그 0x0800)
- 하단 안내: 도곽 인식 방식, 큰 파일 주의(크롬/엣지), 미지원 항목(래스터·OLE·배치 탭).
- 파일 선택 전에는 예시 행 2개(“예시” 태그) 표시.

---

## 8. Worker 메시지 프로토콜 (작업 1건 = Worker 1개)

모든 요청에 공통으로 `wasmModule`(메인에서 컴파일한 `WebAssembly.Module`, 없으면 Worker가 직접 fetch)과 `file`(File 객체)을 넣는다.

| 요청 type | 추가 필드 | 응답 |
|---|---|---|
| `probe` | — | `{type:'probe', xrefs:[{name,path}]}` |
| `pack` | `packs:{블록명: pack}`(중첩 외부참조) | `{type:'pack', pack:{items, base, missing}}` |
| `convert` | `packs: null \| {블록명: pack}`, `key?`, `opts:{paper, mode, xref}` | `packs:null`이고 `opts.xref`이고 외부참조가 있으면 `{type:'needXrefs', xrefs}`; 아니면 `{type:'done', pdf(ArrayBuffer), pages, key, groups:[{key,label,count}], xrefNames, version, ms}` |
| (진행) | — | `{type:'progress', step}` (여러 번) |
| (오류) | — | `{type:'error', message}` · Worker 비정상 종료는 `onerror`로 감지 |

- 외부참조 매칭: `xref_pname`의 파일명(확장자 제외) → 없으면 블록명, **NFC 정규화 + 소문자** 비교. 사용자가 고른 대체 파일(`mapping`)이 우선. 순환 참조는 스택으로 차단.
- pack 캐시 키: `상대경로|크기|수정시각` (파일이 바뀌면 자동으로 새로 읽음).

---

## 9. 반드시 지켜야 할 함정 (모두 실제로 겪고 해결함)

1. **fontkit TTF 서브셋 버그 → 한글·숫자 일부가 PDF에서 사라짐.** 글리프 데이터 길이가 홀수면 short `loca` 오프셋이 깨진다. `fontfix.js`의 `patchFontkit()`(글리프 버퍼를 짝수 길이로 패딩)을 `embedFont` 전에 **반드시** 호출. 버퍼는 fontkit 내부 Buffer 생성자(`b.constructor.alloc`)로 만들어야 함(Uint8Array 넣으면 인코딩 에러).
2. **`db.entities`를 그리지 말 것.** 여기엔 배치(Paper space) 엔티티와 INSERT의 ATTRIB이 **중복** 포함됨. 반드시 `BLOCK_RECORD`에서 이름이 `*MODEL_SPACE`(대소문자 무시)인 블록의 `entities`를 쓰고, `isInPaperSpace` 제외, ATTRIB은 INSERT의 `attribs`로만 그림.
3. **도곽 블록 안의 잔여 객체**: 도곽 블록(`XR_FORM` 등)에 수 km 떨어진 객체가 섞여 경계가 7,660m×311m로 계산되는 사례 실재. 최상위 INSERT 경계는 내부 도형 중심의 2~98 백분위 ±10%로 계산(`robustBox`). 이걸 빼면 전기도면 전부 도곽 인식 실패.
4. **외부참조 경로**는 `convert()` 결과에 없음. `dwg_free` **전에** 원시 API로 BLOCK_HEADER의 `flag & 4` 확인 후 `xref_pname` 읽기(`readDwg` 참조).
5. `dwg_read_data`가 콘솔에 "Open dwg file with error code: 64"를 찍는 경우가 많음 → **비치명 경고**, 무시해도 됨(결과 정상).
6. **WASM 로딩**: `LibreDwg.create(path)`의 `locateFile` 대신 `createModule({ wasmBinary })` + `LibreDwg.createByWasmInstance()` 사용(경로·MIME 문제 회피). `createModule`은 패키지 루트에서 named export로 가져옴(`wasm/…` 하위경로는 exports에 없어 import 불가).
7. **텍스트 크기**: CAD 문자높이 = 대문자 높이. Pretendard 한글 글리프 높이 ≈ 0.87em → em = 문자높이 × 1.1. 폭은 측정값 사용(한글 ≈ 0.95×높이로 CAD와 근사).
8. **OCS 미러**: `extrusionDirection.z < 0`이면 X 반전 행렬을 엔티티/INSERT에 적용(LWPOLYLINE, ARC, CIRCLE, TEXT, INSERT, HATCH, SOLID). 빠뜨리면 대칭 배치된 도면 일부가 반대편에 그려짐.
9. **번들링**: wasm glue가 Node 분기에서 `node:module`을 동적 import → esbuild `--external:node:*` 필수.
10. **메모리**: 32MB DWG ≈ 브라우저 40초, 74MB ≈ Node 93초 파싱 + RSS 4.7GB, 151MB는 7GB 머신에서 OOM. WASM 힙은 줄지 않으므로 서버는 프로세스 재시작 전략 필요.
11. **레이어 표시 규칙**: off/frozen/색번호 음수(꺼짐)/plotFlag=0/`Defpoints`는 그리지 않음. 블록 안 `0` 레이어 객체는 삽입 객체의 레이어·색(BYBLOCK) 상속.
12. **ATTDEF**: 블록 내부의 ATTDEF는 그리지 않음(값은 ATTRIB로 나옴). 모형 공간 최상위 ATTDEF만 태그 문자로 표시(AutoCAD 동작과 동일).
13. **한글 파일명**: 매칭 시 NFC 정규화 필수(맥/드라이브 동기화로 NFD가 섞임). ZIP은 UTF-8 플래그(0x0800) 설정해야 윈도우 탐색기에서 안 깨짐.
14. **문자 코드페이지**: R2007 이상은 유니코드. 구버전(CP949) 문자열은 라이브러리가 `TextDecoder('euc-kr')`로 처리함 — 별도 처리 불필요(단, 구버전 실도면 검증은 아직 못 함 §11).
15. **XCLIP 무시하면 메모리 폭발 + 화면 겹침**: 상세도 도면은 배경 평면 외부참조를 **잘라서(XCLIP) 수십 번** 삽입한다(실사례: X-PLAN 31회). 잘라내기를 무시하면 평면 전체가 31번 그려져 도형 370만 개, RSS 4.5GB → 브라우저 다운. 경로: INSERT.`ownerDictionaryHardId`(확장 사전) → `entries.ACAD_FILTER`(사전 핸들) → `db.objects.SPATIAL_FILTER` 중 `ownerHandle`이 그 핸들인 것. 경계 꼭짓점(2개면 사각형 대각점)에 `matrix`(3×4) 후 `invertBlockMatrix`(3×4, 행 우선)를 적용하면 **블록 좌표**가 됨 → 삽입 행렬로 월드 변환. (꼭짓점을 블록 좌표로 바로 보면 틀림 — 실도면으로 검증)
16. **외부참조는 '평면화 후 폐기'**: 파싱된 DB 객체는 매우 무겁다. 외부참조를 DB째 들고 삽입마다 다시 전개하면 합계 메모리가 터진다. 1회 평면화(pack) → 삽입마다 `xformItem`으로 좌표 변환만, 클립 범위 밖 도형은 변환 전에 버림.
17. **도곽 블록 경계(robustBox) 확장 방식**: 표제란에 도형이 몰린 도곽(X-SHEET)은 백분위만 쓰면 경계가 표제란으로 쪼그라든다. '백분위 코어에서 시작해 닿는 도형으로 확장'해야 테두리선이 전체 도곽을 끌어오고, 멀리 떨어진 잔여 객체는 닿지 않아 제외된다(§9-3과 함께 필수).
18. **WASM 힙은 줄지 않는다**: 같은 Worker를 재사용하면 큰 파일 뒤 메모리가 계속 쌓인다 → 작업마다 Worker 폐기. 컴파일 비용은 메인에서 Module 1회 컴파일·전달로 해결.
19. **claude.ai 아티팩트의 다운로드는 아티팩트 소유자 조직 멤버만 가능**: 링크 공개여도 비조직 사용자는 변환은 되지만 저장이 막힌다(플랫폼 정책, 코드로 우회 불가). 외부 사용자는 GitHub Pages 주소로 안내. claude.ai 버전은 저장 실패 시 그 주소를 토스트로 안내하도록 해 둠.
20. **0 MB로 보이는 파일 = 브라우저가 못 읽는 파일**: 네이버웍스 드라이브처럼 **폴더 경로가 길거나(약 260자 초과) 온라인 전용**인 파일은 `webkitdirectory`가 크기 0으로 주고 읽으면 NotFoundError. 해결은 바탕화면 등 **짧은 경로로 복사 후 선택**. 화면에 0 MB 경고·한글 해결 안내 넣어 둠(실사례: 이화여대 현장설명회 배포자료).
21. **DXF를 문자열로 조립하면 탭이 죽는다**: 8MB DWG → DXF 수백 MB. 문자열 join + CP949 변환 + 복사로 2~3배 메모리 → OOM. 조각 기록(Sink)·Blob 전달·PDF/DXF 작업 분리로 해결(v1.4). 21MB DXF 생성 시 다운 없음 확인.
22. **DXF 한글**: R12는 유니코드 미지원 → `$DWGCODEPAGE=ANSI_949` + CP949 바이트. `\U+XXXX`로만 쓰면 ezdxf가 레이어명을 이스케이프 그대로 보여 줌(실험 확인).

---

## 10. 검증 결과 (2026-10-26, 웰파인 횡성 제3공장 실도면)

| 도면 | 크기 | 결과 | 도곽 기준 | 시간 |
|---|---|---|---|---|
| A-1400~1404 장애인편의시설 | 5.4MB | 5쪽 (외부참조 XR-PLAN-Back 누락 경고 정상 표시) | 블록 웰파인box-2 | 9~13초 |
| A-700~702 우수·오폐수 계획도 | 30.7MB | 3쪽 | 블록 웰파인box-2 | Node 36초 / 브라우저 40초 |
| A-800~805 방화계획도 | 20.8MB | 6쪽 | 블록 웰파인box-1 | 17~22초 |
| A-900~905 피난계획도 | 71.3MB | 6쪽 (RSS 최대 4.7GB) | 블록 웰파인box-1 | 93초 |
| 전기성능1 전등설비 평면도 | 16.6MB | 6쪽 (잔여객체 보정 후) | 블록 XR_FORM | 25초 |
| 결합 전기도면 | 18.5MB | 15쪽 | 블록 XR_FORM | 29초 |
| 전기성능3 수변전 단선결선도 | 0.2MB | 1쪽 | 블록 XR_FORM | <1초 |
| 전기성능5 옥외 보안등 평면도 | 0.4MB | 1쪽 | 블록 XR_FORM | 1.5초 |
| 승강기 #3 (MRL) | 0.9MB | 8쪽 | 블록 260108_…_폼 | 1초 |
| XR-PLAN 지상1층(도곽 없는 배경) | 0.8MB | 1쪽(전체) — 오인식 방지 확인 | EXTENTS | 1초 |
| XR-PLAN - Back(허가접수) | 144MB | **실패(메모리 부족)** | — | — |
| (타 현장) GA-501 방수방화계획도 + 외부참조 X-SHEET·X-PLAN | 0.2MB(+6.4MB) | 6쪽. 수정 전: X-PLAN 15회 전개로 도형 167만 개·RSS 2.5GB | 블록 X-SHEET(외부참조 도곽) | 15초(브라우저) |
| (타 현장) AA-501 계단실 평단면 상세도 + X-SHEET·X-STAIR·X-PLAN | 2.3MB(+8.5MB) | 31쪽. 수정 전: 도형 372만 개·RSS 4.5GB → **브라우저 다운** / 수정 후 도형 13만 개·RSS 1.6GB | 블록 X-SHEET | 24초(브라우저) |

- `pdftotext -layout` 추출: 한글 문장·표·치수 텍스트 정상(도면검토 스킬 투입 가능).
- 브라우저 E2E(Playwright/Chromium): 폴더 선택 → 변환 → ZIP 저장 정상.

---

### 10-1. v1.3~1.4 추가 검증 (2026-12-07 ~ 12-18)
| 항목 | 결과 |
|---|---|
| DXF 단위시험(레이어·문자·폴리라인·솔리드·외부참조 레이어명) → ezdxf 재읽기 | 오류 0건, 인코딩 cp949, 한글 정상 |
| AA-501(2.3MB) PDF+DXF 브라우저 변환 | 16~18초, 다운 없음, DXF 21MB · 레이어 45 · 문자 4,629 |
| 이화여대 지하매설물 현황도 5-1(6.5MB) / 5-2(0.3MB) | 짧은 경로로 옮긴 뒤 8쪽(사각형 FORM) / 1쪽(외부참조 Sheet 누락 경고) — 사용자 PC 확인 |
| GitHub Pages 주소 | 사용자 Chrome에서 파일 7개 200 응답, 조각 합쳐 엔진 기동 확인 |
| v1.5 저장소 정리: `npm ci && npm run build` → `docs/` | v1.4 배포 파일과 바이트 동일. Playwright(Chromium)로 `docs/` 로컬 서비스 → 파일 선택 → 변환 → ZIP 저장 정상(통파일 경로·조각 4개 경로 모두). CLI 변환 정상. 시험 도면은 LibreDWG 공개 시험 파일 `Line.dwg`(R2000/2004/2013/2018). 같은 곳의 `example_2000/2018.dwg`는 libredwg-web 0.8.2 `dwg_read_data` 단계에서 `memory access out of bounds`로 읽기 실패(라이브러리 자체 문제, 우리 코드 이전 단계) |
| v1.6 PC UX 1차 개선(Playwright/Chromium) | ① 깨진·DWG 아닌 파일 → 머리 표식(`AC10xx`) 검사로 '실패: DWG 파일이 아니거나 손상된 파일'(이전: 빈 PDF 1쪽 '완료') — 브라우저·CLI 공통(`convert.js assertDwg`) ② '변환 시작'은 결과 없는 파일만 처리, 버튼 문구가 '남은 n개 변환'/'전체 다시 변환'으로 바뀜, 실패 행에 [다시 시도] ③ 엔진 내려받기 진행률(n%) 표시 ④ 변환 중·저장 안 한 결과가 있을 때 탭 닫기 경고 ⑤ 탭 제목에 '(n/m) 변환 중'·'✓ 변환 완료'·'⚠ 실패 n개' ⑥ 1MB 미만 파일 크기를 KB로 표기 — 모두 확인, ZIP 저장 정상 |

## 11. 수용 기준 (워크허브 탑재 후 이 체크리스트로 확인)

- [ ] 위 §10 표의 도면 중 최소 A-1400, A-800, 전기성능1, 결합 전기도면을 넣어 **쪽수가 표와 같다**.
- [ ] 생성 PDF를 `pdftotext -layout`으로 추출 시 도면명(예: "지하2층 전등설비 평면도")이 나온다.
- [ ] 전등설비 평면도 확대 시 건축 배경은 연회색, 조명기구·회로번호는 검정.
- [ ] A-1400: "외부참조를 찾지 못함 XR-PLAN - Back(261012)" 경고 + 대체 파일 드롭다운 표시.
- [ ] 도곽 기준 드롭다운에서 "도면 전체를 한 쪽으로" 선택 시 해당 파일만 1쪽으로 재변환.
- [ ] 한글 폴더/파일명으로 폴더 선택·ZIP 저장 시 이름이 깨지지 않는다(윈도우 탐색기에서 확인).
- [ ] 30MB급 파일 변환 중에도 화면이 멈추지 않는다(진행 문구 갱신).
- [ ] 외부참조를 XCLIP으로 여러 번 잘라 쓴 상세도(예: AA-501 + X-PLAN)가 다운 없이 변환되고, 각 상세 영역에 잘린 부분만 보인다.
- [ ] 같은 외부참조를 쓰는 두 번째 도면은 '외부참조 준비 중' 단계 없이 빨리 끝난다(캐시).
- [ ] 네이버클라우드 배포 주소(HTTPS)에서 동작하고, 재방문 시 `libredwg-web.wasm`을 다시 내려받지 않는다(개발자도구 Network에서 캐시 확인).
- [ ] 70MB 초과 파일 선택 시 사전 경고가 뜬다.
- [ ] 변환 1건마다 사용 기록(요약)이 워크허브에 남고, 요청 본문에 도면·PDF 바이너리가 없다.

---

## 12. 알려진 한계 · 다음 단계 후보

**한계**
- 플롯 스타일(CTB) 미반영 → 선굵기는 선가중치가 지정된 경우만 반영, 나머지 가는 선.
- 래스터 이미지·OLE·배치(Layout) 탭·뷰포트 미출력. 도면이 배치 탭에만 있는 파일은 모형 공간만 나옴.
- 90MB 초과 외부참조 미합성. 150MB급 DWG는 변환 불가(메모리).
- SHX 전용 기호 글꼴(특수기호)은 Pretendard에 없는 글리프면 빈칸.
- 구버전(R2004 이하, CP949) 실도면 검증 미실시. 한글 경로 폴더의 브라우저 자동화 테스트는 테스트 도구 문제로 영문 경로로 대체 검증.

**다음 단계 후보(우선순위 순)**
1. 도곽 안 표제란에서 **도면번호·도면명·축척 추출** → PDF 책갈피/파일명/진단 JSON에 기록(도면검토 토큰 절감).
2. 회사 표준 **CTB(색→선굵기) 표** 적용 옵션.
3. 첫 쪽 **미리보기 썸네일**로 도곽 인식 결과 즉시 확인.
4. 협력사별 **도곽 블록 이름 사전**(우선 인식).
5. 서버 변환(방안 C) + 도면검토 스킬 자동 연계.

---

## 13. 다음 작업자(Claude Code 웹, 저장소 `jflowerk/dwg2pdf` 선택)에게 주는 지시 예시

### 13-1. 저장소 정리 (첫 작업)
```
첨부한 dwg2pdf-워크허브-인계.zip을 풀고 HANDOFF.md를 먼저 읽어 줘.
1) 원본(src, web, scripts, assets, HANDOFF.md, package.json)을 저장소에 올리고
2) 빌드 결과는 docs/ 로 나오게 scripts/build.mjs를 바꾼 뒤 npm run build
3) 지금 루트에 있는 빌드 파일 7개는 docs/로 옮기고, Pages 소스를 main /docs 로 바꾸는 방법을 알려 줘
4) jflowerk.github.io/dwg2pdf 가 그대로 열리는지 확인해 줘
커밋·푸시 전에 무엇을 할지 먼저 말해 줘.
```

### 13-2. 이후 수정
```
변환기에 ○○ 기능 추가해 줘. HANDOFF.md §9 함정을 지키고, 고친 뒤 npm run build로 로컬 확인 → 원본만 커밋·푸시(배포는 Actions가 자동)하고,
HANDOFF.md 개정 이력·검증 결과도 갱신해 줘.
```

### 13-3. 워크허브 탑재
```
dwg2pdf/ 폴더의 HANDOFF.md를 읽고, §6-1 방안 A로 워크허브에 DWG→PDF 변환 도구를 탑재해 줘.
운영 방식은 §6-5(방안 A + 네이버클라우드 정적 배포)로 확정이야.
- docs/ 산출물(npm run build 결과)을 public/tools/dwg2pdf/에 두고 메뉴 '도면 → DWG PDF 변환'에 연결
- index.html의 claude.ai 전용 저장 코드(dlReady)는 제거하고 일반 다운로드만 사용
- Google Fonts 링크 제거, 워크허브 공통 글꼴 사용 (§6-5 체크리스트 6)
- 엔진 파일 버전 파일명 + 장기 캐시 헤더 (§6-5 체크리스트 3)
- 70MB 초과 사전 경고와 사용 기록(요약만 API 전송) 추가 (§6-5 보완 기능)
- §9 함정과 §11 수용 기준을 지키고, 수용 기준 체크 결과를 보고해 줘
```
