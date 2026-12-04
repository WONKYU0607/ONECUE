// 순위표. 두 갈래로 나뉜다.
//
//  1) **내 등수** — 서버(`GET /rank`)가 세어 준다.
//     클라가 직접 못 세는 이유: 규칙이 `players` 를 자기 문서만 읽게 막아뒀다.
//     Admin SDK 인 게임 서버는 규칙을 건너뛰므로 거기서 센다.
//  2) **상위 30명 목록** — Firestore 의 `ranks/{kind}` **문서 하나**를 그냥 읽는다.
//     판이 끝날 때마다 서버가 말아서 저장해두므로, 몇 명을 담든 조회 1회다.
//
// [stated] 총 몇 명 중 몇 등인지 같이 보여준다.
// **없으면 없는 대로 넘어간다** — 서버가 자거나 Firestore 가 꺼져 있어도 화면은 떠야 한다.
import { serverUrl } from '../net/connection.js';
// **firebase 를 정적으로 들여오지 않는다.** 한 파일에서 정적·동적 들여오기를 섞으면
// 묶음이 안 쪼개져서 첫 화면이 통째로 무거워진다 —
// 실측: 섞었을 때 진입 묶음 1,120kB(gzip 306), 동적만 쓰면 292kB(gzip 100)

const HTTP = serverUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
const KINDS = ['gun', 'melee', 'soccer'];
// **축구를 빠뜨리면 총격전·칼전 순위표가 그대로 나온다** — 이 프로젝트에서 세 번째 같은 실수
const norm = k => (k === 'melee' ? 'melee' : (k === 'soccer' ? 'soccer' : 'gun'));

// 같은 값을 화면 여러 곳(홈·프로필)에서 쓰므로 한 번만 받아 나눠 쓴다.
// 판이 끝나면 바뀌므로 오래 붙들지는 않는다
const CACHE_MS = 60 * 1000;
const cache = { gun: null, melee: null, soccer: null };   // { at, my, list, err }
const inflight = { gun: null, melee: null, soccer: null };

// [stated] **앱을 껐다 켜면 등수가 '불러오는 중' 으로만 남았다** — 서버가 자고 있으면
// 영영 안 나온다. 서버가 마지막으로 알려준 **내 등수만** 기기에 적어 두고 켜자마자 보여준다.
// 상위 30명 목록은 안 적는다 (크고, 화면을 열 때 어차피 다시 받는다).
// 적어 둔 값은 서버 답이 오면 덮어쓴다 — 값 한 개만 들고 있는다
// [stated] **상위 30명 목록도 적어 둔다** (2026-12-03) — 순위 화면을 열자마자 지난번 목록을 보여 주고,
// 새로 받으면 덮어쓴다(30줄이라 작다). 내 등수는 예전처럼 `v[종목]`, 목록은 `l[종목]`
const RKEY = 'duel.rank.v1';
// 지난번 상위 30명 — **내 등수가 없는 종목도** 들고 있는다(순위 화면이 열자마자 목록을 그리게).
// **`cache` 에는 안 넣는다** — 홈 순위 칸·프로필은 `cache` 를 보고, 내 기록을 적어 둔 적 없는 종목은
// 예전처럼 '불러오는 중' 이어야 한다(넣으면 켜자마자 '기록 없음' 이 떴다가 등수로 튄다)
const savedList = { gun: [], melee: [], soccer: [] };
function loadSaved(){
  try {
    const v = JSON.parse(localStorage.getItem(RKEY) || 'null');
    if (!v || typeof v !== 'object') return;
    const lists = v.l && typeof v.l === 'object' ? v.l : {};
    for (const k of KINDS){
      savedList[k] = Array.isArray(lists[k]) ? lists[k] : [];
      const my = v[k];
      if (my && typeof my.rank === 'number')
        cache[k] = { at: 0, my, list: savedList[k], err: false, old: true };   // `at:0` 이라 곧 다시 받는다
    }
  } catch { /* 무시 */ }
}
function saveMine(){
  try {
    const out = { l: {} };
    for (const k of KINDS){
      if (cache[k] && cache[k].my) out[k] = cache[k].my;
      if (savedList[k].length) out.l[k] = savedList[k].slice(0, 30);
    }
    localStorage.setItem(RKEY, JSON.stringify(out));
  } catch { /* 무시 */ }
}
loadSaved();

const empty = () => ({ my: null, list: [] });
/** 못 받았다는 표시. `null`(기록 없음)과 구분한다 */
export const ERR = Object.freeze({ err: true });

