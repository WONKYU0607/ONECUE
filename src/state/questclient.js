// 퀘스트·코인·우편함을 서버에서 받아 온다.
//
// **값은 전부 서버가 쥔다.** 여기 있는 건 화면에 보여주기 위한 사본이라,
// 기기 저장을 고쳐도 코인은 안 늘어난다 (받기·구매는 서버가 자기 값으로 판정한다).
//
// `friends.js` 와 같은 방식 — 증표(token)를 실어 보내고, 서버가 본인을 확인한다.
import { serverUrl } from '../net/connection.js';
import { PERIODS, questsOf, claimable, keyOf, emptyPeriod, AI_STAGE_MAX } from './quests.js';
import { loadView, saveView, viewAt, myUid } from './viewcache.js';
import { isCleared, modeKey } from './progress.js';
import { setOwned } from './tryskin.js';
import { setLevelData, flushAttend, attPendCoin } from './levelclient.js';
import { setAchData } from './achclient.js';

const HTTP = serverUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');

// **검사 전용 — 개발 서버에서만.** 검사에서는 로그인을 건너뛰므로 증표가 없다.
// `import.meta.env.DEV` 라 **빌드에는 아예 안 들어간다**
function e2eToken(){
  if (!(import.meta.env && import.meta.env.DEV)) return '';
  if (typeof location === 'undefined') return '';
  const q = new URLSearchParams(location.search);
  // `u` 로 화면마다 다른 계정을 준다 — 둘이 같은 계정이면 한 방에 못 앉는다
  return q.get('e2e') === '1' ? 'e2e-user' + (q.get('u') || '') : '';
}

// [stated] **계정을 지우는 중·지운 뒤에는 서버에 아무것도 안 보낸다** — 1분마다 보내는 접속 시간 같은
// 요청이 지운 계정의 문서를 다시 만들지 않게 (`account.js` 가 지우기 직전에 켠다)
let halted = false;
export function haltAsk(on = true){ halted = !!on; }

/** 로그인 증표와 그 계정 uid. 로그인 전이면 null.
 *  검사(개발 서버)에서는 증표가 곧 uid 다 — 서버의 가짜 저장소가 그렇게 본다 */
export async function whoAmI(){
  const e = e2eToken();
  if (e) return { token: e, uid: e };
  try {
    const { auth } = await import('../cloud/firebase.js');
    if (!auth.currentUser) return null;
    return { token: await auth.currentUser.getIdToken(), uid: auth.currentUser.uid };
  } catch { return null; }
}

// [stated] **같은 순간에 여러 화면이 받아 가던 것을 한 번으로** (2026-10-19 — DB 읽기 줄이기).
// 홈에 올 때마다 코인 줄·위쪽 바·'서버 깸' 알림이 동시에 불러 같은 요청이 3번 갔다(서버가 매번 DB 를 읽는다).
// 오는 중인 요청에 같이 타고, **방금(2초 안) 받은 값**도 같이 쓴다 — '서버 깸' 알림은 모듈을 불러온 뒤에
// 울려서 첫 요청이 이미 끝난 뒤일 때가 있다.
// 서버 값을 바꾸는 요청(받기·구매·광고·접속 시간…)이 그사이 시작되거나 끝났으면 같이 쓰지 않는다(새로 받는다).
// 못 받은 값(서버가 자는 중 등)은 다시 쓰지 않는다
const READ_SHARE_MS = 2000;
let readGen = 0;
let reading = null;            // { gen, p, doneAt }
/** 서버 값이 바뀌었을 수 있다 — 지금 오는 중인 읽기에 같이 타지 않게 한다 (현금 결제 등 이 파일 밖의 요청) */
export function questChanged(){ readGen++; }

