// [stated] **레벨·경험치 · 티켓 최대 10장 · 월 출석** (2026-12-06 출시 전 마지막 업데이트).
//
// 규칙(`src/state/level.js`)과 서버(가짜 저장소로 진짜와 같은 코드)를 같이 본다:
//  - 경험치: 빠른 매칭 승 30 · 패/무 15 (중간에 나간 사람·봇은 없음), 퀘스트 보상 하나에 20
//  - 레벨: 1→2 에 100, 한 레벨마다 +20. 닿을 때마다 코인 300, 5·15·25… +1,000,
//    10·20·30… +2,000 + [stated] **티켓 3 (10레벨마다)** — **코인과 티켓만**(스킨 없음), 상한 없음
//  - 티켓: 시간 충전 5장 그대로, 코인으로 사기·레벨 보상은 10장까지
//  - 월 출석: n번째 출석이 n번째 칸, 코인만, 광고로 그날 한 번 더(하루 한 번, 티켓 광고 5번과 따로)
process.env.E2E_FAKE_STORE = '1';
process.env.E2E_DEBUG = '1';
import { assert } from './harness.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const L = await import('../src/state/level.js');
const Q = await import('../src/state/quests.js');
const S = await import('../server/store.js');

const RealDate = Date;
const at = t => {
  const base = new RealDate(t).getTime();
  class FakeDate extends RealDate {
    constructor(...a){ if (a.length) super(...a); else super(base); }
    static now(){ return base; }
  }
  globalThis.Date = FakeDate;
};
const back = () => { globalThis.Date = RealDate; };
const doc = uid => S.fakeGet(uid) || {};

console.log('경험치 표 — 1→2 에 100, 한 레벨마다 +20, 상한 없음');
{
  assert(L.xpNeed(1) === 100 && L.xpNeed(2) === 120 && L.xpNeed(49) === 1060, `  필요 경험치 (${L.xpNeed(1)}, ${L.xpNeed(2)}, ${L.xpNeed(49)})`);
  let sum = 0, ok = true;
  for (let lv = 1; lv <= 300; lv++){ if (L.xpAt(lv) !== sum) ok = false; sum += L.xpNeed(lv); }
  assert(ok, '  레벨에 닿는 누적 경험치 = 앞 레벨 필요량의 합');
  assert(L.xpAt(50) === 28420, `  50레벨까지 28,420 (${L.xpAt(50)})`);
  const v = x => { const o = L.levelOf(x); return `${o.lv}:${o.into}/${o.need}`; };
  assert(v(0) === '1:0/100' && v(99) === '1:99/100' && v(100) === '2:0/120' && v(219) === '2:119/120' && v(220) === '3:0/140',
    `  경계 (${[0, 99, 100, 219, 220].map(v).join(' ')})`);
  assert(L.levelOf(28419).lv === 49 && L.levelOf(28420).lv === 50 && L.levelOf(L.xpAt(51)).lv === 51 && L.levelOf(L.xpAt(200) - 1).lv === 199,
    '  [stated] 50 을 넘어서도 오른다 (상한 없음)');
  // 큰 값도 한 번에 맞게 — 레벨 경계 바로 앞·위를 넓게 훑는다
  let wrong = 0;
  for (let lv = 1; lv <= 3000; lv += 7) for (const d of [-1, 0, 1]){
    const x = L.xpAt(lv) + d; if (x < 0) continue;
    const o = L.levelOf(x); if (!(L.xpAt(o.lv) <= x && x < L.xpAt(o.lv + 1))) wrong++;
  }
  assert(wrong === 0, `  경계 앞뒤 어디서나 맞는 레벨 (틀림 ${wrong})`);
  const p = x => L.levelOf(x).pct;
  assert(p(0) === 0 && p(50) === 50 && p(99) === 99 && p(100) === 0 && p(219) === 99, `  % 는 내림 0~99 (${[0, 50, 99, 100, 219].map(p)})`);
  // 반올림이면 달라지는 값 — 6레벨(필요 200)에서 199 = 99.5% → 100% 로 보이면 안 된다 · 2레벨에서 1/120 = 0.8% → 0%
  assert(p(L.xpAt(6) + 199) === 99 && p(101) === 0, `  다음 레벨 직전도 99% · 0.8% 는 0% (${p(L.xpAt(6) + 199)}, ${p(101)})`);
  assert(L.levelOf(-5).lv === 1 && L.levelOf(NaN).lv === 1 && L.levelOf(undefined).lv === 1, '  이상한 값은 1레벨');
  assert(L.matchXp('win') === 30 && L.matchXp('lose') === 15 && L.matchXp('draw') === 15, '  판 경험치 승 30 · 패/무 15');
}

