// 업적·칭호 규칙 — **클라와 서버가 같이 쓴다** (`level.js` 와 같은 이유: 두 곳에 적으면 어긋난다).
//
// [stated] (2026-12-06) 업적 50개쯤. **업적을 깨면 그 업적의 칭호를 얻는다.** 보상은 칭호뿐(코인 등 없음).
// [stated] 장착한 칭호는 **VS 화면**에 뜬다. 코스튬에 칭호 칸 — 목록과 앞으로 얼마나 남았는지.
//
// 세는 판은 **빠른 매칭만** — 점수·전적과 같은 자리(`writeResults`)에서 센다. 친구방은 기록을 안 남긴다.
// 통계는 전부 **줄지 않는 값**이라 업적은 '깼다' 를 따로 적지 않고 그때그때 계산한다
// (최고 연승·최고 점수는 지금 값이 떨어져도 남게 `ach.bs`·`ach.bg`·`ach.bm` 에 최고치를 적는다).
// 칭호 장착(`title`)·통계(`ach`)는 **서버가 쥔다** — 보안 규칙의 클라 쓰기 목록에 없다.
import { levelOf, xpOfDoc } from './level.js';

/** 등급 — 0 일반 · 1 희귀 · 2 영웅 · 3 전설 (색으로 구분한다) */
export const RARITY = ['common', 'rare', 'epic', 'legend'];

// [stated] 티어 점수 — `rank.js` `TIERS` 와 같아야 한다 (그쪽은 번역을 불러 서버에서 못 쓴다 · 검사가 맞춰 본다)
export const TIER_MIN = { silver: 3000, gold: 5000, platinum: 10000, diamond: 20000 };