async function ask(params, ms = 8000){
  if (halted) return { ok: false, halted: true };
  const writes = params.act !== 'read' && params.act !== 'here';
  if (writes) readGen++;
  const me = await whoAmI();
  if (!me) return { ok: false, auth: true };
  const token = me.token;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const qs = new URLSearchParams({ token, ...params }).toString();
    const res = await fetch(`${HTTP}/quest?${qs}`, { cache: 'no-store', signal: ac.signal });
    return await res.json();
  } catch {
    // 서버가 자고 있을 수 있다. **조용히 성공한 척하지 않는다**
    return { ok: false, net: true };
  } finally {
    clearTimeout(timer);
    if (writes) readGen++;
  }
}

/** 지금 상태 — `{ coin, d, w, m, mail, own, bought, buy }`.
 *  **받을 때마다 퀘스트 진행도를 적어 둔다** — 홈 [퀘스트] 의 빨간 점이 이걸 본다 */
export function fetchQuest(){
  if (reading && reading.gen === readGen && (!reading.doneAt || Date.now() - reading.doneAt < READ_SHARE_MS)) return reading.p;
  const me = { gen: readGen, p: null, doneAt: 0 };
  me.p = readQuestNow().then(r => {
    if (reading === me){ if (r && r.ok) me.doneAt = Date.now(); else reading = null; }
    return r;
  });
  reading = me;
  return me.p;
}
async function readQuestNow(){
  const s0 = sentSec;
  const r = await ask({ act: 'read' });
  if (r && r.ok){
    qdata = { d: r.d, w: r.w, m: r.m };
    // 퀘스트·우편함 화면이 다음에 열릴 때 먼저 보여 줄 값 (`cachedQuest`)
    myUid().then(u => saveView(u, 'q', { d: r.d, w: r.w, m: r.m, mail: r.mail || [], coin: r.coin | 0 })).catch(() => {});
    if (Array.isArray(r.aiPaid)) setAiPaid(r.aiPaid);
    // [stated] 레벨·출석 (2026-12-06) — 레벨이 받은 것보다 높으면 여기서 보상을 받으러 간다
    setLevelData({ xp: r.xp, lvGot: r.lvGot, att: r.att });
    flushAttend();                     // 서버에 닿았다 — 못 보낸 출석이 있으면 지금 보낸다
    if (r.ach) setAchData(r.ach);      // [stated] 업적 통계 · 장착한 칭호 (2026-12-06)
    // 받기 전에 보낸 초는 이번 값에 들어 있다 — 그만큼은 더 얹지 않는다
    sentSec = Math.max(0, sentSec - s0);
  } else if (r && r.auth) qdata = null;       // 로그인이 풀렸다 — 남의 점을 켜 두지 않는다
  checkDot();
  return r;
}
/** [stated] **지난번에 서버에게 받은 퀘스트·우편함** (2026-12-03) — 화면을 열자마자 이걸 먼저 보여 준다.
 *  서버가 자고 있어도 보이게. 없으면(이 폰에서 처음) null.
 *  **기간이 바뀌었으면(날짜·주·달이 넘어감) 그 기간은 새 기간(0부터)으로** — 어제 진행도를 오늘 것처럼 안 보이게.
 *  같은 규칙(`keyOf`)을 서버도 쓴다 */
export async function cachedQuest(){
  const uid = await myUid();
  const c = loadView(uid, 'q');
  if (!c) return null;
  const now = Date.now();
  // 코인은 홈 위쪽 바가 쓰는 값(`duel.coin.v1`)이 더 새것이다 — 판 보상·구매·받기마다 바뀐다.
  // 이 저장본은 퀘스트를 받아 올 때만 바뀌므로, 그 값이 있으면 그걸 쓴다
  const out = { ok: true, cached: true, at: viewAt(uid, 'q'), coin: known ? coin : (c.coin | 0), mail: Array.isArray(c.mail) ? c.mail : [] };
  for (const p of PERIODS){
    const per = c[p];
    out[p] = per && per.key === keyOf(p, now) ? per : emptyPeriod(p, now);
  }
  return out;
}