console.log('레벨 보상 표');
{
  const bits = lv => { const r = L.levelReward(lv); return `${r.coin}/${r.tk}/${'skin' in r || 'own' in r ? 'S' : '-'}`; };
  assert(bits(2) === '300/0/-' && bits(9) === '300/0/-', '  보통 레벨 코인 300');
  // [stated] **티켓은 10레벨마다** (2026-12-07) — 끝자리 5 는 코인만
  for (const lv of [5, 15, 25, 35, 45]) assert(bits(lv) === '1300/0/-', `  ${lv}레벨 코인 1,300 · 티켓 없음 (${bits(lv)})`);
  for (const lv of [10, 20, 40]) assert(bits(lv) === '2300/3/-', `  ${lv}레벨 코인 2,300 + 티켓 3 (${bits(lv)})`);
  // [stated] 스킨은 안 준다 — 30·50 도 끝자리 0 처럼
  for (const lv of [30, 50]) assert(bits(lv) === '2300/3/-', `  ${lv}레벨 코인 2,300 + 티켓 3 · 스킨 없음 (${bits(lv)})`);
  // [stated] 50 이후에도 같은 규칙
  for (const lv of [55, 65, 105]) assert(bits(lv) === '1300/0/-', `  ${lv}레벨 코인 1,300 (${bits(lv)})`);
  for (const lv of [60, 80, 100, 120]) assert(bits(lv) === '2300/3/-', `  ${lv}레벨 코인 2,300 + 티켓 3 (${bits(lv)})`);
  for (const lv of [70, 90, 110, 130]) assert(bits(lv) === '2300/3/-', `  ${lv}레벨 코인 2,300 + 티켓 3 (${bits(lv)})`);
  assert(bits(51) === '300/0/-' && bits(99) === '300/0/-', '  나머지는 코인 300');
  let coin = 0, tk = 0, sk = 0;
  for (let lv = 2; lv <= 50; lv++){ const r = L.levelReward(lv); coin += r.coin; tk += r.tk; sk += r.skin ? 1 : 0; }
  assert(coin === 49 * 300 + 5 * 1000 + 5 * 2000 && tk === 15 && sk === 0, `  1→50 합: 코인 ${coin} · 티켓 ${tk} · 스킨 ${sk}`);
}

console.log('출석 칸 보상');
{
  const want = { 1: 200, 6: 200, 7: 1000, 8: 200, 14: 1500, 21: 2000, 27: 200, 28: 3000, 29: 300, 30: 300, 31: 300 };
  for (const [n, c] of Object.entries(want)) assert(L.attReward(+n) === c, `  ${n}번째 ${c} (${L.attReward(+n)})`);
  let sum = 0; for (let n = 1; n <= 31; n++) sum += L.attReward(n);
  assert(sum === 24 * 200 + 1000 + 1500 + 2000 + 3000 + 3 * 300, `  한 달 다 하면 ${sum.toLocaleString()} 코인`);
  // [stated] 칸 수는 그 달 날짜 수
  const dd = ['2026-01', '2026-02', '2028-02', '2100-02', '2026-04', '2026-06', '2026-11', '2026-12'].map(L.attDays).join(',');
  assert(dd === '31,28,29,28,30,30,30,31', `  달마다 칸 수 (${dd})`);
}

