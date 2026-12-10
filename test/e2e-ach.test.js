// [stated] **업적·칭호 — 실제 앱 화면으로** (2026-12-06).
//
// 개발 서버 + 진짜 게임 서버(가짜 저장소)로 돌린다:
//  1. 코스튬 → [칭호] 칸: 장착한 칭호 · 얻은 수 N/50 · 목록(얻은 것 먼저) · 못 얻은 건 '지금 / 목표 · N 남음'
//  2. 얻은 칭호 [장착] → 바로 바뀌고 서버에도 들어간다 · 다시 켜도 그대로 · 프로필 창 이름 밑에 칭호
//  3. 빠른 매칭 VS 화면에 내 칭호 (등급 색)
//  4. 체력이 가득 찬 채 이기면 — 서버가 판 결과로 업적을 세서 '무결점'·'총잡이'(총격전 10승) 를 얻는다
//  5. [해제] → 서버에서도 벗는다 · 영어 화면
import { spawn } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-ach.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const { xpAt } = await import('../src/state/level.js');
const A = await import('../src/state/achieve.js');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9088, VP = 5588;
const SHOTS = process.env.ACH_SHOTS || '';          // 화면 사진을 남길 곳 (눈으로 볼 때만)
const slog = fs.openSync('/tmp/ach_srv.log', 'w');
const ps = [spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(SP), E2E_DEBUG: '1', E2E_FAKE_STORE: '1' }, stdio: ['ignore', slog, slog] }),
            spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VP), '--host', '127.0.0.1', '--strictPort'],
                  { env: { ...process.env, VITE_SERVER_URL: `ws://127.0.0.1:${SP}` }, stdio: 'ignore' })];
const kill = () => ps.forEach(p => { try { p.kill('SIGKILL'); } catch { /* 무시 */ } });
process.on('exit', kill);
let up = false;
for (let i = 0; i < 60 && !up; i++){ try { up = (await fetch(`http://127.0.0.1:${VP}/?e2e=1`)).ok; } catch { /* 아직 */ } if (!up) await wait(500); }
if (!up){ kill(); skip('개발 서버가 안 뜸'); }
for (let i = 0; i < 40; i++){ try { if ((await fetch(`http://127.0.0.1:${VP}/src/main.jsx`)).ok) break; } catch { /* 아직 */ } await wait(500); }
for (let i = 0; i < 40; i++){ try { if ((await fetch(`http://127.0.0.1:${SP}/health`)).ok) break; } catch { /* 아직 */ } await wait(300); }

const U = 'ach';
const api = (q = {}) => fetch(`http://127.0.0.1:${SP}/quest?` + new URLSearchParams({ token: 'e2e-user' + U, ...q })).then(r => r.json());
const put = v => api({ act: '__put', v: JSON.stringify(v) });
const docNow = async () => (await api({ act: '__get' })).v || {};
// 가짜 저장소는 점수·연승 칸이 평평하다 — 서버(`achView`)와 같게 펴서 센다
const statsOf = d => A.achStats({ ...d, score: { gun: d.gun, melee: d.melee }, streak: { gun: d.sgun | 0, melee: d.smelee | 0, soccer: d.ssoccer | 0 } });