/** 보상 받기. `id` 가 퀘스트 번호면 그 하나, `'all'` 이면 전부완료 보너스, 없으면 그 기간 전부.
 *  **받기 전에 쌓인 접속 시간을 먼저 보낸다** — 화면은 안 보낸 초까지 더해 [받기] 를 켜는데
 *  서버가 그 초를 아직 모르면 "못 받는다" 고 한다 */
export async function claimQuest(p, id = ''){
  await flush();
  const r = await ask({ act: 'claim', p, id });
  // [stated] 퀘스트 보상 하나에 경험치 20 — 서버가 준 지금 값으로 맞춘다(레벨이 오르면 보상을 받으러 간다)
  if (r && r.ok && typeof r.xp === 'number') setLevelData({ xp: r.xp, lvGot: r.lvGot });
  return r;
}
// ── [stated] AI 모드 단계 보상 (단계마다 처음 깰 때 한 번) ────────────────
// 받은 단계는 서버가 쥔다(`aiPaid`). 여기 있는 건 화면(AI 칸의 "보상 받음")용 사본
let aiPaidList = null;               // 서버에게 한 번도 못 받았으면 null
const aiWatchers = new Set();
function setAiPaid(list){
  aiPaidList = list.map(x => x | 0);
  for (const f of aiWatchers) { try { f(aiPaidList); } catch { /* 무시 */ } }
}
/** 그 단계 보상을 이미 받았는가. 모르면(서버를 못 봤으면) null */
export const aiPaidOf = st => (aiPaidList ? aiPaidList.includes(st) : null);
export function onAiPaid(fn){ aiWatchers.add(fn); return () => aiWatchers.delete(fn); }
/** AI 모드 진행도 열쇠 — **총격전 1대1만** (AI 칸과 같은 값) */
const AI_KEY = () => modeKey(2, false);
let aiBusy = null;
/** **깼는데 아직 보상을 안 받은 단계**를 서버에 알려 받는다.
 *  AI 판을 이긴 뒤와 홈에 올 때 부른다 — 네트워크가 끊겨 못 받았어도 다음에 다시 받는다.
 *  보상이 생기기 전에 깬 단계도 이걸로 한 번 받는다 */
export function claimAiRewards(){
  if (aiBusy) return aiBusy;
  aiBusy = (async () => {
    const done = [];
    for (let st = 1; st <= AI_STAGE_MAX; st++) if (isCleared(st, AI_KEY())) done.push(st);
    const todo = aiPaidList ? done.filter(st => !aiPaidList.includes(st)) : done;
    if (!todo.length) return null;
    const r = await ask({ act: 'ai', st: todo.join(',') });
    if (r && Array.isArray(r.paid)) setAiPaid(r.paid);
    if (r && r.ok) setCoin(r.total);
    return r;
  })().finally(() => { aiBusy = null; });
  return aiBusy;
}
export function __resetAi(){ aiPaidList = null; }

/** 우편함에서 받는다. `id` 없이 부르면 전부 */
export const claimMail = (id = '') => ask({ act: 'mail', id });
/** 코인으로 스킨을 산다 */
export const buySkin = (kind, id) => ask({ act: 'buy', what: 'skin', kind, id: String(id) });
/** [stated] **광고를 끝까지 봤다** → 그 모드 티켓 한 장. `kind`: 'tk' 일반 · 'soc' 축구 · 'ffa' 개인전.
 *  하루 횟수·지급은 서버가 판정한다. 돌려받은 값(`tk`·`soc`·`ffa`·`ad`)으로 화면 사본을 맞춘다 */
