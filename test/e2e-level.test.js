// [stated] **레벨·월 출석·티켓 10장 — 실제 앱 화면으로** (2026-12-06 출시 전 마지막 업데이트).
//
// 개발 서버 + 진짜 게임 서버(가짜 저장소)로 돌린다:
//  1. 위쪽 바에 레벨과 경험치 막대
//  2. 빠른 매칭에서 이기면 결과 화면에 +30 XP, 레벨이 오르면 **보상이 바로 들어가고** 레벨업 창
//     (10레벨: 코인 2,300 + 티켓 3 — 들고 있는 최대 10장이라 들어간 장수만. [stated] 티켓은 10레벨마다, 스킨은 안 준다)
//  3. 프로필 → 레벨 줄 → 레벨 보상 목록 (받은 줄 · 다음 줄)
//  4. 홈 달력 칸 빨간 점 → 출석 창 → 출석하면 칸에 도장 찍히는 연출, 코인 +200, 점이 사라진다 → 광고(웹은 가짜 광고)로 한 번 더
//  5. 상점에서 10장이면 [구매] 가 꺼진다 ([stated] "티켓은 10장까지" 문구는 없다)
//  6. [stated] 앱을 켜고 홈에 오면 오늘 출석 전이면 출석 창이 **자동으로 맨 먼저** 뜬다 (레벨업 창은 그 뒤)
//  6. 하단 뒤로가기로 새 화면에서 홈으로
// [stated] "N 코인을 받았습니다" 알림은 출석에서도 안 뜬다
import { spawn } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-level.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const { xpAt, levelReward } = await import('../src/state/level.js');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9087, VP = 5587;
const SHOTS = process.env.LV_SHOTS || '';          // 화면 사진을 남길 곳 (눈으로 볼 때만)
const slog = fs.openSync('/tmp/level_srv.log', 'w');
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

const U = 'lv';
const api = (q = {}) => fetch(`http://127.0.0.1:${SP}/quest?` + new URLSearchParams({ token: 'e2e-user' + U, ...q })).then(r => r.json());
const put = v => api({ act: '__put', v: JSON.stringify(v) });
const docNow = async () => (await api({ act: '__get' })).v || {};

