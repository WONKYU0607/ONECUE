// **진짜 서버 + 브라우저 두 대 + 망 지연(편도 70ms)** 으로 축구를 돌려, 공을 몰고 달릴 때
// 공이 그려진 몸에 붙어 있는지 잰다 (`test/e2e/ballgap-probe.html`).
//
// [stated] 2026-12-01 — 상대가 공을 몰고 내 쪽으로 오면 공이 몸 뒤에 가려졌다. 고치기 전 측정:
// 상대 발 앞이어야 할 공이 몸 쪽으로 처져 **가려지는 프레임 67~74%**, 내 드리블은 공이 발보다 **평균 6.5px·최대 12px** 늦었다
//   A(슬롯0): 옆에 비켜 서서 상대(슬롯1)가 공을 몰고 **아래로(내 쪽으로)** 달리는 프레임만 센다
//   B(슬롯1): 공을 잡으러 가서 위아래로 몰고 다닌다 — 내 드리블(내 몸과 공의 거리)을 잰다
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-ballgap.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9691, VP = 5891, LAT = 70;
const ps = [spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(SP) }, stdio: 'ignore' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VP), '--host', '127.0.0.1', '--strictPort'],
        { env: { ...process.env, VITE_SERVER_URL: `ws://127.0.0.1:${SP}` }, stdio: 'ignore' })];
const kill = () => ps.forEach(p => { try { p.kill('SIGKILL'); } catch { /* 무시 */ } });
process.on('exit', kill);
let up = false;
for (let i = 0; i < 60 && !up; i++){ try { up = (await fetch(`http://127.0.0.1:${VP}/src/main.jsx`)).ok; } catch { /* 아직 */ } if (!up) await wait(500); }
if (!up){ kill(); skip('개발 서버가 안 뜸'); }
// 두 기기를 **따로 띄운다** — 한 브라우저의 두 탭이면 뒤쪽 탭은 화면 갱신이 멈춰 안 움직인다
const L = () => puppeteer.launch({ executablePath: CHROME, protocolTimeout: 240000,
  args: ['--no-sandbox', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const b1 = await L(), b2 = await L();
try {
  const A = await b1.newPage(), B = await b2.newPage();
  for (const p of [A, B]){
    p.on('pageerror', e => console.log('ERR', e.message.slice(0, 160)));
    await p.goto(`http://127.0.0.1:${VP}/test/e2e/ballgap-probe.html?lat=${LAT}&jit=${Math.round(LAT * 0.15)}`);
    await p.waitForFunction('window.READY', { polling: 200, timeout: 60000 });
  }
  await A.evaluate(`start('create','')`);
  await A.waitForFunction('window.E2E.code', { timeout: 20000, polling: 200 });
  const code = await A.evaluate('window.E2E.code');
  await B.evaluate(`start('join','${code}')`); await wait(800); await A.evaluate('startRoom()');
  await A.waitForFunction('window.E2E.rep', { timeout: 120000, polling: 500 });
  await B.waitForFunction('window.E2E.rep', { timeout: 60000, polling: 500 });
  const a = await A.evaluate('window.E2E.rep'), bb = await B.evaluate('window.E2E.rep');
  console.log(`편도 ${LAT}ms (왕복 ${a.rtt}ms)`);
  assert(a.n > 200, `  상대가 공을 몰고 내 쪽으로 달린 프레임이 충분하다 (${a.n})`);
  assert(a.behindPct <= 1, `  공이 상대 몸 뒤로 들어가는 프레임 ${a.behindPct}% (고치기 전 67%)`);
  assert(Math.abs(a.gapAvg) < 0.5, `  상대 발 앞 공 처짐 평균 ${a.gapAvg}px (고치기 전 3.0)`);
  assert(bb.selfN > 200 && bb.selfGapMax < 1.5, `  내 드리블: 공이 발에서 최대 ${bb.selfGapMax}px (고치기 전 12px) · ${bb.selfN}프레임`);
  assert(a.jumps6 <= 3 && bb.jumps6 <= 3, `  공이 한 프레임에 6px 넘게 튀는 일이 거의 없다 (${a.jumps6} / ${bb.jumps6})`);
} finally {
  await b1.close().catch(() => {}); await b2.close().catch(() => {});
  kill();
}
console.log('e2e-ballgap.test.js 통과');
