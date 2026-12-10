// [stated] **서버가 자고 있어도 우편함·퀘스트·친구·순위가 지난번 내용으로 바로 보이고, 깨면 알아서 최신으로** (2026-12-03)
//
// 예전엔 서버가 자는(Render 무료, 15분 놀면 잠듦) 동안 이 화면들이 "서버에 연결하지 못했어요" 로만 보였고,
// 서버가 깬 뒤에도 나갔다 다시 들어와야 보였다.
//
// 앱과 게임 서버 사이에 **끌 수 있는 중계기**를 둔다 — 끄면 요청이 바로 끊긴다(자는 서버처럼 못 닿음).
// 중계기는 **받은 요청을 전부 적어 둔다**(끊은 것도) — 자는 서버에 진짜 요청을 되풀이해 보내지 않는지,
// 받기·삭제를 보내지 않는지 센다.
// 친구 목록은 가짜 저장소에 넣을 길이 없어 중계기가 대신 답한다(`/friend?act=list`)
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
let asleep = false, holdMail = 0, rankBroken = false, lateMailOnce = false, dropMailOnce = false, errMailNext = false;
let errClaimNext = false, rankNoList = false;
let frList = [{ uid: 'f1', nick: 'Friendy', score: { gun: 1500, melee: 1100 }, on: true }];
// 순위: vc1 은 총격전만 기록이 있다(7등). 칼전·축구는 '기록 없음' + 상위 30명
const RLIST = Array.from({ length: 30 }, (_, i) => ({ rank: i + 1, nick: '랭커' + (i + 1), score: 3000 - i * 10 }));
const log = [];                                   // { at, path, act }
const px = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const act = u.searchParams.get('act') || '';
  log.push({ at: Date.now(), path: u.pathname, act, sec: +(u.searchParams.get('sec') || 0) });
  if (asleep){ req.socket.destroy(); return; }
  // 퀘스트 받기에 서버가 '오류' 로 답한다
  if (errClaimNext && u.pathname === '/quest' && act === 'claim'){
    errClaimNext = false;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: false, why: 'err' })); return;
  }
  // 내 등수는 주는데 상위 목록은 비어 온다
  if (u.pathname === '/rank' && rankNoList){
    const me = u.searchParams.get('uid') === 'e2e-uservc1' && u.searchParams.get('kind') === 'gun';
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(me ? { ok: true, kind: 'gun', rank: 7, total: 500, score: 1500, list: [] } : { ok: false, list: [] }));
    return;
  }
  if (u.pathname === '/rank' && rankBroken){              // 서버는 깨어 있는데 순위만 고장 (JSON 이 아닌 500)
    res.writeHead(500, { 'Access-Control-Allow-Origin': '*' }); res.end('oops'); return;
  }
  if (u.pathname === '/rank'){
    const me = u.searchParams.get('uid') === 'e2e-uservc1' && u.searchParams.get('kind') === 'gun';
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(me ? { ok: true, kind: 'gun', rank: 7, total: 500, score: 1500, list: RLIST } : { ok: false, why: '기록 없음', list: RLIST }));
    return;
  }
  if (u.pathname === '/friend' && (act === 'list' || act === '')){
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: true, friends: frList, reqIn: [], reqOut: [] }));
    return;
  }
  const go = () => {
    const up = http.request({ host: '127.0.0.1', port: GS, path: req.url, method: req.method, headers: req.headers }, r2 => {
      res.writeHead(r2.statusCode, r2.headers); r2.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  };
  // 받기는 서버가 바로 처리하는데 **답만 9.5초 늦게** — 앱은 8초에 끊으므로 '받아졌는지 모름' 이 된다
  // 받기가 서버까지 **안 가고** 끊긴다(9.5초 붙잡았다 끊음)
  if (dropMailOnce && u.pathname === '/quest' && act === 'mail'){
    dropMailOnce = false; setTimeout(() => res.destroy(), 9500); return;
  }
  // 다시 보낸 받기에 서버가 '오류' 로 답한다(DB 잠깐 실패 같은 것)
  if (errMailNext && u.pathname === '/quest' && act === 'mail' && !lateMailOnce && !dropMailOnce){
    errMailNext = false;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: false, why: 'err' })); return;
  }
  if (lateMailOnce && u.pathname === '/quest' && act === 'mail'){
    lateMailOnce = false;
    const up = http.request({ host: '127.0.0.1', port: GS, path: req.url, method: req.method, headers: req.headers }, r2 => {
      const chunks = []; r2.on('data', c => chunks.push(c));
      r2.on('end', () => setTimeout(() => { try { res.writeHead(r2.statusCode, r2.headers); res.end(Buffer.concat(chunks)); } catch { /* 앱이 이미 끊음 */ } }, 9500));
    });
    up.on('error', () => res.destroy()); req.pipe(up);
    return;
  }
  if (holdMail && u.pathname === '/quest' && act === 'mail') setTimeout(go, holdMail); else go();
});
await new Promise(r => px.listen(PX, '127.0.0.1', r));
const since = t0 => log.filter(e => e.at >= t0);
const countOf = (t0, path, acts) => since(t0).filter(e => e.path === path && (!acts || acts.includes(e.act))).length;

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
async function open(u, coinC = null){
  const p = await ctx.newPage();
  await p.setViewport({ width: 411, height: 891, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  p.on('pageerror', e => errs.push(e.message.slice(0, 160)));
  await p.evaluateOnNewDocument(c => { try {
    localStorage.setItem('duel.lang', 'ko'); localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
    localStorage.setItem('duel.e2e.fr', '1');      // 친구 요청도 검사 계정으로 서버에 보낸다(개발 서버 전용)
    if (c != null) localStorage.setItem('duel.coin.v1', JSON.stringify({ c, m: 2 }));
  } catch { /* 무시 */ } }, coinC);
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${u}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 });
  await p.click('.screen.splash');
  await p.waitForSelector('.screen.home', { timeout: 20000 });
  return p;
}
const text = p => p.evaluate(() => (document.querySelector('.screen') || document.body).innerText);
const hintOf = tx => tx.split('\n').find(l => l.includes('서버')) || '없음';
const mailRows = p => p.evaluate(() => document.querySelectorAll('.mailbox .q-row').length);
const coinTag = p => p.evaluate(() => (document.querySelector('.coin-tag') || {}).innerText || '');
const go = async (p, sel, screen) => { await p.click(sel); await p.waitForSelector(screen, { timeout: 10000 }); await wait(300); };
const home = async p => {
  await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await p.waitForSelector('.screen.home', { timeout: 10000 }); await wait(300);
  // 친구 화면에서 뒤로가기는 프로필 창으로 돌아간다(2026-12-10) — 창이 떠 있으면 한 번 더 닫는다
  if (await p.$('.prof-tab')){ await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await wait(400); }
};
const until = async (fn, ms) => { const end = Date.now() + ms; let v; while (Date.now() < end){ v = await fn(); if (v) return v; await wait(250); } return v; };
const OFF = '연결하지 못했어요', WAKING = '서버에 접속 중이에요', CACHED = '받은 내용이에요', AGAIN = '잠시 후 다시 눌러 주세요';
const AUTO = '연결되면 바로 처리돼요', FAIL = '받지 못했습니다', NETWAIT = '인터넷에 연결되면 바로 처리돼요';
// 받는 중 — 버튼 크기는 그대로 두고 도는 표시(`.pend`)
const pendOn = p => p.evaluate(() => !!document.querySelector('.pend'));
const EMPTY = '받을 우편이 없습니다';
const friendTab = p => p.evaluate(() => { const bt = [...document.querySelectorAll('.rb-tabs .menu-btn')].find(e => e.innerText.includes('친구')); if (bt) bt.click(); return !!bt; });
const rbNicks = p => p.evaluate(() => [...document.querySelectorAll('.rb-row .rb-nick')].map(e => e.innerText));
const rbMe = p => p.evaluate(() => (document.querySelector('.rb-me .rb-rank') || {}).innerText || '');
const rcText = p => p.evaluate(() => [...document.querySelectorAll('.rank-card .rc-rank')].map(e => e.innerText));
const kindTab = (p, nm) => p.evaluate(n => { const bt = [...document.querySelectorAll('.rb-tabs .menu-btn')].find(e => e.innerText.trim() === n); if (bt) bt.click(); return !!bt; }, nm);