console.log('봇 레벨은 전적으로 — 판마다 같은 식으로 쌓인 것과 같다');
{
  const rec = { gun: { w: 10, l: 5, d: 1 }, melee: { w: 2, l: 0, d: 0 }, soccer: { w: 0, l: 3, d: 0 } };
  assert(L.recordXp(rec) === 12 * 30 + 9 * 15, `  ${L.recordXp(rec)}`);
  assert(L.xpOfDoc({ bot: true, record: rec, xp: 99999 }) === L.recordXp(rec), '  봇은 xp 칸을 안 본다');
  assert(L.xpOfDoc({ xp: 345, record: rec }) === 345 && L.xpOfDoc({}) === 0 && L.xpOfDoc(null) === 0, '  사람은 xp 칸');
}

console.log('판 결과 — 사람만, 끝까지 한 사람만 경험치');
{
  await S.writeResults([
    { uid: 'p1', kind: 'gun', result: 'win', score: 1030, streak: 1 },
    { uid: 'p2', kind: 'gun', result: 'lose', score: 980, streak: 0 },
    { uid: 'p3', kind: 'melee', result: 'draw', score: 1000, streak: 0 },
    { uid: 'p4', kind: 'gun', result: 'lose', score: 950, streak: 0, noCoin: true },
    { uid: 'bot001', kind: 'gun', result: 'win', score: 1010, streak: 1, bot: true },
    { uid: 'p5', kind: 'soccer', result: 'win', score: 300, streak: 1 }
  ]);
  assert(doc('p1').xp === 30 && doc('p2').xp === 15 && doc('p3').xp === 15, `  승 30 · 패 15 · 무 15 (${doc('p1').xp}, ${doc('p2').xp}, ${doc('p3').xp})`);
  assert(!doc('p4').xp && !doc('bot001').xp, '  중간에 나간 사람·봇은 없다');
  assert(doc('p5').xp === 30, '  축구 빠른 매칭도 코인과 같이 준다');
  const pre = await S.readPlayers(['p1', 'p4']);
  assert(pre.get('p1').xp === 30 && pre.get('p1').lvGot === 0 && pre.get('p4').xp === 0, '  판 전 읽기가 경험치·받은 레벨을 준다 (결과 화면 레벨업 판정용)');
  const pub = await S.publicOf(['p1', '', 'nobody']);
  assert(pub[0].lv === 1 && pub[1] === null && pub[2].lv === 1, '  VS 정보에 레벨');
}

console.log('퀘스트 보상 하나에 20');
{
  at('2026-12-07T03:00:00Z');
  const u = 'qx';
  S.fakePut(u, { xp: 90 });
  for (let i = 0; i < 3; i++) await S.bumpQuest(u, { kind: 'gun', res: 'win', goals: 0 });
  const r0 = await S.readQuest(u);
  assert(r0.xp === 90 && r0.lvGot === 1, `  읽기에 경험치·받은 레벨 (${r0.xp}, ${r0.lvGot})`);
  const ready = Q.questsOf('d').filter(q => Q.doneOf(q, r0.d.v));
  assert(ready.length >= 2, `  받을 일일 퀘스트가 둘 이상 (${ready.length})`);
  const one = await S.claimQuest(u, 'd', ready[0].id);
  assert(one.ok && one.xpAdd === 20 && one.xp === 110 && doc(u).xp === 110, `  하나 받으면 +20 (${one.xp})`);
  const again = await S.claimQuest(u, 'd', ready[0].id);
  assert(!again.ok && doc(u).xp === 110, '  이미 받은 것은 경험치도 없다');
  const rest = await S.claimQuest(u, 'd', '');
  const left = ready.length - 1;
  assert(rest.ok && rest.xpAdd === 20 * left && doc(u).xp === 110 + 20 * left, `  한번에 받으면 받은 개수만큼 (${rest.xpAdd})`);
  back();
}