async function fetchMy(kind){
  let uid = null;
  try { uid = (await import('../cloud/firebase.js')).getUid(); } catch { return null; }
  if (!uid) return null;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    const res = await fetch(`${HTTP}/rank?uid=${encodeURIComponent(uid)}&kind=${kind}`,
      { cache: 'no-store', signal: ac.signal });
    clearTimeout(timer);
    const j = await res.json();
    // [stated] 서버가 **상위 30명 목록도 같이** 주면 받아 둔다 (2026-11-02) — 문서를 따로 안 읽는다
    srvList[kind] = Array.isArray(j && j.list) ? j.list : null;
    // **"기록이 없다"와 "못 받았다"는 다르다.** 서버가 자고 있으면 응답이 안 오는데,
    // 그걸 기록 없음으로 보여주면 **`기록 없음` → `3,847등` 으로 글자가 튄다**
    return j && j.ok ? { rank: j.rank | 0, total: j.total | 0, score: j.score | 0 } : null;
  } catch { return ERR; }
}
const srvList = { gun: null, melee: null, soccer: null };     // 서버가 같이 준 상위 30명 (이번 요청 것)
// 서버 답을 이만큼만 기다렸다가, 늦으면(자고 있음 등) 예전처럼 문서를 직접 읽는다 — 목록이 늦게 뜨지 않게
const LIST_WAIT_MS = 1500;

async function fetchList(kind){
  try {
    // 무겁게 시작하지 않도록 필요할 때 불러온다 (첫 화면 로딩에 firestore 가 안 끼게)
    const [{ db }, fs] = await Promise.all([
      import('../cloud/firebase.js'),
      import('firebase/firestore')
    ]);
    const snap = await fs.getDoc(fs.doc(db, 'ranks', kind));
    const v = snap.exists() ? snap.data() : null;
    return Array.isArray(v && v.list) ? v.list : [];
  } catch { return []; }
}

/** 한 종목의 순위 정보. 실패해도 던지지 않고 빈 값을 준다 */
export function loadRank(kindRaw, force = false){
  const kind = norm(kindRaw);
  const hit = cache[kind];
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit);
  if (inflight[kind]) return inflight[kind];
  srvList[kind] = null;
  const myP = fetchMy(kind);
  // 목록: 서버가 제때 같이 주면 그걸, 아니면(늦음·옛 서버·못 받음) `ranks/{종목}` 문서를 읽는다
  const listP = Promise.race([myP.then(() => 'srv'), new Promise(r => setTimeout(() => r('slow'), LIST_WAIT_MS))])
    .then(w => (w === 'srv' && srvList[kind] ? srvList[kind] : fetchList(kind)));
  inflight[kind] = Promise.all([myP, listP])
    .then(([my, list]) => {
      const bad = my === ERR;
      const v = { at: Date.now(), my: bad ? null : my, list, err: bad };
      // **못 받았으면 적어 둔 값을 그대로 둔다** — 서버가 자고 있을 뿐인데
      // 지우면 화면이 '불러오는 중' 으로 되돌아간다
      const gotList = Array.isArray(list) && list.length > 0;
      if (gotList) savedList[kind] = list;
      // [stated] 내 등수는 받았는데 **목록만 못 받았으면 지난번 목록** (2026-12-04 — 예전엔 빈 목록이 보였다)
      if (!bad && !gotList && savedList[kind].length) v.list = savedList[kind];
      if (!bad){ cache[kind] = v; saveMine(); return v; }
      // 목록은 서버와 따로(Firestore) 받으므로, 이번에 받았으면 그건 새것으로
      if (gotList) saveMine();
      // [stated] 못 받아서 적어 둔 값을 줄 때는 **`stale`** 을 붙인다 (2026-12-03) — 순위 화면이 서버가 깨면
      // 다시 받게. `err` 로 하면 홈 순위 칸이 적어 둔 등수 대신 '불러오는 중' 을 그린다
      if (cache[kind]){
        if (gotList) cache[kind] = { ...cache[kind], list };
        return { ...cache[kind], stale: true };
      }
      // 내 등수를 적어 둔 적이 없어도 목록은 지난번 것으로 (`err` 는 그대로 — 내 칸은 '접속 중')
      return gotList ? v : { ...v, list: savedList[kind] };
    })
    .catch(() => ({ at: Date.now(), ...empty(), err: true }))   // 못 받았다 — 화면이 '기록 없음' 대신 그렇다고 알린다
    .finally(() => { inflight[kind] = null; });
  return inflight[kind];
}

/** 세 종목을 한 번에. **축구를 빠뜨리면 홈 카드가 옛 값을 쥔 채 안 바뀐다** */
export const loadAllRanks = (force = false) =>
  Promise.all(KINDS.map(k => loadRank(k, force)))
    .then(([gun, melee, soccer]) => ({ gun, melee, soccer }));

/** 이미 받아둔 값 (없으면 null) — 화면이 먼저 뜨고 값은 나중에 채워지게 */
export const cachedRank = kindRaw => cache[norm(kindRaw)] || null;
/** [stated] 순위 화면이 열자마자 그릴 값 (2026-12-03) — 받아 둔 값, 없으면 **지난번 목록만**(내 등수 없음) */
export function shownRank(kindRaw){
  const k = norm(kindRaw);
  return cache[k] || (savedList[k].length ? { at: 0, my: null, list: savedList[k], err: false, old: true } : null);
}

/** 판이 끝나면 다음에 볼 때 새로 받는다 */

/** `3,847등 / 10,231명` — 아직 못 받았으면 null */
export function fmtRank(my){
  if (!my || !my.rank) return null;
  return { rank: my.rank.toLocaleString(), total: (my.total || 0).toLocaleString() };
}