// 총격전 9승(10승 '총잡이' 하나 전) · 누적 출석 7(개근생) · 12레벨 · 체력 업적 없음
const today = new Date().toISOString().slice(0, 10);
await put({ coin: 500, tk: 5, at: Date.now(), xp: xpAt(12) + 10, lvGot: 12,
  record: { gun: { w: 9, l: 4, d: 0 } }, ach: { c: { att: 7 } }, att: { m: today.slice(0, 7), n: 3, last: today, ad: true } });

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const errs = [];
try {
  const c = await b.createBrowserContext(); const p = await c.newPage();
  await p.setViewport({ width: 393, height: 851, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  p.on('pageerror', e => errs.push(e.message.slice(0, 200)));
  await p.evaluateOnNewDocument(() => { try {
    if (!localStorage.getItem('duel.lang')) localStorage.setItem('duel.lang', 'ko');
    localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
  } catch { /* 무시 */ } });
  const enter = async () => {
    await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${U}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
    await p.click('.screen.splash');
    await p.waitForSelector('.screen.home', { timeout: 20000 });
    await wait(1200);
  };
  const shot = async name => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png` }); };
  const back = async () => { await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await wait(500); };
  const openTitles = async () => {
    await p.evaluate(() => [...document.querySelectorAll('.home-row .cost-entry')].find(x => !x.classList.contains('ic'))?.click());
    await p.waitForSelector('.screen.cost', { timeout: 8000 });
    await p.click('.cost-ttab');
    await p.waitForSelector('.ttl-row', { timeout: 5000 }).catch(async e => { await p.screenshot({ path: '/tmp/ach_fail.png' }); throw e; });
    await wait(1000);                                 // 칸을 열 때 서버 값으로 맞춘다
  };
  const listOf = () => p.evaluate(() => ({
    cur: document.querySelector('.ttl-cur')?.textContent || '', cnt: document.querySelector('.ttl-cnt')?.textContent || '',
    tab: document.querySelector('.cost-ttab')?.textContent || '',
    rows: [...document.querySelectorAll('.ttl-row')].map(r => ({ id: r.dataset.id, got: r.classList.contains('got'), on: r.classList.contains('on'),
      num: r.querySelector('.ttl-num')?.textContent || '', btn: r.querySelector('.ttl-eq')?.textContent || '',
      name: r.querySelector('.ttl-name')?.textContent || '', desc: r.querySelector('.ttl-desc')?.textContent || '' }))
  }));
  await enter();

  console.log('코스튬 → [칭호] 칸 — 얻은 수 · 목록 · 남은 양');
  let want;
  {
    await openTitles();
    const s = statsOf(await docNow());
    want = A.ACH.filter(a => A.achDone(s, a)).map(a => a.id).sort();
    const v = await listOf();
    assert(v.rows.length === 50, `  50줄 (${v.rows.length})`);
    const got = v.rows.filter(r => r.got).map(r => r.id).sort();
    assert(JSON.stringify(got) === JSON.stringify(want) && want.includes('att7') && want.includes('lv10') && !want.includes('wg10'),
      `  얻은 칭호 = 서버 통계로 깬 업적 (${got.join(',')})`);
    assert(v.cnt === `획득 ${want.length}/50` && v.tab.includes(`${want.length}/50`), `  얻은 수 (${v.cnt} · ${v.tab})`);
    assert(v.cur === '칭호 없음', `  장착 없음 (${v.cur})`);
    const firstLocked = v.rows.findIndex(r => !r.got);
    assert(firstLocked === want.length && v.rows.slice(firstLocked).every(r => !r.got && !r.btn), '  얻은 것 먼저 · 못 얻은 건 버튼 없음');
    const wg = v.rows.find(r => r.id === 'wg10');
    assert(wg && wg.num === '9 / 10 · 1 남음' && wg.desc === '총격전 10승' && wg.name === '총잡이', `  남은 양 (${wg && wg.num} · ${wg && wg.desc})`);
    // 못 얻은 것은 거의 다 된 것부터 — 9승이라 '승리의 맛'(10승)·'총잡이'(총격전 10승)가 90% 로 맨 앞, 같으면 목록 순서
    assert(v.rows[firstLocked].id === 'win10' && v.rows[firstLocked + 1].id === 'wg10',
      `  거의 다 된 것부터 (${v.rows.slice(firstLocked, firstLocked + 3).map(r => r.id)})`);
    const att = v.rows.find(r => r.id === 'att7');
    assert(att && att.num === '달성' && att.btn === '장착', `  얻은 칭호는 [장착] (${att && att.num})`);
    await shot('titles-ko');
  }

  console.log('[장착] — 바로 바뀌고 서버에도 · 다시 켜도 그대로');
  {
    await p.evaluate(() => document.querySelector('.ttl-row[data-id="att7"] .ttl-eq').click());
    await wait(150);
    const v = await listOf();
    assert(v.cur === '개근생' && v.rows[0].id === 'att7' && v.rows[0].on && v.rows[0].btn === '해제', `  바로 바뀐다 (${v.cur} · 맨 위 ${v.rows[0].id})`);
    let d = {};
    for (let i = 0; i < 20 && (d = await docNow()).title !== 'att7'; i++) await wait(200);
    assert(d.title === 'att7', `  서버에 장착 (${d.title})`);
    // 못 얻은 칭호를 서버에 직접 달려고 하면 막힌다
    const no = await api({ act: 'title', id: 'win1000' });
    assert(!no.ok && no.why === 'locked' && (await docNow()).title === 'att7', '  못 얻은 칭호는 서버가 막는다');
    await enter();
    await openTitles();
    const v2 = await listOf();
    assert(v2.cur === '개근생' && v2.rows[0].on, '  다시 켜도 그대로');
    // [stated] 칭호 칸에서 뒤로 = 코스튬 칸 (2026-12-10 — 상점의 '추천이 아닌 칸에서 뒤로 = 추천' 과 같다). 한 번 더 = 홈
    const where = () => p.evaluate(() => ({ cost: !!document.querySelector('.screen.cost'), ttl: !!document.querySelector('.ttl'),
      cos: !!document.querySelector('.cost-sec'), home: !!document.querySelector('.screen.home') }));
    await back();
    let w = await where();
    assert(w.cost && !w.ttl && w.cos, `  칭호 칸에서 하단 뒤로가기 → 코스튬 칸 (${JSON.stringify(w)})`);
    await p.click('.cost-ttab'); await p.waitForSelector('.ttl-row', { timeout: 5000 });
    await p.click('.shop-head .shop-btn'); await wait(400);
    w = await where();
    assert(w.cost && !w.ttl && w.cos, `  칭호 칸에서 왼쪽 위 뒤로 → 코스튬 칸 (${JSON.stringify(w)})`);
    await back();
    w = await where();
    assert(w.home && !w.cost, `  코스튬 칸에서 뒤로가기 → 홈 (${JSON.stringify(w)})`);
    // [stated] 프로필 창 이름 밑에 칭호 (위쪽 바는 자리가 없어 여기로)
    await p.waitForSelector('.screen.home', { timeout: 8000 }); await wait(400);
    await p.click('.prof-btn'); await p.waitForSelector('.prof-tab .prof-nick', { timeout: 5000 }); await wait(300);
    const pt = await p.evaluate(() => { const x = document.querySelector('.prof-tab .prof-title'), n = document.querySelector('.prof-tab .prof-nick');
      return x && { txt: x.textContent, cls: x.className, below: x.getBoundingClientRect().top >= n.getBoundingClientRect().bottom - 0.5,
        barTitle: !!document.querySelector('.pbar .prof-title, .pbar .x-title') }; });
    assert(pt && pt.txt === '개근생' && /rar0/.test(pt.cls) && pt.below && !pt.barTitle, `  프로필 창 이름 밑에 칭호 · 위쪽 바에는 없음 (${JSON.stringify(pt)})`);
    await shot('prof-title-ko');
    await back();
  }

  console.log('빠른 매칭 VS 화면에 내 칭호 · 체력 가득 승리로 업적이 쌓인다');
  {
    await p.waitForSelector('.screen.home', { timeout: 8000 }); await wait(500);
    await p.click('.pvp-pane'); await wait(300);
    await p.click('.pvp-start');
    let vs = null;
    for (let i = 0; i < 150 && !vs; i++){
      vs = await p.evaluate(() => {
        const t = [...document.querySelectorAll('.vs-wrap .vs-title')];
        const mine = t.find(x => x.textContent === '개근생');
        return mine ? { txt: mine.textContent, cls: mine.className, color: getComputedStyle(mine).color, bot: !!mine.closest('.vs-half.bot') } : null;
      });
      if (!vs) await wait(200);
    }
    await shot('vs-ko');
    assert(vs && vs.bot && /rar0/.test(vs.cls) && vs.color === 'rgb(201, 212, 228)', `  VS 화면 내 줄에 칭호 · 일반 색 (${JSON.stringify(vs)})`);
    let inGame = false;
    for (let i = 0; i < 120 && !inGame; i++){ inGame = await p.evaluate(() => !!document.querySelector('canvas')); await wait(250); }
    await wait(1500);
    const d0 = await docNow();
    // 내 자리(0)는 체력 가득, 상대는 30 — 시간 만료로 내가 이긴다
    for (let i = 0; i < 30; i++){
      await p.evaluate(() => window.__e2eSend && window.__e2eSend({ t: '__end', hp: [100, 30] }));
      await wait(600);
      if (await p.evaluate(() => !!document.querySelector('.res-coin'))) break;
    }
    let d = {};
    for (let i = 0; i < 30; i++){ d = await docNow(); if (d.record && d.record.gun && d.record.gun.w === 10) break; await wait(300); }
    assert(d.record && d.record.gun.w === 10 && d.ach && d.ach.c && d.ach.c.flaw === 1 && !d.ach.c.clutch,
      `  서버 — 총격전 10승 · 체력 가득 승리 1 (${JSON.stringify(d.record)} · ${JSON.stringify(d.ach)} · 전 ${JSON.stringify(d0.ach)})`);
  }

  console.log('결과 뒤 칭호 칸 — 새로 얻은 칭호 · [해제]');
  {
    // 결과 화면 → 홈 (한 번에 안 가면 한 번 더)
    for (let i = 0; i < 3 && !(await p.evaluate(() => !!document.querySelector('.screen.home'))); i++) await back();
    await p.waitForSelector('.screen.home', { timeout: 8000 }); await wait(800);
    await openTitles();
    const v = await listOf();
    const s = statsOf(await docNow());
    const now = A.ACH.filter(a => A.achDone(s, a)).map(a => a.id);
    const fresh = now.filter(id => !want.includes(id));
    assert(fresh.includes('wg10') && fresh.includes('flaw1'), `  새로 얻음 (${fresh.join(',')})`);
    assert(v.cnt === `획득 ${now.length}/50` && ['wg10', 'flaw1'].every(id => v.rows.find(r => r.id === id).got), `  목록에 반영 (${v.cnt})`);
    await p.evaluate(() => document.querySelector('.ttl-row[data-id="flaw1"] .ttl-eq').click());
    await wait(150);
    const v1 = await listOf();
    assert(v1.cur === '무결점' && v1.rows[0].id === 'flaw1' && !v1.rows.find(r => r.id === 'att7').on, `  다른 칭호로 바꾼다 (${v1.cur})`);
    let d = {};
    for (let i = 0; i < 20 && (d = await docNow()).title !== 'flaw1'; i++) await wait(200);
    assert(d.title === 'flaw1', '  서버에도');
    await shot('titles2-ko');
    await p.evaluate(() => document.querySelector('.ttl-row[data-id="flaw1"] .ttl-eq').click());
    for (let i = 0; i < 20 && (d = await docNow()).title !== ''; i++) await wait(200);
    const v2 = await listOf();
    assert(d.title === '' && v2.cur === '칭호 없음' && !v2.rows.some(r => r.on), `  [해제] (${JSON.stringify(d.title)} · ${v2.cur})`);
    // 벗으면 프로필 창에서도 없다 (줄 자체가 없다) — 칭호 칸 → 코스튬 칸 → 홈
    await back(); await back(); await p.waitForSelector('.screen.home', { timeout: 8000 }); await wait(300);
    await p.click('.prof-btn'); await p.waitForSelector('.prof-tab .prof-nick', { timeout: 5000 }); await wait(300);
    assert(await p.evaluate(() => !document.querySelector('.prof-tab .prof-title')), '  벗으면 프로필 창에도 칭호 줄이 없다');
    await back();
    await openTitles();
    // [코스튬] 칸으로 돌아가면 원래 화면
    await p.evaluate(() => document.querySelector('.cost-tabs .shop-chip').click()); await wait(300);
    assert(await p.evaluate(() => !document.querySelector('.ttl') && !!document.querySelector('.cost-sec')), '  [코스튬] 칸은 그대로');
  }

  console.log('영어 화면');
  {
    await p.evaluate(() => localStorage.setItem('duel.lang', 'en'));
    await enter();
    await openTitles();
    const v = await listOf();
    const wm = v.rows.find(r => r.id === 'wm10');
    assert(v.tab.startsWith('Titles') && v.cnt.startsWith('Unlocked ') && v.cur === 'No title', `  ${v.tab} · ${v.cnt} · ${v.cur}`);
    assert(wm && wm.name === 'Swordsman' && wm.desc === 'Win 10 Blades matches' && wm.num === '0 / 10 · 10 to go', `  ${wm && wm.name} · ${wm && wm.desc} · ${wm && wm.num}`);
    const wide = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    assert(wide, '  가로로 넘치지 않는다');
    await shot('titles-en');
  }

  assert(!errs.length, `  화면 오류 없음 (${errs.join(' | ')})`);
  console.log('e2e-ach.test.js 통과');
} finally {
  await b.close().catch(() => {});
  kill();
}