console.log('레벨 보상 — 서버가 자기 경험치로, 한 번만');
{
  const u = 'lv1';
  S.fakePut(u, { coin: 0, xp: 99 });
  const n0 = await S.claimLevel(u);
  assert(!n0.ok && n0.why === 'none' && n0.lv === 1, '  안 올랐으면 없다');
  S.fakePut(u, { xp: L.xpAt(6) + 5, tk: 4, at: Date.now() });
  const r = await S.claimLevel(u);
  // 2·3·4·6 레벨 300씩 + 5레벨 1,300 = 2,500, 티켓 없음 (10레벨마다)
  assert(r.ok && r.from === 1 && r.to === 6 && r.coin === 2500 && r.tk === 0 && r.tkGot === 0, `  1→6 한 번에: 코인 ${r.coin} · 티켓 ${r.tkGot}/${r.tk}`);
  assert(doc(u).coin === 2500 && doc(u).lvGot === 6 && doc(u).tk === 4, `  문서에 들어갔다 (코인 ${doc(u).coin} · 받은 레벨 ${doc(u).lvGot} · 티켓 ${doc(u).tk})`);
  const r2 = await S.claimLevel(u);
  assert(!r2.ok && r2.why === 'none' && doc(u).coin === 2500, '  두 번 불러도 한 번만');
  // 7~10: 300 x 4 + 10레벨 2,000 = 3,200, 티켓 3
  S.fakePut(u, { xp: L.xpAt(10) + 1, tk: 4, at: Date.now() });
  const r1 = await S.claimLevel(u);
  assert(r1.ok && r1.from === 6 && r1.to === 10 && r1.coin === 3200 && r1.tk === 3 && r1.tkGot === 3 && doc(u).tk === 7,
    `  10레벨에 티켓 3 (코인 ${r1.coin} · 티켓 ${r1.tkGot}/${r1.tk} · ${doc(u).tk}장)`);
  assert(r1.tix && r1.tix.tk === 7, '  앱이 맞출 티켓 값을 같이 준다');
  // 티켓은 10장까지만
  S.fakePut(u, { xp: L.xpAt(20), tk: 9, at: Date.now() });
  const r3 = await S.claimLevel(u);
  assert(r3.ok && r3.from === 10 && r3.to === 20 && r3.tk === 3 && r3.tkGot === 1 && doc(u).tk === 10,
    `  9장에서 3장 → 10장까지만 (${r3.tkGot}장 들어감, ${doc(u).tk}장)`);
  // 현금으로 산 것처럼 10장 넘게 들고 있으면 깎지 않고 안 넣는다
  S.fakePut(u, { xp: L.xpAt(30), tk: 12, at: Date.now() });
  const r4 = await S.claimLevel(u);
  assert(r4.ok && r4.tkGot === 0 && doc(u).tk === 12, `  10장 넘게 들고 있으면 그대로 (${doc(u).tk})`);
}

console.log('30·50레벨 — 스킨은 안 준다, 코인만 (가진 것도 그대로)');
{
  const u = 'sk1';
  S.fakePut(u, { coin: 0, xp: L.xpAt(50), lvGot: 1, own: { gun: [1, 2, 6] } });
  const r = await S.claimLevel(u);
  // 2~50: 300 x 49 + 끝자리 5 다섯 번 1,000 + 끝자리 0 다섯 번 2,000
  assert(r.ok && r.coin === 49 * 300 + 5 * 1000 + 5 * 2000 && !('skins' in r) && !('own' in r),
    `  1→50 한 번에: 코인 ${r.coin}, 스킨 없음`);
  assert(JSON.stringify(doc(u).own.gun) === '[1,2,6]' && !doc(u).own.melee && !doc(u).own.arena, '  보유 스킨은 안 바뀐다');
}