// [stated] `n`: 이 광고 한 편의 번호 — 서버는 AdMob 이 이 번호로 알려 온 것만 준다 (2026-11-01)
export const adTicket = (kind, n = '') => ask({ act: 'ad', kind, ...(n ? { n } : {}) });
/** [stated] 레벨 보상 받기 — 받을 레벨은 서버가 자기 경험치로 판정한다 (`levelclient.js` 가 부른다) */
export const claimLevelNow = () => ask({ act: 'lvl' });
/** [stated] 오늘 출석을 서버에 보낸다 — 그 날짜(`day`)로 받는다 (`levelclient.js` 의 `claimAttendLocal` · `flushAttend` 를 쓸 것) */
export const claimAttendNow = day => ask(day ? { act: 'att', day } : { act: 'att' });
/** [stated] 칭호 장착 — 빈 값이면 벗는다 (`achclient.js` 의 `equipTitle` 을 쓸 것) */
export const claimTitleNow = id => ask({ act: 'title', id: String(id || '') });
/** 코인으로 티켓을 산다 */
export const buyTicket = (soccer = false) =>
  ask({ act: 'buy', what: 'ticket', soccer: soccer ? '1' : '0' });

// ── [stated] 광고 제거 (현금 결제) — 샀으면 **광고 없이 바로 티켓을 받는다** (하루 횟수는 그대로) ──
// 값은 서버가 쥔다(`noads`). 기기에는 마지막으로 받은 값만 적어 둔다 — 켜자마자 버튼 글이 맞게
const NKEY = 'duel.noads';
let noads = (() => { try { return localStorage.getItem(NKEY) === '1'; } catch { return false; } })();
const noadsWatch = new Set();
export const noadsNow = () => noads;
export function onNoads(fn){ noadsWatch.add(fn); return () => noadsWatch.delete(fn); }
export function setNoads(v){
  v = !!v;
  try { localStorage.setItem(NKEY, v ? '1' : '0'); } catch { /* 무시 */ }
  if (v === noads) return;
  noads = v;
  for (const f of noadsWatch) { try { f(noads); } catch { /* 무시 */ } }
}

// ── 코인 잔액 (화면 여기저기가 본다) ─────────────────────────────
//
// [stated] **앱을 켜면 서버가 자고 있어 코인이 0으로 보였다.** 그러면 게임할 맛이 안 난다.
// → 서버가 마지막으로 알려준 값을 기기에 적어 두고, 켜자마자 그걸 보여준다.
//   값 **한 개**만 들고 있다가 서버 답이 오면 덮어쓴다 (기록을 쌓는 게 아니다).
//   한 번도 받은 적이 없으면 `null` — 화면은 0 대신 '—' 로 그린다.
// 살 때 판정은 서버가 하므로, 적어 둔 값이 잠깐 틀려도 실제로 더 사지지는 않는다.
const CKEY = 'duel.coin.v1';
function readCoin(){
  try {
    const v = JSON.parse(localStorage.getItem(CKEY) || 'null');
    if (!v || typeof v.c !== 'number') return null;
    return { c: Math.max(0, v.c | 0), m: Math.max(0, v.m | 0), s: typeof v.s === 'number' ? Math.max(0, v.s | 0) : Math.max(0, v.c | 0) };
  } catch { return null; }
}
const saved = readCoin();
let coin = saved ? saved.c : 0;
// 서버가 마지막으로 알려 준 값. 보이는 값(`coin`)은 여기에 **아직 서버에 못 보낸 출석 보상**을 얹은 것 (`attPendCoin`)
let srvCoin = saved ? saved.s : 0;
let mailN = saved ? saved.m : 0;
/** 서버에게 한 번이라도 받았는가 (기기에 적힌 것 포함). 안 받았으면 화면이 '—' 를 그린다 */
let known = !!saved;
const watchers = new Set();
export const coinNow = () => coin;
export const coinKnown = () => known;
export const mailCount = () => mailN;
/** 잔액이 바뀌면 불린다. 지우려면 돌려받은 함수를 부른다 */
export function onCoin(fn){ watchers.add(fn); return () => watchers.delete(fn); }
function tell(){ for (const f of watchers) { try { f(coin, mailN); } catch { /* 무시 */ } } }
export function setCoin(v, mail){
  srvCoin = Math.max(0, v | 0);
  const c = srvCoin + attPendCoin();
  const m = mail == null ? mailN : (mail | 0);
  const first = !known;
  known = true;
  try { localStorage.setItem(CKEY, JSON.stringify({ c, m, s: srvCoin })); } catch { /* 무시 */ }
  if (c === coin && m === mailN && !first) return;
  coin = c; mailN = m; tell();
}
/** [stated] 출석 보상은 서버를 안 기다리고 바로 보인다 — 못 보낸 출석이 늘거나 줄면 보이는 코인을 다시 맞춘다 */
export function reshowCoin(){
  if (!known) return;
  const c = srvCoin + attPendCoin();
  if (c === coin) return;
  coin = c;
  try { localStorage.setItem(CKEY, JSON.stringify({ c, m: mailN, s: srvCoin })); } catch { /* 무시 */ }
  tell();
}