try {
  console.log('서버가 깨어 있을 때: 우편 2통 · 일일 접속 시간 10분(다 참) · 코인 700 · 친구 1명');
  await put('vc1', { coin: 700, mail: [{ id: 'd:x1', p: 'd', coin: 100, at: Date.now() }, { id: 'w:x2', p: 'w', coin: 300, at: Date.now() }],
                     qd: { key: today, v: { 'd.time': 600 }, got: [] } });
  {
    const p = await open('vc1');
    await wait(1500);                                   // 홈 위쪽 바가 퀘스트·우편을 받아 폰에 적는다
    await go(p, '.cost-entry.m', '.screen.mailbox'); await wait(800);
    assert(await mailRows(p) === 2, `  우편함 2통 (${await mailRows(p)})`);
    await home(p);
    await go(p, '.rank-card', '.rb-wrap'); await wait(1500);   // 순위도 한 번 받아 적는다
    assert((await rbMe(p)).startsWith('7등'), `  총격전 내 등수 7등 (${await rbMe(p)})`);
    assert((await rbNicks(p)).includes('랭커1'), '  상위 목록');
    await friendTab(p);
    const nk = await until(() => rbNicks(p).then(a => a.includes('Friendy') && a), 6000);
    assert(nk, `  순위 친구 탭에 Friendy (${nk})`);
    await home(p);
    await p.close();
  }

  console.log('서버가 잠든 뒤 앱을 새로 켜면: 지난번 내용이 바로 보이고, 자는 서버에 진짜 요청을 되풀이하지 않는다');
  asleep = true;
  await put('vc1', { mail: [{ id: 'd:x1', p: 'd', coin: 100, at: Date.now() }, { id: 'w:x2', p: 'w', coin: 300, at: Date.now() },
                            { id: 'm:x3', p: 'm', coin: 500, at: Date.now() }] });     // 자는 동안 서버 쪽 값이 바뀐다(3통)
  frList = [...frList, { uid: 'f2', nick: 'Newbie', score: { gun: 900, melee: 900 }, on: false }];
  // 홈 위쪽 바의 코인(950)이 우편함 저장본(700)보다 새것인 경우 — 판 보상·구매는 위쪽 바 값만 바꾼다
  const p = await open('vc1', 950);
  {
    // 홈 순위 칸: 적어 둔 내 등수는 바로, **적어 둔 적 없는(기록 없음) 종목은 예전처럼 '불러오는 중'**
    // (지난번 목록만 있다고 '기록 없음' 을 띄우면 서버가 깬 뒤 등수로 글자가 튈 수 있다)
    const rc = await rcText(p);
    assert(rc[0].startsWith('7등') && rc[1] === '불러오는 중' && rc[2] === '불러오는 중', `  홈 순위 칸 (${rc.join(' | ')})`);
  }
  {
    // 저장본을 3분 전에 받은 것으로 — 안내가 "3분 전에 받은 내용이에요" 여야 한다
    await p.evaluate(() => { const a = JSON.parse(localStorage.getItem('duel.view.v1')); a.at = { ...(a.at || {}), q: Date.now() - 185000 }; localStorage.setItem('duel.view.v1', JSON.stringify(a)); });
    await go(p, '.cost-entry.m', '.screen.mailbox');
    await wait(1200);
    const tx = await text(p);
    assert(await mailRows(p) === 2, `  지난번 우편 2통이 바로 보인다 (${await mailRows(p)})`);
    assert(await coinTag(p) === '950', `  코인은 더 새것(위쪽 바 값 950) (${await coinTag(p)})`);
    assert(!tx.includes(OFF), `  "연결하지 못했어요" 가 안 뜬다`);
    const t0 = Date.now();
    await wait(16000);
    const tx2 = await text(p);
    assert(tx2.includes('3분 전에 받은 내용이에요') && !tx2.includes(OFF), `  "서버에 접속 중이에요 · 3분 전에 받은 내용이에요" (${hintOf(tx2)})`);
    const reads = countOf(t0, '/quest', ['read']), health = countOf(t0, '/health');
    assert(reads === 0, `  16초 동안 자는 서버에 퀘스트 읽기를 다시 안 보냈다 (${reads}번)`);
    assert(health >= 3, `  깼는지는 /health 로만 본다 (${health}번)`);
    // 받기는 서버만 한다 — 자는 동안 누르면 **보내지 않고** "받는 중…" 으로 기다린다 (다시 누르라고 안 한다)
    const t1 = Date.now();
    await p.evaluate(() => { const bt = [...document.querySelectorAll('.mailbox .q-row button')][0]; if (bt) bt.click(); });
    const said = await until(async () => (await text(p)).includes(AUTO) && await pendOn(p), 5000);
    assert(said, `  받기를 누르면 버튼에 도는 표시 · "${AUTO}" (${((Date.now() - t1) / 1000).toFixed(1)}초)`);
    await wait(6000);
    assert(countOf(t1, '/quest', ['mail']) === 0, '  6초 동안 받기 요청을 자는 서버에 안 보냈다');
    assert(await mailRows(p) === 2, '  받은 것으로 치지 않는다 (2통 그대로)');
    assert(!(await text(p)).includes(AGAIN), '  "다시 눌러 주세요" 라고 하지 않는다');
    assert(await p.evaluate(() => [...document.querySelectorAll('.mailbox .q-row button')].every(b => b.disabled)), '  기다리는 동안 버튼은 꺼져 있다');
  }

  console.log('서버가 깨면: 누르고 기다리던 받기가 알아서 된다 · 받는 동안 버튼이 다시 켜지지 않는다 (두 번 눌림 방지)');
  {
    holdMail = 6000;                                   // 받기 답을 6초 늦춘다 — 그사이 '깸' 으로 다시 받기가 끝난다
    asleep = false;
    const t1 = Date.now();
    let on = 0, seen = 0;
    while (Date.now() - t1 < 5500){
      const st = await p.evaluate(() => [...document.querySelectorAll('.mailbox .q-row button, .mailbox .q-takeall')].map(b => b.disabled));
      seen++; if (st.some(d => !d)) on++;
      await wait(200);
    }
    assert(countOf(t1, '/quest', ['read']) >= 1, `  그사이 서버가 깨서 다시 받았다 (${countOf(t1, '/quest', ['read'])}번)`);
    assert(on === 0, `  받는 6초 동안 버튼이 한 번도 안 켜졌다 (${on}/${seen})`);
    holdMail = 0;
    const n = await until(async () => (await mailRows(p)) === 2 && !(await text(p)).includes(WAKING), 8000);
    const tx = await text(p);
    assert(n, `  서버 값 3통에서 하나 받아 2통 (${await mailRows(p)})`);
    assert(await coinTag(p) === '800', `  코인 700+100 (${await coinTag(p)})`);
    assert(!tx.includes(CACHED) && !tx.includes(OFF) && !tx.includes(WAKING) && !tx.includes(AGAIN), '  안내 문구가 사라졌다');
    assert(!tx.includes(AUTO) && !(await pendOn(p)), '  받는 중 표시가 끝났다');
    assert(countOf(t1, '/quest', ['mail']) === 1, `  받기 요청은 한 번 (${countOf(t1, '/quest', ['mail'])})`);
  }

  console.log('받기 답만 끊기면(서버는 처리함): 깨어 있는 걸 보고 다시 보내고, 두 번 안 받고, "실패" 라고 안 한다');
  {
    lateMailOnce = true;
    const t1 = Date.now();
    await p.evaluate(() => { const bt = [...document.querySelectorAll('.mailbox .q-row button')][0]; if (bt) bt.click(); });   // 300 코인
    const done = await until(async () => (await mailRows(p)) === 1 && !(await pendOn(p)), 30000);
    const tx = await text(p);
    assert(done, `  하나 받아 1통 (${await mailRows(p)})`);
    assert(await coinTag(p) === '1,100', `  코인 800+300 — 한 번만 (${await coinTag(p)})`);
    assert(!tx.includes(FAIL) && !tx.includes(AGAIN), `  "받지 못했습니다" 라고 하지 않는다`);
    assert(countOf(t1, '/quest', ['mail']) === 2, `  받기 요청 2번(끊긴 것 + 다시) (${countOf(t1, '/quest', ['mail'])})`);
  }

  console.log('답이 끊긴 뒤 다시 보낸 받기에 서버가 오류로 답하면: 짐작하지 않고 다시 받아 온 우편함으로 판단');
  {
    // 가: 처음 것은 서버가 받았다(답만 끊김) → 다시 보낸 건 오류 → 우편함에서 빠졌으니 받아진 것. '실패' 라고 안 한다
    lateMailOnce = true; errMailNext = true;
    await p.evaluate(() => { const bt = [...document.querySelectorAll('.mailbox .q-row button')][0]; if (bt) bt.click(); });   // 500 코인
    const done = await until(async () => (await mailRows(p)) === 0 && !(await pendOn(p)), 30000);
    let tx = await text(p);
    assert(done && await coinTag(p) === '1,600', `  받아졌다 — 0통 · 코인 1,600 (${await mailRows(p)}통 · ${await coinTag(p)})`);
    assert(!tx.includes(FAIL), '  "받지 못했습니다" 라고 하지 않는다');
    // 나: 처음 것이 서버까지 안 갔다 → 다시 보낸 건 오류 → 우편이 남아 있으니 실패라고 알린다
    await put('vc1', { mail: [{ id: 'y:1', p: 'd', coin: 200, at: Date.now() }] });
    await home(p); await wait(2500);
    await go(p, '.cost-entry.m', '.screen.mailbox'); await wait(1000);
    assert(await mailRows(p) === 1, `  새 우편 1통 (${await mailRows(p)})`);
    dropMailOnce = true; errMailNext = true;
    await p.evaluate(() => { const bt = [...document.querySelectorAll('.mailbox .q-row button')][0]; if (bt) bt.click(); });
    const said = await until(() => text(p).then(x => x.includes(FAIL)), 30000);
    tx = await text(p);
    assert(said && await mailRows(p) === 1 && await coinTag(p) === '1,600', `  안 받아졌다 — "받지 못했습니다" · 1통 그대로 · 코인 그대로 (${await mailRows(p)}통 · ${await coinTag(p)})`);
    await home(p);
  }

  console.log('퀘스트: 자는 동안 지난번 진행도, 받기를 눌러도 아무것도 안 보낸다(접속 시간이 날아가지 않게), 날짜가 바뀌면 0부터');
  asleep = true;
  // 앱은 방금(2초 안) 받은 퀘스트 값을 같이 쓴다(`READ_SHARE_MS`) — 홈에 돌아오며 받은 것. 그보다 뒤에 연다
  // (진짜 서버는 받자마자 2초 안에 잠들지 않는다)
  await wait(2500);
  {
    await go(p, '.cost-entry.q', '.screen.quests'); await wait(1500);
    let tx = await text(p);
    const tm = () => p.evaluate(() => { const r = [...document.querySelectorAll('.q-row')].map(e => e.innerText).find(x => / \/ \d+:\d\d/.test(x)); const m = r && r.match(/(\d+):(\d\d) \//); return m ? (+m[1]) * 60 + (+m[2]) : -1; });
    const t1 = await tm();
    assert(t1 >= 600 && !tx.includes(OFF), `  일일 접속 시간이 지난번 값(10분) 이상 (${t1}초)`);
    const t2 = Date.now();
    // [보상 한번에 받기] 를 누른다 — 이 버튼(과 전부 완료 보상)은 **탭마다 있어서** 다른 탭에 잘못 돌 수 있다
    const clicked = await p.evaluate(() => { const bt = document.querySelector('.q-takeall'); if (bt && !bt.disabled){ bt.click(); return true; } return false; });
    assert(clicked, '  다 찬 퀘스트가 있어 [보상 한번에 받기] 가 켜져 있다');
    const said = await until(async () => (await text(p)).includes(AUTO) && await pendOn(p), 5000);
    assert(said, `  도는 표시 · "${AUTO}"`);
    const dup = (await text(p)).split(WAKING).length - 1;
    assert(dup === 1, `  "서버에 접속 중이에요" 는 한 번만 (${dup}번)`);
    // 기다리는 동안 다른 탭(주간)으로 가면 그 탭의 [받기]·[한번에] 는 받는 중이 아니다
    await p.evaluate(() => document.querySelectorAll('.q-tabs .room-btn')[1].click()); await wait(400);
    assert(!(await pendOn(p)), '  주간 탭에는 도는 표시가 없다');
    await p.evaluate(() => document.querySelectorAll('.q-tabs .room-btn')[0].click()); await wait(400);
    assert(await pendOn(p), '  일일 탭으로 오면 다시 보인다');
    await wait(4000);
    assert(countOf(t2, '/quest', ['claim', 'time']) === 0, `  5초 동안 받기·접속 시간을 자는 서버에 안 보냈다 (${since(t2).map(e => e.act).join(',')})`);
    // 깼는데 서버가 받기에 '오류' 로 답한다 → 다시 받아 온 퀘스트가 아직 받을 수 있으니 "받지 못했습니다" (예전엔 아무 말 없음)
    errClaimNext = true;
    asleep = false;
    const failed = await until(async () => (await text(p)).includes(FAIL) && !(await pendOn(p)), 15000);
    assert(failed, `  서버가 거절하면 "받지 못했습니다"`);
    assert(countOf(t2, '/quest', ['claim']) === 1, `  받기 요청은 한 번 (${countOf(t2, '/quest', ['claim'])})`);
    // 다시 누르면 받아진다
    await p.evaluate(() => document.querySelector('.q-takeall').click());
    const got = await until(async () => (await text(p)).includes('받음') && !(await pendOn(p)) && !(await text(p)).includes(FAIL), 15000);
    assert(got, '  다시 누르면 받아 [받음] · 실패 안내는 사라진다');
    // 지난번 내용을 보고 눌렀는데 **이미 받은 것**(다른 기기에서 받음) → 서버는 '없음' → 다시 받아 보니 [받음] → 알리지 않는다
    asleep = true;
    await home(p); await wait(2500);
    await p.evaluate(() => { const a = JSON.parse(localStorage.getItem('duel.view.v1')); a.v.q.d.got = []; localStorage.setItem('duel.view.v1', JSON.stringify(a)); });
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }); await p.click('.screen.splash');
    await p.waitForSelector('.screen.home', { timeout: 20000 }); await wait(1500);
    await go(p, '.cost-entry.q', '.screen.quests'); await wait(1500);
    const t4 = Date.now();
    await p.evaluate(() => { const bt = document.querySelector('.q-takeall'); if (bt && !bt.disabled) bt.click(); });
    await wait(1500);
    asleep = false;
    const settled = await until(async () => (await text(p)).includes('받음') && !(await pendOn(p)), 15000);
    await wait(800);
    assert(settled && countOf(t4, '/quest', ['claim']) === 1, `  이미 받은 걸 다시 눌러도 서버에 한 번 묻고 [받음] (${countOf(t4, '/quest', ['claim'])})`);
    assert(!(await text(p)).includes(FAIL), '  이미 받은 것이면 "받지 못했습니다" 라고 하지 않는다');
    asleep = true;
    await home(p);
    await wait(2500);                                    // READ_SHARE_MS 뒤로
    // 폰에 적힌 일일 칸을 어제 것으로 바꿔 둔다 → 오늘 열면 0 부터여야 한다
    await p.evaluate(() => { const a = JSON.parse(localStorage.getItem('duel.view.v1')); a.v.q.d.key = '2000-01-01'; localStorage.setItem('duel.view.v1', JSON.stringify(a)); });
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }); await p.click('.screen.splash');
    await p.waitForSelector('.screen.home', { timeout: 20000 });
    await go(p, '.cost-entry.q', '.screen.quests'); await wait(1000);
    tx = await text(p);
    const t3 = await tm();
    assert(t3 >= 0 && t3 < 120, `  어제 진행도(10분)는 안 보이고 새로 셈 (${t3}초 — 이번에 켠 뒤 시간만)`);
    await home(p);
  }

  console.log('순위: 자는 동안 지난번 등수, 친구 탭은 지난번 친구 목록(나 혼자가 아님) → 깨면 알아서 새 목록');
  {
    await go(p, '.rank-card', '.rb-wrap'); await wait(1500);
    const tx = await text(p);
    assert(!tx.includes(OFF), '  "연결하지 못했어요" 가 안 뜬다');
    assert((await rbMe(p)).startsWith('7등') && (await rbNicks(p)).includes('랭커1'), `  총격전: 지난번 내 등수 · 목록 (${await rbMe(p)})`);
    await kindTab(p, '칼전');
    const ml = await until(() => rbNicks(p).then(a => a.includes('랭커1') && a), 2000);
    assert(ml, '  칼전(내 기록 없음): 지난번 목록이 바로 보인다');
    await wait(1500);
    const me2 = await rbMe(p);
    assert(me2 !== '기록 없음' && !me2.includes('연결하지'), `  칼전 내 칸은 '기록 없음' 이 아니다 (${me2})`);
    await kindTab(p, '총격전');
    // 홈 칼전 칸으로 바로 열면 **첫 화면부터** 지난번 목록 (서버·Firestore 답을 기다리지 않는다)
    await home(p);
    await p.evaluate(() => document.querySelectorAll('.rank-card')[1].click());
    await p.waitForSelector('.rb-wrap', { timeout: 10000 });
    const first = await rbNicks(p);
    assert(first.includes('랭커1'), `  칼전 칸으로 열면 첫 화면부터 목록 (${first.length}줄)`);
    await home(p);
    await go(p, '.rank-card', '.rb-wrap'); await wait(800);
    await friendTab(p);
    const nk = await until(() => rbNicks(p).then(a => a.includes('Friendy') && a), 2000);
    assert(nk && !nk.includes('Newbie'), `  2초 안에 지난번 친구 Friendy (${nk})`);
    asleep = false;
    const nk2 = await until(() => rbNicks(p).then(a => a.includes('Newbie') && a), 12000);
    assert(nk2, `  깨면 새 친구 Newbie 까지 (${nk2})`);
    asleep = true;
    await home(p);
  }

  console.log('친구 화면: 자는 동안 지난번 목록, 삭제를 눌러도 보내지 않고 바로 알린다');
  {
    // 저장본을 45초 전에 받은 것으로 — 처음엔 "방금", 화면을 켜 둔 채 30초가 지나면 "1분 전에" 로 바뀌어야 한다
    await p.evaluate(() => { const a = JSON.parse(localStorage.getItem('duel.view.v1')); a.at = { ...(a.at || {}), fr: Date.now() - 45000 }; localStorage.setItem('duel.view.v1', JSON.stringify(a)); });
    await p.evaluate(() => document.querySelector('.prof-btn')?.click()); await wait(800);
    await p.evaluate(() => document.querySelector('.prof-link')?.click());
    await p.waitForSelector('.screen', { timeout: 5000 }); await wait(1500);
    assert((await text(p)).includes('방금 받은 내용이에요'), `  처음엔 "방금 받은 내용이에요" (${hintOf(await text(p))})`);
    const ticked = await until(() => text(p).then(x => x.includes('1분 전에 받은 내용이에요')), 34000);
    assert(ticked, `  켜 둔 채 30초 지나면 "1분 전에 받은 내용이에요" (${hintOf(await text(p))})`);
    const tx = await text(p);
    assert(tx.includes('Friendy') && tx.includes('Newbie'), `  지난번 친구 둘이 보인다`);
    assert(/(방금|\d+분 전에) 받은 내용이에요/.test(tx) && !tx.includes(OFF), `  "접속 중 · 방금/N분 전에 받은 내용" (${hintOf(tx)})`);
    const t1 = Date.now();
    await p.evaluate(() => { const bt = document.querySelector('.fr-acts .fr-btn'); if (bt) bt.click(); });
    const said = await until(() => text(p).then(x => x.includes(AUTO)), 5000);
    assert(said, `  삭제를 누르면 "${AUTO}"`);
    await wait(5000);
    assert(countOf(t1, '/friend', ['remove']) === 0, '  5초 동안 삭제 요청을 자는 서버에 안 보냈다');
    asleep = false;
    const sent = await until(() => countOf(t1, '/friend', ['remove']) === 1, 15000);
    assert(sent, '  서버가 깨면 삭제를 알아서 한 번 보낸다');
    const cleared = await until(() => text(p).then(x => !x.includes(AUTO)), 8000);
    assert(cleared, '  기다림 안내가 사라진다');
    asleep = true;
    await home(p);
  }

  console.log('접속 시간: 서버에 못 보낸 초를 버리지 않고 들고 있다가 다음에 같이 보낸다');
  {
    const hide = h => p.evaluate(hh => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hh ? 'hidden' : 'visible') }); document.dispatchEvent(new Event('visibilitychange')); }, h);
    await wait(6000);                                   // 몇 초 쌓는다
    const t1 = Date.now();
    await hide(true); await wait(1500); await hide(false);   // 화면을 내리면 보낸다 → 자는 서버라 실패
    const s1 = Math.max(0, ...since(t1).filter(e => e.act === 'time').map(e => e.sec));
    assert(s1 >= 3, `  자는 서버에 보내다 실패한 몫 ${s1}초`);
    await wait(4000);
    asleep = false;
    const t2 = Date.now();
    await hide(true); await wait(2500); await hide(false);
    const s2 = Math.max(0, ...since(t2).filter(e => e.act === 'time').map(e => e.sec));
    assert(s2 >= s1 + 2, `  다음에 보낼 때 못 보낸 몫까지 같이 (${s2}초 ≥ ${s1}+새로 센 초)`);
    asleep = true;
  }
  await p.close();

  console.log('폰 인터넷이 끊겼으면 "접속 중" 으로 기다리지 않고 바로 "연결하지 못했어요"');
  {
    const q = await open('vc1');
    await go(q, '.cost-entry.m', '.screen.mailbox'); await wait(2000);
    assert((await text(q)).includes(CACHED), '  (인터넷은 있음) 접속 중 · 지난번 내용');
    await q.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); window.dispatchEvent(new Event('offline')); });
    await wait(500);
    const tx = await text(q);
    assert(tx.includes(OFF) && !tx.includes(WAKING), `  인터넷 끊김 → 바로 "연결하지 못했어요" (${hintOf(tx)})`);
    assert(await mailRows(q) === 1, `  지난번 우편은 그대로 보인다 (1통) (${await mailRows(q)})`);
    await q.evaluate(() => { const bt = [...document.querySelectorAll('.mailbox .q-row button')][0]; if (bt) bt.click(); });
    const nw = await until(() => text(q).then(x => x.includes(NETWAIT)), 5000);
    assert(nw, `  인터넷이 끊긴 채 받기를 누르면 "${NETWAIT}"`);
    asleep = false;
    await q.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true }); window.dispatchEvent(new Event('online')); });
    const ok = await until(async () => { const t2 = await text(q); return !t2.includes(OFF) && !t2.includes(WAKING) && !t2.includes(CACHED); }, 3000);
    assert(ok, '  다시 연결되면 기다리지 않고 바로 받아 안내가 사라진다');
    const took = await until(async () => (await mailRows(q)) === 0 && !(await text(q)).includes(NETWAIT), 12000);
    assert(took && await coinTag(q) === '1,900', `  기다리던 받기도 알아서 됐다 (${await mailRows(q)}통 · ${await coinTag(q)})`);
    await q.close();
  }
  console.log('서버는 깨어 있는데 순위 받기만 계속 실패하면: 3번까지만 다시 묻는다 (DB 읽기가 쌓이지 않게)');
  asleep = false; rankBroken = true;
  {
    const q = await open('vc1');
    await wait(1500);
    const t0 = Date.now();
    await go(q, '.rank-card', '.rb-wrap');
    await wait(40000);
    const n = since(t0).filter(e => e.path === '/rank').length;
    assert(n >= 2 && n <= 4, `  40초 동안 순위 요청 ${n}번 (처음 1 + 다시 3 이하)`);
    assert((await rbMe(q)).startsWith('7등'), `  지난번 등수는 그대로 (${await rbMe(q)})`);
    await q.close();
  }
  rankBroken = false;

  console.log('순위: 내 등수는 받았는데 상위 목록이 비어 오면 지난번 목록');
  rankNoList = true;
  {
    const q = await open('vc1');
    await wait(1500);
    await go(q, '.rank-card', '.rb-wrap'); await wait(2500);
    const nk = await rbNicks(q);
    assert((await rbMe(q)).startsWith('7등') && nk.includes('랭커1'), `  7등 · 지난번 목록 (${await rbMe(q)} · ${nk.length}줄)`);
    await q.close();
  }
  rankNoList = false;

  console.log('접속 시간: 못 보낸 채 앱이 꺼져도 다음에 켜면 이어서 보낸다');
  {
    const q = await open('vc1');
    await wait(24000);                                  // 홈에서 24초 쌓는다(10초마다 폰에 적는다)
    asleep = true;                                      // 꺼지는 순간 보내기도 실패하게
    await q.close();
    asleep = false;
    const q2 = await open('vc1');
    await wait(2500);
    const t1 = Date.now();
    await q2.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    await wait(2000);
    const s = Math.max(0, ...since(t1).filter(e => e.act === 'time').map(e => e.sec));
    assert(s >= 18, `  다시 켠 뒤 보낸 접속 시간 ${s}초 — 꺼지기 전 몫(약 20초)이 들어 있다`);
    await q2.close();
  }
  asleep = true;

  console.log('다른 계정으로 들어오면 남의 우편함이 안 보이고, 처음이면 "접속 중" (비어 있다고 하지 않는다)');
  {
    const q = await open('vc2');
    await go(q, '.cost-entry.m', '.screen.mailbox'); await wait(3000);
    const tx = await text(q);
    assert(await mailRows(q) === 0, `  vc1 의 우편이 안 보인다 (${await mailRows(q)})`);
    assert(tx.includes(WAKING) && !tx.includes(OFF) && !tx.includes(CACHED), `  "서버에 접속 중이에요…" (${hintOf(tx)})`);
    assert(!tx.includes(EMPTY), `  모르는데 "${EMPTY}" 라고 하지 않는다`);
    asleep = false;
    const ok = await until(() => text(q).then(x => !x.includes(WAKING)), 8000);
    assert(ok, '  서버가 깨면 안내가 사라진다');
    assert((await text(q)).includes(EMPTY), `  받아 보니 정말 없으면 "${EMPTY}"`);
    await q.close();
  }
  assert(errs.length === 0, `  페이지 오류 없음 ${errs.join(' / ')}`);
} finally {
  await b.close();
  kill();
}
console.log('e2e-viewcache.test.js 통과');