// 9레벨, 10레벨까지 19 남음 — 한 판 이기면(+30) 10레벨. 티켓 9장(그 판에 1장 써서 8장 → 10레벨 보상 3장 중 2장만 들어간다)
await put({ coin: 0, xp: xpAt(10) - 19, lvGot: 9, tk: 9, at: Date.now() });

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const errs = [];
try {
  const c = await b.createBrowserContext(); const p = await c.newPage();
  await p.setViewport({ width: 393, height: 851, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  p.on('pageerror', e => errs.push(e.message.slice(0, 200)));
  // 서버로 가는 요청을 센다 (레벨 받기가 몇 번 갔는지)
  const reqs = [];
  p.on('request', r => { const u = r.url(); if (u.includes('/quest?')) reqs.push(new URL(u).searchParams.get('act') || 'read'); });
  await p.evaluateOnNewDocument(() => { try {
    localStorage.setItem('duel.lang', 'ko');
    localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
  } catch { /* 무시 */ } });
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${U}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
  await p.click('.screen.splash');
  await p.waitForSelector('.screen.home', { timeout: 20000 });
  const shot = async name => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png` }); };
  const back = async () => { await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await wait(400); };
  const body = () => p.evaluate(() => document.body.innerText);

  // [stated] **이름 밑에 레벨 · 경험치 막대 · %** (2026-12-06)
  const barOf = () => p.evaluate(() => {
    const btn = document.querySelector('.prof-btn'), nm = btn.querySelector('.prof-name'), row = btn.querySelector('.plv-row');
    if (!row) return null;
    const lv = row.querySelector('.plv'), bar = row.querySelector('.pxp'), pc = row.querySelector('.ppct');
    const r = btn.getBoundingClientRect(), nr = nm.getBoundingClientRect(), rr = row.getBoundingClientRect(), br = bar.getBoundingClientRect();
    const pbar = document.querySelector('.pbar');
    return { lv: lv.textContent, pct: pc.textContent, fill: bar.querySelector('i').style.width,
      below: rr.top >= nr.bottom - 0.5, inBtn: rr.left >= r.left - 0.5 && rr.right <= r.right + 0.5 && rr.top >= r.top - 0.5 && rr.bottom <= r.bottom + 0.5,
      barW: Math.round(br.width), barH: br.height, over: pbar.scrollWidth - pbar.clientWidth, h: Math.round(r.height),
      h0: Math.round(document.querySelector('.pbar .pscore').getBoundingClientRect().height) };
  });
  console.log('위쪽 바 — 이름 밑에 레벨 · 경험치 막대 · %');
  {
    await p.waitForSelector('.prof-btn .plv-row', { timeout: 15000 });
    await wait(800);
    const v = await barOf();
    // 9레벨: 9→10 에 260, 모은 것 241 → 92.7% 를 내림해 92% (반올림이면 93)
    assert(v.lv === 'Lv.9' && v.pct === '92%' && v.fill === '92%', `  Lv.9 · 92% · 막대 92% (${v.lv} ${v.pct} ${v.fill})`);
    assert(v.below && v.inBtn, '  이름 밑 줄, 프로필 칸 안');
    assert(v.barW >= 14 && v.barH >= 2.5, `  막대가 보이는 크기 (${v.barW}x${v.barH})`);
    assert(v.over <= 0 && v.h === v.h0, `  위쪽 바가 넘치지 않고 다른 칸과 높이가 같다 (넘침 ${v.over} · 높이 ${v.h}/${v.h0})`);
    await shot('home-ko');
  }

  console.log('빠른 매칭에서 이기면 +30 XP, 10레벨 — 보상이 바로 들어가고 레벨업 창');
  {
    const d0 = await docNow();
    await p.click('.pvp-pane'); await wait(300);
    await p.click('.pvp-start');
    let inGame = false;
    for (let i = 0; i < 120 && !inGame; i++){ inGame = await p.evaluate(() => !!document.querySelector('canvas')); await wait(250); }
    assert(inGame, '  게임에 들어갔다');
    // VS 화면에 레벨이 떴었는지 (봇은 가짜 저장소에 문서가 없어 1레벨)
    await wait(1500);
    for (let i = 0; i < 30; i++){
      await p.evaluate(() => window.__e2eSend && window.__e2eSend({ t: '__end', win: 0 }));
      await wait(600);
      if (await p.evaluate(() => !!document.querySelector('.res-coin'))) break;
    }
    await p.waitForSelector('.res-xp', { timeout: 8000 }).catch(() => {});
    const xpTxt = await p.evaluate(() => document.querySelector('.res-xp')?.textContent || '');
    assert(xpTxt === '+30 XP', `  결과 화면 코인 옆에 +30 XP (${xpTxt})`);
    await p.waitForSelector('.gpop.lvup', { timeout: 8000 }).catch(() => {});
    await wait(700);
    const pop = await p.evaluate(() => {
      const m = document.querySelector('.gpop.lvup');
      return m && { t: m.querySelector('.lvup-t').textContent, num: m.querySelector('.lvup-num').textContent,
        sub: m.querySelector('.lvup-from').textContent,
        cards: [...m.querySelectorAll('.lvup-card')].map(x => x.innerText.replace(/\s+/g, ' ').trim()),
        txt: m.innerText, onResult: !!document.querySelector('.res-coin') };
    });
    assert(pop && pop.t === '레벨 업!' && pop.num === '10' && pop.sub === 'Lv.10 달성', `  레벨업 창 (${pop && pop.t} ${pop && pop.num} ${pop && pop.sub})`);
    assert(pop.onResult, '  결과 화면 위에 뜬다');
    // 9장에서 이 판에 1장 썼다(8장) → 3장 중 2장만 들어가 10장 — 들어간 장수만 보인다
    assert(pop.cards.length === 2 && pop.cards[0] === '+2,300 코인' && pop.cards[1] === '+2 티켓', `  보상 칸: ${pop.cards.join(' / ')}`);
    assert(!/10장|스킨|아레나/.test(pop.txt), '  "10장까지" 문구·스킨이 없다');
    await shot('lvup-ko');
    const d1 = await docNow();
    assert(d1.xp === d0.xp + 30 && d1.lvGot === 10, `  서버: 경험치 +30, 받은 레벨 10 (${d1.xp}, ${d1.lvGot})`);
    assert(d1.coin === (d0.coin | 0) + 100 + 2300, `  서버: 코인 = 판 100 + 레벨 2,300 (${d0.coin | 0} → ${d1.coin})`);
    assert(d1.tk === 10, `  서버: 티켓 10장 (${d1.tk})`);
    assert(reqs.filter(x => x === 'lvl').length === 1, `  레벨 받기 요청은 한 번 (${reqs.filter(x => x === 'lvl').length})`);
    // 하단 뒤로가기는 창부터 닫는다
    await back();
    const gone = await p.evaluate(() => !document.querySelector('.gpop.lvup'));
    assert(gone, '  뒤로가기로 창이 닫힌다');
    await p.evaluate(() => [...document.querySelectorAll('button')].find(x => /홈/.test(x.textContent))?.click());
    await p.waitForSelector('.screen.home', { timeout: 10000 }); await wait(1500);
    const b2 = await barOf();
    // 10레벨: 10→11 에 280, 모은 것 11 → 3.9% 를 내림해 3%
    assert(b2 && b2.lv === 'Lv.10' && b2.pct === '3%', `  홈 위쪽 바도 Lv.10 · 3% (${b2 && b2.lv} ${b2 && b2.pct})`);
  }

  console.log('프로필 → 레벨 줄 → 레벨 보상 목록');
  {
    await p.click('.prof-btn'); await p.waitForSelector('.prof-lv', { timeout: 5000 });
    const row = await p.evaluate(() => document.querySelector('.prof-lv').innerText.replace(/\s+/g, ' '));
    assert(/Lv\.10/.test(row) && /11 \/ 280 XP/.test(row), `  프로필에 레벨·경험치 (${row})`);
    await shot('prof-ko');
    await p.click('.prof-lv');
    await p.waitForSelector('.screen.levels', { timeout: 5000 });
    await wait(500);
    const v = await p.evaluate(() => {
      const rows = [...document.querySelectorAll('.lv-row')];
      const at = n => rows.find(r => r.dataset.lv === String(n));
      const list = document.querySelector('.lv-list').getBoundingClientRect(), nx = at(11).getBoundingClientRect();
      return { n: rows.length, got: rows.filter(r => r.classList.contains('got')).map(r => r.dataset.lv).join(','),
        next: rows.filter(r => r.classList.contains('next')).map(r => r.dataset.lv).join(','),
        r5: at(5).innerText.replace(/\s+/g, ' '), r30: at(30).innerText.replace(/\s+/g, ' '), r10: at(10).innerText.replace(/\s+/g, ' '),
        nextSeen: nx.top >= list.top && nx.bottom <= list.bottom, prof: !!document.querySelector('.prof-tab') };
    });
    assert(v.n === 49, `  2~50레벨 49줄 (${v.n})`);
    assert(v.got === '2,3,4,5,6,7,8,9,10' && v.next === '11', `  받은 줄 ${v.got} · 다음 줄 ${v.next}`);
    // [stated] 티켓은 10레벨마다 — 5레벨은 코인만
    assert(/Lv\.5 코인 1,300 받음$/.test(v.r5) && !/티켓/.test(v.r5), `  5레벨 줄 — 티켓 없음 (${v.r5})`);
    assert(/코인 2,300 · 티켓 3장/.test(v.r10) && /받음/.test(v.r10) && /Lv\.30 코인 2,300 · 티켓 3장$/.test(v.r30),
      `  10·30레벨 줄 — 티켓 3장, 스킨 없음 (${v.r10} / ${v.r30})`);
    assert(!/스킨|아레나/.test(await p.evaluate(() => document.querySelector('.screen.levels').innerText)), '  목록 어디에도 스킨이 없다');
    assert(v.nextSeen, '  다음 줄이 보이게 굴려 둔다');
    assert(!v.prof, '  프로필 창은 닫혔다');
    await shot('levels-ko');
    // [stated] 레벨 화면은 프로필 창에서 들어간다 → **뒤로가기 = 프로필 창** (2026-12-10 — 예전엔 홈으로 통째로 나갔다)
    const at = () => p.evaluate(() => ({ home: !!document.querySelector('.screen.home'), prof: !!document.querySelector('.prof-tab'),
      lv: !!document.querySelector('.screen.levels') }));
    await back();
    let a = await at();
    assert(a.home && a.prof && !a.lv, `  하단 뒤로가기 → 홈 위에 프로필 창 (${JSON.stringify(a)})`);
    await p.click('.prof-lv'); await p.waitForSelector('.screen.levels', { timeout: 5000 }); await wait(300);
    await p.click('.screen.levels .icon-btn'); await wait(400);
    a = await at();
    assert(a.home && a.prof && !a.lv, `  왼쪽 위 ‹ → 홈 위에 프로필 창 (${JSON.stringify(a)})`);
    // 프로필 창을 닫고 다른 화면에 갔다 오면 프로필 창이 다시 열리지 않는다 (한 번만)
    await back();
    a = await at();
    assert(a.home && !a.prof, `  프로필 창에서 뒤로가기 → 닫힘 (${JSON.stringify(a)})`);
    await p.click('.home-row .cost-entry:not(.ic)').catch(() => {});
    await wait(500);
    const went = await p.evaluate(() => !document.querySelector('.screen.home'));
    if (went){ await back(); }
    a = await at();
    assert(went && a.home && !a.prof, `  다른 화면에서 홈으로 돌아오면 프로필 창은 닫힌 채 (${went} ${JSON.stringify(a)})`);
  }

  console.log('출석 — 빨간 점, 출석 창, 도장 찍히는 연출, 코인, 광고로 한 번 더');
  {
    const dot = () => p.evaluate(() => { const el = document.querySelector('.home-row .cost-entry.a'); return el && el.classList.contains('dot'); });
    let d = null;
    for (let i = 0; i < 30; i++){ d = await dot(); if (d) break; await wait(300); }
    assert(d === true, '  오늘 안 했으면 [출석] 에 빨간 점');
    // 달력 칸은 그림만 — 줄 높이·다른 칸 모양은 그대로, 빨간 점은 칸 안 오른쪽 위
    const row = await p.evaluate(() => {
      const els = [...document.querySelectorAll('.home-row .cost-entry')];
      const a = document.querySelector('.home-row .cost-entry.a'), r = a.getBoundingClientRect();
      const s = getComputedStyle(a, '::after'), ic = getComputedStyle(a, '::before');
      const dl = r.right - parseFloat(s.right) - parseFloat(s.width), dt = r.top + parseFloat(s.top);
      return { n: els.length, h: els.map(e => Math.round(e.getBoundingClientRect().height)),
        last: els[els.length - 1] === a, txt: a.textContent, icon: ic.backgroundImage,
        dotIn: dl >= r.left && dl + parseFloat(s.width) <= r.right && dt >= r.top, dotBg: s.backgroundColor,
        narrow: r.width < els[0].getBoundingClientRect().width / 1.8 };
    });
    assert(row.n === 4 && row.last && !row.txt && /ic-attend/.test(row.icon), `  맨 끝에 그림만 있는 달력 칸 (${row.icon.slice(-24)})`);
    assert(new Set(row.h).size === 1, `  줄 높이가 같다 (${row.h})`);
    assert(row.narrow, '  글자 칸보다 좁다 (나머지 셋 폭을 덜 뺏는다)');
    assert(row.dotIn && row.dotBg === 'rgb(255, 90, 78)', '  빨간 점이 칸 안 오른쪽 위');
    const coin0 = (await docNow()).coin | 0;
    // 창이 생기는 그 순간의 모습을 적어 둔다 (알아서 받기가 곧 시작돼서 나중에 보면 이미 찍혀 있다)
    await p.evaluate(() => {
      window.__att0 = null;
      const grab = () => {
        const pop = document.querySelector('.gpop.att-pop'); if (!pop || window.__att0) return !!window.__att0;
        const tk = pop.querySelector('.att-ok');
        window.__att0 = { count: pop.querySelector('.att-prog-t')?.textContent || '', cells: pop.querySelectorAll('.att-cell').length,
          next: pop.querySelector('.att-cell.next')?.dataset.n, stamps: pop.querySelectorAll('.att-stamp').length,
          okTxt: tk.textContent, okOff: tk.disabled || tk.classList.contains('pend'),
          coin: pop.querySelector('.att-coins').textContent,
          ad: pop.querySelector('.att-ad').disabled,
          big: [...pop.querySelectorAll('.att-cell.hi')].map(x => x.dataset.n).join(','),
          pay7: pop.querySelector('.att-cell[data-n="7"] .att-pay').textContent };
        return true;
      };
      const mo = new MutationObserver(() => { if (grab()) mo.disconnect(); });
      mo.observe(document.body, { childList: true, subtree: true });
    });
    // [stated] 누르는 것 없이 — 창만 열면 알아서 오늘 칸에 도장이 찍히고 보상이 들어간다
    await p.click('.home-row .cost-entry.a');
    await p.waitForSelector('.gpop.att-pop', { timeout: 5000 });
    await shot('attend0-ko');
    const s0 = await p.evaluate(() => window.__att0);
    // [stated] 칸 수는 이번 달 날짜 수 (달은 UTC = 한국 아침 9시 기준)
    const now = new Date(), days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    assert(s0 && s0.count === '이번 달 0번 출석' && s0.cells === days && s0.next === '1' && s0.stamps === 0,
      `  처음 (${s0 && s0.count} · ${s0 && s0.cells}칸/${days}일 · 다음 ${s0 && s0.next})`);
    assert(s0.okTxt === '확인' && !s0.okOff && s0.ad, `  누르는 받기 버튼 없이 [확인] 뿐 · 광고는 출석 뒤에 (${s0.okTxt})`);
    assert(s0.coin.replace(/[^0-9]/g, '') === String(coin0), `  도장 전에는 코인 그대로 (${s0.coin})`);
    assert(s0.big === '7,14,21,28' && s0.pay7 === '1,000', `  큰 칸 ${s0.big} · 7번째 ${s0.pay7}`);
    // [stated] 도장 찍히는 연출 — 새 도장(.new)이 내려와 칸이 눌린다(.stamping), 잠시 뒤 연출 표시는 빠진다
    await p.waitForSelector('.att-cell[data-n="1"].stamping .att-stamp.new', { timeout: 8000 });
    const anim = await p.evaluate(() => {
      const st = document.querySelector('.att-cell[data-n="1"] .att-stamp.new');
      return getComputedStyle(st).animationName + '/' + getComputedStyle(st.parentElement).animationName;
    });
    assert(anim === 'attStampIn/attHit', `  도장이 찍히는 움직임 (${anim})`);
    await p.waitForFunction(() => !document.querySelector('.att-stamp.new'), { timeout: 4000 });
    const s1 = await p.evaluate(() => ({ count: document.querySelector('.att-prog-t').textContent,
      okTxt: (() => { const x = document.querySelector('.att-ok'); return x && !x.disabled && !x.classList.contains('pend') ? x.textContent : ''; })(),
      adOn: !document.querySelector('.att-ad').disabled, adTxt: document.querySelector('.att-ad').textContent,
      stamp: !!document.querySelector('.att-cell[data-n="1"] .att-stamp'), coin: document.querySelector('.att-coins').textContent,
      msg: document.querySelector('.att-pop .att-note')?.textContent || '' }));
    // 서버에는 뒤에서 보낸다 — 곧 들어간다
    let coin1 = 0;
    for (let i = 0; i < 20 && (coin1 = (await docNow()).coin | 0) !== coin0 + 200; i++) await wait(250);
    assert(coin1 === coin0 + 200, `  서버 코인 +200 (${coin0} → ${coin1})`);
    assert(s1.count === '이번 달 1번 출석' && s1.stamp, `  1번째 칸에 도장 (${s1.count})`);
    assert(s1.okTxt === '확인', `  받고 나면 창을 닫는 [확인] (${s1.okTxt})`);
    assert(s1.adOn && /광고 보고 200 코인 한 번 더/.test(s1.adTxt), `  광고 버튼이 켜진다 (${s1.adTxt})`);
    assert(s1.coin.replace(/[^0-9]/g, '') === String(coin1), `  창 위쪽 코인이 바로 오른다 (${s1.coin})`);
    assert(!s1.msg && !/받았습니다/.test(await body()), '  "받았습니다" 알림이 없다');
    await shot('attend1-ko');
    // 웹에서는 가짜 광고(몇 초)가 뜬다 — 다 보면 서버가 한 번 더 준다
    await p.click('.att-ad');
    await p.waitForFunction(() => /한 번 더 받았어요/.test(document.querySelector('.att-ad')?.textContent || ''), { timeout: 30000 });
    const coin2 = (await docNow()).coin | 0;
    assert(coin2 === coin1 + 200, `  광고로 한 번 더 +200 (${coin1} → ${coin2})`);
    const adOff = await p.evaluate(() => document.querySelector('.att-ad').disabled);
    assert(adOff, '  하루 한 번 — 버튼이 꺼진다');
    await shot('attend2-ko');
    await back();
    assert(await p.evaluate(() => !document.querySelector('.att-pop') && !!document.querySelector('.screen.home')), '  하단 뒤로가기로 창이 닫힌다');
    await wait(500);
    assert((await dot()) === false, '  홈 빨간 점이 사라졌다');
  }

  console.log('상점 — 10장이면 [구매] 가 꺼진다 ("10장까지" 문구는 없다)');
  {
    const openCoinShop = async () => {
      await p.evaluate(() => [...document.querySelectorAll('button')].find(x => /상점/.test(x.innerText || ''))?.click());
      await p.waitForSelector('.screen.shop .shop-head', { timeout: 10000 });
      await wait(800);
      // 코인 상품은 아래 메뉴의 [코인] 칸
      const nav = await p.evaluate(() => {
        const el = [...document.querySelectorAll('.shop-nav .shop-nav-btn')].find(x => (x.innerText || '').trim() === '코인');
        if (!el) return false; el.click(); return true;
      });
      assert(nav, '  상점 [코인] 칸');
      await wait(600);
    };
    const buyBtn = () => p.evaluate(() => {
      const row = [...document.querySelectorAll('.money-row')].find(r => r.querySelector('.tk-ico') && !r.querySelector('.tk-ico.soc'));
      const btn = row && row.querySelector('.shop-btn.buy');
      return btn ? { off: btn.disabled } : null;
    });
    await openCoinShop();
    const b0 = await buyBtn();
    assert(b0 && b0.off, '  앱이 10장인 걸 알면 처음부터 꺼져 있다');
    // 다른 기기에서 10장이 된 경우 — 앱은 9장으로 알고 누른다 → 서버가 막고, 문구 없이 버튼만 꺼진다
    await back(); await wait(400); await back(); await wait(300);
    await put({ tk: 9, at: Date.now(), coin: 5000 });
    // 앱이 아는 장수도 9장으로 (검사에는 서버 → 앱 티켓 맞추기 길이 없다)
    await p.evaluate(() => { try {
      const v = JSON.parse(localStorage.getItem('duel.play.v2') || '{}'); v.tk = 9; v.at = Date.now();
      localStorage.setItem('duel.play.v2', JSON.stringify(v));
    } catch { /* 무시 */ } });
    await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${U}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
    await p.click('.screen.splash');
    await p.waitForSelector('.screen.home', { timeout: 20000 }); await wait(1500);
    await openCoinShop();
    const b1 = await buyBtn();
    assert(b1 && !b1.off, '  9장이면 켜져 있다');
    await put({ tk: 10, at: Date.now() });
    await p.evaluate(() => {
      const row = [...document.querySelectorAll('.money-row')].find(r => r.querySelector('.tk-ico') && !r.querySelector('.tk-ico.soc'));
      row.querySelector('.shop-btn.buy').click();
    });
    await wait(1500);
    const txt = await body();
    const d = await docNow();
    const b2 = await buyBtn();
    assert(!/10장/.test(txt) && !/받지 못했습니다/.test(txt), '  문구가 안 뜬다');
    assert(b2 && b2.off, '  서버가 막으면 일반 티켓 [구매] 가 꺼진다');
    assert(d.tk === 10 && d.coin === 5000, `  티켓 10장 그대로 · 코인 안 깎임 (${d.tk}, ${d.coin})`);
  }

  console.log('달력 칸 수는 그 달 날짜 수 — 앱 시계를 11월(30일)·2월(28일)로 옮겨 본다');
  for (const [at, want] of [['2026-11-15T03:00:00Z', 30], ['2027-02-10T03:00:00Z', 28]]){
    const c2 = await b.createBrowserContext(); const q = await c2.newPage();
    await q.setViewport({ width: 360, height: 740, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    q.on('pageerror', e => errs.push(e.message.slice(0, 200)));
    await q.evaluateOnNewDocument(t => { try {
      localStorage.setItem('duel.lang', 'ko'); localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
      const R = Date, base = new R(t).getTime(), t0 = R.now();
      class D extends R { constructor(...a){ if (a.length) super(...a); else super(base + (R.now() - t0)); } static now(){ return base + (R.now() - t0); } }
      window.Date = D;
    } catch { /* 무시 */ } }, at);
    await q.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${U}m${want}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await q.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
    await q.click('.screen.splash');
    await q.waitForSelector('.home-row .cost-entry.a', { timeout: 20000 });
    await wait(1200);
    await q.click('.home-row .cost-entry.a');
    await q.waitForSelector('.gpop.att-pop', { timeout: 8000 }); await wait(1200);
    const v = await q.evaluate(() => ({ n: document.querySelectorAll('.att-cell').length,
      last: document.querySelector('.att-cell:last-child .att-pay')?.textContent }));
    assert(v.n === want && v.last === (want === 28 ? '3,000' : '300'), `  ${at.slice(0, 7)} — ${v.n}칸 · 마지막 칸 ${v.last}`);
    await c2.close();
  }

  console.log('[stated] 앱을 켜고 홈에 오면 출석 창이 자동으로 맨 먼저 — 레벨업 창은 그 뒤, 하루 한 번');
  {
    const UA = U + 'auto';
    const apiA = q2 => fetch(`http://127.0.0.1:${SP}/quest?` + new URLSearchParams({ token: 'e2e-user' + UA, ...q2 })).then(r => r.json());
    // 14레벨 끝자락(+4) — 들어오면 15레벨 레벨업 창도 기다리고 있다
    await apiA({ act: '__put', v: JSON.stringify({ coin: 0, xp: xpAt(15) + 4, lvGot: 14 }) });
    const lvCoin = levelReward(15).coin;
    const c3 = await b.createBrowserContext(); const r = await c3.newPage();
    await r.setViewport({ width: 393, height: 851, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    r.on('pageerror', e => errs.push(e.message.slice(0, 200)));
    await r.evaluateOnNewDocument(() => { try {
      localStorage.setItem('duel.lang', 'ko'); localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
      localStorage.setItem('duel.e2e.att', '1');               // 검사에서는 이 열쇠가 있을 때만 자동으로 띄운다
    } catch { /* 무시 */ } });
    const enter = async () => {
      await r.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${UA}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await r.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
      await r.click('.screen.splash');
      await r.waitForSelector('.screen.home', { timeout: 20000 });
    };
    await enter();
    await r.waitForSelector('.gpop.att-pop', { timeout: 15000 }).catch(() => {});
    await wait(1500);
    const v0 = await r.evaluate(() => ({ att: !!document.querySelector('.gpop.att-pop'), lvup: !!document.querySelector('.gpop.lvup'),
      stamp: !!document.querySelector('.att-cell[data-n="1"] .att-stamp'), ok: (() => { const x = document.querySelector('.att-ok'); return x && !x.disabled && !x.classList.contains('pend') ? x.textContent : ''; })() }));
    assert(v0.att && !v0.lvup, `  홈에 오자마자 출석 창, 레벨업 창은 아직 (출석 ${v0.att} · 레벨업 ${v0.lvup})`);
    // 레벨업 보상(1,300)이 이미 들어갔을 수도, 아직일 수도 있다 — 둘 다 출석 +200 이 보이면 된다
    const dA = (await apiA({ act: '__get' })).v || {};
    assert(v0.stamp && v0.ok === '확인' && (dA.att && dA.att.n) === 1 && [200, 200 + lvCoin].includes(dA.coin | 0),
      `  누르지 않아도 첫 칸에 도장 · 서버 출석 1번 · +200 (${JSON.stringify(dA.att)} · ${dA.coin})`);
    // 닫으면 그날은 자동으로 다시 안 뜬다 (다른 화면에 갔다 와도)
    await r.click('.att-x'); await wait(600);
    const v1 = await r.evaluate(() => ({ att: !!document.querySelector('.gpop.att-pop'), lvup: !!document.querySelector('.gpop.lvup') }));
    assert(!v1.att && v1.lvup, '  출석 창을 닫자 레벨업 창');
    await r.click('.lvup-ok'); await wait(400);
    await r.evaluate(() => [...document.querySelectorAll('button')].find(x => /상점/.test(x.innerText || ''))?.click());
    await r.waitForSelector('.screen.shop', { timeout: 10000 }); await wait(500);
    await r.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await wait(400);
    await r.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await wait(1200);
    assert(await r.evaluate(() => !!document.querySelector('.screen.home') && !document.querySelector('.att-pop')), '  홈에 돌아와도 다시 안 뜬다');
    // 창이 뜨자마자 출석이 됐으니 그날은 다시 켜도 안 뜬다
    await enter(); await wait(3000);
    assert(await r.evaluate(() => !document.querySelector('.att-pop')), '  출석한 날은 다시 켜도 안 뜬다');
    await c3.close();
  }

  console.log('[stated] 서버가 되든 안 되든 출석은 바로 된다 — 안 닿으면 폰에 적어 두고, 닿으면 보낸다');
  {
    const UF = U + 'off';
    const apiF = q2 => fetch(`http://127.0.0.1:${SP}/quest?` + new URLSearchParams({ token: 'e2e-user' + UF, ...q2 })).then(r => r.json());
    await apiF({ act: '__put', v: JSON.stringify({ coin: 1000 }) });
    const c4 = await b.createBrowserContext(); const f = await c4.newPage();
    await f.setViewport({ width: 393, height: 851, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    f.on('pageerror', e => errs.push(e.message.slice(0, 200)));
    await f.evaluateOnNewDocument(() => { try {
      localStorage.setItem('duel.lang', 'ko'); localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
      localStorage.setItem('duel.e2e.att', '1');
    } catch { /* 무시 */ } });
    // 출석 요청은 서버에 안 닿는다(망이 끊긴 것처럼). 읽기는 된다
    let block = true, tried = 0;
    await f.setRequestInterception(true);
    f.on('request', rq => {
      if (/[?&]act=att(&|$)/.test(rq.url())){ tried++; if (block){ rq.abort('failed'); return; } }
      rq.continue();
    });
    const enterF = async () => {
      await f.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${UF}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await f.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
      await f.click('.screen.splash');
      await f.waitForSelector('.screen.home', { timeout: 20000 });
    };
    await enterF();
    await f.waitForSelector('.gpop.att-pop', { timeout: 20000 });
    await f.waitForSelector('.att-cell[data-n="1"] .att-stamp', { timeout: 3000 });
    await wait(1500);
    const w0 = await f.evaluate(() => ({ ok: document.querySelector('.att-ok')?.textContent, okOff: document.querySelector('.att-ok')?.disabled,
      count: document.querySelector('.att-prog-t').textContent, coin: document.querySelector('.att-coins').textContent,
      notes: [...document.querySelectorAll('.att-pop .att-note')].map(x => x.textContent).join('|'),
      txt: document.body.innerText }));
    const dF0 = (await apiF({ act: '__get' })).v || {};
    assert(tried >= 1 && !(dF0.att && dF0.att.n) && (dF0.coin | 0) === 1000, `  서버에는 아직 안 갔다 (시도 ${tried}번 · ${JSON.stringify(dF0.att)})`);
    assert(w0.count === '이번 달 1번 출석' && w0.coin.replace(/[^0-9]/g, '') === '1200' && w0.ok === '확인' && !w0.okOff,
      `  그래도 바로 도장 · 코인 +200 · [확인] (${w0.count} · ${w0.coin})`);
    assert(!w0.notes && !/출석하기|받지 못|연결하지 못|서버/.test(w0.txt), `  안내 문구가 없다 (${w0.notes})`);
    await f.click('.att-ok'); await wait(500);
    // 앱을 다시 켜도(서버는 여전히 안 닿음) 받은 출석이 남는다 — 창이 다시 안 뜨고 코인도 그대로
    await enterF(); await wait(3500);
    const w1 = await f.evaluate(() => ({ pop: !!document.querySelector('.att-pop'),
      pend: localStorage.getItem('duel.attpend.v1') || '', c: JSON.parse(localStorage.getItem('duel.coin.v1') || '{}').c }));
    assert(!w1.pop && /\d{4}-\d{2}-\d{2}/.test(w1.pend) && w1.c === 1200, `  다시 켜도 출석한 날 — 창 안 뜸 · 코인 1,200 (${w1.pend} · ${w1.c})`);
    await f.click('.home-row .cost-entry.a');
    await f.waitForSelector('.gpop.att-pop', { timeout: 5000 }); await wait(1000);
    assert(await f.evaluate(() => document.querySelectorAll('.att-stamp').length === 1 && !document.querySelector('.att-stamp.new')),
      '  달력에 도장이 그대로 (다시 찍지 않는다)');
    // 서버에 닿게 되면 알아서 보낸다 (다시 켜지 않아도 — 잠시 뒤 다시 보내기)
    block = false;
    let dF = {};
    for (let i = 0; i < 80; i++){ dF = (await apiF({ act: '__get' })).v || {}; if (dF.att && dF.att.n) break; await wait(1000); }
    await wait(800);
    const w2 = await f.evaluate(() => ({ pend: localStorage.getItem('duel.attpend.v1'), coin: document.querySelector('.att-coins').textContent,
      stamps: document.querySelectorAll('.att-stamp').length }));
    assert((dF.att && dF.att.n) === 1 && (dF.coin | 0) === 1200, `  서버가 받았다 — 한 번만 (${JSON.stringify(dF.att)} · ${dF.coin})`);
    assert(!w2.pend && w2.coin.replace(/[^0-9]/g, '') === '1200' && w2.stamps === 1, `  화면 코인 1,200 그대로(두 번 안 얹힘) (${w2.coin})`);
    await c4.close();
  }

  console.log('창을 켜 둔 채 날이 바뀌면(한국 아침 9시) 다음 칸도 알아서 받는다 — 도는 표시에 굳지 않는다');
  if (new Date().getUTCDate() === 1){
    console.log('  (오늘이 그 달 1일(UTC)이라 어제가 지난달 — 이 경우는 건너뛴다)');
  } else {
    const UD = U + 'day';
    const apiD = q2 => fetch(`http://127.0.0.1:${SP}/quest?` + new URLSearchParams({ token: 'e2e-user' + UD, ...q2 })).then(r => r.json());
    const yday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    await apiD({ act: '__put', v: JSON.stringify({ coin: 0 }) });
    const c5 = await b.createBrowserContext(); const g = await c5.newPage();
    await g.setViewport({ width: 393, height: 851, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    g.on('pageerror', e => errs.push(e.message.slice(0, 200)));
    // 앱 시계를 하루 전으로 시작한다. 나중에 `__shift = 0` 으로 오늘이 된다
    await g.evaluateOnNewDocument(() => { try {
      localStorage.setItem('duel.lang', 'ko'); localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true }));
      window.__shift = -86400000;
      const R = Date;
      class D extends R { constructor(...a){ if (a.length) super(...a); else super(R.now() + window.__shift); } static now(){ return R.now() + window.__shift; } }
      window.Date = D;
    } catch { /* 무시 */ } });
    await g.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${UD}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await g.waitForSelector('.screen.splash.ready', { timeout: 30000 }).catch(() => {});
    await g.click('.screen.splash');
    await g.waitForSelector('.home-row .cost-entry.a', { timeout: 20000 }); await wait(1500);
    await g.click('.home-row .cost-entry.a');
    // 어제(앱 시계) — 창이 뜨자 알아서 첫 칸. 서버에는 **앱이 받은 날짜(어제)** 로 들어간다
    await g.waitForSelector('.att-cell[data-n="1"] .att-stamp', { timeout: 8000 });
    let dY = {};
    for (let i = 0; i < 20; i++){ dY = (await apiD({ act: '__get' })).v || {}; if (dY.att && dY.att.n) break; await wait(250); }
    assert(await g.evaluate(() => document.querySelectorAll('.att-stamp').length) === 1 && dY.att && dY.att.n === 1 && dY.att.last === yday,
      `  어제 — 창이 뜨자 첫 칸, 서버에 어제 몫으로 (${JSON.stringify(dY.att)})`);
    // 창을 켜 둔 채 날이 바뀐다 — 창은 30초마다 다시 본다
    await g.evaluate(() => { window.__shift = 0; });
    await g.waitForSelector('.att-cell[data-n="2"] .att-stamp', { timeout: 40000 });
    await g.waitForFunction(() => { const x = document.querySelector('.att-ok'); return x && !x.disabled && !x.classList.contains('pend'); }, { timeout: 5000 });
    let dD = {};
    for (let i = 0; i < 20; i++){ dD = (await apiD({ act: '__get' })).v || {}; if (dD.att && dD.att.n === 2) break; await wait(250); }
    assert((dD.att && dD.att.n) === 2 && (dD.coin | 0) === 400, `  같은 창에서 다음 칸도 알아서 · +200 (${JSON.stringify(dD.att)} · ${dD.coin})`);
    await c5.close();
  }

  assert(!errs.length, `  화면 오류 없음 (${errs.join(' | ')})`);
  console.log('e2e-level.test.js 통과');
} finally {
  await b.close().catch(() => {});
  kill();
}