/** 업적 50개. `st` = 통계 이름, `n` = 목표, `r` = 등급. 칭호 이름은 `ach.t.<id>`, 설명은 `ach.d.<st>` ({n}) */
export const ACH = [
  // 빠른 대전 판 수
  { id: 'play1',    st: 'play',   n: 1,    r: 0 },
  { id: 'play10',   st: 'play',   n: 10,   r: 0 },
  { id: 'play50',   st: 'play',   n: 50,   r: 1 },
  { id: 'play200',  st: 'play',   n: 200,  r: 2 },
  { id: 'play1000', st: 'play',   n: 1000, r: 3 },
  // 승리
  { id: 'win1',     st: 'win',    n: 1,    r: 0 },
  { id: 'win10',    st: 'win',    n: 10,   r: 0 },
  { id: 'win50',    st: 'win',    n: 50,   r: 1 },
  { id: 'win200',   st: 'win',    n: 200,  r: 2 },
  { id: 'win1000',  st: 'win',    n: 1000, r: 3 },
  // 종목별 승리
  { id: 'wg10',     st: 'wg',     n: 10,   r: 0 },
  { id: 'wg50',     st: 'wg',     n: 50,   r: 1 },
  { id: 'wg200',    st: 'wg',     n: 200,  r: 2 },
  { id: 'wm10',     st: 'wm',     n: 10,   r: 0 },
  { id: 'wm50',     st: 'wm',     n: 50,   r: 1 },
  { id: 'wm200',    st: 'wm',     n: 200,  r: 2 },
  { id: 'ws10',     st: 'ws',     n: 10,   r: 0 },
  { id: 'ws50',     st: 'ws',     n: 50,   r: 1 },
  { id: 'ws200',    st: 'ws',     n: 200,  r: 2 },
  // 축구
  { id: 'goal10',   st: 'goal',   n: 10,   r: 0 },
  { id: 'goal100',  st: 'goal',   n: 100,  r: 1 },
  { id: 'hat1',     st: 'hat',    n: 1,    r: 1 },
  { id: 'shut10',   st: 'shut',   n: 10,   r: 2 },
  // 연승 (한 종목)
  { id: 'bs3',      st: 'bs',     n: 3,    r: 0 },
  { id: 'bs5',      st: 'bs',     n: 5,    r: 1 },
  { id: 'bs10',     st: 'bs',     n: 10,   r: 2 },
  { id: 'bs20',     st: 'bs',     n: 20,   r: 3 },
  // 체력 가득 찬 채 승리 · 아슬아슬한 승리 (총격전·칼전)
  { id: 'flaw1',    st: 'flaw',   n: 1,    r: 1 },
  { id: 'flaw10',   st: 'flaw',   n: 10,   r: 2 },
  { id: 'flaw50',   st: 'flaw',   n: 50,   r: 3 },
  { id: 'clutch1',  st: 'clutch', n: 1,    r: 1 },
  { id: 'clutch10', st: 'clutch', n: 10,   r: 2 },
  // 개인전 1등 · 팀전 승리 · 2배속 · 노템전
  { id: 'ffa1',     st: 'ffa',    n: 1,    r: 1 },
  { id: 'ffa10',    st: 'ffa',    n: 10,   r: 2 },
  { id: 'team10',   st: 'team',   n: 10,   r: 0 },
  { id: 'team50',   st: 'team',   n: 50,   r: 1 },
  { id: 'fast10',   st: 'fast',   n: 10,   r: 1 },
  { id: 'bare10',   st: 'bare',   n: 10,   r: 1 },
  // 레벨
  { id: 'lv10',     st: 'lv',     n: 10,   r: 0 },
  { id: 'lv30',     st: 'lv',     n: 30,   r: 1 },
  { id: 'lv50',     st: 'lv',     n: 50,   r: 2 },
  { id: 'lv100',    st: 'lv',     n: 100,  r: 3 },
  // 티어 (총격전·칼전 최고 점수)
  { id: 'tier1',    st: 'best',   n: TIER_MIN.silver,   r: 0 },
  { id: 'tier2',    st: 'best',   n: TIER_MIN.gold,     r: 1 },
  { id: 'tier3',    st: 'best',   n: TIER_MIN.platinum, r: 2 },
  { id: 'tier4',    st: 'best',   n: TIER_MIN.diamond,  r: 3 },
  // 출석 · 퀘스트 · 스킨
  { id: 'att7',     st: 'att',    n: 7,    r: 0 },
  { id: 'att30',    st: 'att',    n: 30,   r: 1 },
  { id: 'quest100', st: 'quest',  n: 100,  r: 1 },
  { id: 'skin5',    st: 'skin',   n: 5,    r: 1 }
];
export const ACH_BY = new Map(ACH.map(a => [a.id, a]));
/** 판마다 더하는 통계 (`ach.c` 안) — 판 결과·출석·퀘스트 받기에서 센다 */
export const ACH_COUNTERS = ['goal', 'hat', 'shut', 'flaw', 'clutch', 'ffa', 'team', 'fast', 'bare', 'att', 'q'];

const num = x => (Number.isFinite(+x) ? Math.max(0, Math.floor(+x)) : 0);
const KINDS = ['gun', 'melee', 'soccer'];

/** 선수 문서 → 업적 통계. 문서 모양은 저장소와 같다:
 *  `record{종목:{w,l,d}}` · `streak{종목}` · `score{gun,melee}` · `ach{c{…}, bs, bg, bm}` · `xp`/`bot` · `att{n}` · `own{종목:[…]}` */