console.log('50 을 넘어서도 — 같은 규칙으로 받는다');
{
  const u = 'lv60';
  S.fakePut(u, { coin: 0, xp: L.xpAt(71), lvGot: 50, tk: 0, at: Date.now() });
  const r = await S.claimLevel(u);
  // 51~71: 300 x 21 + 55·65 각 1,000 + 60·70 각 2,000 · 티켓 6
  assert(r.ok && r.from === 50 && r.to === 71 && r.coin === 21 * 300 + 2000 + 4000 && r.tk === 6,
    `  51~71레벨 (코인 ${r.coin} · 티켓 ${r.tk})`);
  assert(doc(u).lvGot === 71, '  받은 레벨 71');
}

console.log('코인으로 티켓 사기 — 10장까지');
{
  at('2026-12-07T03:00:00Z');
  const u = 'tk1';
  S.fakePut(u, { coin: 5000, tk: 9, at: Date.now(), buy: null });
  const a = await S.buyTicket(u, false);
  assert(a.ok && doc(u).tk === 10 && doc(u).coin === 4500, `  9 → 10장 (${doc(u).tk})`);
  assert(a.tk === 10, `  산 뒤 장수를 알려 준다 — 앱이 10장이면 [구매] 를 끈다 (${a.tk})`);
  const b = await S.buyTicket(u, false);
  assert(!b.ok && b.why === 'full' && doc(u).tk === 10 && doc(u).coin === 4500, '  10장이면 막고 코인도 안 깎는다');
  S.fakePut(u, { tk: 5, buy: null });
  const c = await S.buyTicket(u, false);
  assert(c.ok && doc(u).tk === 6, '  5장 위로는 그대로 쌓인다');
  S.fakePut(u, { soc: 9, socDay: Q.dayKey(), buy: null });
  const d = await S.buyTicket(u, true);
  assert(d.ok && doc(u).soc === 10, '  축구 티켓은 그대로 (이번에 안 바꿨다)');
  back();
}

