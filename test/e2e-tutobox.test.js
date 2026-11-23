// [stated] **배치 단계 줄로 버튼 자리가 바뀌면 튜토리얼 안내 상자 자리도 맞춰야 한다.**
// 예전 자리 계산(강조 바로 위)대로 두니 벽·드럼통 단계에서 상자가 신청·시작 버튼을 덮었다.
// → 상자는 **강조한 것 · 끌어다 놓을 자리 · 배치 단계 줄** 을 가리지 않는 곳 중 강조에 가장 가까운 데.
// [stated] 6단계 문구는 "스틱으로 움직이세요" (스틱은 기본이 오른쪽이라 "왼쪽 스틱" 은 틀렸다)
//
// 실제 앱으로 튜토리얼을 처음부터 사람이 하는 그대로 진행하며 단계마다 잰다.
//
// [stated] 2026-11-23 폰에서 나온 것 셋도 같이 잰다 (하단바·상단바는 브라우저에 없어 `--sat`·`--sab`·`--vh` 를 폰 값으로 덮어 흉내):
//   - 상자가 **하단바 밑으로** 들어가 화염병 설명 둘째 줄이 안 보였다 → 하단바 위에만
//   - 수류탄 단계에서 상자가 **내 캐릭터를 덮었다**(던진 뒤엔 계속) → 전투 중엔 캐릭터를 피하고, 던진 뒤 기다리는 동안은 상자를 내린다
//   - 1단계에서 '이대로 시작' → '준비 완료' 를 누르면 판이 시작되고 안내는 1단계에 멈췄다 → 배우기 전엔 잠근다
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-tutobox.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9105, VP = 5585;
const ps = [spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(SP), E2E_DEBUG: '1', E2E_FAKE_STORE: '1' }, stdio: 'ignore' }),
            spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VP), '--host', '127.0.0.1', '--strictPort'],
                  { env: { ...process.env, VITE_SERVER_URL: `ws://127.0.0.1:${SP}` }, stdio: 'ignore' })];
