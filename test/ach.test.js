// [stated] **업적·칭호** (2026-12-06) — 업적 50개, 깨면 그 업적의 칭호. 장착한 칭호는 VS 화면에.
//
// 규칙(`src/state/achieve.js`)과 서버(가짜 저장소로 진짜와 같은 코드)를 같이 본다:
//  - 업적 50개 · 칭호 이름·설명이 두 언어에 다 있다 · 티어 점수가 `rank.js` 와 같다
//  - 판 하나에서 세는 것(`matchAch`): 체력 가득 승리 · 10% 이하 승리 · 개인전 1등 · 팀전 · 2배속 · 노템전 · 축구 골/해트트릭/무실점
//  - 빠른 매칭 결과 쓰기(`writeResults`)가 전적·카운터·최고 연승·최고 점수를 쌓는다 (최고치는 떨어져도 남는다)
//  - 출석·퀘스트 받기가 누적 카운터를 올린다 · 읽기에 통계·장착 칭호
//  - 장착은 깬 업적의 칭호만 (서버 판정) · VS 정보에 칭호 (사람은 장착한 것, 봇은 깬 것 중 정해진 하나)
process.env.E2E_FAKE_STORE = '1';
process.env.E2E_DEBUG = '1';
import { assert } from './harness.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const A = await import('../src/state/achieve.js');
const L = await import('../src/state/level.js');
const S = await import('../server/store.js');
const { TIERS } = await import('../src/state/rank.js');
const ko = (await import('../src/i18n/ko.js')).default;
const en = (await import('../src/i18n/en.js')).default;
const doc = uid => S.fakeGet(uid) || {};
const view = d => ({ ...d, score: { gun: d.gun, melee: d.melee }, streak: { gun: d.sgun | 0, melee: d.smelee | 0, soccer: d.ssoccer | 0 } });

console.log('업적 50개 — 이름·설명이 두 언어에 다 있다');
{
  assert(A.ACH.length === 50, `  ${A.ACH.length}개`);
  assert(new Set(A.ACH.map(a => a.id)).size === 50, '  id 가 겹치지 않는다');
  const miss = [];
  for (const a of A.ACH){
    for (const k of ['ach.t.' + a.id, (a.n === 1 ? 'ach.d1.' : 'ach.d.') + a.st]) if (!ko[k] || !en[k]) miss.push(k);
    if (!(a.r >= 0 && a.r < A.RARITY.length)) miss.push(a.id + ' 등급');
  }
  for (const r of A.RARITY) if (!ko['ach.r.' + r] || !en['ach.r.' + r]) miss.push('ach.r.' + r);
  // 영어에 '1 times' 같은 말이 없다 (목표 1 은 한 번짜리 말)
  for (const a of A.ACH) if (a.n === 1 && /\{n\}/.test(en['ach.d1.' + a.st] || '{n}')) miss.push('ach.d1.' + a.st + ' 에 {n}');
  assert(!miss.length, `  빠진 문구 (${miss.join(', ')})`);
  const st = new Set(Object.keys(A.achStats({})));
  assert(A.ACH.every(a => st.has(a.st)), '  업적마다 통계가 있다');
  // 티어 점수 — rank.js 와 같아야 한다
  const tmin = Object.fromEntries(TIERS.map(x => [x.key, x.min]));
  assert(['silver', 'gold', 'platinum', 'diamond'].every(k => A.TIER_MIN[k] === tmin[k]), `  티어 점수 ${JSON.stringify(A.TIER_MIN)}`);
}

console.log('통계 — 전적·카운터·레벨·출석·스킨, 줄지 않는다');
{
  const s0 = A.achStats({});
  assert(s0.play === 0 && s0.win === 0 && s0.lv === 1 && s0.best === 1000 && s0.att === 0 && s0.skin === 0, `  빈 문서 ${JSON.stringify(s0)}`);
  const d = {
    record: { gun: { w: 12, l: 5, d: 1 }, melee: { w: 3, l: 2 }, soccer: { w: 10, l: 0, d: 0 } },
    streak: { gun: 2, melee: 4, soccer: 0 }, score: { gun: 5200, melee: 900 },
    ach: { c: { goal: 31, flaw: 2, att: 9, q: 40 }, bs: 3, bg: 6100, bm: 0 },
    xp: L.xpAt(30) + 5, att: { m: '2026-12', n: 4 }, own: { gun: [1, 2], melee: [3], soccer: [], arena: [1, 2] }
  };
  const s = A.achStats(d);
  assert(s.play === 33 && s.win === 25 && s.wg === 12 && s.wm === 3 && s.ws === 10, `  전적 ${s.play}판 ${s.win}승`);
  assert(s.bs === 4 && s.best === 6100 && s.lv === 30 && s.att === 9 && s.quest === 40 && s.skin === 3 && s.goal === 31,
    `  연승 ${s.bs} · 최고 점수 ${s.best} · 레벨 ${s.lv} · 출석 ${s.att} · 스킨 ${s.skin}(아레나 제외)`);
  assert(A.achStats({ att: { n: 12 }, ach: { c: { att: 3 } } }).att === 12, '  이번 달 출석이 누적보다 많으면(세기 전) 이번 달 수');
  const has = id => A.titleOk(s, id);
  assert(has('win10') && !has('win50') && has('wg10') && has('tier2') && !has('tier3') && has('lv30') && !has('lv50') && has('bs3') && !has('bs5'),
    '  깬 것과 못 깬 것');
  assert(!A.titleOk(s, 'nope') && !A.titleOk(s, ''), '  없는 칭호는 못 쓴다');
  // 봇은 전적으로 레벨을 낸다
  assert(A.achStats({ bot: true, record: { gun: { w: 100, l: 0 } } }).lv === L.levelOf(3000).lv, '  봇 레벨은 전적에서');
}