console.log('월 출석 — n번째 출석이 n번째 칸, 코인만');
{
  const u = 'att1';
  S.fakePut(u, { coin: 0 });
  at('2026-12-01T00:30:00Z');                   // 한국 12월 1일 아침 9시 30분
  const r0 = await S.readQuest(u);
  assert(r0.att && r0.att.m === '2026-12' && r0.att.n === 0 && !r0.att.done, `  처음엔 0칸 (${JSON.stringify(r0.att)})`);
  const a = await S.claimAttend(u);
  assert(a.ok && a.coin === 200 && a.att.n === 1 && a.att.done && doc(u).coin === 200, `  1번째 200 (${a.coin})`);
  const a2 = await S.claimAttend(u);
  assert(!a2.ok && a2.why === 'done' && doc(u).coin === 200, '  같은 날 두 번은 안 된다');
  at('2026-12-01T23:59:00Z');                   // 한국 2일 아침 8시 59분 — 아직 같은 날
  assert((await S.claimAttend(u)).why === 'done', '  한국 아침 9시 전이면 아직 같은 날');
  // 빠진 날이 있어도 다음 칸 — 3일, 9일, 10일 ... 7번째가 1,000
  const days = ['2026-12-03', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-15', '2026-12-16'];
  const got = [];
  for (const d of days){ at(d + 'T05:00:00Z'); const r = await S.claimAttend(u); got.push(`${r.att.n}:${r.coin}`); }
  assert(got.join(' ') === '2:200 3:200 4:200 5:200 6:200 7:1000', `  빠진 날 상관없이 다음 칸 (${got.join(' ')})`);
  assert(doc(u).coin === 200 * 6 + 1000, `  코인 ${doc(u).coin}`);
  // 다음 달 1일에 처음부터
  at('2027-01-01T01:00:00Z');
  const j = await S.readQuest(u);
  assert(j.att.m === '2027-01' && j.att.n === 0, `  1월이 되면 0칸 (${JSON.stringify(j.att)})`);
  const j1 = await S.claimAttend(u);
  assert(j1.ok && j1.att.n === 1 && j1.coin === 200, '  1월 첫 출석은 1번째 칸');
  back();
}

console.log('30일까지 있는 달은 30칸 — 그 위로는 안 찬다');
{
  const u = 'att4';
  at('2026-11-30T05:00:00Z');
  S.fakePut(u, { coin: 0, att: { m: '2026-11', n: 30, last: '2026-11-29', ad: false } });   // 고친 값처럼 이미 30칸
  const r = await S.claimAttend(u);
  assert(!r.ok && r.why === 'full' && doc(u).coin === 0, `  11월은 30칸까지 (${r.why})`);
  S.fakePut(u, { att: { m: '2026-11', n: 29, last: '2026-11-29', ad: false } });
  const r2 = await S.claimAttend(u);
  assert(r2.ok && r2.att.n === 30 && r2.coin === 300, '  30번째 칸은 받는다');
  back();
}

console.log('출석 날짜는 퀘스트와 같은 열쇠(UTC) — 한국 날짜가 먼저 바뀌는 밤(UTC 15~24시)에도');
{
  const u = 'att3';
  S.fakePut(u, { coin: 0 });
  at('2026-12-02T16:00:00Z');                   // 한국은 이미 3일 새벽 1시 — 그래도 2일 몫이다
  const a = await S.claimAttend(u);
  assert(a.ok && a.att.last === '2026-12-02', `  2일 출석으로 적힌다 (${a.att.last})`);
  const r = await S.readQuest(u);
  assert(r.att.done && (await S.claimAttend(u)).why === 'done', '  같은 밤에 또 누르면 이미 했다');
  at('2026-12-03T00:30:00Z');                   // 한국 3일 아침 9시 30분 — 새 날
  const b = await S.claimAttend(u);
  assert(b.ok && b.att.n === 2, '  아침 9시가 지나면 다음 칸');
  back();
}

console.log('[stated] 출석은 서버를 안 기다린다 — 앱이 받은 날짜로 적는다 (서버가 늦게 깨도 그 날 몫, 오늘·어제만)');
{
  const u = 'att5';
  S.fakePut(u, { coin: 0 });
  at('2026-12-10T00:20:00Z');                   // 한국 10일 아침 9시 20분 — 앱은 9일 몫을 받았는데 서버가 이제 닿았다
  const y = await S.claimAttend(u, '2026-12-09');
  assert(y.ok && y.att.n === 1 && !y.att.done && doc(u).att.last === '2026-12-09' && doc(u).coin === 200,
    `  어제 몫으로 적고 오늘은 아직 (${JSON.stringify(doc(u).att)})`);
  const t1 = await S.claimAttend(u, '2026-12-10');
  assert(t1.ok && t1.att.n === 2 && t1.att.done && doc(u).coin === 400, '  오늘 몫도 받는다');
  assert((await S.claimAttend(u, '2026-12-09')).why === 'done' && (await S.claimAttend(u, '2026-12-10')).why === 'done',
    '  같은 날 두 번은 안 된다');
  const bad = [];
  for (const d of ['2026-12-08', '2026-12-11', 'x']){ const r = await S.claimAttend(u, d); bad.push(r.why); }
  assert(bad.join(',') === 'stale,stale,stale' && doc(u).coin === 400 && doc(u).att.n === 2,
    `  그저께·앞날·이상한 값은 안 받는다 (${bad})`);
  at('2026-12-11T05:00:00Z');
  const o = await S.claimAttend(u);
  assert(o.ok && o.att.n === 3 && doc(u).att.last === '2026-12-11', '  날을 안 보내면(옛 앱) 오늘');
  // 오늘 몫이 먼저 들어간 뒤 어제 몫이 늦게 오면 — 지난 날이라 안 받는다
  at('2026-12-13T05:00:00Z');
  await S.claimAttend(u, '2026-12-13');
  const late = await S.claimAttend(u, '2026-12-12');
  assert(!late.ok && late.why === 'done' && doc(u).att.n === 4, `  늦게 온 어제 몫 (${late.why})`);
  back();
}

console.log('달이 바뀐 아침 — 지난달 마지막 날 몫이 늦게 와도 이번 달 칸을 안 지운다');
{
  const u = 'att6';
  at('2027-01-01T00:20:00Z');
  S.fakePut(u, { coin: 0, att: { m: '2026-12', n: 20, last: '2026-12-30', ad: false } });
  const y = await S.claimAttend(u, '2026-12-31');
  assert(y.ok && y.coin === 2000 && doc(u).att.m === '2026-12' && doc(u).att.n === 21 && y.att.m === '2027-01' && y.att.n === 0,
    `  지난달 21번째(2,000) · 답은 이번 달 0칸 (${JSON.stringify(doc(u).att)})`);
  const t = await S.claimAttend(u, '2027-01-01');
  assert(t.ok && t.att.n === 1 && doc(u).att.m === '2027-01', '  이번 달 첫 칸');
  const late = await S.claimAttend(u, '2026-12-31');
  assert(!late.ok && late.why === 'stale' && doc(u).att.m === '2027-01' && doc(u).att.n === 1 && doc(u).coin === 2200,
    `  이번 달 칸이 생긴 뒤 지난달 몫은 안 받는다 (${late.why})`);
  back();
}

console.log('출석 광고 — 그날 보상 한 번 더, 하루 한 번, 티켓 광고와 따로');
{
  const u = 'att2';
  at('2026-12-20T05:00:00Z');
  S.fakePut(u, { coin: 0, att: { m: '2026-12', n: 6, last: '2026-12-19', ad: true }, ad: { day: Q.dayKey(), n: 5, ffa: 0 } });
  const pre = await S.adReward(u, 'att');
  assert(!pre.ok && pre.why === 'noAtt' && doc(u).coin === 0, '  출석 전에는 못 받는다');
  const a = await S.claimAttend(u);
  assert(a.ok && a.att.n === 7 && a.coin === 1000 && !a.att.ad, `  어제 광고 표시는 오늘로 안 넘어온다 (7번째 ${a.coin})`);
  const g = await S.adReward(u, 'att');
  assert(g.ok && g.coin === 1000 && g.total === 2000 && doc(u).coin === 2000 && doc(u).att.ad === true,
    `  티켓 광고를 하루 5번 다 썼어도 출석 광고는 된다 · 같은 칸 보상 한 번 더 (${g.coin})`);
  assert(doc(u).ad.n === 5, '  티켓 광고 횟수를 안 쓴다');
  const g2 = await S.adReward(u, 'att');
  assert(!g2.ok && g2.why === 'full' && doc(u).coin === 2000, '  하루 한 번');
  // AdMob 확인(SSV) 길 — 같은 판정
  at('2026-12-21T05:00:00Z');
  await S.claimAttend(u);
  const s1 = await S.adSsvGrant(u, 'att', 'nonceA', 'tx-1');
  const s2 = await S.adSsvGrant(u, 'att', 'nonceA', 'tx-1');
  assert(s1.ok && s2.dup && doc(u).coin === 2000 + 200 + 200, `  AdMob 알림으로 받는다 · 같은 알림 두 번은 한 번 (${doc(u).coin})`);
  const c = await S.adClaim(u, 'att', 'nonceA', true);
  assert(c.ok && c.att && c.att.ad && c.total === doc(u).coin, '  앱이 물으면 받은 결과와 지금 코인·출석');
  back();
}

console.log('읽기에 레벨·출석, 레벨이 오르면 lvGot 이 따라간다');
{
  const u = 'rd1';
  S.fakePut(u, { xp: L.xpAt(3), coin: 0 });
  const r = await S.readQuest(u);
  assert(r.xp === L.xpAt(3) && r.lvGot === 1, '  받기 전');
  await S.claimLevel(u);
  const r2 = await S.readQuest(u);
  assert(r2.lvGot === 3 && r2.coin === 600, `  받은 뒤 (${r2.lvGot}, ${r2.coin})`);
}

console.log('level.test.js 통과');
