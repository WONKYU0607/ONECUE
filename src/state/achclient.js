// 업적·칭호 — 서버 값의 **사본** (화면에 보여 주기 위한 것).
//
// [stated] (2026-12-06) 업적을 깨면 칭호. 장착한 칭호는 VS 화면에 뜬다. 코스튬 칭호 칸에서 목록·남은 양을 본다.
// 통계·장착은 **서버가 쥔다**(`ach`·`title` 칸은 보안 규칙의 클라 쓰기 목록에 없다). 여기 값은 보여 주기용.
//
// 값이 들어오는 곳: 퀘스트 읽기(`readQuestNow`) · 칭호 장착 답(`act=title`)
// [stated] **장착은 서버를 안 기다린다** — 누르면 바로 바뀌고, 서버에는 뒤에서 보낸다(출석과 같은 방식).
// 서버가 못 쓴다고 하면(깬 업적이 아님) 서버 값으로 돌아간다
import { achStats } from './achieve.js';
import { claimTitleNow } from './questclient.js';

// 로그아웃·계정 삭제 때 지운다 (`firebase.js` `ACCOUNT_KEYS` · `account.js` `ACCOUNT_LOCAL`)
const KEY = 'duel.ach.v1';
function readSaved(){
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!v || typeof v !== 'object' || !v.s || typeof v.s !== 'object') return null;
    return { s: v.s, title: String(v.title || ''), pend: typeof v.pend === 'string' ? v.pend : null };
  } catch { return null; }
}
const saved = readSaved();
let stats = saved ? saved.s : null;           // null = 서버에게 한 번도 못 받았다
let title = saved ? saved.title : '';         // 서버가 아는 장착 칭호
let pend = saved ? saved.pend : null;         // 아직 서버에 못 보낸 장착 (null = 없음, '' = 벗기)
function save(){
  try { localStorage.setItem(KEY, JSON.stringify({ s: stats, title, pend })); } catch { /* 무시 */ }
}

const watchers = new Set();
function tell(){ for (const f of watchers) { try { f(); } catch { /* 무시 */ } } }
/** 업적·칭호가 바뀌면 불린다. 지우려면 돌려받은 함수를 부른다 */
export function onAch(fn){ watchers.add(fn); return () => watchers.delete(fn); }

/** 지금 보이는 값 — `{ s: 통계(모르면 빈 통계), title: 장착한 칭호, known }` */
export const achNow = () => ({ s: stats || achStats({}), title: pend != null ? pend : title, known: !!stats });

/** 서버가 알려 준 값으로 맞춘다 (`{ s, title }`) */
export function setAchData(v){
  if (!v || typeof v !== 'object' || !v.s || typeof v.s !== 'object') return;
  stats = v.s;
  title = String(v.title || '');
  if (pend != null && pend === title) pend = null;     // 서버가 이미 그 칭호다
  save(); tell();
  if (pend != null) flushTitle();
}

/** [stated] **칭호 장착 / 벗기** (`''`) — 바로 바뀌고 서버에는 뒤에서 보낸다 */
export function equipTitle(id){
  pend = String(id || '');
  save(); tell();
  flushTitle();
}

let flushing = null, retryT = 0, gap = 15000;
/** 못 보낸 장착을 보낸다. 서버가 답하지 않으면(자는 중·망) 15초 → 30초 → 60초마다 다시 */
export function flushTitle(){
  if (flushing || pend == null) return flushing || Promise.resolve(true);
  const want = pend;
  flushing = (async () => {
    try {
      const r = await claimTitleNow(want);
      if (!r || r.net || r.auth || r.halted || r.why === 'err' || r.why === 'bad' || (r.ok && !r.ach)){
        clearTimeout(retryT);
        retryT = setTimeout(() => { flushTitle(); }, gap);
        gap = Math.min(60000, gap * 2);
        return false;
      }
      gap = 15000;
      // 서버가 답했다 — 됐든(ok) 못 쓰는 칭호든(locked) 서버 값으로 맞춘다. 그사이 또 바꿨으면 그건 남긴다
      if (pend === want) pend = null;
      if (r.ach) setAchData(r.ach); else { save(); tell(); }
      return !!r.ok;
    } finally {
      flushing = null;
      // 보내는 사이 또 바꿨으면 그것도 보낸다
      if (pend != null && pend !== want) setTimeout(() => { flushTitle(); }, 0);
    }
  })();
  return flushing;
}

/** **로그아웃 등 — 사본을 비운다** (검사에서도 쓴다) */
export function __resetAch(){ stats = null; title = ''; pend = null; save(); tell(); }
