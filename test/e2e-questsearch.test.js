// [stated] **빠른 매칭을 찾는 중에도 퀘스트에 들어가서 받을 수 있다** (2026-11-23).
// 퀘스트 화면에 가 있어도 찾기는 계속되고, **상대가 잡히면 바로 게임 쪽으로**(VS 화면 → 게임) 넘어간다.
//
// 실제 앱 화면(개발 서버 + 진짜 게임 서버)으로 사람이 누르는 그대로 재현한다.
// 서버의 연결 상태는 `/health` 로 본다 — 화면만 보면 뒤에서 찾기가 끊겼는지 모른다.
import { spawn } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-questsearch.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9645, VP = 5845;
const slog = fs.openSync('/tmp/questsearch_srv.log', 'w');
const ps = [spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(SP), E2E_DEBUG: '1' }, stdio: ['ignore', slog, slog] }),
            spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VP), '--host', '127.0.0.1', '--strictPort'],
                  { env: { ...process.env, VITE_SERVER_URL: `ws://127.0.0.1:${SP}` }, stdio: 'ignore' })];
const kill = () => ps.forEach(p => { try { p.kill('SIGKILL'); } catch { /* 무시 */ } });
process.on('exit', kill);
let up = false;
for (let i = 0; i < 60 && !up; i++){ try { up = (await fetch(`http://127.0.0.1:${VP}/?e2e=1`)).ok; } catch { /* 아직 */ } if (!up) await wait(500); }
if (!up){ kill(); skip('개발 서버가 안 뜸'); }
for (let i = 0; i < 40; i++){ try { if ((await fetch(`http://127.0.0.1:${VP}/src/main.jsx`)).ok) break; } catch { /* 아직 */ } await wait(500); }

const health = async () => (await fetch(`http://127.0.0.1:${SP}/health?d=1`)).json();
const openSocks = async () => (await health()).socks.filter(x => x.state === 1).length;
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
let devNo = 0;
const dev = async () => {
  const u = 'qs' + (++devNo);
  const c = await b.createBrowserContext(); const p = await c.newPage();
  await p.setViewport({ width: 393, height: 851, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  p.on('pageerror', e => console.log('ERR', e.message.slice(0, 140)));
  await p.evaluateOnNewDocument(() => { try {
    localStorage.setItem('duel.lang', 'ko');
    localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
  } catch { /* 무시 */ } });
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${u}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash', { timeout: 20000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 20000 }).catch(() => {});
  await p.click('.screen.splash');
  await p.waitForSelector('.pvp-pane', { timeout: 20000 });
  return p;
};
const startGun1v1 = async p => {
  await p.click('.pvp-pane:nth-child(1)'); await wait(400);
  await p.click('.pvp-start');
};
const view = p => p.evaluate(() => ({
  home: !!document.querySelector('.screen.home'),
  quests: !!document.querySelector('.screen.quests'),
  qs: document.querySelector('.q-searching')?.textContent || '',
  status: document.querySelector('.pvp-status')?.textContent || '',
  vs: !!document.querySelector('.vs-over'),
  canvas: !!document.querySelector('canvas'),
}));
const secOf = s => +((s.match(/(\d+)초/) || [])[1] || -1);

try {
  console.log('찾는 중 퀘스트 → 하단 뒤로가기 → 홈: 찾기가 이어진다');
  const P = await dev();
  await wait(800);
  await startGun1v1(P);
  await wait(500);
  let v = await view(P);
  assert(v.home && /초/.test(v.status), `  찾기 시작 (${v.status})`);
  await P.click('.cost-entry.q'); await wait(400);
  v = await view(P);
  assert(v.quests, '  퀘스트 화면이 열린다');
  assert(/상대 찾는 중|서버 접속 중/.test(v.qs) && /초/.test(v.qs), `  퀘스트 화면에 찾는 중 표시 (${v.qs})`);
  assert(await openSocks() === 1, '  퀘스트 화면에서도 서버 연결(대기열)이 살아 있다');
  const s1 = secOf(v.qs);
  await wait(1100);
  const s2 = secOf((await view(P)).qs);
  assert(s2 > s1, `  초가 계속 올라간다 (${s1} → ${s2})`);
  await P.evaluate(() => history.back()); await wait(400);
  v = await view(P);
  assert(v.home && !v.quests, '  뒤로가기 → 홈으로');
  assert(/초/.test(v.status) && secOf(v.status) >= s2, `  홈에서도 같은 찾기가 이어진다 — 처음부터 다시 세지 않는다 (${v.status})`);
  assert(await openSocks() === 1, '  연결이 끊기지 않았다');

  console.log('다시 퀘스트로 → 거기서 상대가 잡히면 퀘스트를 닫고 VS 화면 → 게임');
  await P.click('.cost-entry.q'); await wait(300);
  assert((await view(P)).quests, '  퀘스트 화면');
  let sawVs = false, questsAtVs = true, inGame = false;
  for (let i = 0; i < 80 && !inGame; i++){
    v = await view(P);
    if (v.vs && !sawVs){ sawVs = true; questsAtVs = v.quests; }
    inGame = v.canvas;
    await wait(150);
  }
  assert(sawVs, '  상대가 잡히면 VS 화면이 뜬다');
  assert(!questsAtVs, '  VS 화면이 뜰 때 퀘스트 화면은 닫혀 있다');
  assert(inGame, '  VS 화면 뒤 게임으로 들어간다');
  await P.browserContext().close();
  await wait(12000);                                    // 서버가 방을 정리할 시간

  console.log('찾는 중 퀘스트 → 화면 위 ‹ 단추 → 홈: 찾기가 이어진다');
  const Q = await dev();
  await wait(800);
  await startGun1v1(Q);
  await wait(400);
  await Q.click('.cost-entry.q'); await wait(400);
  assert((await view(Q)).quests, '  퀘스트 화면');
  await Q.click('.screen.quests .bar-top .icon-btn'); await wait(400);
  v = await view(Q);
  assert(v.home && /초/.test(v.status), `  ‹ 로 홈에 와도 찾는 중 (${v.status})`);
  assert(await openSocks() === 1, '  연결이 끊기지 않았다');
  await Q.click('.pvp-cancel'); await wait(500);
  assert(!(await view(Q)).status, '  취소하면 찾는 표시가 사라진다');
  assert(await openSocks() === 0, '  취소하면 연결도 끊긴다');

  console.log('찾는 중 다른 화면(상점)으로 가면 예전처럼 찾기를 끝낸다');
  await startGun1v1(Q);
  await wait(400);
  await Q.click('.hb-shop'); await wait(600);
  assert(await openSocks() === 0, '  상점으로 가면 찾기가 끝난다 (연결 없음)');
  await Q.evaluate(() => history.back()); await wait(400);
  assert(!(await view(Q)).status, '  홈에 돌아와도 찾는 표시가 없다');
  await Q.browserContext().close();
  console.log('e2e-questsearch.test.js 통과');
} finally {
  await b.close().catch(() => {});
  kill();
}