console.log('판 하나에서 세는 것 (matchAch)');
{
  const p = hp => ({ hp });
  const gun = (o = {}) => ({ n: 2, p: [p(100), p(40)], ...o });
  const m = (st, i, res) => JSON.stringify(A.matchAch(st, i, res, i % 2, 100));
  assert(m(gun(), 0, 'win') === '{"flaw":1}', `  체력 가득 승리 ${m(gun(), 0, 'win')}`);
  assert(m(gun({ p: [p(10), p(0)] }), 0, 'win') === '{"clutch":1}' && m(gun({ p: [p(11), p(0)] }), 0, 'win') === '{}',
    '  10% 이하만 아슬아슬 (11 은 아님)');
  assert(m(gun({ p: [p(0), p(5)] }), 0, 'win') === '{}', '  죽은 채 이긴 건(팀전) 체력 업적 없음');
  assert(m(gun(), 1, 'lose') === '{}' && m(gun(), 0, 'draw') === '{}', '  지거나 비기면 없음');
  assert(m(gun({ n: 4, p: [p(50), p(1), p(1), p(1)] }), 0, 'win') === '{"team":1}', '  팀전 승리');
  assert(m(gun({ n: 4, ffa: true, p: [p(50), p(0), p(0), p(0)] }), 0, 'win') === '{"ffa":1}', '  개인전 1등은 팀전이 아니다');
  assert(m(gun({ fast: true, bare: true, p: [p(60), p(0)] }), 0, 'win') === '{"fast":1,"bare":1}', '  2배속 · 노템전');
  const soc = sc => ({ n: 2, soccer: true, score: sc, p: [p(100), p(100)] });
  assert(m(soc([3, 0]), 0, 'win') === '{"goal":3,"hat":1,"shut":1}', `  해트트릭 무실점 ${m(soc([3, 0]), 0, 'win')}`);
  assert(m(soc([2, 1]), 0, 'win') === '{"goal":2}' && m(soc([1, 2]), 0, 'lose') === '{"goal":1}' && m(soc([0, 2]), 0, 'lose') === '{}',
    '  축구는 골만 (체력 업적 없음)');
  assert(m(soc([2, 1]), 1, 'lose') === '{"goal":1}', '  상대 팀 골은 상대 팀 몫');
}

console.log('빠른 매칭 결과 쓰기 — 전적·카운터·최고 연승·최고 점수');
{
  const u = 'a1';
  S.fakePut(u, { coin: 0 });
  const row = o => ({ uid: u, kind: 'gun', result: 'win', score: 1100, streak: 1, slot: 0, ach: {}, achPre: { bs: 0, bg: 0, bm: 0 }, ...o });
  await S.writeResults([row({ ach: { flaw: 1 } })]);
  await S.writeResults([row({ score: 1250, streak: 2, ach: { clutch: 1, fast: 1 }, achPre: { bs: 1, bg: 1100, bm: 0 } })]);
  await S.writeResults([row({ result: 'lose', score: 1180, streak: 0, achPre: { bs: 2, bg: 1250, bm: 0 } })]);
  await S.writeResults([row({ kind: 'soccer', score: 300, streak: 1, ach: { goal: 3, hat: 1, shut: 1 }, achPre: { bs: 2, bg: 1250, bm: 0 } })]);
  const d = doc(u);
  assert(JSON.stringify(d.record) === '{"gun":{"w":2,"l":1,"d":0},"soccer":{"w":1,"l":0,"d":0}}', `  전적 ${JSON.stringify(d.record)}`);
  assert(JSON.stringify(d.ach.c) === '{"flaw":1,"clutch":1,"fast":1,"goal":3,"hat":1,"shut":1}', `  카운터 ${JSON.stringify(d.ach.c)}`);
  assert(d.ach.bs === 2 && d.ach.bg === 1250, `  최고 연승 ${d.ach.bs} · 최고 점수 ${d.ach.bg} (진 뒤 1,180 으로 떨어져도 남는다)`);
  const s = A.achStats(view(d));
  assert(s.play === 4 && s.win === 3 && s.flaw === 1 && s.clutch === 1 && s.hat === 1 && s.bs === 2 && s.best === 1250,
    `  통계 ${JSON.stringify(s)}`);
  // 판 전에 읽은 최고치가 이번 판보다 크면 덮지 않는다
  await S.writeResults([row({ score: 1190, streak: 1, achPre: { bs: 9, bg: 8000, bm: 0 } })]);
  assert(doc(u).ach.bs === 2 && doc(u).ach.bg === 1250, '  최고치보다 작은 값은 안 쓴다');
  const pre = (await S.readPlayers([u])).get(u);
  assert(pre.ach && pre.ach.bs === 2 && pre.ach.bg === 1250, `  판 전 읽기에 최고치 (${JSON.stringify(pre.ach)})`);
}