const kill = () => ps.forEach(p => { try { p.kill('SIGKILL'); } catch { /* 무시 */ } });
process.on('exit', kill);
let up = false;
for (let i = 0; i < 60 && !up; i++){ try { up = (await fetch(`http://127.0.0.1:${VP}/?e2e=1`)).ok; } catch { /* 아직 */ } if (!up) await wait(500); }
if (!up){ kill(); skip('개발 서버가 안 뜸'); }
for (let i = 0; i < 40; i++){ try { if ((await fetch(`http://127.0.0.1:${VP}/src/main.jsx`)).ok) break; } catch { /* 아직 */ } await wait(500); }

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
try {
  const p = await (await b.createBrowserContext()).newPage();
  // 사용자 폰(1080x2340, 배율 2.625 → 411x891) 그대로 — 하단바 문제는 이 비율에서 났다
  await p.setViewport({ width: 411, height: 891, deviceScaleFactor: 1 });
  p.on('pageerror', e => console.log('ERR', e.message.slice(0, 160)));
  await p.evaluateOnNewDocument(() => { try { localStorage.setItem('duel.lang', 'ko'); } catch { /* 무시 */ } });
  // **폰의 상단바·하단바를 그대로 흉내** — 앱이 재는 `env(safe-area-inset-*)` 자리에 폰 값(38·48)을 넣는다.
  // CSS 변수만 덮으면 게임 판 배치(`usableH`)는 그대로라 폰과 다른 자리에서 재게 된다(그래서 하단바 문제를 못 잡았다)
  const SAT = 38, SAB = 48, VH = 891;
  await p.evaluateOnNewDocument((sat, sab) => {
    const put = () => {
      const st = document.createElement('style');
      st.textContent = `div[style*="safe-area-inset"]{padding-top:${sat}px !important;padding-bottom:${sab}px !important}`;
      (document.head || document.documentElement).appendChild(st);
    };
    if (document.documentElement) put(); else new MutationObserver((_, o) => { if (document.documentElement){ o.disconnect(); put(); } }).observe(document, { childList: true });
  }, SAT, SAB);
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=tutobox`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
  await p.click('.screen.splash');
  await p.waitForSelector('.modal.ask .menu-btn.primary', { timeout: 20000 });   // 처음 켰을 때 묻는 창
  await p.click('.modal.ask .menu-btn.primary');
  await p.waitForSelector('.tuto-box', { timeout: 20000 });
  await wait(1500);
  const bars = await p.evaluate(() => [getComputedStyle(document.documentElement).getPropertyValue('--sat'),
                                       getComputedStyle(document.documentElement).getPropertyValue('--sab')].map(v => parseFloat(v)));
  assert(bars[0] === SAT && bars[1] === SAB, `  앱이 폰 상단바·하단바를 쟀다 (${bars})`);
  // 캔버스에 그려진 캐릭터의 화면 자리 (체력바·'나' 표시 포함) — 개발 서버 전용 `__e2eSpot`
  const players = () => p.evaluate(() => [0, 1].map(i => window.__e2eSpot && window.__e2eSpot('player:' + i)).filter(Boolean)
    .map(r => ({ top: r.top, bottom: r.bottom })));
  const inBars = b => b.top >= SAT - 0.5 && b.bottom <= VH - SAB + 0.5;
  const btn = sel => p.evaluate(q => { const e = document.querySelector(q); return e ? { dis: e.disabled, lock: e.classList.contains('tuto-lock') } : null; }, sel);

  // 지금 단계 · 상자 · 강조 · 상자가 덮는 것 (세로로 겹치는가 — 상자는 가로로 꽉 찬다)
  const look = () => p.evaluate(() => {
    const box = document.querySelector('.tuto')?.getBoundingClientRect();
    const hi = document.querySelector('.tuto-hi')?.getBoundingClientRect();
    const cv = [...document.querySelectorAll('canvas')].find(c => c.width === 540).getBoundingClientRect();
    const hits = [];
    if (box) for (const e of document.querySelectorAll('.pb-chip, .pb-ask, .pb-wait, .panelbtn.place, .tuto-hi')){
      const q = e.getBoundingClientRect();
      if (q.height && box.top < q.bottom - 1 && box.bottom > q.top + 1) hits.push(e.className.split(' ').slice(0, 3).join('.'));
    }
    return { n: document.querySelector('.tuto-n')?.textContent || '', msg: document.querySelector('.tuto-msg')?.textContent || '',
      box: box && { top: box.top, bottom: box.bottom }, hi: hi && { x: hi.left + hi.width / 2, y: hi.top + hi.height / 2 },
      hits, k: cv.width / 180, cl: cv.left, ct: cv.top };
  });
  // 1대1 칸 → 화면 좌표 / 진영 띠 (내 진영 8~14행, 상대 0~6행)
  const rowY = (s, r) => s.ct + (8.1805 + 19.6426 * r) * s.k;
  const cellAt = (s, c, r) => [s.cl + (32.3744 + 19.1536 * (c + 0.5)) * s.k, rowY(s, r + 0.5)];
  const overlaps = (box, top, bottom) => box.top < bottom - 1 && box.bottom > top + 1;
  const drag = async (x0, y0, x1, y1) => {
    await p.mouse.move(x0, y0); await p.mouse.down();
    for (let i = 1; i <= 12; i++){ await p.mouse.move(x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12); await wait(20); }
    await p.mouse.up(); await wait(700);
  };

  console.log('1단계 (벽 → 내 진영)');
  let s = await look();
  assert(/^1 \//.test(s.n) && s.box, `  1단계 상자 (${s.n})`);
  assert(s.hits.length === 0, `  배치 줄·강조를 안 가린다 (${s.hits})`);
  assert(!overlaps(s.box, rowY(s, 8), rowY(s, 15)), '  끌어다 놓을 내 진영을 안 가린다');
  assert(inBars(s.box), `  상단바·하단바 안 (${Math.round(s.box.top)}~${Math.round(s.box.bottom)})`);
  // '이대로 시작' 은 아직 잠겨 있다 — 눌러도 그대로
  let pl = await btn('.panelbtn.place.big');
  assert(pl && pl.dis && pl.lock, `  '이대로 시작' 잠김 (${JSON.stringify(pl)})`);
  await p.evaluate(() => document.querySelector('.panelbtn.place.big').click()); await wait(800);
  s = await look();
  assert(/^1 \//.test(s.n) && !(await btn('.panelbtn.place.go')), `  눌러도 배치 단계 그대로 (${s.n})`);
  // 신청 버튼도 아직 (3단계에서 배운다)
  const ch = await btn('.pb-chip.btn');
  assert(ch && ch.dis && ch.lock, `  신청 버튼 잠김 (${JSON.stringify(ch)})`);
  await drag(s.hi.x, s.hi.y, ...cellAt(s, 2, 11));

  console.log('2단계 (드럼통 → 상대 진영)');
  s = await look();
  assert(/^2 \//.test(s.n), `  2단계로 넘어갔다 (${s.n})`);
  assert(s.hits.length === 0, `  배치 줄·강조를 안 가린다 (${s.hits})`);
  assert(!overlaps(s.box, rowY(s, 0), rowY(s, 7)), '  끌어다 놓을 상대 진영을 안 가린다');
  await drag(s.hi.x, s.hi.y, ...cellAt(s, 3, 3));

  console.log('3단계 (신청 버튼)');
  s = await look();
  assert(/^3 \//.test(s.n) && s.hits.length === 0, `  3단계 · 안 가린다 (${s.n} ${s.hits})`);
  assert(inBars(s.box), '  3단계 상자 하단바 위');
  assert(!(await btn('.pb-chip.btn')).dis, '  신청 버튼이 열렸다');
  assert((await btn('.panelbtn.place.big')).dis, "  '이대로 시작' 은 아직 잠김");
  await p.click('.pb-chip.btn'); await wait(1500);

  console.log('4·5단계 (이대로 시작 → 준비 완료)');
  s = await look();
  assert(/^4 \//.test(s.n) && s.hits.length === 0, `  4단계 · 안 가린다 (${s.n} ${s.hits})`);
  pl = await btn('.panelbtn.place.big');
  assert(pl && !pl.dis && !pl.lock, `  4단계에서 '이대로 시작' 이 열렸다 (${JSON.stringify(pl)})`);
  await p.click('.panelbtn.place.big'); await wait(1200);
  s = await look();
  assert(/^5 \//.test(s.n) && s.hits.length === 0, `  5단계 · 안 가린다 (${s.n} ${s.hits})`);
  pl = await btn('.panelbtn.place.go.big');
  assert(pl && !pl.dis && !pl.lock, `  5단계에서 '준비 완료' 가 열렸다 (${JSON.stringify(pl)})`);
  await p.click('.panelbtn.place.go.big'); await wait(5500);

  console.log('6단계 (스틱)');
  s = await look();
  assert(/^6 \//.test(s.n) && s.hits.length === 0, `  6단계 · 안 가린다 (${s.n} ${s.hits})`);
  assert(/^스틱으로 움직이세요/.test(s.msg), `  "스틱으로 움직이세요" (${s.msg.slice(0, 16)})`);
  for (const r of await players()) assert(!overlaps(s.box, r.top, r.bottom), `  6단계: 캐릭터를 안 덮는다 (상자 ${Math.round(s.box.top)}~${Math.round(s.box.bottom)} / 캐릭터 ${Math.round(r.top)}~${Math.round(r.bottom)})`);
  assert(inBars(s.box), '  6단계 상자 하단바 위');

  // [stated] **투척 단계(7~9)에서 상자가 체력바를 덮었다.** 그 단계는 던질 때까지 판이 멈춰 있어
  // 실제 피해는 없지만, 상자가 체력바 줄을 피하게 했다 (`spotRect('hp')`)
  // 1대1 체력바 줄 = 월드 y 315.5 ~ 326.5 (`layout.js hpBlock`)
  const hpTop = s2 => s2.ct + 315.5 * s2.k, hpBot = s2 => s2.ct + 326.5 * s2.k;
  // 스틱을 움직여 6단계를 끝낸다
  await p.mouse.move(s.hi.x, s.hi.y); await p.mouse.down();
  for (let i = 1; i <= 10; i++){ await p.mouse.move(s.hi.x + i * 4, s.hi.y); await wait(30); }
  await wait(400); await p.mouse.up();
  for (const [n, nm] of [[7, '수류탄'], [8, '섬광탄'], [9, '화염병']]){
    let ok = false;
    for (let i = 0; i < 60 && !ok; i++){ await wait(250); ok = new RegExp('^' + n + ' /').test((await look()).n); }
    s = await look();
    assert(ok, `  ${n}단계(${nm})로 넘어갔다 (${s.n})`);
    await wait(700);
    s = await look();
    assert(s.hits.length === 0, `  ${n}단계: 강조한 투척 칸을 안 가린다 (${s.hits})`);
    assert(!overlaps(s.box, hpTop(s), hpBot(s)), `  ${n}단계: 체력바 줄을 안 덮는다 (상자 ${Math.round(s.box.top)}~${Math.round(s.box.bottom)} / 체력바 ${Math.round(hpTop(s))}~${Math.round(hpBot(s))})`);
    assert(inBars(s.box), `  ${n}단계: 상단바·하단바 안 (${Math.round(s.box.top)}~${Math.round(s.box.bottom)} / 하단바 ${VH - SAB}~)`);
    for (const r of await players())
      assert(!overlaps(s.box, r.top, r.bottom), `  ${n}단계: 캐릭터를 안 덮는다 (상자 ${Math.round(s.box.top)}~${Math.round(s.box.bottom)} / 캐릭터 ${Math.round(r.top)}~${Math.round(r.bottom)})`);
    // [stated] **설명으로 판이 멈춘 동안 캐릭터가 사라져 보였다** — 맞은 직후 깜빡임이 꺼진 쪽에서 멈췄다.
    // 캔버스(어둡게 덮는 막 아래) 픽셀로 캐릭터 자리에 몸이 그려졌는지 본다 — 내 것은 파랑, 상대는 빨강.
    // **우연에 맡기지 않는다** — 둘 다 깜빡임이 꺼진 순간(`invul` 9 → (9>>2)%2 = 0)·맞은 번쩍임 중으로 만들어 놓고 잰다
    // 맞은 번쩍임(`flash`)이 켜진 채 멈추면 흰색으로 굳어 보였다 — 그것도 같이 걸어 둔다
    await p.evaluate(() => {
      const g = window.__e2eGame;
      for (const st of [g && g.server && g.server.s, g && g.client && g.client.s]) if (st) for (const q of st.p){ q.invul = 9; q.flash = 3; }
    });
    await wait(300);
    const body = await p.evaluate(() => {
      const cv = [...document.querySelectorAll('canvas')].find(c => c.width === 540);
      const cr = cv.getBoundingClientRect(), k = cv.width / cr.width, cx = cv.getContext('2d');
      return [0, 1].map(i => {
        const r = window.__e2eSpot && window.__e2eSpot('player:' + i);
        if (!r) return -1;
        // 자리 상자는 위 체력바(6)·몸(14)·아래 '나'(7) = 27 칸 — **몸통 가운데만** 본다 (체력바도 같은 색이라 섞이면 안 된다)
        const x = Math.max(0, Math.round((r.left + r.width * 3 / 18 - cr.left) * k));
        const y = Math.max(0, Math.round((r.top + r.height * 7 / 27 - cr.top) * k));
        const w = Math.round(r.width * 12 / 18 * k), h = Math.round(r.height * 12 / 27 * k);
        const d = cx.getImageData(x, y, w, h).data;
        let n = 0;
        for (let j = 0; j < d.length; j += 4){
          const [R, G, B] = [d[j], d[j + 1], d[j + 2]];
          if (i === 0 ? (B > 150 && B > R + 60) : (R > 150 && R > B + 60 && R > G + 60)) n++;
        }
        return n;
      });
    });
    assert(body[0] > 80 && body[1] > 80, `  ${n}단계: 멈춘 동안 두 캐릭터 몸이 그려져 있다 (나 ${body[0]} · 상대 ${body[1]} 픽셀)`);
    // 던진다 (짧게 탭)
    await p.mouse.move(s.hi.x, s.hi.y); await p.mouse.down(); await wait(80); await p.mouse.up();
    // 던진 뒤 기다리는 동안은 상자를 내린다 — 날아가 터지는 것과 캐릭터가 다 보이게
    await wait(900);
    const shown = await p.evaluate(() => !!document.querySelector('.tuto'));
    assert(!shown, `  ${n}단계: 던진 뒤엔 상자를 내린다`);
  }
  console.log('e2e-tutobox.test.js 통과');
} finally {
  await b.close().catch(() => {});
  kill();
}
