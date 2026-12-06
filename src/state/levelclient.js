// 레벨·경험치·월 출석 — 서버 값의 **사본** (화면에 보여 주기 위한 것).
//
// [stated] 출시 전 마지막 업데이트 (2026-12-06). 경험치·받은 레벨·출석은 **서버가 쥔다** —
// 여기서 고쳐도 보상은 안 나온다(받기는 서버가 자기 값으로 판정한다).
//
// 값이 들어오는 곳:
//   - 퀘스트 읽기(`readQuestNow`) · 퀘스트 보상 받기(+20) — 서버의 지금 값
//   - 판이 끝난 뒤 서버가 보내는 코인 알림 `{ xp, xpNow, lvGot }` — 판 전 값 + 이번 판
// 레벨이 받은 레벨(`lvGot`)보다 높으면 **서버에 보상을 받으러 간다**(`lvl`). 받으면 레벨업 창을 띄운다.
import { levelOf, attDays, attReward } from './level.js';
import { claimLevelNow, claimAttendNow, setCoin, reshowCoin } from './questclient.js';
import { syncTickets } from './tickets.js';

// 켜자마자 위쪽 바에 레벨이 보이게 **마지막으로 받은 값을 폰에 적어 둔다** (코인과 같은 방식).
// 로그아웃·계정 삭제 때 지운다 (`firebase.js` `ACCOUNT_KEYS` · `account.js` `ACCOUNT_LOCAL`)
const LKEY = 'duel.lv.v1';
function readSaved(){
  try {
    const v = JSON.parse(localStorage.getItem(LKEY) || 'null');
    if (!v || typeof v.xp !== 'number') return null;
    return { xp: Math.max(0, v.xp | 0), lvGot: Math.max(1, v.lvGot | 0), known: !!v.k,
             att: v.att && typeof v.att === 'object' ? v.att : null };
  } catch { return null; }
}
const saved = readSaved();
let xp = saved ? saved.xp : 0;
let lvGot = saved ? saved.lvGot : 1;
let known = !!(saved && saved.known);      // 경험치를 서버에게 받은 적이 있다 (출석 값만 받았으면 아니다)
let srvAtt = saved ? saved.att : null;       // { m, n, last, ad } — 서버가 준 그대로

// ── [stated] **출석은 서버가 되든 안 되든 바로 된다** (2026-12-06) ─────────────
// 출석 창이 뜨면 **폰에서 바로** 도장을 찍고 코인을 올린다. 그 날짜를 폰에 적어 두고(`AKEY`) 서버에는 뒤에서 보낸다.
// 서버가 자고 있거나 망이 끊겼으면 다시 보낸다(앱을 껐다 켜도 남는다). 서버는 **그 날짜**로 받는다 —
// 오늘이나 어제까지(아침 9시 직전에 받았는데 서버가 그 뒤에 깬 경우). 그보다 오래 못 보내면 서버가 안 받고 서버 값으로 돌아간다.
// 보이는 출석·코인은 **서버 값 + 아직 못 보낸 날** (`withPend` · `attPendCoin`)
const AKEY = 'duel.attpend.v1';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
let pend = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(AKEY) || '[]');
    return Array.isArray(v) ? [...new Set(v.filter(d => DAY_RE.test(d)))].sort().slice(-5) : [];
  } catch { return []; }
})();
function savePend(){
  try { if (pend.length) localStorage.setItem(AKEY, JSON.stringify(pend)); else localStorage.removeItem(AKEY); } catch { /* 무시 */ }
}
/** 서버 값 `s` 에 아직 못 보낸 날을 얹은 출석과, 얹은 보상 합 */
function overlay(s){
  let a = s ? { ...s } : null, coin = 0;
  for (const d of pend){
    const m = d.slice(0, 7);
    if (!a || a.m < m) a = { m, n: 0, last: '', ad: false };
    if (a.m !== m || a.last >= d || a.n >= attDays(m)) continue;     // 서버가 이미 받았다 · 지난달 몫 · 꽉 참
    a = { m, n: a.n + 1, last: d, ad: false };
    coin += attReward(a.n);
  }
  return { a, coin };
}
let att = overlay(srvAtt).a;                  // 화면에 보이는 출석 (서버 값 + 못 보낸 날)
/** 아직 서버에 못 보낸 출석 보상 합 — 보이는 코인에 얹는다 (`questclient` `setCoin`) */
export const attPendCoin = () => overlay(srvAtt).coin;

function save(){
  try { localStorage.setItem(LKEY, JSON.stringify({ xp, lvGot, att: srvAtt, k: known })); } catch { /* 무시 */ }
}