// ── [stated] 받을 퀘스트 보상이 있으면 홈 [퀘스트] 에 빨간 점 ─────────────
// 서버에서 마지막으로 받은 진행도(`qdata`) + **아직 그 값에 안 들어간 접속 시간**으로 판정한다.
// 접속 시간 퀘스트는 홈에 가만히 있어도 채워지므로 1초마다 다시 본다(`tick`)
let qdata = null;
let sentSec = 0;                     // 마지막으로 받아 온 뒤 서버에 보낸 초
let dot = false;
const dotWatchers = new Set();
/** 받아 온 값에 아직 안 들어간 초 (보냈지만 다시 안 받아 온 것 + 아직 안 보낸 것) */
const unsentSec = () => sentSec + pending;
/** 한 기간 진행도에 **안 들어간 접속 시간**을 얹어 돌려준다 (화면에 보이는 값) */
export function withTime(p, per){
  const add = unsentSec();
  if (!per || add <= 0) return per;
  const v = { ...(per.v || {}) };
  for (const q of questsOf(p)) if (q.time) v[q.id] = Math.min(q.goal, (v[q.id] | 0) + add);
  return { ...per, v };
}
/** 지금 받을 수 있는 퀘스트 보상이 하나라도 있는가 */
export function questReady(){
  if (!qdata) return false;
  return PERIODS.some(p => {
    const per = qdata[p];
    // 받아 온 뒤로 기간이 넘어갔으면 그 기간 것은 이미 우편함으로 간다
    if (!per || (per.key && per.key !== keyOf(p))) return false;
    return claimable(p, withTime(p, per)) > 0;
  });
}
/** 빨간 점이 켜지거나 꺼지면 불린다. 지우려면 돌려받은 함수를 부른다 */
export function onQuestDot(fn){ dotWatchers.add(fn); return () => dotWatchers.delete(fn); }
function checkDot(){
  const now = questReady();
  if (now === dot) return;
  dot = now;
  for (const f of dotWatchers) { try { f(dot); } catch { /* 무시 */ } }
}

/** 서버에서 한 번 받아와 잔액을 맞춘다. 화면을 열 때마다 부른다 */
export async function refreshCoin(){
  const r = await fetchQuest();
  if (r && r.ok){
    setCoin(r.coin, (r.mail || []).length);
    // 스킨 보유도 서버 값으로 맞춘다 — 출시(입어보기 꺼짐)에선 **산 것만** 장착되므로,
    // 상점에서 사고 바로 [입기] 를 눌러도 먹으려면 여기서 기기 사본을 갱신해야 한다
    if (r.own && typeof r.own === 'object') { try { setOwned(r.own); } catch { /* 무시 */ } }
    setNoads(!!r.noads);
    // 깼는데 못 받은 AI 보상이 있으면 이때 받는다 (못 받아도 화면은 그대로)
    claimAiRewards().catch(() => {});
  }
  return r;
}

