// 친구. [stated] **닉네임으로 찾고, 상대가 수락해야 친구가 된다.**
//
// **전부 서버를 거친다.** 규칙이 남의 문서를 못 읽고 못 쓰게 막아뒀고,
// 신청은 상대 문서에·수락은 양쪽 문서에 써야 해서 클라가 직접 하면
// "내 쪽만 친구인" 어긋난 상태가 만들어진다.
//
// **firebase 는 필요할 때만 받는다** — 정적으로 들여오면 첫 화면 묶음이 통째로 무거워진다.
import { serverUrl } from '../net/connection.js';
import { loadView, saveView, viewAt, myUid } from './viewcache.js';

const HTTP = serverUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');

// **검사 전용 — 개발 서버에서, 검사가 `duel.e2e.fr` 를 켰을 때만.** 검사는 로그인을 건너뛰므로 증표가 없어
// 친구 요청이 서버까지 안 갔다. 켜면 주소의 계정을 증표로 쓴다(서버의 가짜 저장소가 그렇게 받는다).
// 다른 검사들은 지금처럼(증표 없음) 돈다. `import.meta.env.DEV` 라 **빌드에는 아예 안 들어간다**
function e2eToken(){
  if (!(import.meta.env && import.meta.env.DEV)) return '';
  try {
    if (localStorage.getItem('duel.e2e.fr') !== '1') return '';
    const q = new URLSearchParams(location.search);
    return q.get('e2e') === '1' ? 'e2e-user' + (q.get('u') || '') : '';
  } catch { return ''; }
}

async function ask(params, ms = 8000){
  let token = e2eToken() || null;
  if (!token) try {
    const { auth } = await import('../cloud/firebase.js');
    if (!auth.currentUser) return { ok: false, auth: true };
    token = await auth.currentUser.getIdToken();
  } catch { return { ok: false, auth: true }; }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const qs = new URLSearchParams({ token, ...params }).toString();
    const res = await fetch(`${HTTP}/friend?${qs}`, { cache: 'no-store', signal: ac.signal });
    return await res.json();
  } catch {
    // 서버가 자고 있을 수 있다. **조용히 성공한 척하지 않는다**
    return { ok: false, net: true };
  } finally {
    clearTimeout(timer);
  }
}

/** 목록 — `{friends, reqIn, reqOut}`. 각 사람에 `on`(접속 중)이 붙는다 */
export async function listFriends(){
  const r = await ask({ act: 'list' });
  // [stated] 다음에 친구 화면을 열 때 먼저 보여 줄 값 (2026-12-03). **접속 중 표시는 안 적는다** — 그때그때 다르다
  if (r && r.ok){
    const strip = a => (Array.isArray(a) ? a.map(p => ({ ...p, on: false })) : []);
    myUid().then(u => saveView(u, 'fr', { friends: strip(r.friends), reqIn: strip(r.reqIn), reqOut: strip(r.reqOut) })).catch(() => {});
  }
  return r;
}
/** [stated] 지난번에 받은 친구 목록 (없으면 null) — 서버가 자고 있어도 화면이 차게 (2026-12-03) */
export async function cachedFriends(){
  const uid = await myUid();
  const c = loadView(uid, 'fr');
  return c ? { ok: true, cached: true, at: viewAt(uid, 'fr'), friends: c.friends || [], reqIn: c.reqIn || [], reqOut: c.reqOut || [] } : null;
}

/** 이름으로 신청.
 *  `why`: `none` 없는 이름 · `self` 나 자신 · `already` 이미 친구 */
export const addFriend = nick => ask({ act: 'add', nick });

export const acceptFriend = uid => ask({ act: 'accept', uid });
export const rejectFriend = uid => ask({ act: 'reject', uid });
export const removeFriend = uid => ask({ act: 'remove', uid });

// ── 방 초대 ──────────────────────────────────────────────────────────
// **소켓으로 안 보낸다** — 받을 사람은 보통 홈 화면이라 소켓이 없다.
// 상대 문서 밑에 적어두고, 받는 쪽이 앱을 켜 둔 동안 주기적으로 집는다

/** 친구를 지금 만든 방으로 초대 */
export const inviteFriend = (uid, room) => ask({
  act: 'invite', uid,
  code: String(room.code || ''), n: String(room.n || 2),
  melee: room.melee ? '1' : '', ffa: room.ffa ? '1' : ''
});

/** 나에게 온 초대 (5분 지난 건 서버가 걸러 준다) */
export const myInvites = () => ask({ act: 'invites' });

/** 입장했거나 무시했을 때 지운다 */
export const clearInvite = uid => ask({ act: 'inviteClear', uid });

// ── 티켓 ────────────────────────────────────────────────────────────
// [stated] 티켓은 **서버가 쥔다.** 기기 값은 화면용 사본이라, 서버가 알려준 값으로 맞춘다.
// 못 받으면 사본을 그대로 쓴다 — 서버가 자고 있어도 화면은 떠야 한다
// [stated] 홈에 올 때 위쪽 바가 같은 순간에 두 번 불렀다(켤 때 + '서버 깸' 알림이 바로 울림) —
// **아직 오는 중인 요청에 같이 탄다** (서버가 매번 DB 를 읽는다. 2026-10-19)
let tkPull = null;
export function pullTickets(){
  if (tkPull) return tkPull;
  tkPull = pullTicketsNow().finally(() => { tkPull = null; });
  return tkPull;
}
async function pullTicketsNow(){
  let token = null;
  try {
    const { auth } = await import('../cloud/firebase.js');
    if (!auth.currentUser) return false;
    token = await auth.currentUser.getIdToken();
  } catch { return false; }
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    const res = await fetch(`${HTTP}/ticket?token=${encodeURIComponent(token)}`,
      { cache: 'no-store', signal: ac.signal });
    clearTimeout(timer);
    const v = await res.json();
    if (!v || !v.ok) return false;
    const { syncTickets } = await import('./tickets.js');
    return syncTickets(v);
  } catch { return false; }
}