console.log('출석·퀘스트 받기가 누적 카운터를 올린다 · 읽기에 통계');
{
  const u = 'a2';
  S.fakePut(u, { coin: 0 });
  const a = await S.claimAttend(u);
  assert(a.ok && doc(u).ach.c.att === 1 && doc(u).coin === a.total, `  출석 → 누적 출석 1 (${JSON.stringify(doc(u).ach)})`);
  // 퀘스트 — 접속 시간 하나를 채워 받는다
  await S.addPlayTime(u, 300); await S.addPlayTime(u, 300);
  const q = await S.claimQuest(u, 'd', 'd.time');
  assert(q.ok && doc(u).ach.c.q === 1 && doc(u).ach.c.att === 1, `  퀘스트 보상 → 1 · 출석 카운터 그대로 (${JSON.stringify(doc(u).ach)})`);
  const r = await S.readQuest(u);
  assert(r.ach && r.ach.s.att === 1 && r.ach.s.quest === 1 && r.ach.title === '', `  읽기 (${JSON.stringify(r.ach && r.ach.s)})`);
}

console.log('장착 — 깬 업적의 칭호만 (서버 판정) · VS 정보에 칭호');
{
  const u = 'a3';
  S.fakePut(u, { coin: 0, record: { gun: { w: 10, l: 3, d: 0 } }, nick: '테스터' });
  const no = await S.setTitle(u, 'win50');
  assert(!no.ok && no.why === 'locked' && !doc(u).title, '  못 깬 칭호는 못 단다');
  const bad = await S.setTitle(u, 'nope');
  assert(!bad.ok && !doc(u).title, '  없는 칭호도');
  const ok = await S.setTitle(u, 'wg10');
  assert(ok.ok && doc(u).title === 'wg10' && ok.ach.title === 'wg10', '  깬 칭호는 단다');
  assert((await S.readQuest(u)).ach.title === 'wg10', '  읽기에 장착 칭호');
  const [v] = await S.publicOf([u]);
  assert(v && v.title === 'wg10', `  VS 정보에 칭호 (${v && v.title})`);
  const off = await S.setTitle(u, '');
  assert(off.ok && doc(u).title === '' && (await S.publicOf([u]))[0].title === '', '  빈 값이면 벗는다');
  // 장착한 뒤 조건이 깨졌으면(고친 값 등) 안 보인다
  S.fakePut(u, { title: 'win1000' });
  assert((await S.publicOf([u]))[0].title === '' && (await S.readQuest(u)).ach.title === '', '  못 쓰는 칭호는 안 보인다');
}

console.log('봇 칭호 — 깬 업적 중 가장 높은 등급에서 계정마다 정해진 하나, 다섯에 하나는 안 단다');
{
  const s = A.achStats({ bot: true, record: { gun: { w: 260, l: 100 }, melee: { w: 40, l: 20 } } });
  const ids = Array.from({ length: 200 }, (_, i) => A.botTitle(s, 'bot' + i));
  const none = ids.filter(x => !x).length;
  const top = Math.max(...A.ACH.filter(a => A.achDone(s, a)).map(a => a.r));
  assert(ids.filter(Boolean).every(id => A.titleOk(s, id) && A.ACH_BY.get(id).r === top), '  깬 것 중 가장 높은 등급');
  assert(none > 20 && none < 70, `  안 다는 봇 ${none}/200`);
  assert(A.botTitle(s, 'bot7') === A.botTitle(s, 'bot7'), '  같은 봇은 늘 같다');
  assert(new Set(ids.filter(Boolean)).size > 1, '  봇마다 다를 수 있다');
  assert(A.botTitle(A.achStats({ bot: true }), 'x1') === '', '  깬 게 없으면 없음');
  S.fakePut('botA', { bot: true, record: { gun: { w: 260, l: 100 } } });
  const [b] = await S.publicOf(['botA']);
  assert(b && b.title === A.botTitle(A.achStats(view(doc('botA'))), 'botA'), `  VS 정보 — 봇 (${b && b.title})`);
}

console.log('ach.test.js 통과');