// ── [stated] 게임 누적 접속 시간 ───────────────────────────────
// **화면이 보일 때만 센다.** 앱을 켜두고 딴짓하는 동안은 세지 않는다.
// 모아서 가끔 보낸다 — 매초 보내면 서버를 두드리는 꼴이 된다.
// 서버가 한 번에 5분·하루 4시간까지만 인정하므로 크게 보내도 소용없다.
// [stated] **4분마다 보낸다** (2026-10-19 — 예전 1분). 보낼 때마다 서버가 DB 에 한 번 쓰는데,
// 켜 둔 사람마다 1분에 한 번이라 DB 쓰기의 대부분이었다. 서버가 한 번에 5분까지만 받으므로 4분.
// 화면을 내릴 때·보상을 받기 전에는 바로 보낸다(`flush`) — 쌓인 시간은 안 잃는다.
// 화면의 진행 표시는 안 보낸 초까지 더해 보여 주므로(`withTime`) 그대로다
const SEND_EVERY = 240;
// **'켜 둔 사람' 표시는 지금처럼 1분마다** — 서버가 이걸로 사람이 올 것 같으면 봇을 미룬다(botWaitFor).
// DB 는 안 건드린다(`act=here`)
const HERE_EVERY = 60;
let acc = 0, pending = 0, timer = null, last = 0, hereAt = 0;
// 보내기가 망에 막혔으면 이때까지는 4분 몫이 차도 다시 안 보낸다(1초마다 두드리지 않게)
let retryAt = 0;
const RETRY_GAP_MS = 30000;

// [stated] **아직 못 보낸 접속 시간을 폰에도 적어 둔다** (2026-12-04) — 최대 4분 몫을 들고 있다가 보내는데,
// 그 전에 앱이 꺼지면(강제 종료·튕김·화면을 내릴 때 보내기가 실패한 뒤 종료) 그 초가 사라졌다.
// 10초마다·보낼 때·되돌릴 때 적고, 다음에 켜면 **같은 계정·같은 날**이면 이어서 보낸다(날이 바뀌면 그 날 몫이 아니라 버림).
// 서버는 실제로 흐른 시간까지만 인정하므로(한 번에 5분+20초) 이미 보낸 걸 다시 보내도 두 번 쌓이지 않는다
const PKEY = 'duel.playpend.v1';
const PEND_SAVE_MS = 10000, PEND_MAX = 300;
let pendSaved = -1, pendSavedAt = 0;
// 보내는 중이라 아직 답을 못 받은 초 — 폰에 적을 때 같이 적는다 (보내는 사이 앱이 꺼져도 남게)
let inflight = 0;
function savePend(){
  const sec = pending + inflight, day = keyOf('d', Date.now());
  if (sec === pendSaved) return;
  pendSaved = sec; pendSavedAt = Date.now();
  myUid().then(uid => {
    try {
      if (uid && sec > 0) localStorage.setItem(PKEY, JSON.stringify({ uid, day, sec }));
      else localStorage.removeItem(PKEY);
    } catch { /* 저장이 막혀도 센다 */ }
  }).catch(() => {});
}
async function loadPend(){
  try {
    const v = JSON.parse(localStorage.getItem(PKEY) || 'null');
    if (!v) return;
    const uid = await myUid();
    if (uid && v.uid === uid && v.day === keyOf('d', Date.now()) && v.sec > 0){
      pending += Math.min(PEND_MAX, v.sec | 0);
      checkDot();
    }
  } catch { /* 무시 */ }
  pendSaved = -1; savePend();          // 합친 값으로 다시 적는다(못 쓰는 값이면 지운다)
}

const visible = () =>
  (typeof document === 'undefined') || document.visibilityState !== 'hidden';