const watchers = new Set();
function tell(){ for (const f of watchers) { try { f(); } catch { /* 무시 */ } } }
/** 레벨·출석 값이 바뀌면 불린다. 지우려면 돌려받은 함수를 부른다 */
export function onLevel(fn){ watchers.add(fn); return () => watchers.delete(fn); }
/** 지금 보이는 값 — `{ xp, lvGot, known, lv, into, need, max }` */
export const levelNow = () => ({ xp, lvGot, known, ...levelOf(xp) });

/** 서버가 알려 준 값으로 맞춘다. **경험치·받은 레벨은 줄지 않으므로 큰 쪽을 쓴다**
 *  (판 전에 읽은 값이 그사이 받은 퀘스트 경험치보다 늦을 수 있다) */
export function setLevelData(v){
  if (!v) return;
  // 경험치가 온 때만 '안다' 로 친다 — 출석 값만 왔는데 위쪽 바에 1레벨이 뜨면 안 된다
  const hasXp = typeof v.xp === 'number';
  let changed = hasXp && !known;
  if (hasXp && v.xp > xp){ xp = Math.max(0, v.xp | 0); changed = true; }
  if (typeof v.lvGot === 'number' && v.lvGot > lvGot){ lvGot = Math.max(1, v.lvGot | 0); changed = true; }
  if (v.att && typeof v.att === 'object'){
    const s0 = srvAtt;
    srvAtt = { m: String(v.att.m || ''), n: v.att.n | 0, last: String(v.att.last || ''), ad: !!v.att.ad };
    // 보이는 값(`att`)이 그대로여도 **서버 값이 바뀌었으면 폰에 적는다** — 못 보낸 날이 서버에 들어가 목록에서 빠지면
    // 보이는 값은 같다. 안 적으면 다시 켤 때 옛 서버 값 + 빈 목록으로 '출석 전' 이 된다
    if (!s0 || s0.m !== srvAtt.m || s0.n !== srvAtt.n || s0.last !== srvAtt.last || s0.ad !== srvAtt.ad) changed = true;
    // 서버가 이미 받은 날(답만 끊겼던 것)은 못 보낸 목록에서 뺀다
    const left = pend.filter(d => !(srvAtt.m === d.slice(0, 7) && srvAtt.last >= d) && !(srvAtt.m > d.slice(0, 7)));
    if (left.length !== pend.length){ pend = left; savePend(); reshowCoin(); }
    const a = overlay(srvAtt).a;
    if (!att || a.m !== att.m || a.n !== att.n || a.last !== att.last || a.ad !== att.ad){ att = a; changed = true; }
  }
  if (hasXp) known = true;
  if (changed){ save(); tell(); }
  if (known) checkLevelUp();
}
/** **로그아웃 등 — 사본을 비운다** (검사에서도 쓴다) */
export function __resetLevel(){ xp = 0; lvGot = 1; known = false; att = null; srvAtt = null; pend = []; savePend(); queue.length = 0; save(); tell(); }

/** 판이 끝나고 서버가 보낸 코인 알림 `{ xp, xpNow, lvGot }` */
export function matchXpIn(m){
  if (!m || !(m.xp > 0)) return;
  if (typeof m.xpNow === 'number') setLevelData({ xp: m.xpNow, lvGot: m.lvGot });
  else if (known){ xp += m.xp | 0; save(); tell(); checkLevelUp(); }
}

// ── 레벨 보상 받기 ────────────────────────────────────────────
// 받은 결과는 **줄을 세워** 레벨업 창이 하나씩 보여 준다 (`onLevelUp`)
const queue = [];
const upWatchers = new Set();
export function onLevelUp(fn){ upWatchers.add(fn); return () => upWatchers.delete(fn); }
/** 창이 보여 줄 다음 것 (없으면 null). 보여 줬으면 `popLevelUp` */
export const peekLevelUp = () => queue[0] || null;
export function popLevelUp(){ queue.shift(); for (const f of upWatchers) { try { f(); } catch { /* 무시 */ } } }