export function achStats(v){
  const d = v || {};
  const rec = d.record || {}, ach = d.ach || {}, c = ach.c || {};
  const w = k => num(rec[k] && rec[k].w);
  const all = k => num(rec[k] && rec[k].w) + num(rec[k] && rec[k].l) + num(rec[k] && rec[k].d);
  const sc = d.score || {}, stk = d.streak || {};
  const own = d.own && typeof d.own === 'object' ? d.own : {};
  return {
    play: KINDS.reduce((s, k) => s + all(k), 0),
    win: KINDS.reduce((s, k) => s + w(k), 0),
    wg: w('gun'), wm: w('melee'), ws: w('soccer'),
    goal: num(c.goal), hat: num(c.hat), shut: num(c.shut),
    // 최고 연승 — 적어 둔 최고치와 지금 연승 중 큰 것 (지금 연승이 최고치보다 먼저 보일 수 있다)
    bs: Math.max(num(ach.bs), ...KINDS.map(k => num(stk[k]))),
    flaw: num(c.flaw), clutch: num(c.clutch),
    ffa: num(c.ffa), team: num(c.team), fast: num(c.fast), bare: num(c.bare),
    lv: levelOf(xpOfDoc(d)).lv,
    // 총격전·칼전 시작 점수는 1000 (칸이 없으면)
    best: Math.max(num(ach.bg), num(ach.bm), sc.gun == null ? 1000 : num(sc.gun), sc.melee == null ? 1000 : num(sc.melee)),
    // 이번 달 출석 수는 늘 누적보다 작거나 같다 — 누적을 세기 전부터 출석한 사람도 그만큼은 쳐 준다
    att: Math.max(num(c.att), num(d.att && d.att.n)),
    quest: num(c.q),
    skin: KINDS.reduce((s, k) => s + (Array.isArray(own[k]) ? own[k].length : 0), 0)
  };
}

/** [stated] **판 하나에서 세는 것** — 빠른 매칭 결과(서버 `writeRows`)에서만 부른다.
 *  끝난 판 상태 `st` 의 자리 `i` · 결과 `res` · 그 자리의 팀 `team` · 최대 체력 `maxHp`
 *  → 더할 통계 `{ goal, hat, shut, flaw, clutch, ffa, team, fast, bare }`.
 *  축구: 넣은 골(팀 점수) · 3골 이상 넣고 이김 · 무실점 승리.
 *  총격전·칼전: 체력이 가득 찬 채 승리 · 체력 10% 이하로 승리 · 개인전 1등 · 팀전 승리 · 2배속 · 노템전 */
export function matchAch(st, i, res, team, maxHp){
  const win = res === 'win', out = {};
  if (!st) return out;
  if (st.soccer){
    const sc = Array.isArray(st.score) ? st.score : [];
    const mine = num(sc[team]), theirs = sc.reduce((a, x) => a + num(x), 0) - mine;
    if (mine > 0) out.goal = mine;
    if (win && mine >= 3) out.hat = 1;
    if (win && theirs === 0) out.shut = 1;
    return out;
  }
  if (!win) return out;
  const hp = num(st.p && st.p[i] && st.p[i].hp);
  if (hp >= maxHp) out.flaw = 1;
  else if (hp > 0 && hp * 10 <= maxHp) out.clutch = 1;
  if (st.ffa) out.ffa = 1;
  else if (st.n > 2) out.team = 1;
  if (st.fast) out.fast = 1;
  if (st.bare) out.bare = 1;
  return out;
}

export const achDone = (s, a) => !!s && !!a && num(s[a.st]) >= a.n;
/** 그 칭호를 쓸 수 있는가 (깬 업적의 칭호) */
export const titleOk = (s, id) => { const a = ACH_BY.get(String(id || '')); return !!a && achDone(s, a); };
/** 깬 업적 수 */
export const achCount = s => ACH.filter(a => achDone(s, a)).length;

/** [stated] **봇은 사람처럼 보여야 한다** — 봇 문서에는 장착 칭호가 없으니 깬 업적 중에서 고른다.
 *  가장 높은 등급 중에서 계정마다 정해진 하나. 사람도 안 다는 경우가 있으니 다섯에 하나는 안 단다 */
export function botTitle(s, seed){
  let h = 0;
  for (const ch of String(seed || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  if (h % 5 === 0) return '';
  const got = ACH.filter(a => achDone(s, a));
  if (!got.length) return '';
  const top = Math.max(...got.map(a => a.r));
  const pool = got.filter(a => a.r === top);
  return pool[(h >>> 3) % pool.length].id;
}