function tick(){
  const now = Date.now();
  const dt = Math.round((now - last) / 1000);
  last = now;
  // **화면이 안 보이면 안 센다.** 브라우저가 멈춰 있다 돌아오면 dt 가 크게 나오므로
  // 한 번에 2초 넘게는 안 쳐준다 (창을 내렸다 올린 시간이 통째로 들어오면 안 된다)
  if (!visible() || dt <= 0) return;
  const add = Math.min(2, dt);
  acc += add; pending += add;
  if (now - pendSavedAt >= PEND_SAVE_MS) savePend();
  if (pending >= SEND_EVERY && now >= retryAt){ flush(); hereAt = now; }
  else if (now - hereAt >= HERE_EVERY * 1000){ hereAt = now; ask({ act: 'here' }).catch(() => {}); }
  checkDot();
}

/** 쌓인 접속 시간을 보낸다. 다 보내면 끝나는 약속을 돌려준다 (받기 전에 기다린다) */
export function flush(){
  const sec = pending; pending = 0;
  if (sec <= 0) return Promise.resolve();
  // [stated] **폰에 적은 몫은 서버가 답한 뒤에 지운다** (2026-12-06). 예전엔 보내기 **전에** 지워서,
  // 화면을 내리자마자(그때 보낸다) 앱이 꺼지면 그 몫이 사라졌다 — 실패하면 다시 적는 코드가 돌 틈이 없었다.
  // 답을 못 받고 꺼져 다음에 다시 보내도 서버는 실제로 흐른 시간까지만 인정해 두 번 안 쌓인다
  inflight += sec;
  sentSec += sec;                    // 다시 받아 올 때까지 화면·빨간 점은 이만큼 얹어 본다
  // [stated] **서버에 못 닿았으면 그 초를 버리지 않고 다시 들고 있는다** (2026-12-04).
  // 예전엔 보내기 전에 0 으로 비워서, 서버가 자거나 망이 끊긴 순간 보낸 몫이 그대로 사라졌다.
  // 서버가 **답을 했으면**(인정 0초여도) 다시 안 보낸다 — 하루 한도가 찬 것 같은 정상 거절을 30초마다 되풀이하지 않게.
  // 답이 끊긴 채 서버가 이미 적었을 수도 있지만, 서버는 **실제로 흐른 시간**까지만 인정하므로 두 번 쌓이지 않는다
  return ask({ act: 'time', sec: String(sec) }).then(r => {
    inflight = Math.max(0, inflight - sec);
    if (r && r.net){ pending += sec; sentSec = Math.max(0, sentSec - sec); retryAt = Date.now() + RETRY_GAP_MS; }
    savePend();                      // 서버가 답했으면 그 몫은 빠지고, 못 닿았으면 되돌린 몫으로 적는다
  }).catch(() => { inflight = Math.max(0, inflight - sec); pending += sec; sentSec = Math.max(0, sentSec - sec); savePend(); });
}

/** 앱이 켜질 때 한 번 부른다 */
export function startPlayClock(){
  if (timer) return;
  last = Date.now(); hereAt = last;
  timer = setInterval(tick, 1000);
  loadPend();
  if (typeof document !== 'undefined'){
    document.addEventListener('visibilitychange', () => {
      last = Date.now();                 // 돌아온 순간부터 다시 센다
      if (document.visibilityState === 'hidden') flush();
    });
  }
}
export function stopPlayClock(){ if (timer){ clearInterval(timer); timer = null; } flush(); }
/** 이번에 켠 뒤로 쌓인 초 */
export const playedSec = () => acc;
/** **아직 서버에 안 보낸 초.** 퀘스트 화면이 이걸 더해서 초 단위로 올려 보여준다 —
 *  서버에는 1분마다 몰아 보내므로 이게 없으면 1분 동안 숫자가 멈춰 있다 */
export const pendingSec = () => pending;
export function __resetClock(){ acc = 0; pending = 0; sentSec = 0; inflight = 0; }