let busy = null;
let failAt = 0;
const RETRY_MS = 30000;
/** 레벨이 받은 레벨보다 높으면 서버에 받으러 간다. 실패하면 30초 동안은 다시 안 간다(다음 값이 오면 그때) */
export function checkLevelUp(){
  if (busy || levelOf(xp).lv <= lvGot) return busy;
  if (Date.now() - failAt < RETRY_MS) return null;
  busy = claimLevelNow().then(r => {
    // 옛 서버는 `lvl` 을 몰라 그냥 읽기로 답한다(ok 인데 `to` 가 없다) — 그건 받은 것이 아니다
    if (r && r.ok && typeof r.to === 'number'){
      if (typeof r.total === 'number') setCoin(r.total);
      if (r.tix && typeof r.tix.tk === 'number') syncTickets(r.tix);
      queue.push({ from: r.from | 0, to: r.to | 0, coin: r.coin | 0, tk: r.tk | 0, tkGot: r.tkGot | 0 });
      for (const f of upWatchers) { try { f(); } catch { /* 무시 */ } }
    } else if (!(r && r.why === 'none')){ failAt = Date.now(); busy = null; return r; }
    busy = null;
    // 서버가 판정한 값으로 맞춘다 ('none' 이면 서버 기준으로 아직 안 올랐다 — 사본이 앞서 있었다)
    if (r && (typeof r.xp === 'number' || typeof r.lvGot === 'number')){
      if (r.why === 'none'){ xp = Math.max(0, r.xp | 0); lvGot = Math.max(1, r.lvGot | 0); save(); tell(); }
      else setLevelData({ xp: r.xp, lvGot: r.lvGot });
    }
    return r;
  }).catch(() => { busy = null; failAt = Date.now(); return null; });
  return busy;
}

// ── 월 출석 ───────────────────────────────────────────────────
/** 이번 달 출석 사본 `{ m, n, last, ad, done }` — 오늘 날짜(UTC = 한국 아침 9시)로 다시 본다.
 *  서버에게 한 번도 못 받았으면 null */
export function attNow(now = Date.now()){
  if (!att) return null;
  const d = new Date(now).toISOString();
  const m = d.slice(0, 7), today = d.slice(0, 10);
  if (att.m !== m) return { m, n: 0, last: '', ad: false, done: false };
  return { ...att, done: att.last === today, ad: att.last === today && att.ad };
}
/** 오늘 출석을 안 했다 — 홈 [출석] 의 빨간 점. 모르면(서버를 못 봤으면) 안 켠다 */
export const attDot = () => { const a = attNow(); return !!a && !a.done; };

/** 오늘 출석 받기 (출석 창이 뜨면 알아서 부른다) — **서버를 안 기다린다.** 폰에서 바로 칸·코인을 올리고
 *  서버에는 뒤에서 보낸다. 받은 칸 `{ n, coin }`, 받을 게 없으면(이미 함·서버 값을 한 번도 못 봄) null */
export function claimAttendLocal(now = Date.now()){
  const a = attNow(now);
  if (!a || a.done || a.n >= attDays(a.m)) return null;
  const day = new Date(now).toISOString().slice(0, 10);
  pend = [...new Set([...pend, day])].sort().slice(-5); savePend();
  att = overlay(srvAtt).a; tell();
  reshowCoin();
  flushAttend();
  const b = attNow(now);
  return { n: b.n, coin: attReward(b.n) };
}

/** 못 보낸 출석을 서버에 보낸다 (오래된 날부터). 다 보냈으면 true.
 *  서버가 답하지 않으면(자는 중·망) 15초 → 30초 → 60초마다 다시 — 읽기에 성공해도 바로 다시 보낸다 */
let flushing = null, retryT = 0, gap = 15000;
export function flushAttend(){
  if (flushing) return flushing;
  if (!pend.length) return Promise.resolve(true);
  flushing = (async () => {
    try {
      // 서버가 안 받는 날(어제보다 전)은 뺀다 — 서버 값으로 돌아간다
      const yd = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      if (pend.some(d => d < yd)){ pend = pend.filter(d => d >= yd); savePend(); att = overlay(srvAtt).a; tell(); reshowCoin(); }
      while (pend.length){
        const d = pend[0];
        const r = await claimAttendNow(d);
        // 서버가 못 받았다(자는 중·망·로그인 전·서버 쪽 오류). 옛 서버는 출석을 몰라 읽기로 답한다(`att` 없음)
        if (!r || r.net || r.auth || r.halted || (r.ok && !r.att) || r.why === 'err' || r.why === 'bad'){
          clearTimeout(retryT);
          retryT = setTimeout(() => { flushAttend(); }, gap);
          gap = Math.min(60000, gap * 2);
          return false;
        }
        // 서버가 답했다 — 받았든(ok) 이미 있든(done)·꽉 찼든(full)·지난 날이든(stale) 이 날은 끝. 서버 값으로 맞춘다
        pend = pend.filter(x => x !== d); savePend();
        if (r.att) setLevelData({ att: r.att });
        else { att = overlay(srvAtt).a; tell(); }
        if (typeof r.total === 'number') setCoin(r.total);
        else reshowCoin();
      }
      gap = 15000;
      return true;
    } finally { flushing = null; }
  })();
  return flushing;
}
// 켜자마자 — 지난번에 못 보낸 출석이 있으면 보낸다 (로그인이 아직이면 위의 다시 보내기로 이어진다)
if (pend.length) setTimeout(() => { flushAttend(); }, 1500);
