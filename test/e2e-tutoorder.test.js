// [stated] **튜토리얼은 단계마다 그 단계에서 하는 것만 먹힌다** (2026-11-23 "매끄러운 튜토리얼이 되도록, 서로 간섭 안 일어나도록").
// 예전엔 (실제로 브라우저에서 확인):
//   - 1단계(벽)에서 드럼통이 놓아져, 벽을 놓는 순간 2단계를 건너뛰고 3단계로 갔다
//   - 6단계(움직이기)에서 수류탄을 던지면 7단계가 설명 없이 지나갔다
//   - 8단계(섬광탄 설명, 판 멈춤)에서 화염병을 던지면 멈춤이 풀려 안내와 판이 따로 놀았다
// 지금: 놓기·던지기 모두 그 단계 것만 (`state/tutorial.js tutoGate`), 던진 뒤 기다리는 동안은 아무것도 못 던진다.
// 4단계('이대로 시작')는 안내문이 "원하는 만큼 배치하고 누르라" 라서 배치는 자유, 10단계(자유 연습)는 전부 된다.
//
// 실제 앱(개발 서버)을 브라우저로 띄워 사람이 하는 그대로 끌고 누른다. 판 상태는 개발 서버 전용 `__e2eGame` 으로 읽는다
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-tutoorder.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9643, VP = 5843;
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
  await p.setViewport({ width: 393, height: 851, deviceScaleFactor: 1 });
  p.on('pageerror', e => console.log('ERR', e.message.slice(0, 160)));
  await p.evaluateOnNewDocument(() => { try { localStorage.setItem('duel.lang', 'ko'); } catch { /* 무시 */ } });
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=tutoorder`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
  await p.click('.screen.splash');
  await p.waitForSelector('.modal.ask .menu-btn.primary', { timeout: 20000 });
  await p.click('.modal.ask .menu-btn.primary');
  await p.waitForSelector('.tuto-box', { timeout: 20000 });
  await wait(1500);

  // 지금 단계와 판 상태 — 내가 놓은 것(종류별), 날아가는 투척물, 남은 투척물, 멈춤
  const st = () => p.evaluate(() => {
    const s = window.__e2eGame.client.pred;
    const mine = (s.items || []).filter(it => it && it.by === 0);
    return { n: parseInt(document.querySelector('.tuto-n')?.textContent || '0', 10) || 0, box: !!document.querySelector('.tuto'),
      wall: mine.filter(i => i.k === 0 || i.k === 1).length, barr: mine.filter(i => i.k === 2 || i.k === 3).length,
      drum: mine.filter(i => i.k === 4).length, wallAt: mine.filter(i => i.k === 0 || i.k === 1).map(i => i.c + ',' + i.r).join(),
      proj: (s.proj || []).length, pause: s.tutoPause | 0, phase: s.phase,
      thrown: [0, 1, 2].map(k => (window.__thrown || []).filter(x => x === k).length) };
  });
  const spot = w => p.evaluate(w => { const r = window.__e2eSpot(w); return r && [r.left + r.width / 2, r.top + r.height / 2]; }, w);
  const cv = await p.evaluate(() => { const r = [...document.querySelectorAll('canvas')].find(c => c.width === 540).getBoundingClientRect(); return { k: r.width / 180, cl: r.left, ct: r.top }; });
  const cellAt = (c, r) => [cv.cl + (32.3744 + 19.1536 * (c + 0.5)) * cv.k, cv.ct + (8.1805 + 19.6426 * (r + 0.5)) * cv.k];
  const drag = async (from, to) => {
    const [x0, y0] = from, [x1, y1] = to;
    await p.mouse.move(x0, y0); await p.mouse.down();
    for (let i = 1; i <= 12; i++){ await p.mouse.move(x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12); await wait(20); }
    await p.mouse.up(); await wait(900);
  };
  const tap = async at => { await p.mouse.move(at[0], at[1]); await p.mouse.down(); await wait(80); await p.mouse.up(); };
  const until = async (cond, ms = 15000) => { for (let t = 0; t < ms; t += 250){ const s = await st(); if (cond(s)) return s; await wait(250); } return st(); };

  console.log('1단계 (벽) — 드럼통·바리케이트는 안 놓인다');
  let s = await st();
  assert(s.n === 1, `  1단계 (${s.n})`);
  await drag(await spot('palette:4'), cellAt(3, 3));
  await drag(await spot('palette:2'), cellAt(1, 12));
  s = await st();
  assert(s.drum === 0 && s.barr === 0 && s.n === 1, `  드럼통·바리케이트 안 놓임, 1단계 그대로 (드럼 ${s.drum} · 바리 ${s.barr} · ${s.n}단계)`);
  await drag(await spot('palette:0'), cellAt(2, 11));
  s = await until(x => x.n === 2);
  assert(s.wall === 1 && s.n === 2, `  벽을 놓으면 2단계 (벽 ${s.wall} · ${s.n}단계)`);

  console.log('2단계 (드럼통) — 다른 것·놓은 벽 옮기기는 안 된다');
  const wallWas = s.wallAt;
  await drag(await spot('palette:2'), cellAt(1, 12));
  await drag(cellAt(2, 11), cellAt(4, 12));                 // 놓은 벽을 집어 옮기려 한다
  s = await st();
  assert(s.barr === 0 && s.wallAt === wallWas && s.n === 2, `  바리케이트 안 놓임 · 벽 그대로 (바리 ${s.barr} · 벽 ${s.wallAt})`);
  await drag(await spot('palette:4'), cellAt(3, 3));
  s = await until(x => x.n === 3);
  assert(s.drum === 1 && s.n === 3, `  드럼통을 놓으면 3단계 (드럼 ${s.drum} · ${s.n}단계)`);

  console.log('3단계 (신청) — 배치는 안 된다');
  await drag(await spot('palette:2'), cellAt(1, 12));
  s = await st();
  assert(s.barr === 0 && s.n === 3, `  바리케이트 안 놓임 (${s.barr})`);
  await p.click('.pb-chip.btn');
  s = await until(x => x.n === 4);
  assert(s.n === 4, `  신청하면 4단계 (${s.n})`);

  console.log('4단계 (이대로 시작) — 배치 자유');
  await drag(await spot('palette:2'), cellAt(1, 12));
  s = await st();
  assert(s.barr === 1, `  바리케이트가 놓인다 (${s.barr})`);
  await p.click('.panelbtn.place.big');
  s = await until(x => x.n === 5);
  assert(s.n === 5, `  5단계 (${s.n})`);
  await p.click('.panelbtn.place.go.big');
  s = await until(x => x.n === 6 && x.phase === 2, 12000);
  assert(s.n === 6, `  판이 시작되고 6단계 (${s.n})`);

  // 내가 던진 투척물을 종류별로 적는다 — 튜토리얼은 투척물이 매 틱 다시 채워져 남은 개수로는 못 본다.
  // 서버(브라우저 안) 상태의 투척물은 날아가는 동안 같은 객체라 처음 본 것만 센다
  await p.evaluate(() => {
    const seen = new WeakSet(); window.__thrown = [];
    setInterval(() => { const g = window.__e2eGame, sv = (g.server && g.server.s) || g.client.s;
      for (const q of sv.proj || []) if (q.by === 0 && !seen.has(q)){ seen.add(q); window.__thrown.push(q.k); } }, 15);
  });
  console.log('6단계 (움직이기) — 던지기는 안 된다');
  await tap(await spot('thr:0')); await wait(600);
  s = await st();
  assert(s.thrown[0] === 0 && s.n === 6, `  수류탄이 안 나간다 (던진 것 ${s.thrown} · ${s.n}단계)`);
  const sk = await spot('stick');
  await p.mouse.move(sk[0], sk[1]); await p.mouse.down();
  for (let i = 1; i <= 10; i++){ await p.mouse.move(sk[0] + i * 4, sk[1]); await wait(30); }
  await wait(400); await p.mouse.up();

  console.log('7단계 (수류탄) — 다른 투척물은 안 나가고 멈춤도 안 풀린다');
  s = await until(x => x.n === 7 && x.pause === 1);
  assert(s.n === 7 && s.pause === 1 && s.box, `  7단계 설명 · 판 멈춤 (${s.n} · 멈춤 ${s.pause})`);
  await tap(await spot('thr:1')); await wait(500);
  await tap(await spot('thr:2')); await wait(500);
  s = await st();
  assert(s.pause === 1 && s.thrown.join() === '0,0,0', `  섬광탄·화염병 안 나감 · 계속 멈춤 (멈춤 ${s.pause} · 던진 것 ${s.thrown})`);
  await tap(await spot('thr:0')); await wait(300);
  s = await st();
  assert(s.pause === 0 && s.thrown.join() === '1,0,0', `  수류탄은 나간다 · 멈춤 풀림 (던진 것 ${s.thrown})`);
  // 다음 단계를 기다리는 동안(상자가 내려간 3초) 섬광탄을 미리 던져도 안 나간다
  await wait(400);
  await tap(await spot('thr:1')); await wait(400);
  s = await st();
  assert(s.thrown[1] === 0, `  기다리는 동안 섬광탄 안 나감 (던진 것 ${s.thrown})`);

  console.log('8단계 (섬광탄) — 건너뛰지 않고 설명이 나온다');
  s = await until(x => x.n === 8 && x.pause === 1);
  assert(s.n === 8 && s.pause === 1 && s.box, `  8단계 설명 · 판 멈춤 (${s.n} · 멈춤 ${s.pause})`);
  await tap(await spot('thr:2')); await wait(500);
  s = await st();
  assert(s.pause === 1 && s.thrown[2] === 0 && s.n === 8, `  화염병 안 나감 · 계속 멈춤 (멈춤 ${s.pause} · 던진 것 ${s.thrown})`);
  await tap(await spot('thr:1')); await wait(300);
  s = await st();
  assert(s.pause === 0 && s.thrown[1] === 1, `  섬광탄은 나간다 (던진 것 ${s.thrown})`);

  console.log('9단계 (화염병) → 10단계 (자유 연습)');
  s = await until(x => x.n === 9 && x.pause === 1);
  assert(s.n === 9 && s.pause === 1, `  9단계 설명 · 판 멈춤 (${s.n})`);
  await tap(await spot('thr:0')); await wait(500);
  s = await st();
  assert(s.pause === 1 && s.thrown[0] === 1, `  수류탄 안 나감 · 계속 멈춤 (던진 것 ${s.thrown})`);
  await tap(await spot('thr:2')); await wait(300);
  await p.waitForSelector('.tuto-end', { timeout: 15000 });
  await wait(500);
  s = await st();
  assert(s.thrown.join() === '1,1,1', `  9단계까지 단계마다 하나씩만 던졌다 (${s.thrown})`);
  await tap(await spot('thr:0')); await wait(400);
  await tap(await spot('thr:1')); await wait(400);
  s = await st();
  assert(s.thrown[0] === 2 && s.thrown[1] === 2, `  자유 연습에서는 다 던져진다 (던진 것 ${s.thrown})`);

  // [stated] 2026-11-23 "3으로" — **자유 연습에서 상대를 쓰러뜨리면 승리 화면과 함께 튜토리얼이 끝난다.**
  // 쓰러뜨리는 규칙 자체(총알로 쓰러져도 1~9단계는 되살아남 · 자유 연습은 끝)는 `tutorial.test` 가 시뮬로 잰다.
  // 여기서는 그 뒤 — 결과 화면 · AI 단계 기록이 안 남는지 — 를 진짜 앱으로 본다. 쓰러지는 순간만 직접 만든다
  console.log('10단계 — 상대를 쓰러뜨리면 승리 화면과 함께 끝');
  const prog0 = await p.evaluate(() => localStorage.getItem('duel.progress.v2'));
  await p.evaluate(() => { const g = window.__e2eGame; for (const x of [g.server && g.server.s, g.client.s]) if (x) x.p[1].hp = 0; });
  await p.waitForSelector('.screen .title.res-win', { timeout: 15000 });
  await wait(600);
  const res = await p.evaluate(() => ({
    title: document.querySelector('.title.res-win')?.textContent || '',
    text: document.body.innerText,
    btns: [...document.querySelectorAll('.menu-btn')].map(e => e.textContent.trim()) }));
  assert(/승리/.test(res.title), `  승리 화면 (${res.title})`);
  assert(/튜토리얼 완료/.test(res.text), '  "튜토리얼 완료" 가 보인다');
  assert(!res.btns.some(x => /다시 하기|다음 단계/.test(x)) && res.btns.some(x => /홈으로/.test(x)), `  버튼은 홈으로만 (${res.btns})`);
  const prog1 = await p.evaluate(() => localStorage.getItem('duel.progress.v2'));
  assert(prog1 === prog0, '  AI 단계 기록은 안 남는다 (튜토리얼은 AI 1단계 판을 빌려 쓸 뿐)');
  console.log('e2e-tutoorder.test.js 통과');
} finally {
  await b.close().catch(() => {});
  kill();
}
process.exit(0);
