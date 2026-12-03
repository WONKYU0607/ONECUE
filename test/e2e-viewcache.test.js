// [stated] **서버가 자고 있어도 우편함·퀘스트·순위가 지난번 내용으로 바로 보이고, 깨면 알아서 최신으로** (2026-12-03)
//
// 예전엔 서버가 자는(Render 무료, 15분 놀면 잠듦) 동안 이 화면들이 "서버에 연결하지 못했어요" 로만 보였고,
// 서버가 깬 뒤에도 나갔다 다시 들어와야 보였다.
//
// 앱과 게임 서버 사이에 **끌 수 있는 중계기**를 둔다 — 끄면 요청이 바로 끊긴다(자는 서버처럼 못 닿음).
// 그동안 진짜 서버에 직접 값을 바꿔 두고, 중계기를 켜면 화면이 그 값으로 바뀌는지 본다
import { spawn } from 'child_process';
import http from 'http';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-viewcache.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const GS = 9781, PX = 9782, VP = 5981;

// ── 끌 수 있는 중계기 ──
let asleep = false;
const px = http.createServer((req, res) => {
  if (asleep){ req.socket.destroy(); return; }
  const up = http.request({ host: '127.0.0.1', port: GS, path: req.url, method: req.method, headers: req.headers }, r2 => {
    res.writeHead(r2.statusCode, r2.headers); r2.pipe(res);
  });
  up.on('error', () => res.destroy());
  req.pipe(up);
});
await new Promise(r => px.listen(PX, '127.0.0.1', r));

const ps = [spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(GS), E2E_DEBUG: '1', E2E_FAKE_STORE: '1' }, stdio: 'ignore' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VP), '--host', '127.0.0.1', '--strictPort'],
        { env: { ...process.env, VITE_SERVER_URL: `ws://127.0.0.1:${PX}` }, stdio: 'ignore' })];
const kill = () => { ps.forEach(p => { try { p.kill('SIGKILL'); } catch { /* 무시 */ } }); try { px.close(); } catch { /* 무시 */ } };
process.on('exit', kill);
let up = false;
for (let i = 0; i < 60 && !up; i++){ try { up = (await fetch(`http://127.0.0.1:${VP}/src/main.jsx`)).ok; } catch { /* 아직 */ } if (!up) await wait(500); }
for (let i = 0; i < 40; i++){ try { if ((await fetch(`http://127.0.0.1:${GS}/health`)).ok) break; } catch { /* 아직 */ } await wait(300); }
if (!up){ kill(); skip('개발 서버가 안 뜸'); }

// 진짜 서버에 직접(중계기를 안 거치고) 값을 넣는다
const put = (u, v) => fetch(`http://127.0.0.1:${GS}/quest?act=__put&token=e2e-user${u}&v=${encodeURIComponent(JSON.stringify(v))}`).then(r => r.json());
const today = new Date().toISOString().slice(0, 10);

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.createBrowserContext();         // 같은 폰 — 저장소(localStorage)를 이어 쓴다
const errs = [];
async function open(u){
  const p = await ctx.newPage();
  await p.setViewport({ width: 411, height: 891, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  p.on('pageerror', e => errs.push(e.message.slice(0, 160)));
  await p.evaluateOnNewDocument(() => { try { localStorage.setItem('duel.lang', 'ko'); localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true })); } catch { /* 무시 */ } });
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${u}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 });
  await p.click('.screen.splash');
  await p.waitForSelector('.screen.home', { timeout: 20000 });
  return p;
}
const text = p => p.evaluate(() => (document.querySelector('.screen') || document.body).innerText);
const mailRows = p => p.evaluate(() => document.querySelectorAll('.mailbox .q-row').length);
const go = async (p, sel, screen) => { await p.click(sel); await p.waitForSelector(screen, { timeout: 10000 }); await wait(300); };
const home = async p => { await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await p.waitForSelector('.screen.home', { timeout: 10000 }); await wait(300); };
const OFF = '연결하지 못했어요', WAKING = '서버에 접속 중이에요', CACHED = '지난번에 받은 내용';

try {
  console.log('서버가 깨어 있을 때: 우편 2통 · 일일 접속 시간 10분 · 코인 700');
  await put('vc1', { coin: 700, mail: [{ id: 'd:x1', p: 'd', coin: 100, at: Date.now() }, { id: 'w:x2', p: 'w', coin: 300, at: Date.now() }],
                     qd: { key: today, v: { 'd.time': 600 }, got: [] } });
  {
    const p = await open('vc1');
    await wait(1500);                                   // 홈 위쪽 바가 퀘스트·우편을 받아 폰에 적는다
    await go(p, '.cost-entry.m', '.screen.mailbox'); await wait(800);
    assert(await mailRows(p) === 2, `  우편함 2통 (${await mailRows(p)})`);
    await home(p);
    await go(p, '.rank-card', '.rb-wrap'); await wait(1500);   // 순위도 한 번 받아 적는다
    await p.close();
  }

  console.log('서버가 잠든 뒤 앱을 새로 켜면: 지난번 내용이 바로 보인다');
  asleep = true;
  await put('vc1', { mail: [{ id: 'd:x1', p: 'd', coin: 100, at: Date.now() }, { id: 'w:x2', p: 'w', coin: 300, at: Date.now() },
                            { id: 'm:x3', p: 'm', coin: 500, at: Date.now() }] });     // 자는 동안 서버 쪽 값이 바뀐다(3통)
  const p = await open('vc1');
  {
    await go(p, '.cost-entry.m', '.screen.mailbox');
    await wait(1200);
    const tx = await text(p);
    assert(await mailRows(p) === 2, `  지난번 우편 2통이 바로 보인다 (${await mailRows(p)})`);
    assert(tx.includes('700'), '  코인도 지난번 값 700');
    assert(!tx.includes(OFF), `  "연결하지 못했어요" 가 안 뜬다`);
    await wait(8000);                                   // 첫 요청이 실패로 끝날 때까지
    const tx2 = await text(p);
    assert(tx2.includes(CACHED) && !tx2.includes(OFF), `  "접속 중 · 지난번에 받은 내용" 안내 (${tx2.split('\n').find(l => l.includes('서버')) || '없음'})`);
    // 받기는 서버만 한다 — 자는 동안 누르면 그렇다고 알린다
    await p.evaluate(() => { const bt = [...document.querySelectorAll('.mailbox .q-row button')][0]; if (bt) bt.click(); });
    await wait(9000);
    const tx3 = await text(p);
    assert(tx3.includes('잠시 후 다시 눌러 주세요'), '  받기를 누르면 "서버에 접속 중이에요. 잠시 후 다시 눌러 주세요"');
    assert(await mailRows(p) === 2, '  받은 것으로 치지 않는다 (2통 그대로)');
  }

  console.log('서버가 깨면: 그 화면 그대로 최신 내용으로 바뀐다 (나갔다 들어올 필요 없음)');
  asleep = false;
  {
    let n = 0;
    for (let i = 0; i < 16 && n !== 3; i++){ await wait(1000); n = await mailRows(p); }
    const tx = await text(p);
    assert(n === 3, `  서버 값 3통으로 바뀌었다 (${n})`);
    assert(!tx.includes(CACHED) && !tx.includes(OFF) && !tx.includes(WAKING), '  안내 문구가 사라졌다');
    await home(p);
  }

  console.log('퀘스트: 자는 동안 지난번 진행도, 날짜가 바뀌었으면 새 기간(0부터)');
  asleep = true;
  {
    await go(p, '.cost-entry.q', '.screen.quests'); await wait(1000);
    let tx = await text(p);
    const tm = () => p.evaluate(() => { const r = [...document.querySelectorAll('.q-row')].map(e => e.innerText).find(x => / \/ \d+:\d\d/.test(x)); const m = r && r.match(/(\d+):(\d\d) \//); return m ? (+m[1]) * 60 + (+m[2]) : -1; });
    const t1 = await tm();
    assert(t1 >= 600 && !tx.includes(OFF), `  일일 접속 시간이 지난번 값(10분) 이상 (${t1}초)`);
    await home(p);
    // 폰에 적힌 일일 칸을 어제 것으로 바꿔 둔다 → 오늘 열면 0 부터여야 한다
    await p.evaluate(() => { const a = JSON.parse(localStorage.getItem('duel.view.v1')); a.v.q.d.key = '2000-01-01'; localStorage.setItem('duel.view.v1', JSON.stringify(a)); });
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }); await p.click('.screen.splash');
    await p.waitForSelector('.screen.home', { timeout: 20000 });
    await go(p, '.cost-entry.q', '.screen.quests'); await wait(1000);
    tx = await text(p);
    const t2 = await tm();
    assert(t2 >= 0 && t2 < 120, `  어제 진행도(10분)는 안 보이고 새로 셈 (${t2}초 — 이번에 켠 뒤 시간만)`);
    await home(p);
  }

  console.log('순위: 자는 동안 지난번 내 등수·목록');
  {
    await go(p, '.rank-card', '.rb-wrap'); await wait(1500);
    const tx = await text(p);
    assert(!tx.includes(OFF), '  "연결하지 못했어요" 가 안 뜬다');
    await home(p);
  }
  await p.close();

  console.log('폰 인터넷이 끊겼으면 "접속 중" 으로 기다리지 않고 바로 "연결하지 못했어요"');
  asleep = true;
  {
    const q = await open('vc1');
    await go(q, '.cost-entry.m', '.screen.mailbox'); await wait(9000);
    assert((await text(q)).includes(CACHED), '  (인터넷은 있음) 접속 중 · 지난번 내용');
    await q.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); window.dispatchEvent(new Event('offline')); });
    await wait(500);
    const tx = await text(q);
    assert(tx.includes(OFF) && !tx.includes(WAKING), `  인터넷 끊김 → 바로 "연결하지 못했어요" (${tx.split('\n').find(l => l.includes('서버')) || '없음'})`);
    assert(await mailRows(q) === 3, '  지난번 우편은 그대로 보인다 (3통)');
    asleep = false;
    await q.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true }); window.dispatchEvent(new Event('online')); });
    let ok = false;
    for (let i = 0; i < 6 && !ok; i++){ await wait(500); const t2 = await text(q); ok = !t2.includes(OFF) && !t2.includes(WAKING) && !t2.includes(CACHED); }
    assert(ok, '  다시 연결되면 5초를 안 기다리고 바로 받아 안내가 사라진다');
    await q.close();
  }
  asleep = true;

  console.log('다른 계정으로 들어오면 남의 우편함이 안 보이고, 처음이면 "접속 중"');
  {
    const q = await open('vc2');
    await go(q, '.cost-entry.m', '.screen.mailbox'); await wait(9500);
    const tx = await text(q);
    assert(await mailRows(q) === 0, `  vc1 의 우편이 안 보인다 (${await mailRows(q)})`);
    assert(tx.includes(WAKING) && !tx.includes(OFF) && !tx.includes(CACHED), `  "서버에 접속 중이에요…" (${tx.split('\n').find(l => l.includes('서버')) || '없음'})`);
    asleep = false;
    let ok = false;
    for (let i = 0; i < 16 && !ok; i++){ await wait(1000); ok = !(await text(q)).includes(WAKING); }
    assert(ok, '  서버가 깨면 안내가 사라진다');
    await q.close();
  }
  assert(errs.length === 0, `  페이지 오류 없음 ${errs.join(' / ')}`);
} finally {
  await b.close();
  kill();
}
console.log('e2e-viewcache.test.js 통과');
