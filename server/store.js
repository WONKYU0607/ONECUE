// 서버가 Firestore에 직접 쓴다. **Admin SDK는 보안 규칙을 건너뛴다** —
// 그래서 클라이언트 쓰기를 규칙으로 막아도 서버는 쓸 수 있고, 점수 조작이 막힌다.
//
// 키는 코드에 두지 않고 환경변수 FIREBASE_KEY(서비스 계정 JSON)로만 받는다.
// **키가 없으면 조용히 꺼진다** — 개발 중이나 키를 안 넣었을 때 서버가 죽으면 안 된다.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue, FieldPath } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { alert, errText } from './alert.js';

let db = null;
let why = '';
let offKind = '';                 // '' 켜짐 · 'nokey' 키 없음(개발·검사) · 'badkey' 키가 있는데 못 붙음

try {
  const raw = process.env.FIREBASE_KEY;
  if (!raw){ why = 'FIREBASE_KEY 없음'; offKind = 'nokey'; }
  else {
    const key = JSON.parse(raw);
    initializeApp({ credential: cert(key) });
    db = getFirestore();
    console.log('[store] Firestore 연결 (' + key.project_id + ')');
  }
} catch (e){
  why = String(e && e.message || e);
  offKind = 'badkey';
}
// **stdout으로 보낸다.** 키가 없는 건 정상 상황(개발·테스트)이라 오류가 아니다 —
// stderr로 내보내면 서버 오류를 감시하는 테스트가 실패한다
if (!db) console.log('[store] 꺼짐 —', why, '· 점수는 저장되지 않는다');

// **검사 전용 가짜 저장소** — `E2E_FAKE_STORE=1` 일 때만. 파이어스토어 없이 점수 흐름을 확인한다
const FAKE = process.env.E2E_FAKE_STORE === '1' ? new Map() : null;
export const fakeGet = uid => (FAKE ? FAKE.get(uid) || null : null);
/** **검사 전용** — 가짜 저장소 문서에 값을 얹는다 (티켓을 0 으로 만드는 등). 진짜 저장소에선 아무것도 안 한다 */
export const fakePut = (uid, patch) => {
  if (!FAKE || !uid || !patch || typeof patch !== 'object') return { ok: false };
  FAKE.set(uid, { ...(FAKE.get(uid) || {}), ...patch });
  return { ok: true };
};
export const isOn = () => !!db || !!FAKE;
/** **검사 전용 저장소로 도는가** — 이때만 게임 소켓 주소의 uid 를 증표 없이 믿는다 (Render 에는 그 설정이 없다) */
export const isFake = () => !!FAKE;
/** [stated] 장애 알림용 — 저장소가 **꺼져 있으면 안 되는데 꺼졌는가** (키를 넣었는데 못 붙음) */
export const brokenOff = () => !db && !FAKE && offKind === 'badkey';

// ── [stated] 장애 알림 (2026-10-19) ────────────────────────────────
// 실패는 예전처럼 로그에 남기고 그대로 돌려준다(동작은 안 바꾼다). 거기에 디스코드 알림을 붙인다.
// **긴급** = 사람이 무언가를 잃었다(점수·광고 보상) 또는 해야 할 일을 못 했다(계정 삭제).
// **주의** = 그 기능만 실패했고 다시 하면 된다
function fail(level, key, title, e, more = ''){
  console.log('[store] ' + title, e && e.code);
  alert(level, 'store:' + key, title, [more, errText(e, 3)].filter(Boolean).join('\n'));
}
// 로그인 증표 확인 실패 중 **사람 쪽 문제**(만료·잘못된 증표)는 알리지 않는다.
// 그 밖(구글에 못 붙음 등)이면 **모든 사람이 로그인 안 된 것처럼** 되므로 긴급
export const __tokenFail = e => tokenFail(e);     // **검사 전용**
const tokenFail = e => {
  const c = String((e && e.code) || '');
  if (c.startsWith('auth/') && c !== 'auth/internal-error') return;
  fail('urgent', 'token', '로그인 확인 실패 (Firebase) — 모든 요청이 "로그인 필요" 로 거절됨', e);
};
// 로그인 계정 지우기 — 검사에서 바꿔 끼울 수 있게 함수로 둔다
let deleteAuthUser = uid => getAuth().deleteUser(uid);
/** **검사 전용** — 파이어스토어를 흉내 낸 것과 계정 지우기를 끼운다 (계정 삭제가 무엇을 지우는지 보려고).
 *  Render 에서는 아무도 부르지 않는다 */
export function __useDb(x, delUser){ db = x; if (delUser) deleteAuthUser = delUser; }
// **검사 전용** — 흉내 저장소(`__useDb`)로 진짜 서버를 돌릴 때 증표 확인을 끼운다(구글에 물어볼 수 없어서).
// Render 에서는 아무도 부르지 않는다
let tokHook = null;
export function __useTokens(fn){ tokHook = fn; }

/** 로그인 증표 확인. **uid 를 그냥 믿으면 남의 이름을 바꿔버릴 수 있다** —
 *  이름 바꾸기처럼 쓰기가 일어나는 곳은 반드시 이걸로 본인인지 확인한다 */
export async function uidFromToken(idToken){
  // **검사 전용** — 가짜 저장소로 돌 때는 구글에 물어볼 수 없다.
  // `E2E_FAKE_STORE=1` 일 때만 증표를 그대로 uid 로 쓴다 (Render 에는 그 설정이 없다)
  if (FAKE) return idToken ? notGone(String(idToken).slice(0, 64)) : null;
  if (tokHook) return idToken ? notGone(String(await tokHook(idToken) || '') || null) : null;
  if (!db || !idToken) return null;
  try { return notGone((await getAuth().verifyIdToken(String(idToken))).uid || null); }
  catch (e){ tokenFail(e); return null; }
}

// [stated] **지운 계정의 증표는 한 시간 동안 안 받는다.** 증표는 계정을 지워도 만료(1시간)까지
// 검증을 통과한다 — 지우는 사이 날아온 요청(1분마다 보내는 접속 시간 등)이 **빈 문서를 다시 만들면**
// 지운 계정이 되살아난 것처럼 남는다
const gone = new Map();             // uid -> 지운 시각
const GONE_MS = 60 * 60 * 1000;
function notGone(uid){
  if (!uid) return null;
  const at = gone.get(uid);
  if (at && Date.now() - at < GONE_MS) return null;
  if (at) gone.delete(uid);
  return uid;
}

/** [stated] **현금 결제는 구글 계정만** (2026-11-01 결정) — 게스트(익명)로 산 것은 앱을 지우거나 데이터를
 *  지우면 되살릴 길이 없다(구매는 전부 '소모' 로 마무리해 구글에 기록이 안 남는다). 계정에 구글이 붙어 있는지
 *  **계정 정보로** 본다(증표의 로그인 방식은 게스트에서 구글로 옮긴 뒤에도 옛 값일 수 있어 믿지 않는다).
 *  확인 자체가 실패하면 예외 — 결제를 거절하지 않고 '나중에 다시' 로 돌린다 */
export async function isGoogle(uid){
  if (FAKE) return !!uid && !String(uid).startsWith('e2e-anon');
  if (!db || !uid) return false;
  const u = await getAuth().getUser(String(uid));
  return (u.providerData || []).some(p => p && p.providerId === 'google.com');
}

/** [stated] **계정 삭제용 본인 확인.** 증표의 주인과 **언제 로그인했는지**(auth_time)를 같이 준다.
 *  구글 계정은 삭제 직전에 다시 로그인해야 한다 — 폰을 잠깐 빌린 사람이 지우지 못하게.
 *  게스트(익명)는 다시 로그인할 방법이 없으므로 증표만 본다 */
export async function tokenInfo(idToken){
  if (FAKE) return idToken && notGone(String(idToken).slice(0, 64)) ? { uid: String(idToken).slice(0, 64), anon: false, age: 0 } : null;
  if (!db || !idToken) return null;
  try {
    const d = await getAuth().verifyIdToken(String(idToken));
    if (!notGone(d.uid)) return null;
    const anon = !!(d.firebase && d.firebase.sign_in_provider === 'anonymous');
    return { uid: d.uid, anon, age: Math.max(0, Date.now() / 1000 - (d.auth_time || 0)) };
  } catch (e){ tokenFail(e); return null; }
}

// [stated] 닉네임은 **유일**해야 한다 (친구를 이름으로 찾는다).
// 화면에 보이는 이름과 **겹침 판정용 열쇠**를 따로 둔다 — 대소문자·공백만 다른
// 이름을 다른 사람으로 보면 사칭이 쉬워진다. `src/state/profile.js` 의 `nickKey`
// 와 **같은 방식이어야 한다** (한쪽만 바꾸면 판정이 어긋난다)
export const nickKey = v =>
  String(v || '').trim().toLowerCase().replace(/\s+/g, ' ').normalize('NFC');

/** 이름 선점. 이미 남이 쓰고 있으면 `{ok:false, taken:true}`.
 *  **트랜잭션이어야 한다** — 두 사람이 같은 이름을 동시에 넣으면 둘 다 통과해버린다 */
export async function claimNick(uid, nick){
  if (!db) return { ok: false, off: true };
  const key = nickKey(nick);
  if (!key) return { ok: false, bad: true };
  try {
    const r = await db.runTransaction(async tx => {
      const ref = db.doc('nicks/' + key);
      const cur = await tx.get(ref);
      if (cur.exists && cur.data().uid !== uid) return { ok: false, taken: true };
      const meRef = db.doc('players/' + uid);
      const me = await tx.get(meRef);
      const oldKey = me.exists ? nickKey(me.data().nick) : '';
      tx.set(ref, { uid, at: FieldValue.serverTimestamp() });
      // 옛 이름 자리는 비워 준다. 안 그러면 쓰지도 않는 이름을 계속 붙들고 있다
      if (oldKey && oldKey !== key) tx.delete(db.doc('nicks/' + oldKey));
      tx.set(meRef, { nick: String(nick) }, { merge: true });
      return { ok: true, nick: String(nick) };
    });
    // 순위표(상위 30명)에 있는 사람이면 표의 이름도 바꾼다 — 예전엔 아무 판이 끝날 때마다 다시 만들어 저절로 됐다
    if (r && r.ok){ ixNick(uid, r.nick); requeueRanksOf(uid); }
    return r;
  } catch (e){
    fail('warn', 'nick', '닉네임 바꾸기 실패', e, `계정 ${uid}`);
    return { ok: false, err: true };
  }
}

/** 이름으로 찾기. 유일하므로 **한 명 아니면 없음** */
export async function findByNick(nick){
  if (!db) return null;
  const key = nickKey(nick);
  if (!key) return null;
  try {
    const hit = await db.doc('nicks/' + key).get();
    if (!hit.exists) return null;
    const uid = hit.data().uid;
    const p = await db.doc('players/' + uid).get();
    if (!p.exists) return null;
    const v = p.data();
    // **공개해도 되는 것만** 준다 (전적·저장값을 통째로 내보내면 안 된다)
    return { uid, nick: v.nick || '', score: v.score || { gun: 1000, melee: 1000 } };
  } catch (e){
    fail('warn', 'find', '이름으로 친구 찾기 실패', e);
    return null;
  }
}

/** **부팅 때 연결을 미리 열어둔다.**
 *  첫 Firestore 호출은 인증 토큰 발급 + gRPC/TLS 수립까지 하느라 무겁다.
 *  그게 첫 판이 전투로 들어가는 순간(`prime()`)에 일어나면 하필 그때 CPU를 먹는다.
 *  없는 문서를 한 번 읽어 그 비용을 부팅 쪽으로 옮긴다 (실패해도 무시) */
export function warmup(){
  if (!db) return;
  // [stated] **`__이름__` 꼴 문서 이름은 파이어스토어가 예약해 둬서 거절한다** (2026-10-20 디스코드 알림으로 드러남).
  // 예전엔 로그에만 남아 몰랐다. 연결은 열렸지만 매번 실패로 찍혔다 → 실제로 있는 순위표 문서를 읽는다(읽기 1회)
  db.doc('ranks/gun').get()
    .then(() => console.log('[store] 연결 미리 열어둠'))
    .catch(e => fail('warn', 'warmup', 'Firestore 연결 미리 열기 실패', e));
}

/** 여러 사람의 기록을 한 번에 읽는다. 없으면 기본값.
 *  **매칭 때 한 번만** 부른다 — 판마다 읽으면 할당량이 금방 닳는다 */
export async function readPlayers(uids){
  if (FAKE){
    const out = new Map();
    for (const u of uids){
      const d = FAKE.get(u) || {};
      out.set(u, { nick: d.nick || '',
        score: { gun: d.gun ?? 1000, melee: d.melee ?? 1000, soccer: d.soccer ?? 0 },
        streak: { gun: d.sgun | 0, melee: d.smelee | 0, soccer: d.ssoccer | 0 },
        xp: d.xp | 0, lvGot: d.lvGot | 0, ach: achPre(d) });
    }
    return out;
  }
  const out = new Map();
  if (!db || !uids.length) return out;
  try {
    const refs = uids.map(u => db.doc('players/' + u));
    const snaps = await db.getAll(...refs);
    snaps.forEach((s, i) => {
      const d = s.exists ? s.data() : null;
      ixPut(uids[i], d);                     // 통째로 읽은 김에 선수 색인을 바로잡는다
      out.set(uids[i], {
        nick: (d && d.nick) || '',
        // [stated] 축구는 **0점에서 시작**한다 (총·칼은 1000)
        score: { gun: (d && d.score && d.score.gun) ?? 1000,
                 melee: (d && d.score && d.score.melee) ?? 1000,
                 soccer: (d && d.score && d.score.soccer) ?? 0 },
        streak: { gun: (d && d.streak && d.streak.gun) | 0,
                  melee: (d && d.streak && d.streak.melee) | 0,
                  soccer: (d && d.streak && d.streak.soccer) | 0 },
        // [stated] 판 전 경험치·받은 레벨 — 결과 화면에서 **레벨이 올랐는지** 바로 알려 주려고 (2026-12-06).
        // 읽기는 그대로다(점수를 읽는 김에 같이)
        xp: (d && d.xp) | 0, lvGot: (d && d.lvGot) | 0,
        ach: achPre(d)                         // [stated] 업적 — 최고 연승·최고 점수 (판 뒤에 큰 쪽을 적는다)
      });
    });
  } catch (e){
    fail('warn', 'read', 'Firestore 읽기 실패 (점수)', e, `계정 ${uids.join(', ')}`);
  }
  return out;
}

/** 판 전에 읽어 두는 업적 최고치 — `{ bs: 최고 연승, bg·bm: 총격전·칼전 최고 점수 }` */
function achPre(d){
  const a = (d && d.ach) || {};
  return { bs: a.bs | 0, bg: a.bg | 0, bm: a.bm | 0 };
}
/** 업적 통계를 낼 문서 모양 — 가짜 저장소는 점수·연승 칸이 평평하다(`gun`·`sgun`) */
function achView(v){
  if (!v) return {};
  if (!FAKE) return v;
  return { ...v, score: { gun: v.gun, melee: v.melee, soccer: v.soccer },
           streak: { gun: v.sgun | 0, melee: v.smelee | 0, soccer: v.ssoccer | 0 } };
}
/** 문서 하나에서 이 종목 점수 — `readPlayers` 와 **같은 기본값**(총·칼 1000, 축구 0). 가짜 저장소는 칸이 평평하다 */
function scoreFor(v, kind){
  const dflt = kind === 'soccer' ? 0 : 1000;
  if (FAKE) return v[kind] ?? dflt;
  return (v && v.score && v.score[kind]) ?? dflt;
}

/** 판이 끝나면 점수를 쓴다. **여러 명을 한 번에** (묶음 쓰기 1회) */
/** 판 한 줄의 업적 쓰기 — `{ c: {통계: 더할 값}, bs?, bg?, bm? }`. 바뀔 게 없으면 null.
 *  `r.ach` 는 판에서 센 것(`writeRows`), `r.achPre` 는 판 전 최고치(`readPlayers`) */
function achPatch(r){
  const out = {};
  const c = {};
  for (const [k, n] of Object.entries(r.ach || {})) if ((n | 0) > 0) c[k] = n | 0;
  if (Object.keys(c).length) out.c = c;
  const pre = r.achPre || { bs: 0, bg: 0, bm: 0 };
  if ((r.streak | 0) > (pre.bs | 0)) out.bs = r.streak | 0;
  const best = r.kind === 'gun' ? 'bg' : (r.kind === 'melee' ? 'bm' : '');
  if (best && (r.score | 0) > (pre[best] | 0)) out[best] = r.score | 0;
  return Object.keys(out).length ? out : null;
}

export async function writeResults(rows){
  if (FAKE){
    for (const r of rows){
      const kind = r.kind === 'melee' ? 'melee' : (r.kind === 'soccer' ? 'soccer' : 'gun');
      const d = FAKE.get(r.uid) || {};
      d[kind] = Math.max(0, r.score | 0);
      d['s' + kind] = Math.max(0, r.streak | 0);
      d.n = (d.n | 0) + 1;
      if (!r.bot && !r.noCoin){ d.coin = (d.coin | 0) + matchCoin(r.result, r.streak); d.xp = (d.xp | 0) + matchXp(r.result); }
      // 진짜 저장소와 같은 모양으로 전적·업적을 쌓는다
      const rec = { ...(d.record || {}) }, one = { w: 0, l: 0, d: 0, ...(rec[kind] || {}) };
      one[r.result === 'win' ? 'w' : (r.result === 'lose' ? 'l' : 'd')]++;
      rec[kind] = one; d.record = rec;
      const a = achPatch(r);
      if (a){
        const cur = d.ach || {}, c = { ...(cur.c || {}) };
        for (const [k, n] of Object.entries(a.c || {})) c[k] = (c[k] | 0) + n;
        d.ach = { ...cur, ...a, c };
      }
      FAKE.set(r.uid, d);
    }
    return true;
  }
  if (!db || !rows.length) return false;
  try {
    const batch = db.batch();
    for (const r of rows){
      // **축구를 빠뜨리면 총격전 점수에 쌓인다** — 클라에서 이미 한 번 겪었다
      const kind = r.kind === 'melee' ? 'melee' : (r.kind === 'soccer' ? 'soccer' : 'gun');
      const patch = {
        score: { [kind]: Math.max(0, r.score | 0) },
        streak: { [kind]: Math.max(0, r.streak | 0) },
        record: { [kind]: { w: FieldValue.increment(r.result === 'win' ? 1 : 0),
                            l: FieldValue.increment(r.result === 'lose' ? 1 : 0),
                            d: FieldValue.increment(r.result === 'draw' ? 1 : 0) } },
        updatedAt: FieldValue.serverTimestamp()
      };
      // [stated] **판이 끝나면 코인.** 이 함수는 **빠른 매칭에서만** 불린다(친구방은
      // 점수를 안 써서 여기까지 안 온다) → 짜고 하는 벌이를 막는 자리가 이미 같다.
      // 봇은 안 준다 — 쓸 데가 없고 쓰기만 늘어난다.
      // [stated] **중간에 나간 사람도 안 준다** (`noCoin`) — 나가기만 해도 50 을 받았다
      if (!r.bot && !r.noCoin) patch.coin = FieldValue.increment(matchCoin(r.result, r.streak));
      // [stated] **경험치도 같은 자리에서** (2026-12-06) — 이기면 30, 지거나 비기면 15. 코인과 같은 사람만 받는다.
      // 더하기로 쓰므로 읽기가 없다. 봇은 `xp` 칸을 안 쓰고 전적으로 레벨을 정한다(`xpOfDoc`)
      if (!r.bot && !r.noCoin) patch.xp = FieldValue.increment(matchXp(r.result));
      // [stated] **업적 통계** (2026-12-06) — 같은 쓰기에 얹는다(읽기 없음). 세는 것은 더하기, 최고치는 판 전 값과 견준 큰 쪽
      const a = achPatch(r);
      if (a){
        patch.ach = { ...a };
        if (a.c) patch.ach.c = Object.fromEntries(Object.entries(a.c).map(([k, n]) => [k, FieldValue.increment(n)]));
      }
      batch.set(db.doc('players/' + r.uid), patch, { merge: true });
    }
    await batch.commit();
    // 선수 색인은 **저장이 성공한 뒤에만** 고친다 — 실패했는데 메모리만 바뀌면 등수가 틀어진다
    // 경험치: 사람은 받은 만큼, 봇은 전적이 한 판 늘었으니 같은 식으로 (둘 다 `xpOfDoc` 과 같은 값이 된다)
    for (const r of rows){
      const kind = r.kind === 'melee' ? 'melee' : (r.kind === 'soccer' ? 'soccer' : 'gun');
      ixScore(r.uid, kind, Math.max(0, r.score | 0), r.bot || !r.noCoin ? matchXp(r.result) : 0);
    }
    return true;
  } catch (e){
    fail('urgent', 'write', '점수를 못 적음 — 판 결과(점수·전적·코인)가 저장 안 됨', e,
      rows.map(r => `${r.uid}${r.bot ? '(봇)' : ''} ${r.kind} ${r.result} → ${r.score}점 연승 ${r.streak}`).join('\n'));
    return false;
  }
}

// ══ [stated] 선수 색인 — 등수·순위표를 서버 메모리에서 (2026-11-02 "db는 좀 손봐서 줄여보자") ══════════
// 홈에 올 때마다 세 종목 등수를 '나보다 점수 높은 사람 수' 세기로 구했는데, 세기는 **훑은 1,000명마다 읽기 1회**라
// 가입자가 늘수록 비싸진다 — 계산해 보니 하루 1만 명이면 **DB 읽기의 약 75%** 가 이것이었다.
// 점수는 **이 서버만 쓴다**(앱은 규칙에 막혀 못 쓴다). 그래서:
//  - 켤 때 모든 선수의 이름·점수를 **한 번** 읽어 메모리에 둔다 (`startIndex`, 가입자 수만큼 읽기 1회씩)
//  - 그 뒤로는 **서버가 쓴 것을 저장이 성공한 뒤에** 그대로 반영한다 (판 결과·이름·계정 삭제·봇)
//  - 서버가 어떤 문서를 통째로 읽을 때마다(내 등수·티켓 확인·판 전 점수) 그 값으로 **바로잡는다**
//    → 배포 중 옛 서버가 잠깐 쓴 값이나 콘솔에서 손으로 고친 값도, 그 사람이 다시 오면 맞춰진다
//  - 준비 전(켜지는 중·읽기 실패)에는 **예전 방식(세기 쿼리)** 으로 그대로 돈다
// 값은 전부 '덮어쓰기' 라 몇 번 거듭 반영해도 같다 — 읽는 동안 생긴 변경은 모아 두었다가 읽기 뒤에 다시 반영한다.
// 메모리: 선수 1명당 약 200바이트(5만 명이면 약 10MB). '높은 사람 수' 는 점수칸별 합(펜윅 나무)으로 바로 센다
const IX_KINDS = ['gun', 'melee', 'soccer'];
const IX_MAX = 1 << 14;                    // 점수 0~16383 (이보다 높으면 맨 끝 칸 — 서로 같은 점수로 센다)
const IX_PAGE = 2000;                      // 한 번에 읽는 문서 수
const ixFen = () => ({ t: new Int32Array(IX_MAX + 1), n: 0 });
// `on` = 모으는 중(읽는 중이거나 준비됨) · `ready` = 다 읽어서 쓸 수 있음
const IX = { on: false, ready: false, loading: null, map: new Map(), fen: { gun: ixFen(), melee: ixFen(), soccer: ixFen() }, wait: null };
const ixSlot = s => Math.max(0, Math.min(IX_MAX - 1, Math.floor(s)));
function ixAdd(f, s, d){ for (let i = ixSlot(s) + 1; i <= IX_MAX; i += i & -i) f.t[i] += d; f.n += d; }
function ixUpTo(f, s){ if (s < 0) return 0; let r = 0; for (let i = ixSlot(s) + 1; i > 0; i -= i & -i) r += f.t[i]; return r; }
/** 이 종목에서 `score` 보다 **높은** 사람 수 (점수 칸이 있는 사람만 — 세기 쿼리 `where(score.k > s)` 와 같다) */
export const ixAbove = (k, score) => { const f = IX.fen[k]; return f.n - ixUpTo(f, score); };
const ixNum = x => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
/** 한 사람의 색인을 통째로 바꾼다 (`v` 가 null 이면 뺀다) */
function ixSet(uid, v){
  const old = IX.map.get(uid);
  if (old) for (const k of IX_KINDS) if (old.score[k] !== undefined) ixAdd(IX.fen[k], old.score[k], -1);
  if (!v){ IX.map.delete(uid); return; }
  for (const k of IX_KINDS) if (v.score[k] !== undefined) ixAdd(IX.fen[k], v.score[k], +1);
  IX.map.set(uid, v);
}
// 고치기는 **지금 하고, 읽는 중이면 읽기가 끝난 뒤 한 번 더** 한다 — 읽은 값이 그 위를 덮으므로.
// (점수 하나·이름 하나만 바뀐 것은 '읽은 값 위에' 얹어야 다른 칸이 안 지워진다 — 그래서 값이 아니라 고치는 일을 모아 둔다)
function ixOp(uid, fn){
  if (!uid || !IX.on) return;
  if (IX.wait) IX.wait.push(fn);
  fn();
}
// [stated] **순위표에 레벨도 보인다** (2026-12-06) — 그래서 경험치(`xpOfDoc`: 사람 `xp`, 봇은 전적)도 같이 둔다
const ixDoc = d => (d ? { nick: String(d.nick || ''), score: { gun: ixNum((d.score || {}).gun), melee: ixNum((d.score || {}).melee), soccer: ixNum((d.score || {}).soccer) },
                          xp: xpOfDoc(d) } : null);
/** 문서(전체 또는 이름·점수만)로 바로잡는다 — 문서가 없으면(null) 뺀다 */
const ixPut = (uid, d) => ixOp(uid, () => ixSet(uid, ixDoc(d)));
/** 점수 하나만 바뀐 것 (판 결과) — 저장이 **성공한 뒤에만** 부른다 */
const ixScore = (uid, kind, score, xpAdd = 0) => ixOp(uid, () => {
  const o = IX.map.get(uid);
  ixSet(uid, { nick: o ? o.nick : '', score: { ...(o ? o.score : {}), [kind]: score }, xp: ((o && o.xp) | 0) + (xpAdd | 0) });
});
const ixNick = (uid, nick) => ixOp(uid, () => {
  const o = IX.map.get(uid);
  ixSet(uid, { nick: String(nick || ''), score: { ...(o ? o.score : {}) }, xp: (o && o.xp) | 0 });
});
/** 경험치만 바뀐 것 (퀘스트 보상) — 저장이 성공한 뒤에 부른다. 색인에 없는 사람은 그대로 둔다(점수가 없으면 순위표에 안 나온다) */
const ixXp = (uid, xp) => ixOp(uid, () => {
  const o = IX.map.get(uid);
  if (o) ixSet(uid, { ...o, xp: Math.max(0, xp | 0) });
});
const ixDrop = uid => ixOp(uid, () => ixSet(uid, null));
/** **켤 때 한 번** — 모든 선수의 이름·점수를 읽어 색인을 만든다. 실패하면 10분 뒤 다시(그동안은 예전 방식) */
export function startIndex(){
  if (!db || FAKE || IX.on) return IX.loading;
  IX.on = true; IX.wait = [];
  IX.loading = (async () => {
    const t0 = Date.now();
    // 레벨을 보이려고 경험치(`xp`)·봇 표시·전적(봇 레벨)도 같이 읽는다 — 읽기 횟수는 문서 수 그대로다
    const base = db.collection('players').select('nick', 'score', 'xp', 'bot', 'record').orderBy(FieldPath.documentId()).limit(IX_PAGE);
    let q = base, n = 0;
    const got = new Map();
    for (;;){
      const s = await q.get();
      for (const d of s.docs) got.set(d.id, d.data());
      n += s.docs.length;
      if (s.docs.length < IX_PAGE) break;
      q = base.startAfter(s.docs[s.docs.length - 1]);
    }
    // 읽은 것을 깔고, 읽는 동안 서버가 고친 것을 **그 위에 순서대로 다시** 한다
    const wait = IX.wait; IX.wait = null;
    for (const [uid, d] of got) ixSet(uid, ixDoc(d));
    for (const fn of wait) fn();
    IX.ready = true;
    console.log(`[store] 선수 색인 ${n}명 (${Date.now() - t0}ms)`);
    for (const k of IX_KINDS) buildRanks(k).catch(() => {});     // 앱이 받을 순위표를 메모리에 채운다(읽기 0)
    return true;
  })().catch(e => {
    __ixReset();
    fail('warn', 'index', '선수 색인 만들기 실패 — 등수는 예전 방식(세기)으로 돈다. 10분 뒤 다시', e);
    setTimeout(() => startIndex(), 10 * 60_000).unref?.();
    return false;
  });
  return IX.loading;
}
export const ixReady = () => IX.ready;
/** **검사 전용** — 색인을 비운다 */
export function __ixReset(){ IX.on = false; IX.ready = false; IX.loading = null; IX.wait = null; IX.map.clear(); for (const k of IX_KINDS) IX.fen[k] = ixFen(); }

/** [stated] **정확한 등수.** 나보다 점수가 높은 사람 수를 세어 +1 한다.
 *  집계 쿼리는 훑은 색인 1,000건마다 읽기 1회로 계산돼서, 만 명 중 5,000등이어도
 *  조회 한 번에 읽기 5회쯤이다 — 근사표를 따로 관리할 이유가 없다.
 *  **클라가 직접 셀 수는 없다** — 규칙이 players 를 자기 문서만 읽게 막아둬서,
 *  규칙을 건너뛰는 서버(Admin SDK)가 대신 세어 준다 */
export async function myRank(uid, kind = 'gun'){
  if (!db) return null;
  // [stated] **축구 등수를 물어도 다른 종목 등수가 왔다** — 여기서 `soccer` 를 안 받아
  // 전부 총격전 칸을 보고 셌다
  const k = kind === 'melee' ? 'melee' : (kind === 'soccer' ? 'soccer' : 'gun');
  const field = 'score.' + k;
  try {
    const v = await rankMe(uid);
    if (!v) return null;
    const score = (v.score && v.score[k]) | 0;
    // [stated] **선수 색인이 준비됐으면 세기 쿼리를 안 쓴다** (2026-11-02). 방금 읽은 내 문서로 색인을 바로잡고
    // (다른 서버가 쓴 값·놓친 값이 있어도 내 등수는 맞게) 메모리에서 센다. 전체 인원만 예전처럼 센다
    if (IX.ready){
      ixPut(uid, v);
      const total = await rankCount('total', TOTAL_MS, () => db.collection('players').count().get());
      return { rank: ixAbove(k, score) + 1, total, score, nick: v.nick || '' };
    }
    // 나보다 **높은** 사람만 센다. 동점자끼리는 같은 등수가 된다
    const [above, total] = await Promise.all([
      rankCount(k + ':' + score, ABOVE_MS, () => db.collection('players').where(field, '>', score).count().get()),
      rankCount('total', TOTAL_MS, () => db.collection('players').count().get())
    ]);
    return { rank: above + 1, total, score, nick: v.nick || '' };
  } catch (e){
    fail('warn', 'rank', '내 등수 계산 실패', e);
    return null;
  }
}

// [stated] **등수 세기를 아낀다** (2026-10-19 — DB 비용 줄이기).
// 홈에 올 때마다 앱이 세 종목 등수를 한꺼번에 묻는데, 세기(count)는 **훑은 1,000명마다 읽기 1회**라
// 가입자가 늘수록 비싸진다 — 1만 명이면 홈 한 번에 읽기 50회 남짓이었다. 그래서:
//  - 내 문서는 세 종목이 **한 번만** 읽는다 (3초 안 같은 사람)
//  - 전체 인원은 **10분**에 한 번만 센다 (모두 같이 쓴다)
//  - '이 점수보다 높은 사람 수' 는 종목·점수별로 **5분** 동안 같이 쓴다.
//    내 점수가 바뀌면 다른 칸이라 바로 새로 센다 — 늦게 반영되는 건 **남들이 움직인 것**뿐 (최대 5분)
const ME_MS = 3000, TOTAL_MS = 10 * 60 * 1000, ABOVE_MS = 5 * 60 * 1000;
const meMemo = new Map();          // uid → { at, p }
const countMemo = new Map();       // 열쇠 → { at, p }
function rankMe(uid){
  const now = Date.now();
  const hit = meMemo.get(uid);
  if (hit && now - hit.at < ME_MS) return hit.p;
  if (meMemo.size > 2000) for (const [u, x] of meMemo) if (now - x.at >= ME_MS) meMemo.delete(u);
  const p = db.doc('players/' + uid).get().then(d => (d.exists ? d.data() : null));
  meMemo.set(uid, { at: now, p });
  p.catch(() => meMemo.delete(uid));            // 실패는 담아 두지 않는다
  return p;
}
function rankCount(key, ttl, run){
  const now = Date.now();
  const hit = countMemo.get(key);
  if (hit && now - hit.at < ttl) return hit.p;
  if (countMemo.size > 5000) for (const [kk, x] of countMemo) if (now - x.at >= ABOVE_MS) countMemo.delete(kk);
  const p = run().then(r => r.data().count);
  countMemo.set(key, { at: now, p });
  p.catch(() => countMemo.delete(key));
  return p;
}
/** **검사 전용** — 담아 둔 등수 세기를 비운다 */
export const __rankMemoClear = () => { meMemo.clear(); countMemo.clear(); };

// ── 친구 ────────────────────────────────────────────────────────────
// [stated] **닉네임으로 찾고, 상대가 수락해야 친구가 된다.**
//
// **왜 전부 서버를 거치나**: 규칙이 남의 문서를 못 읽고 못 쓰게 막아둔다.
// 신청은 상대 문서에 써야 하고, 수락은 양쪽 문서에 동시에 써야 한다 →
// Admin SDK 인 서버만 할 수 있다.
//
// 짜임새
//   players/{나}/friends/{상대}   수락된 친구
//   players/{나}/reqIn/{보낸이}   나에게 온 신청
//   players/{나}/reqOut/{받는이}  내가 보낸 신청
// 신청·수락은 **양쪽을 같이 고치므로 배치(batch)로** 한 번에 쓴다.
// 한쪽만 써지면 "보냈는데 상대에겐 없는" 유령 신청이 남는다

const pub = (uid, v) => ({
  uid, nick: (v && v.nick) || '',
  score: (v && v.score) || { gun: 1000, melee: 1000 },
  lv: levelOf(xpOfDoc(v)).lv                 // [stated] 친구 순위표에도 레벨 (2026-12-06)
});

/** 신청 보내기. 이름으로 찾아서 상대 `reqIn` 과 내 `reqOut` 에 같이 쓴다 */
export async function friendRequest(me, nick){
  if (!db) return { ok: false, off: true };
  const target = await findByNick(nick);
  if (!target) return { ok: false, why: 'none' };
  if (target.uid === me) return { ok: false, why: 'self' };
  try {
    const already = await db.doc(`players/${me}/friends/${target.uid}`).get();
    if (already.exists) return { ok: false, why: 'already' };
    // 상대가 **나에게 이미 보냈으면** 신청 대신 바로 수락한다 (서로 보내고 둘 다 기다리는 일 방지)
    const cross = await db.doc(`players/${me}/reqIn/${target.uid}`).get();
    if (cross.exists) return friendAccept(me, target.uid);

    const b = db.batch();
    b.set(db.doc(`players/${target.uid}/reqIn/${me}`), { at: FieldValue.serverTimestamp() });
    b.set(db.doc(`players/${me}/reqOut/${target.uid}`), { at: FieldValue.serverTimestamp() });
    await b.commit();
    return { ok: true, sent: pub(target.uid, target) };
  } catch (e){
    fail('warn', 'friend', '친구 기능 실패 (신청)', e, `계정 ${me}`);
    return { ok: false, why: 'err' };
  }
}

/** 수락. **양쪽 friends 에 같이 넣고 신청 기록은 지운다** */
export async function friendAccept(me, from){
  if (!db) return { ok: false, off: true };
  try {
    const req = await db.doc(`players/${me}/reqIn/${from}`).get();
    if (!req.exists) return { ok: false, why: 'none' };
    const b = db.batch();
    b.set(db.doc(`players/${me}/friends/${from}`), { at: FieldValue.serverTimestamp() });
    b.set(db.doc(`players/${from}/friends/${me}`), { at: FieldValue.serverTimestamp() });
    b.delete(db.doc(`players/${me}/reqIn/${from}`));
    b.delete(db.doc(`players/${from}/reqOut/${me}`));
    await b.commit();
    return { ok: true };
  } catch (e){
    fail('warn', 'friend', '친구 기능 실패 (수락)', e, `계정 ${me}`);
    return { ok: false, why: 'err' };
  }
}

/** 거절 — 신청 기록만 지운다 */
export async function friendReject(me, from){
  if (!db) return { ok: false, off: true };
  try {
    const b = db.batch();
    b.delete(db.doc(`players/${me}/reqIn/${from}`));
    b.delete(db.doc(`players/${from}/reqOut/${me}`));
    await b.commit();
    return { ok: true };
  } catch (e){ fail('warn', 'friend', '친구 기능 실패', e, `계정 ${me}`); return { ok: false, why: 'err' }; }
}

/** 친구 끊기 — **양쪽에서 지운다.** 한쪽만 지우면 상대 목록엔 내가 남는다 */
export async function friendRemove(me, other){
  if (!db) return { ok: false, off: true };
  try {
    const b = db.batch();
    b.delete(db.doc(`players/${me}/friends/${other}`));
    b.delete(db.doc(`players/${other}/friends/${me}`));
    await b.commit();
    return { ok: true };
  } catch (e){ fail('warn', 'friend', '친구 기능 실패', e, `계정 ${me}`); return { ok: false, why: 'err' }; }
}

/** 친구 목록 + 받은 신청 + 보낸 신청.
 *  이름·점수는 각자의 `players` 문서에서 가져온다 (한 번에 읽는다) */
export async function friendList(me){
  if (!db) return null;
  try {
    const [fr, rin, rout] = await Promise.all([
      db.collection(`players/${me}/friends`).limit(200).get(),
      db.collection(`players/${me}/reqIn`).limit(100).get(),
      db.collection(`players/${me}/reqOut`).limit(100).get()
    ]);
    const ids = [...new Set([...fr.docs, ...rin.docs, ...rout.docs].map(d => d.id))];
    const info = new Map();
    // `getAll` 은 한 번에 읽는다 — 하나씩 읽으면 친구 수만큼 왕복이 생긴다
    if (ids.length){
      const docs = await db.getAll(...ids.map(id => db.doc('players/' + id)));
      docs.forEach((d, i) => info.set(ids[i], d.exists ? d.data() : null));
    }
    const map = ds => ds.docs.map(d => pub(d.id, info.get(d.id)));
    return { friends: map(fr), reqIn: map(rin), reqOut: map(rout) };
  } catch (e){
    fail('warn', 'friend', '친구 기능 실패 (목록)', e, `계정 ${me}`);
    return null;
  }
}

// ── 티켓 ────────────────────────────────────────────────────────────
// **기기에 두면 저장소를 고쳐 무한히 놀 수 있다.** 광고로 티켓을 파는 이상
// 이 값은 반드시 서버가 쥐고 있어야 한다.
//
// `src/state/tickets.js` 와 **같은 규칙**이어야 한다 (한쪽만 고치면 화면과 실제가 어긋난다):
//   5장까지 · 10분에 1장 · 꽉 차 있으면 시계를 지금으로 당긴다 · 개인전은 하루 3판
export const TICKET_MAX = 5;
export const SOC_MAX = 3;      // [stated] 축구 전용 티켓 — 하루 3장, 일반 티켓과 별개 주머니
export const REGEN_MS = 10 * 60 * 1000;
export const FFA_MAX = 3;
const dayKey = () => new Date().toISOString().slice(0, 10);

/** 지난 시간만큼 채운 값을 돌려준다 (문서를 고치지는 않는다).
 *
 *  [stated] **새 계정이 티켓 0장으로 시작했다.** 앱이 닉네임·색을 저장하며 플레이어 문서를
 *  먼저 만드는데, 거기엔 티켓 항목이 없다. 문서가 "있으니" 기본값(가득)을 안 쓰고
 *  없는 `tk` 를 `| 0` 으로 **0 으로 읽었다.** 충전 기준 시각(`at`)도 없어 매번 "지금"이 돼
 *  **영영 차지도 않았다.** → 항목이 없으면 0 이 아니라 **처음 값(가득)** 으로 본다.
 *  (점수는 `?? 1000` 으로 이미 그렇게 읽고 있었다) */
/** 오늘 남은 축구 티켓. 날이 바뀌면 **기본 3장까지 채워 준다** —
 *  [stated] 코인으로 산 티켓은 기본 장수 위에 얹으므로, 자정에 3장으로 **깎으면 안 된다**.
 *  그래서 `= SOC_MAX` 가 아니라 `max(SOC_MAX, 들고 있던 수)` 다 */
export function socOf(v, today = dayKey()){
  const had = (v && v.soc | 0) || 0;
  return (v && v.socDay === today) ? Math.max(0, had) : Math.max(SOC_MAX, had);
}

export function grown(v, now){
  // [stated] **코인으로 산 티켓은 기본 5장 위에 얹는다** — 돈을 낸 것이라 깎지 않는다.
  // 그래서 위쪽 한계를 두지 않는다. **시간 충전은 기본 5장까지만** 하고,
  // 5장 이상 들고 있으면 시계는 멈춰 있다 (다 써서 5장 밑으로 내려가면 다시 돈다)
  let tk = (v && typeof v.tk === 'number') ? Math.max(0, v.tk | 0) : TICKET_MAX;
  let at = (v && typeof v.at === 'number' && isFinite(v.at)) ? v.at : now;
  let ffa = (v && typeof v.ffa === 'number') ? Math.max(0, Math.min(FFA_MAX, v.ffa | 0)) : FFA_MAX;
  const day = (v && v.day) || '';
  // **꽉 차 있으면 시계를 지금으로 당긴다** — 안 그러면 오래 쉬었다 한 장 쓰는 순간
  // 여러 장이 한꺼번에 들어온다
  if (tk >= TICKET_MAX) at = now;
  else {
    const gained = Math.floor((now - at) / REGEN_MS);
    if (gained > 0){ tk = Math.min(TICKET_MAX, tk + gained); at += gained * REGEN_MS; }
  }
  const today = dayKey();
  if (day !== today) ffa = FFA_MAX;          // 자정에 개인전만 초기화
  return { tk, at, ffa, day: today };
}

/** 지금 상태 (충전 반영). 문서가 없으면 가득 찬 것으로 본다 */
export async function readTickets(uid){
  if (!db || !uid) return null;
  try {
    const d = await db.doc('players/' + uid).get();
    const now = Date.now();
    const v = d.exists ? d.data() : null;
    const g = grown(v || { tk: TICKET_MAX, at: now, ffa: FFA_MAX, day: dayKey() }, now);
    // 축구 티켓도 같이 준다 — 코인으로 사면 기본 3장 위에 얹히므로
    // 화면이 서버 값을 안 받으면 **산 게 안 보인다**
    return { ...g, soc: socOf(v || {}), max: TICKET_MAX, ffaMax: FFA_MAX, socMax: SOC_MAX, ad: adLeftOf(v) };
  } catch (e){
    fail('warn', 'tkread', '티켓 읽기 실패', e, `계정 ${uid}`);
    return null;
  }
}

// ── [stated] 광고 보고 티켓 받기 ─────────────────────────────────────
// 하루 최대 5번(일반·축구 합쳐서), 개인전 판수 풀기는 그중 3번까지. 날짜는 다른 하루 값과 같이 UTC
// (= 한국 아침 9시에 바뀐다). `ad` 칸은 서버만 쓴다 — 보안 규칙의 클라 쓰기 목록에 없다
function adOf(v, today = dayKey()){
  const a = v && v.ad;
  return (a && a.day === today) ? { day: today, n: a.n | 0, ffa: a.ffa | 0 } : { day: today, n: 0, ffa: 0 };
}
export function adLeftOf(v, today = dayKey()){
  const a = adOf(v, today);
  return { day: today, left: Math.max(0, AD_DAY_MAX - a.n), ffaLeft: Math.max(0, AD_FFA_MAX - a.ffa) };
}
/**
 * 광고를 끝까지 봤다 → 그 모드 티켓 한 장. `kind`:
 *   'tk'  일반 티켓 (총격전·칼전)
 *   'soc' 축구 티켓
 *   'ffa' 개인전 — **할 수 있는 판수(티켓·하루 판수 중 적은 쪽)를 한 판 늘린다**:
 *         적은 쪽(같으면 둘 다)에 +1. 하루 판수를 늘리는 건 하루 3번까지
 * [stated] **꽉 차 있지만 않으면 받는다** — "티켓이 4개인 경우에 광고 보면 5개로 되어야지".
 * 한 장씩, **기본 상한까지만** (일반 5 · 축구 3 · 개인전 3판). 코인으로 사서 상한 위에 있으면 못 받는다.
 * 꽉 찼는데 오면(고친 클라·화면이 늦게 갱신됨) 안 주고 지금 값만 돌려준다(`full`)
 */
/** 광고 한 편 보상을 문서 값 `v` 에 계산한다 (쓰지는 않는다) — 바로 받기(`adReward`)와
 *  AdMob 서버 확인(`adSsvGrant`)이 **같은 규칙**을 쓰게 한 곳에 둔다.
 *  돌려주는 값: `{ res, patch }` — `patch` 가 null 이면 줄 게 없다(상한·꽉 참) */
function adGrantIn(v, k, now = Date.now(), today = dayKey()){
  const a = adOf(v, today);
  const g = grown(v, now);                      // 항목이 없으면 처음 값(가득)으로 본다
  let soc = socOf(v, today);
  const state = () => ({ ...g, soc, ad: adLeftOf({ ad: a }, today) });
  // [stated] **출석 광고 — 그날 출석 보상을 한 번 더** (하루 한 번, 2026-12-06).
  // 티켓 광고의 하루 5번과 **따로** 센다 (출석에 하루 한 번이라 저절로 묶인다)
  if (k === 'att'){
    const at = attOf(v);
    const base = { ...state(), total: v.coin | 0, att: at };
    if (!at.done) return { res: { ok: false, why: 'noAtt', ...base }, patch: null };
    if (at.ad) return { res: { ok: false, why: 'full', ...base }, patch: null };
    const coin = attReward(at.n), coinNow = (v.coin | 0) + coin;
    const att = { m: at.m, n: at.n, last: at.last, ad: true };
    return { res: { ok: true, kind: k, ...state(), coin, total: coinNow, att: { ...at, ad: true } },
             patch: { coin: coinNow, att } };
  }
  if (a.n >= AD_DAY_MAX) return { res: { ok: false, why: 'capped', ...state() }, patch: null };
  const patch = {};
  if (k === 'soc'){
    if (soc >= SOC_MAX) return { res: { ok: false, why: 'full', ...state() }, patch: null };
    soc += 1; patch.soc = soc; patch.socDay = today;
  } else if (k === 'ffa'){
    // 개인전은 한 판에 티켓과 하루 판수를 **둘 다** 쓴다 → 적은 쪽이 실제 할 수 있는 판수
    if (Math.min(g.tk, g.ffa) >= Math.min(TICKET_MAX, FFA_MAX)) return { res: { ok: false, why: 'full', ...state() }, patch: null };
    const upFfa = g.ffa < FFA_MAX && g.ffa <= g.tk;
    const upTk = g.tk < TICKET_MAX && g.tk <= g.ffa;
    if (upFfa && a.ffa >= AD_FFA_MAX) return { res: { ok: false, why: 'ffaCapped', ...state() }, patch: null };
    if (upFfa){ g.ffa += 1; a.ffa += 1; }
    if (upTk) g.tk += 1;
    Object.assign(patch, { tk: g.tk, at: g.at, ffa: g.ffa, day: g.day });
  } else {
    if (g.tk >= TICKET_MAX) return { res: { ok: false, why: 'full', ...state() }, patch: null };
    // 시간 충전 시계(`at`)는 그대로 — 4→5 로 차면 충전이 멈추고, 그 밑이면 하던 대로 계속 센다
    g.tk += 1;
    Object.assign(patch, { tk: g.tk, at: g.at, ffa: g.ffa, day: g.day });
  }
  a.n += 1;
  patch.ad = { day: a.day, n: a.n, ffa: a.ffa };
  return { res: { ok: true, kind: k, ...state() }, patch };
}

/** 광고 보상 종류 — 일반·축구·개인전 티켓, 그리고 출석 한 번 더 */
const AD_KINDS = ['tk', 'soc', 'ffa', 'att'];
export async function adReward(uid, kind){
  const k = AD_KINDS.includes(kind) ? kind : null;
  if (!isOn() || !uid || !k) return { ok: false, why: 'bad' };
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const { res, patch } = adGrantIn(v, k);
      if (patch) tx.set(ref, patch, whole(patch));
      return res;
    });
  } catch (e){
    fail('urgent', 'ad', '광고 보상을 못 줌 — 광고를 끝까지 봤는데 티켓이 안 들어감', e, `계정 ${uid} · 종류 ${kind}\n손으로 티켓 1장을 넣어 주면 된다.`);
    return { ok: false, why: 'err' };
  }
}

// ── [stated] 광고 보상을 AdMob 서버 확인(SSV)으로만 준다 (2026-11-01 출시 전 검증) ──────────
// 예전엔 앱이 "광고 다 봤다" 고 하면 그 말을 믿고 티켓을 줬다 — 고친 앱이나 직접 보낸 요청이면
// 광고를 안 보고도 받았다(하루 5장까지). 이제 AdMob 이 서버로 직접 알려 준 것(서명 확인)만 준다.
//  - 앱은 광고를 띄울 때 계정(`user_id`)과 '이 광고 한 편의 번호'(`custom_data` = 종류.번호)를 싣는다
//  - AdMob 이 `/admob-ssv` 로 알려 오면 여기서 그 번호로 기록하며 준다(같은 알림이 또 와도 한 번만)
//  - 앱은 광고가 끝나면 그 번호로 "받았나" 를 묻는다(`adClaim`). 아직이면 'wait' — 잠시 뒤 다시 묻는다
//  - **광고 제거를 산 사람**은 광고가 없으니 이 확인 없이 바로 받는다(서버가 산 기록을 본다)
const AD_TX_KEEP = 40;      // 같은 알림(재시도)을 걸러 내려고 기억해 두는 최근 거래 번호 수
const AD_GOT_KEEP = 12;     // 앱이 물어볼 최근 광고 번호 수

/** AdMob 이 서명해서 알려 온 광고 한 편 보상. `txId` 는 AdMob 거래 번호(같은 알림이 다시 와도 한 번만) */
export async function adSsvGrant(uid, kind, nonce, txId){
  const k = AD_KINDS.includes(kind) ? kind : null;
  const n = String(nonce || '').slice(0, 40), t = String(txId || '').slice(0, 120);
  if (!isOn() || !uid || !k || !n || !t) return { ok: false, why: 'bad' };
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const seen = Array.isArray(v.adTx) ? v.adTx : [];
      if (seen.includes(t)) return { ok: true, dup: true };
      const { res, patch } = adGrantIn(v, k);
      const got = v.adGot && typeof v.adGot === 'object' ? { ...v.adGot } : {};
      got[n] = { ok: !!res.ok, why: res.why || '', at: Date.now() };
      const keep = Object.entries(got).sort((x, y) => (y[1].at | 0) - (x[1].at | 0)).slice(0, AD_GOT_KEEP);
      const out = { ...(patch || {}), adTx: [...seen, t].slice(-AD_TX_KEEP), adGot: Object.fromEntries(keep) };
      tx.set(ref, out, whole(out));
      return res;
    });
  } catch (e){
    fail('urgent', 'adssv', '광고 보상을 못 줌 (AdMob 확인) — AdMob 이 다시 보낸다', e, `계정 ${uid} · 종류 ${kind}`);
    throw e;                                    // 실패로 답해야 AdMob 이 다시 보낸다
  }
}

/**
 * 앱이 광고를 다 보고 묻는다 — "이 번호(`nonce`) 보상 받았나".
 * `ssv` 가 꺼져 있으면(아직 AdMob 설정 전) 예전처럼 바로 준다. 켜져 있으면 AdMob 알림이 온 것만:
 * 왔으면 그 결과, 아직이면 `{ ok:false, why:'wait' }`. **광고 제거를 산 사람은 언제나 바로** 준다
 */
export async function adClaim(uid, kind, nonce, ssv){
  const k = AD_KINDS.includes(kind) ? kind : null;
  if (!isOn() || !uid || !k) return { ok: false, why: 'bad' };
  if (!ssv) return adReward(uid, k);
  try {
    const v = FAKE ? fakeDoc(uid) : await db.doc('players/' + uid).get().then(d => (d.exists ? d.data() : {}));
    if (v.noads) return adReward(uid, k);
    const n = String(nonce || '').slice(0, 40);
    const got = n && v.adGot && v.adGot[n];
    const now = Date.now(), today = dayKey();
    const state = { ...grown(v, now), soc: socOf(v, today), ad: adLeftOf(v, today), total: v.coin | 0, att: attOf(v) };
    if (!got) return { ok: false, why: 'wait', ...state };
    return { ok: !!got.ok, why: got.why || undefined, kind: k, ...state };
  } catch (e){
    fail('warn', 'adclaim', '광고 보상 확인 실패', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

/** 한 판 값을 깎는다. **트랜잭션이어야 한다** — 탭 두 개로 동시에 들어가면
 *  둘 다 "남아 있다"를 보고 한 장으로 두 판을 한다.
 *  개인전은 티켓과 하루 횟수를 **둘 다** 깎는다 */
/**
 * [stated] **축구는 전용 티켓(하루 3장)이라 일반 티켓을 건드리면 안 된다.**
 * 서버에 축구 티켓 개념이 없어서 축구 판에도 일반 티켓을 깎았고,
 * 클라가 축구 티켓을 따로 깎아 **둘 다 빠졌다**.
 */
/** [stated] **빠른 매칭에 들어가기 전에 티켓이 있는지** (2026-11-01) — 깎지는 않는다(VS 화면 뒤에 깎는다).
 *  축구는 축구 티켓, 개인전은 티켓 + 하루 판수, 나머지는 티켓. 돌려주는 값 `{ ok }` 또는 `{ ok:false, why }`
 *  ('noTicket' 'noFfa' 'noSoccer'). **읽기 실패는 막지 않는다**(우리 쪽 문제로 정상 사용자를 막지 않게) */
/** `held` = 이 계정이 다른 기기에서 **아직 안 낸** 자리 수 { tk, ffa, soc } (index.js `heldOf`) — 그만큼 빼고 본다.
 *  저장된 티켓은 있는데 그 자리들 때문에 모자라면 `busy` (다른 기기에서 쓰는 중) */
export async function canQueue(uid, { ffa = false, soccer = false, kind = '', held = null } = {}){
  if (!isOn() || !uid) return { ok: true };
  try {
    const v = FAKE ? fakeDoc(uid) : await db.doc('players/' + uid).get().then(d => (d.exists ? d.data() : null));
    if (!FAKE) ixPut(uid, v);                // 통째로 읽은 김에 선수 색인을 바로잡는다
    // [stated] **매칭용 점수도 여기서 같이 준다** (2026-11-02) — 예전엔 들여보낸 뒤 같은 문서를 한 번 더 읽었다
    const sc = kind ? { score: scoreFor(v || {}, kind) } : {};
    const now = Date.now(), today = dayKey();
    const h = held || { tk: 0, ffa: 0, soc: 0 };
    if (soccer){
      const soc = socOf(v || {}, today);
      if (soc <= 0) return { ok: false, why: 'noSoccer' };
      return soc - (h.soc | 0) > 0 ? { ok: true, ...sc } : { ok: false, why: 'busy' };
    }
    const g = grown(v || { tk: TICKET_MAX, at: now, ffa: FFA_MAX, day: today }, now);
    if (g.tk <= 0) return { ok: false, why: 'noTicket' };
    if (ffa && g.ffa <= 0) return { ok: false, why: 'noFfa' };
    if (g.tk - (h.tk | 0) <= 0 || (ffa && g.ffa - (h.ffa | 0) <= 0)) return { ok: false, why: 'busy' };
    return { ok: true, ...sc };
  } catch (e){
    fail('warn', 'tkcheck', '빠른 매칭 전 티켓 확인 실패 — 이번엔 막지 않고 들여보냄', e, `계정 ${uid}`);
    return { ok: true };
  }
}

export async function spendSoccer(uid){
  if (!isOn() || !uid) return { ok: false, off: true };
  try {
    // `withDoc` 은 **가짜 저장소에서도 돈다** — 여기가 안 돌면 "축구 티켓을 쓰고 나서
    // 코인으로 다시 산다" 를 검사가 확인할 수 없다 (일반 티켓과 같은 이유)
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const today = dayKey();
      const soc = socOf(v, today);                  // 날짜가 바뀌면 기본 3장까지 채워진다
      if (soc <= 0) return { ok: false, why: 'noSoccer' };
      tx.set(ref, { soc: soc - 1, socDay: today }, { merge: true });
      return { ok: true, soc: soc - 1 };
    });
  } catch (e){
    fail('warn', 'spend', '티켓을 못 뺌 (그 판은 공짜로 함)', e, `계정 ${uid} · 축구`);
    return { ok: false, why: 'err' };
  }
}

export async function spendTicket(uid, ffa){
  if (!isOn() || !uid) return { ok: false, off: true };
  try {
    // **검사용 가짜 저장소에서도 돌아야 한다** — 여기가 안 돌면 "티켓을 쓰고 나서
    // 코인으로 다시 산다" 를 실제로 확인할 수 없다. 규칙은 아래 진짜 길과 같다
    if (FAKE){
      return await withDoc(uid, async tx => {
        const d = await tx.get(null);
        const now = Date.now();
        const g = grown(d.data() || { tk: TICKET_MAX, at: now, ffa: FFA_MAX, day: dayKey() }, now);
        if (g.tk <= 0) return { ok: false, why: 'noTicket', ...g };
        if (ffa && g.ffa <= 0) return { ok: false, why: 'noFfa', ...g };
        const next = { tk: g.tk - 1, at: g.at, ffa: ffa ? g.ffa - 1 : g.ffa, day: g.day };
        if (g.tk >= TICKET_MAX) next.at = now;
        tx.set(null, next, { merge: true });
        return { ok: true, ...next };
      });
    }
    return await db.runTransaction(async tx => {
      const ref = db.doc('players/' + uid);
      const d = await tx.get(ref);
      const now = Date.now();
      const g = grown(d.exists ? d.data() : { tk: TICKET_MAX, at: now, ffa: FFA_MAX, day: dayKey() }, now);
      if (g.tk <= 0) return { ok: false, why: 'noTicket', ...g };
      if (ffa && g.ffa <= 0) return { ok: false, why: 'noFfa', ...g };
      const next = { tk: g.tk - 1, at: g.at, ffa: ffa ? g.ffa - 1 : g.ffa, day: g.day };
      // 꽉 찬 상태에서 한 장 쓰면 그때부터 시계가 간다
      if (g.tk >= TICKET_MAX) next.at = now;
      tx.set(ref, next, { merge: true });
      return { ok: true, ...next };
    });
  } catch (e){
    fail('warn', 'spend', '티켓을 못 뺌 (그 판은 공짜로 함)', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

// ── 방 초대 ──────────────────────────────────────────────────────────
// [stated] 친구 목록에서 방으로 초대한다.
//
// **소켓으로 밀어 넣지 않는다.** 클라는 PVP 에 들어갈 때만 소켓을 여는데,
// 초대를 받을 사람은 보통 홈 화면에 있어서 소켓이 없다.
// 그래서 상대 문서 밑에 적어두고, 받는 쪽이 **앱을 켜 둔 동안 지켜보다가** 집는다.
//
//   players/{받는이}/invites/{보낸이}  = { code, n, melee, ffa, nick, at }
//
// 보낸 사람 기준으로 한 칸만 쓴다 — 같은 사람이 여러 번 눌러도 쌓이지 않는다.
const INVITE_TTL_MS = 5 * 60 * 1000;   // 5분 지난 초대는 안 보여준다

/** 초대 보내기. **친구인지 확인하고** 보낸다 — 아무나 초대를 꽂을 수 있으면 스팸이 된다 */
export async function friendInvite(me, to, room){
  if (!db) return { ok: false, off: true };
  if (!to || to === me) return { ok: false, why: 'none' };
  try {
    const ok = await db.doc(`players/${me}/friends/${to}`).get();
    if (!ok.exists) return { ok: false, why: 'notfriend' };
    const mine = await db.doc('players/' + me).get();
    await db.doc(`players/${to}/invites/${me}`).set({
      code: String(room.code || '').slice(0, 8),
      n: room.n | 0, melee: !!room.melee, ffa: !!room.ffa,
      nick: (mine.exists && mine.data().nick) || '',
      at: Date.now()                       // 만료를 클라에서 바로 재려고 보통 숫자로 둔다
    });
    return { ok: true };
  } catch (e){
    fail('warn', 'friend', '친구 기능 실패 (방 초대)', e, `계정 ${me}`);
    return { ok: false, why: 'err' };
  }
}

/** 초대 지우기 (입장했거나 무시했을 때) */
export async function inviteClear(me, from){
  if (!db) return { ok: false, off: true };
  try { await db.doc(`players/${me}/invites/${from}`).delete(); return { ok: true }; }
  catch (e){ fail('warn', 'friend', '친구 기능 실패 (초대 지우기)', e, `계정 ${me}`); return { ok: false, why: 'err' }; }
}

/** 나에게 온 초대. **오래된 건 걸러서** 준다 */
export async function invitesFor(me){
  if (!db) return null;
  try {
    const q = await db.collection(`players/${me}/invites`).limit(20).get();
    const now = Date.now();
    return q.docs
      .map(d => ({ from: d.id, ...d.data() }))
      .filter(v => now - (v.at || 0) < INVITE_TTL_MS);
  } catch (e){ fail('warn', 'friend', '친구 기능 실패 (받은 초대)', e, `계정 ${me}`); return null; }
}

/** [stated] **계정 삭제** (구글 플레이 정책: 앱 안에서 계정과 기록을 지울 수 있어야 한다).
 *  지우는 것:
 *   - 내 문서 `players/{uid}` (점수·전적·티켓·코인·퀘스트·우편함·스킨·AI 진행·이름·색)
 *   - 내 친구·받은 신청·보낸 신청·받은 초대 (하위 문서는 문서를 지워도 남으므로 하나씩)
 *   - **남의 문서에 남은 나** — 친구의 친구 목록·내가 보낸 초대, 신청 주고받은 상대 쪽 기록
 *   - 닉네임 선점표 (내 것일 때만)
 *   - 로그인 계정 (Firebase 인증)
 *  순위표는 15초 안에 다시 만들어져 이름이 빠진다 */
export async function deleteAccount(uid){
  if (!uid) return { ok: false };
  gone.set(uid, Date.now());           // 지우는 동안·지운 뒤 날아오는 요청이 문서를 다시 만들지 않게
  if (FAKE){
    FAKE.delete(uid);
    for (const [k, x] of FAKE_PAYS) if (x.uid === uid) FAKE_PAYS.delete(k);
    return { ok: true };
  }
  if (!db) return { ok: false, off: true };
  try {
    const me = db.doc('players/' + uid);
    const snap = await me.get();
    const v = snap.exists ? snap.data() : {};
    const sub = name => db.collection(`players/${uid}/${name}`).limit(500).get();
    const [fr, rin, rout, inv] = await Promise.all([sub('friends'), sub('reqIn'), sub('reqOut'), sub('invites')]);
    const refs = [];
    for (const d of fr.docs) refs.push(d.ref, db.doc(`players/${d.id}/friends/${uid}`), db.doc(`players/${d.id}/invites/${uid}`));
    for (const d of rin.docs) refs.push(d.ref, db.doc(`players/${d.id}/reqOut/${uid}`));
    for (const d of rout.docs) refs.push(d.ref, db.doc(`players/${d.id}/reqIn/${uid}`));
    for (const d of inv.docs) refs.push(d.ref);
    // [stated] 구매 기록도 지운다 ("남는 것 없음"). 결제 기록은 구글 플레이 주문 관리에 따로 남는다
    const pays = await db.collection('pays').where('uid', '==', uid).limit(500).get();
    for (const d of pays.docs) refs.push(d.ref);
    if (v.nick){
      const nk = db.doc('nicks/' + nickKey(v.nick));
      const n = await nk.get();
      if (n.exists && n.data().uid === uid) refs.push(nk);
    }
    refs.push(me);
    // 한 번에 500개까지 — 넉넉히 나눠 지운다 (없는 문서를 지워도 오류가 아니다)
    for (let i = 0; i < refs.length; i += 400){
      const b = db.batch();
      for (const r of refs.slice(i, i + 400)) b.delete(r);
      await b.commit();
    }
    try { await deleteAuthUser(uid); }
    catch (e){ if (!(e && e.code === 'auth/user-not-found')) throw e; }
    ixDrop(uid);                         // 선수 색인에서도 뺀다 (등수·순위표)
    for (const k of ['gun', 'melee', 'soccer']) queueRanks(k);
    console.log('[store] 계정 삭제', uid.slice(0, 6), `(문서 ${refs.length})`);
    return { ok: true };
  } catch (e){
    fail('urgent', 'delete', '계정 삭제 실패 — 지워 달라는 요청을 못 처리함', e,
      `계정 ${uid}\n앱에서 다시 누르면 다시 시도한다. 계속 실패하면 손으로 지워야 한다 (구글 정책상 요청을 처리해야 함).`);
    gone.delete(uid);                  // 다시 시도할 수 있게
    return { ok: false, why: 'err' };
  }
}

/** [stated] **봇 계정 50개를 구름에 심는다.** 없는 것만 만든다 —
 *  이미 있으면 그동안 쌓인 점수를 덮어쓰면 안 된다 */
export async function seedBots(bots){
  if (!db || !bots || !bots.length) return 0;
  try {
    const refs = bots.map(b => db.doc('players/' + b.uid));
    const snaps = await db.getAll(...refs);
    const batch = db.batch();
    let made = 0;
    snaps.forEach((snap, i) => {
      if (snap.exists) return;                     // 있으면 그대로 둔다
      const b = bots[i];
      batch.set(refs[i], {
        nick: b.nick, bot: true,
        score: b.score, streak: b.streak, record: b.record,
        updatedAt: FieldValue.serverTimestamp()
      });
      made++;
    });
    if (made) await batch.commit();
    snaps.forEach((snap, i) => { if (!snap.exists) ixPut(bots[i].uid, { nick: bots[i].nick, score: bots[i].score, bot: true, record: bots[i].record }); });
    console.log(`[store] 봇 계정 ${made}개 새로 만듦 (전체 ${bots.length})`);
    return made;
  } catch (e){
    fail('warn', 'bots', '봇 계정 심기 실패', e);
    return 0;
  }
}

/** [stated] 매칭되면 **서로의 공개 정보**를 보여준다 — 닉네임·점수·전적.
 *  여러 명을 **한 번에** 읽는다(`getAll`) — 하나씩 읽으면 인원수만큼 왕복이 생긴다 */
/** VS 화면에 보일 칭호 — 사람은 장착한 것(깬 업적일 때만), 봇은 깬 업적 중에서 정해진 하나 */
function titleOfDoc(uid, v){
  const s = achStats(achView(v));
  if (v && v.bot) return botTitle(s, uid);
  return titleOk(s, v && v.title) ? String(v.title) : '';
}
export async function publicOf(uids){
  const list = (uids || []).map(u => String(u || ''));
  const out = list.map(() => null);
  // **검사 전용** — 가짜 저장소도 레벨을 보여 줄 수 있게 (칸이 평평하다)
  if (FAKE) return list.map(u => {
    if (!u) return null;
    const d = FAKE.get(u) || {};
    const rec = d.record || {};
    return { nick: d.nick || '', score: { gun: d.gun ?? 1000, melee: d.melee ?? 1000, soccer: d.soccer ?? 0 },
             streak: {}, record: { gun: rec.gun || null, melee: rec.melee || null, soccer: rec.soccer || null },
             lv: levelOf(xpOfDoc(d)).lv, title: titleOfDoc(u, d) };
  });
  if (!db) return out;
  const want = [...new Set(list.filter(Boolean))];
  if (!want.length) return out;
  try {
    const docs = await db.getAll(...want.map(id => db.doc('players/' + id)));
    const byId = new Map();
    docs.forEach((d, i) => byId.set(want[i], d.exists ? d.data() : null));
    return list.map(u => {
      const v = u ? byId.get(u) : null;
      if (!v) return null;
      const rec = v.record || {};
      return {
        nick: v.nick || '',
        score: v.score || {},
        streak: v.streak || {},
        record: { gun: rec.gun || null, melee: rec.melee || null, soccer: rec.soccer || null },
        lv: levelOf(xpOfDoc(v)).lv,           // [stated] VS 화면에 레벨 (봇은 전적으로)
        title: titleOfDoc(u, v)               // [stated] VS 화면에 칭호 (2026-12-06)
      };
    });
  } catch (e){
    fail('warn', 'public', 'VS 화면 정보 읽기 실패', e);
    return out;
  }
}

// [stated] **사용자가 늘어도 버티게** — 판이 끝날 때마다 상위 30명을 다시 읽으면
// 분당 판이 100개일 때 읽기 3,000회가 된다. 목록은 그렇게 자주 안 바뀌므로
// **종목별로 모아 두었다가 15초에 한 번만** 만든다 (그 사이 판이 몇이든 한 번)
const rankWait = new Map();          // kind → 예약된 타이머
// [stated] **상위 30명이 바뀔 수 없는 판이면 다시 만들지 않는다** (2026-10-19 — DB 비용 줄이기).
// 다시 만들 때마다 읽기 30회인데, 판 대부분은 상위 30명과 상관이 없다.
// 마지막으로 만든 목록의 **사람들과 30등 점수**를 기억해 두고, 이번 판 결과 중
//  - 목록에 있던 사람이 있거나 (내려갔을 수도 있다)
//  - 새 점수가 30등 점수 이상이거나 (들어올 수 있다)
//  - 목록이 아직 30명이 안 되면
// 그때만 만든다. 서버가 막 켜져 목록을 모르면 만든다. `rows` 없이 부르면(계정 삭제·이름 바꿈) 늘 만든다
const rankTop = new Map();           // kind → { ids:Set, cut:30등 점수(30명 미만이면 -1) }
// [stated] **마지막으로 만든 목록을 서버도 들고 있다** (2026-11-02) — `/rank` 가 내 등수와 같이 내려준다.
// 앱은 그걸 쓰고, 서버가 안 받을 때만 예전처럼 `ranks/{종목}` 문서를 직접 읽는다(읽기 1회)
const rankList = new Map();          // kind → [{ rank, nick, score }]
export const rankListOf = kind => rankList.get(kind) || null;
/** 예약했으면(또는 이미 예약돼 있으면) true, 상위 30명과 상관없어 건너뛰면 false */
export function queueRanks(kind = 'gun', rows = null){
  if (rankWait.has(kind)) return true;    // 이미 예약돼 있으면 그대로 둔다
  const top = rankTop.get(kind);
  if (rows && top && !rows.some(r => top.ids.has(r.uid) || (r.score | 0) >= top.cut)) return false;
  rankWait.set(kind, setTimeout(() => {
    rankWait.delete(kind);
    buildRanks(kind).catch(() => {});
  }, 15000));
  return true;
}
/** 이 사람이 어느 순위표(상위 30명)에 있으면 그 표를 다시 만든다 — 이름이 바뀌었을 때 */
export function requeueRanksOf(uid){
  for (const [k, top] of rankTop) if (top.ids.has(uid)) queueRanks(k);
}
/** **검사 전용** */
export const __rankTop = kind => rankTop.get(kind) || null;
/** **검사 전용** — 예약과 기억한 목록을 비운다 */
export const __rankReset = () => { for (const t of rankWait.values()) clearTimeout(t); rankWait.clear(); rankTop.clear(); rankList.clear(); };

/** 순위표를 한 덩어리로 저장한다. [stated] 상위 **30명**.
 *  **문서 하나에 모아둔다** — 볼 때마다 30명을 각각 읽으면 읽기 할당량이 금방 닳는다.
 *  한 덩어리면 몇 명을 담든 조회 1회라, 인원을 늘려도 비용은 그대로다 */
export async function buildRanks(kind = 'gun', top = 30){
  if (!db) return false;
  try {
    let ids, list;
    if (IX.ready){
      // [stated] **선수 색인이 있으면 메모리에서 뽑는다** (2026-11-02) — 읽기 30회 → 0회.
      // 점수 높은 순, 같은 점수는 문서 이름 내림차순(파이어스토어가 내림차순 정렬 뒤에 붙이는 순서와 같게)
      const best = [];
      for (const [uid, v] of IX.map){
        const sc = v.score[kind];
        if (sc === undefined) continue;
        if (best.length === top){
          const last = best[top - 1];
          if (sc < last.sc || (sc === last.sc && uid < last.uid)) continue;
        }
        let i = best.length;
        while (i > 0 && (best[i - 1].sc < sc || (best[i - 1].sc === sc && best[i - 1].uid < uid))) i--;
        best.splice(i, 0, { uid, sc, nick: v.nick, xp: v.xp | 0 });
        if (best.length > top) best.pop();
      }
      ids = best.map(x => x.uid);
      // [stated] 순위표 줄마다 레벨 (2026-12-06)
      list = best.map((x, i) => ({ rank: i + 1, nick: x.nick || '', score: x.sc | 0, lv: levelOf(x.xp).lv }));
    } else {
      const q = await db.collection('players')
        .orderBy('score.' + kind, 'desc').limit(top).get();
      ids = q.docs.map(d => d.id);
      list = q.docs.map((d, i) => {
        const v = d.data();
        return { rank: i + 1, nick: v.nick || '', score: (v.score && v.score[kind]) | 0, lv: levelOf(xpOfDoc(v)).lv };
      });
    }
    await db.doc('ranks/' + kind).set({ list, at: FieldValue.serverTimestamp() });
    rankTop.set(kind, { ids: new Set(ids), cut: list.length >= top ? list[list.length - 1].score : -1 });
    rankList.set(kind, list);
    return true;
  } catch (e){
    fail('warn', 'ranks', `순위표 갱신 실패 (${kind})`, e);
    return false;
  }
}

// ══ 코인 · 퀘스트 · 우편함 ═══════════════════════════════════════
// [stated] 퀘스트로 코인을 모아 스킨을 산다.
//
// **전부 서버가 쥔다.** 기기에 두면 저장을 고쳐서 무한이 된다.
// 보안 규칙이 클라 쓰기를 목록(`nick·tk·at·ffa·day·updatedAt`)으로 막고 있어서
// `coin`·`qd`·`qw`·`qm`·`mail`·`own` 은 클라가 손댈 수 없다 — 규칙은 안 고쳐도 된다.
import {
  PAY, PERIODS, questsOf, keyOf, monthKey, emptyPeriod, doneOf, allDone,
  claimable, bump as qbump, SKIN_COST, SKIN_FIRST_OFF, TICKET_COST,
  BUY_TK_MAX, BUY_SOC_MAX, PLAY_DAY_MAX, countsOf as questCounts, matchCoin, aiStagePay,
  AD_DAY_MAX, AD_FFA_MAX, TICKET_HOLD
} from '../src/state/quests.js';
import { XP_QUEST, matchXp, xpOfDoc, levelOf, levelReward, attReward, attDays } from '../src/state/level.js';
import { achStats, titleOk, botTitle } from '../src/state/achieve.js';

// **검사 전용** — `E2E_FAKE_STORE=1` 이면 파이어스토어 없이 같은 코드를 돌린다.
// 트랜잭션 흉내: 문서를 꺼내 주고, 쓰면 합쳐 넣는다 (한 번에 한 사람만 쓰므로 충분하다)
//
// **합치는 방식을 진짜 파이어스토어와 똑같이 한다.** 예전엔 겉만 합쳐서(`{...a, ...b}`)
// 진짜에선 생기는 버그가 검사에선 안 보였다: `{ merge: true }` 는 **안쪽 칸까지 합쳐서**
// 새 날의 퀘스트 칸(`qd`)을 써도 **어제 진행도(`qd.v` 의 다른 칸)가 남았다** — 어제 다 깬 퀘스트가
// 오늘도 깬 걸로 보이고 또 받아졌다.
//   옵션 없음        문서를 통째로 바꾼다
//   merge: true      안쪽 객체까지 칸 단위로 합친다. **빈 객체({})는 통째로 비운다**(진짜와 같다)
//   mergeFields: [.] 적은 칸만 **통째로** 바꾼다
const fakeDoc = uid => (FAKE.get(uid) || {});
const plain = x => !!x && typeof x === 'object' && !Array.isArray(x);
function deepMerge(dst, src){
  const out = { ...dst };
  for (const [k, val] of Object.entries(src)){
    out[k] = plain(val) && Object.keys(val).length ? deepMerge(plain(dst[k]) ? dst[k] : {}, val)
                                                   : structuredClone(val);
  }
  return out;
}
function fakeSet(uid, patch, opt){
  const cur = fakeDoc(uid);
  if (opt && Array.isArray(opt.mergeFields)){
    const next = { ...cur };
    for (const f of opt.mergeFields) next[f] = structuredClone(patch[f]);
    FAKE.set(uid, next);
  } else if (opt && opt.merge){
    FAKE.set(uid, deepMerge(cur, patch));
  } else {
    FAKE.set(uid, structuredClone(patch));
  }
}
// [stated] **기간이 바뀌면 퀘스트 칸을 통째로 갈아야 한다** — `merge: true` 로 쓰면 어제 진행도가 섞인다.
// 그래서 퀘스트 칸을 쓰는 곳은 **적은 칸만 통째로 바꾸는** `mergeFields` 로 쓴다
const whole = patch => ({ mergeFields: Object.keys(patch) });
async function withDoc(uid, fn){
  if (FAKE){
    const v = fakeDoc(uid);
    let out;
    const tx = { get: async () => ({ exists: true, data: () => v }),
                 set: (_r, patch, opt) => fakeSet(uid, patch, opt) };
    out = await fn(tx, { doc: () => null });
    return out;
  }
  return db.runTransaction(tx => fn(tx, db));
}

// ── [stated] 업적·칭호 (2026-12-06) ─────────────────────────────
/** 트랜잭션 안에서 업적 카운터를 더한 `ach` 칸 전체 (읽은 값 + 더할 값 — 칸을 통째로 쓴다) */
function achAdd(v, add){
  const cur = (v && v.ach && typeof v.ach === 'object') ? v.ach : {};
  const c = { ...(cur.c || {}) };
  for (const [k, n] of Object.entries(add)) c[k] = (c[k] | 0) + (n | 0);
  return { ...cur, c };
}
/** 앱에 보내는 업적 — `{ s: 통계, title: 장착한 칭호(못 쓰게 됐으면 '') }` */
function achOf(v){
  const s = achStats(achView(v));
  return { s, title: titleOk(s, v && v.title) ? String(v.title) : '' };
}
/** [stated] **칭호 장착** — 깬 업적의 칭호만. 빈 값이면 벗는다. 장착은 서버가 쥔다(VS 화면에 상대에게도 보인다) */
export async function setTitle(uid, id = ''){
  if (!isOn() || !uid) return { ok: false, why: 'bad' };
  const want = String(id || '').slice(0, 24);
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const s = achStats(achView(v));
      if (want && !titleOk(s, want)) return { ok: false, why: 'locked', ach: achOf(v) };
      const patch = { title: want };
      tx.set(ref, patch, whole(patch));
      return { ok: true, ach: { s, title: want } };
    });
  } catch (e){
    fail('warn', 'title', '칭호 장착 실패', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

const MAIL_KEEP = 30;                 // 우편함은 최근 것만 남긴다 (문서가 커지면 읽기가 무거워진다)
const QF = { d: 'qd', w: 'qw', m: 'qm' };

/** 문서에서 한 기간을 꺼낸다. 모양이 깨져 있어도 빈 칸으로 돌려준다 */
function perOf(v, p, now){
  const raw = v && v[QF[p]];
  const ok = raw && typeof raw === 'object' && typeof raw.key === 'string';
  const cur = ok ? { key: raw.key, v: raw.v || {}, got: Array.isArray(raw.got) ? raw.got : [],
                     full: !!raw.full } : emptyPeriod(p, now);
  return cur;
}

/** **기간이 지났으면 새 칸으로 갈고, 안 받은 보상은 우편함으로 보낸다.**
 *  [stated] 안 받은 보상은 시간이 지나면 우편함으로 — 따로 도는 일감 없이
 *  다음에 들어올 때 여기서 처리한다 */
function rollAll(v, now){
  const out = {}; const mail = [];
  let changed = false;
  for (const p of PERIODS){
    const cur = perOf(v, p, now);
    const key = keyOf(p, now);
    if (cur.key === key){ out[p] = cur; continue; }
    const left = claimable(p, cur);
    if (left > 0) mail.push({ id: p + ':' + cur.key, p, coin: left, at: now });
    out[p] = emptyPeriod(p, now);
    changed = true;
  }
  return { per: out, mail, changed };
}

/** 지금 상태를 읽는다. 읽으면서 기간 정리도 한다 */
export async function readQuest(uid){
  if (!isOn() || !uid) return null;
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const now = Date.now();
      const { per, mail, changed } = rollAll(v, now);
      const box = [...(Array.isArray(v.mail) ? v.mail : []), ...mail].slice(-MAIL_KEEP);
      if (changed){
        const patch = { qd: per.d, qw: per.w, qm: per.m, mail: box };
        tx.set(ref, patch, whole(patch));
      }
      return {
        coin: v.coin | 0,
        d: per.d, w: per.w, m: per.m,
        mail: box,
        bought: v.bought | 0,
        own: v.own || {},
        noads: !!v.noads,                 // [stated] 광고 제거를 샀는가 — 광고 없이 바로 티켓을 받는다
        aiPaid: Array.isArray(v.aiPaid) ? v.aiPaid : [],
        buy: v.buy && v.buy.day === dayKey() ? v.buy : { day: dayKey(), tk: 0, soc: 0 },
        // [stated] 레벨·월 출석 (2026-12-06) — 레벨은 받은 것(`lvGot`)보다 높으면 앱이 `lvl` 로 받는다
        xp: Math.max(0, v.xp | 0), lvGot: Math.max(1, v.lvGot | 0),
        att: attOf(v),
        ach: achOf(v)                     // [stated] 업적 통계 · 장착한 칭호 (2026-12-06)
      };
    });
  } catch (e){
    fail('warn', 'qread', '퀘스트 읽기 실패', e, `계정 ${uid}`);
    return null;
  }
}

/** 한 판의 결과로 진행도를 올린다. `m` 은 `{ kind, res, goals }`.
 *  [stated] **친구방도 인정한다** — 점수는 동결이지만 퀘스트는 쳐준다.
 *  [stated] **연승은 종목 상관없이 통합**이라 여기서 따로 센다(`sall`) —
 *  기존 `streak` 은 종목별이라 그대로 쓰면 종목을 바꿀 때마다 끊긴다 */
export async function bumpQuest(uid, m){
  if (!isOn() || !uid || !m) return false;
  try {
    await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      // [stated] **전투 중에 나갔다** — 퀘스트는 안 센다. 진 판이므로 통합 연승만 끊는다
      if (m.leave){ tx.set(ref, { sall: 0 }, { merge: true }); return; }
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const now = Date.now();
      const { per, mail } = rollAll(v, now);
      const sall = m.res === 'win' ? (v.sall | 0) + 1 : 0;
      const counts = questCounts({ ...m, streak: sall });
      for (const p of PERIODS)
        for (const [name, by] of Object.entries(counts)) qbump(per[p], p, name, by);
      // **일일을 전부 채운 날은 주간이 1 오른다** (주간 8번 "일일 퀘스트 4회 완료").
      // `full` 표시로 한 번만 센다 — 안 그러면 이후 판마다 계속 올라간다
      if (!per.d.full && allDone('d', per.d)){ per.d.full = true; qbump(per.w, 'w', 'dDone', 1); }
      if (!per.w.full && allDone('w', per.w)){ per.w.full = true; qbump(per.m, 'm', 'wDone', 1); }
      const box = [...(Array.isArray(v.mail) ? v.mail : []), ...mail].slice(-MAIL_KEEP);
      const patch = { qd: per.d, qw: per.w, qm: per.m, mail: box, sall };
      tx.set(ref, patch, whole(patch));
    });
    return true;
  } catch (e){
    fail('warn', 'qbump', '퀘스트 진행을 못 적음', e, `계정 ${uid}`);
    return false;
  }
}

/** [stated] 게임 누적 접속 시간 — 클라가 **화면이 보일 때만** 세어 보낸다.
 *  **하루 상한으로 자른다** — 안 자르면 큰 값을 보내 한 번에 채울 수 있다 */
const PLAY_ONE = 300;           // 한 번에 받는 최대 (초) — 앱은 4분마다 보낸다
const PLAY_SLACK = 20;          // 접속 시간 보고의 통신 지연 여유 (초)
// **검사 전용** — 예전처럼 보고를 그대로 믿는다. 검사들이 시간 퀘스트를 채우려고 5분 보고를 연달아 보낸다.
// `E2E_DEBUG` 와 가짜 저장소가 둘 다 켜진 검사 서버에서만 (Render 에는 둘 다 없다).
// 진짜 규칙을 보는 검사는 `E2E_TIME_REAL=1` 로 끈다
const playTrust = () => process.env.E2E_DEBUG === '1' && process.env.E2E_FAKE_STORE === '1'
  && process.env.E2E_TIME_REAL !== '1';
export async function addPlayTime(uid, sec){
  const add = Math.max(0, Math.min(PLAY_ONE, sec | 0));      // 한 번에 5분까지만
  if (!isOn() || !uid || !add) return false;
  try {
    await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const now = Date.now();
      const today = dayKey();
      const had = (v.sec && v.sec.day === today) ? (v.sec.n | 0) : 0;
      const room = Math.max(0, PLAY_DAY_MAX - had);
      // [stated] **"N초 했다"는 앱의 말을 그대로 믿지 않는다** (2026-10-21 점검에서 찾음).
      // 예전엔 요청만 연달아 보내면 하루 4시간치를 바로 채워 시간 퀘스트 코인을 받을 수 있었다.
      // → **실제로 흐른 시간**까지만 인정한다. `sec.at` 은 "여기까지는 인정해 줬다" 는 시각이다 —
      //   인정한 초만큼만 앞으로 민다. 그래서 요청을 아무리 연달아 보내도 **합계가 흐른 시간(+여유 20초)을 못 넘는다**.
      //   앱은 화면이 보이는 동안 1초씩 세어 4분마다 보내므로 정상이면 늘 그 안쪽이다.
      //   **쌓아 둘 수 있는 몫은 한 번 몫(5분)까지** — 어제 마지막으로 보고했다고 오늘 한꺼번에 몇 시간을 받으면 안 된다.
      //   처음 보고도 앞이 없으니 한 번 몫까지
      const lastAt = v.sec && Number.isFinite(v.sec.at) ? v.sec.at : 0;
      const base = Math.max(lastAt, now - PLAY_ONE * 1000);
      const real = Math.max(0, Math.floor((now - base) / 1000) + PLAY_SLACK);
      const give = Math.min(add, room, playTrust() ? add : real);
      if (!give) return;
      const nextAt = playTrust() ? now : base + give * 1000;
      const { per, mail } = rollAll(v, now);
      // 시간 퀘스트는 **쌓이는 값**이라 초를 그대로 더한다
      for (const p of PERIODS)
        for (const q of questsOf(p))
          if (q.time) per[p].v[q.id] = Math.min(q.goal, (per[p].v[q.id] | 0) + give);
      const box = [...(Array.isArray(v.mail) ? v.mail : []), ...mail].slice(-MAIL_KEEP);
      if (!per.d.full && allDone('d', per.d)){ per.d.full = true; qbump(per.w, 'w', 'dDone', 1); }
      const patch = { qd: per.d, qw: per.w, qm: per.m, mail: box, sec: { day: today, n: had + give, at: nextAt } };
      tx.set(ref, patch, whole(patch));
    });
    return true;
  } catch (e){
    fail('warn', 'time', '접속 시간을 못 적음', e, `계정 ${uid}`);
    return false;
  }
}

/** 보상 받기. 그 기간에서 **받을 수 있는 걸 전부** 준다 */
/** 퀘스트 보상 받기.
 *  [stated] **퀘스트마다 [받기] 버튼**이 붙는다 → `id` 로 하나만 받는다.
 *    `id` 가 퀘스트 번호면 그 하나, `'all'` 이면 전부완료 보너스,
 *    안 주면 예전처럼 받을 수 있는 것을 **전부** (기간 넘김·검사에서 쓴다)
 *  받을 자격은 **서버가 판정한다** — 화면이 보내는 값은 믿지 않는다 */
export async function claimQuest(uid, p, id = ''){
  if (!isOn() || !uid || !PERIODS.includes(p)) return { ok: false };
  try {
    const r = await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const now = Date.now();
      const { per, mail } = rollAll(v, now);
      const cur = per[p];
      const got = new Set(cur.got || []);
      let coin = 0;
      if (id === 'all'){
        if (!allDone(p, cur) || got.has('all')) return { ok: false, why: 'none' };
        coin = PAY[p].all; got.add('all');
      } else if (id){
        const q = questsOf(p).find(x => x.id === id);
        if (!q || !doneOf(q, cur.v) || got.has(q.id)) return { ok: false, why: 'none' };
        coin = PAY[p].each; got.add(q.id);
      } else {
        coin = claimable(p, cur);
        if (!coin) return { ok: false, why: 'none' };
        for (const q of questsOf(p)) if (doneOf(q, cur.v)) got.add(q.id);
        if (allDone(p, cur)) got.add('all');
      }
      // [stated] **퀘스트 보상 하나에 경험치 20** (2026-12-06) — 이번에 새로 받은 것만 센다
      const took = [...got].filter(x => !(cur.got || []).includes(x)).length;
      cur.got = [...got];
      const box = [...(Array.isArray(v.mail) ? v.mail : []), ...mail].slice(-MAIL_KEEP);
      const coinNow = (v.coin | 0) + coin;
      const xpNow = Math.max(0, v.xp | 0) + took * XP_QUEST;
      const patch = { coin: coinNow, qd: per.d, qw: per.w, qm: per.m, mail: box, xp: xpNow };
      if (took > 0) patch.ach = achAdd(v, { q: took });          // [stated] 업적 '퀘스트 보상 받기'
      tx.set(ref, patch, whole(patch));
      return { ok: true, coin, total: coinNow, xpAdd: took * XP_QUEST, xp: xpNow, lvGot: Math.max(1, v.lvGot | 0) };
    });
    if (r && r.ok) ixXp(uid, r.xp);              // 순위표 레벨 (저장이 끝난 뒤에만)
    return r;
  } catch (e){
    fail('warn', 'claim', '보상 받기 실패 (퀘스트)', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

/** [stated] **AI 모드 단계 보상.** `stages` 는 폰이 "깼다" 고 알려 온 단계들.
 *  **아직 안 받은 단계만** 준다 — 받은 단계는 `aiPaid` 에 적어 두고 다시는 안 준다.
 *  AI 판은 폰 안에서 돌아 서버가 확인할 수 없으므로 한 번만 준다(최대 총합까지만 나간다).
 *  `aiPaid` 는 서버만 쓴다 — 보안 규칙의 클라 쓰기 목록에 없다 */
export async function claimAi(uid, stages){
  const want = [...new Set((Array.isArray(stages) ? stages : []).map(x => x | 0))]
    .filter(st => aiStagePay(st) > 0);
  if (!isOn() || !uid) return { ok: false };
  if (!want.length) return { ok: false, why: 'none' };
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const had = Array.isArray(v.aiPaid) ? v.aiPaid.map(x => x | 0) : [];
      const fresh = want.filter(st => !had.includes(st)).sort((a, b) => a - b);
      if (!fresh.length) return { ok: false, why: 'none', paid: had };
      const coin = fresh.reduce((sum, st) => sum + aiStagePay(st), 0);
      const paid = [...had, ...fresh].sort((a, b) => a - b);
      const coinNow = (v.coin | 0) + coin;
      tx.set(ref, { coin: coinNow, aiPaid: paid }, { merge: true });
      return { ok: true, coin, got: fresh, total: coinNow, paid };
    });
  } catch (e){
    fail('warn', 'claim', '보상 받기 실패 (AI 모드)', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

/** 우편함에서 받기. `id` 를 안 주면 **전부** 받는다 */
export async function claimMail(uid, id){
  if (!isOn() || !uid) return { ok: false };
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const box = Array.isArray(v.mail) ? v.mail : [];
      const take = id ? box.filter(m => m.id === id) : box;
      if (!take.length) return { ok: false, why: 'none' };
      const coin = take.reduce((s, m) => s + (m.coin | 0), 0);
      const rest = id ? box.filter(m => m.id !== id) : [];
      const coinNow = (v.coin | 0) + coin;
      tx.set(ref, { coin: coinNow, mail: rest }, { merge: true });
      return { ok: true, coin, total: coinNow, mail: rest };
    });
  } catch (e){
    fail('warn', 'claim', '보상 받기 실패 (우편)', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

/** [stated] **코인으로 스킨을 산다.** 차감과 지급이 **한 트랜잭션**이어야 한다 —
 *  따로 하면 코인만 빠지고 스킨은 안 들어오는 일이 난다.
 *  [stated] **첫 구매만 50% 할인** */
export async function buySkin(uid, kind, id){
  // [stated] 아레나도 코인으로 판다 — 소유는 스킨과 같은 자리(`own.arena`)에 쌓인다
  const k = ['gun', 'melee', 'soccer', 'arena'].includes(kind) ? kind : null;
  const n = id | 0;
  if (!isOn() || !uid || !k || n <= 0) return { ok: false, why: 'bad' };
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const own = v.own && typeof v.own === 'object' ? v.own : {};
      const mine = Array.isArray(own[k]) ? own[k].map(x => x | 0) : [];
      if (mine.includes(n)) return { ok: false, why: 'have' };
      const first = (v.bought | 0) === 0;
      const cost = first ? Math.round(SKIN_COST * (100 - SKIN_FIRST_OFF) / 100) : SKIN_COST;
      const coin = v.coin | 0;
      if (coin < cost) return { ok: false, why: 'poor', cost, coin };
      const nextOwn = { ...own, [k]: [...mine, n].sort((a, b) => a - b) };
      tx.set(ref, { coin: coin - cost, own: nextOwn, bought: (v.bought | 0) + 1 }, { merge: true });
      return { ok: true, cost, first, total: coin - cost, own: nextOwn };
    });
  } catch (e){
    fail('warn', 'buy', '코인 구매 실패 (스킨·아레나)', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

/** [stated] **코인으로 티켓을 산다.** 하루 상한이 있다 (일반 3장·축구 2장) */
export async function buyTicket(uid, soccer){
  if (!isOn() || !uid) return { ok: false, why: 'bad' };
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const today = dayKey();
      const buy = (v.buy && v.buy.day === today) ? v.buy : { day: today, tk: 0, soc: 0 };
      const used = soccer ? (buy.soc | 0) : (buy.tk | 0);
      const cap = soccer ? BUY_SOC_MAX : BUY_TK_MAX;
      if (used >= cap) return { ok: false, why: 'capped' };
      const coin = v.coin | 0;
      if (coin < TICKET_COST) return { ok: false, why: 'poor', cost: TICKET_COST, coin };
      const now = Date.now();
      const patch = { coin: coin - TICKET_COST,
                      buy: { ...buy, [soccer ? 'soc' : 'tk']: used + 1 } };
      // [stated] **꽉 차 있어도 산다 — 기본 장수 위에 얹는다.** 돈을 낸 것이니 버릴 이유가 없다.
      // 예전엔 `min(상한, 남은+1)` 이라 꽉 찬 상태로 사면 **코인만 나가고 안 늘었다**.
      // 하루 상한(`BUY_*_MAX`) 이 여전히 장수를 묶으므로 무한정 쌓이지는 않는다
      if (soccer){
        patch.soc = socOf(v, today) + 1; patch.socDay = today;
      } else {
        const g = grown(v, now);
        // [stated] **들고 있는 최대 10장** (2026-12-06) — 10장이면 코인을 안 깎고 막는다
        if (g.tk >= TICKET_HOLD) return { ok: false, why: 'full', tk: g.tk, hold: TICKET_HOLD };
        // `g.at` 은 5장 이상이면 `now` 다 — 시계는 **기본 5장 밑으로 내려갈 때** 다시 돈다
        patch.tk = g.tk + 1; patch.at = g.at; patch.ffa = g.ffa; patch.day = g.day;
      }
      tx.set(ref, patch, { merge: true });
      // 일반 티켓이면 산 뒤 장수도 준다 — 앱이 10장이면 [구매] 를 끈다
      return { ok: true, cost: TICKET_COST, total: coin - TICKET_COST, ...(soccer ? {} : { tk: patch.tk }) };
    });
  } catch (e){
    fail('warn', 'buy', '코인 구매 실패 (티켓)', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

// ══ [stated] 레벨 보상 (2026-12-06) ══════════════════════════════════
// 경험치는 판이 끝날 때 **더하기로만** 쓴다(읽기 없음 — `writeResults`). 그래서 그 자리에서는 레벨이 올랐는지 모른다.
// 앱이 "올랐다" 고 보면(판 전 경험치 + 받은 것, 또는 퀘스트 읽기) 여기로 와서 **서버가 자기 값으로** 판정해 준다.
// `lvGot` = 보상을 받은 마지막 레벨(처음 1). 그 위로 지금 레벨까지 **한 번에 전부** 준다 — 몇 번을 불러도 한 번만 나간다
export async function claimLevel(uid){
  if (!isOn() || !uid) return { ok: false, why: 'bad' };
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const d = await tx.get(ref);
      const v = d.exists ? d.data() : {};
      const xp = Math.max(0, v.xp | 0);
      const lv = levelOf(xp).lv;
      const from = Math.max(1, v.lvGot | 0);
      if (lv <= from) return { ok: false, why: 'none', xp, lv, lvGot: from };
      // [stated] 코인과 티켓만 (스킨은 안 준다)
      let coin = 0, tk = 0;
      for (let L = from + 1; L <= lv; L++){
        const r = levelReward(L);
        coin += r.coin; tk += r.tk;
      }
      const now = Date.now();
      const coinNow = (v.coin | 0) + coin;
      const patch = { coin: coinNow, lvGot: lv };
      let tkGot = 0;
      if (tk){
        // [stated] 티켓은 **들고 있는 최대 10장까지만** — 넘치는 몫은 안 들어간다
        const g = grown(v, now);
        const to = Math.max(g.tk, Math.min(TICKET_HOLD, g.tk + tk));
        tkGot = to - g.tk;
        Object.assign(patch, { tk: to, at: g.at, ffa: g.ffa, day: g.day });
      }
      tx.set(ref, patch, { merge: true });
      return { ok: true, from, to: lv, coin, tk, tkGot, total: coinNow, xp, lvGot: lv,
               ...(tk ? { tix: { tk: patch.tk, at: patch.at, ffa: patch.ffa, day: patch.day } } : {}) };
    });
  } catch (e){
    fail('warn', 'level', '레벨 보상 받기 실패 — 앱이 다음에 다시 받는다', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

// ══ [stated] 월 출석 (2026-12-06) ══════════════════════════════════
// **출석한 횟수로 칸을 채운다** — 이번 달 n번째 출석이 n번째 칸. 날·달은 퀘스트와 같은 열쇠(UTC = 한국 아침 9시).
// `att` = `{ m: 달, n: 이번 달 출석 수, last: 마지막 출석 날, ad: 그날 광고로 한 번 더 받았나 }` — 서버만 쓴다
function attOf(v){
  const m = monthKey(Date.now()), today = dayKey();
  const a = v && v.att;
  const ok = !!a && typeof a === 'object' && a.m === m;
  const n = ok ? Math.max(0, Math.min(attDays(m), a.n | 0)) : 0;
  const last = ok ? String(a.last || '') : '';
  return { m, n, last, done: last === today, ad: ok && last === today && !!a.ad, day: today };
}
/** [stated] **출석은 서버가 되든 안 되든 바로 된다** (2026-12-06) — 앱이 창을 띄우는 순간 폰에서 도장·코인을 올리고
 *  **그 날짜(`day`)** 를 들고 와 받는다. 서버가 자고 있어 한국 아침 9시가 지난 뒤에 닿아도 그 날 몫으로 적는다.
 *  받는 날은 **오늘이나 어제만** — 그보다 오래된 날·앞날은 `stale`. 날을 안 보내면(옛 앱) 오늘 */
export async function claimAttend(uid, day = ''){
  if (!isOn() || !uid) return { ok: false, why: 'bad' };
  const today = dayKey(), yday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const d = !day ? today : String(day);
  try {
    return await withDoc(uid, async (tx, dbx) => {
      const ref = dbx && dbx.doc('players/' + uid);
      const doc = await tx.get(ref);
      const v = doc.exists ? doc.data() : {};
      const view = attOf(v), total = v.coin | 0;
      if (d !== today && d !== yday) return { ok: false, why: 'stale', att: view, total };
      const m = d.slice(0, 7), raw = v.att && typeof v.att === 'object' ? v.att : null;
      // 이미 다음 달로 넘어간 문서에 지난달 몫을 적으면 이번 달 칸이 지워진다
      if (raw && String(raw.m || '') > m) return { ok: false, why: 'stale', att: view, total };
      const same = !!raw && raw.m === m;
      const n0 = same ? Math.max(0, Math.min(attDays(m), raw.n | 0)) : 0;
      const last = same ? String(raw.last || '') : '';
      if (last >= d) return { ok: false, why: 'done', att: view, total };
      // [stated] 칸 수는 그 달 날짜 수 — 하루 한 칸이라 정상이면 안 걸린다(고친 값 대비)
      if (n0 >= attDays(m)) return { ok: false, why: 'full', att: view, total };
      const n = n0 + 1, coin = attReward(n);
      const coinNow = total + coin;
      const att = { m, n, last: d, ad: false };
      // [stated] 업적 '누적 출석' — 이번 달 칸 수와 따로 센다 (달이 바뀌어도 이어진다)
      const patch = { coin: coinNow, att, ach: achAdd(v, { att: 1 }) };
      tx.set(ref, patch, whole(patch));
      return { ok: true, coin, total: coinNow, att: { ...attOf({ att }), day: today } };
    });
  } catch (e){
    fail('warn', 'att', '출석 보상 받기 실패', e, `계정 ${uid}`);
    return { ok: false, why: 'err' };
  }
}

// ══ [stated] 현금 결제 (구글 플레이) — 2026-10-19 ════════════════════════
// 구매 하나 = `pays/{증표 해시}` 문서 하나. **같은 구매로 두 번 받지 못하게**, 그리고
// 환불되면 무엇을 회수할지 알도록 지급한 것(`grant`)을 같이 적는다.
// 보안 규칙의 맨 끝 `match /{document=**}` 가 막고 있어 클라는 읽지도 쓰지도 못한다 (서버만)
import { CATALOG, tokenKey } from './pay.js';
const FAKE_PAYS = FAKE ? new Map() : null;
let fakeVoidAt = 0;
/** **검사 전용** — 가짜 저장소의 구매 기록 */
export const fakePays = () => (FAKE_PAYS ? [...FAKE_PAYS.values()] : []);

const ids = a => (Array.isArray(a) ? a.map(x => x | 0) : []);
/** 구매 기록과 그 사람 문서를 한 트랜잭션으로 */
async function payTx(uid, h, fn){
  if (FAKE){
    return fn({
      pay: FAKE_PAYS.get(h) || null, v: fakeDoc(uid),
      setPay: d => FAKE_PAYS.set(h, { ...(FAKE_PAYS.get(h) || {}), ...structuredClone(d) }),
      setPlayer: p => fakeSet(uid, p, { merge: true }),
      others: () => [...FAKE_PAYS.entries()].filter(([k, x]) => k !== h && x.uid === uid).map(([, x]) => x)
    });
  }
  return db.runTransaction(async tx => {
    const pref = db.doc('pays/' + h), uref = db.doc('players/' + uid);
    const [ps, us, os] = await Promise.all([tx.get(pref), tx.get(uref),
      tx.get(db.collection('pays').where('uid', '==', uid).limit(200))]);
    const others = os.docs.filter(d => d.id !== h).map(d => d.data());
    return fn({
      pay: ps.exists ? ps.data() : null, v: us.exists ? us.data() : {},
      setPay: d => tx.set(pref, d, { merge: true }),
      setPlayer: p => tx.set(uref, p, { merge: true }),
      others: () => others
    });
  });
}

/** 구글이 확인해 준 구매를 지급한다. 이미 받은 구매면 다시 주지 않는다 (`again`).
 *  `p` = { sku, order, test, qty } — 확인은 부르는 쪽(index.js)이 이미 했다 */
export async function grantPurchase(uid, p, token){
  const it = CATALOG.get(p.sku);
  if (!isOn() || !uid || !it || !token) return { ok: false, why: 'bad' };
  const h = tokenKey(token);
  try {
    return await payTx(uid, h, ({ pay, v, setPay, setPlayer }) => {
      if (pay && pay.uid && pay.uid !== uid) return { ok: false, why: 'other' };   // 남의 계정이 이미 받은 구매
      if (pay && pay.voided) return { ok: false, why: 'voided' };
      if (pay && pay.granted) return { ok: true, again: true, done: !!pay.done };
      // 이미 소모된 구매인데 우리가 준 기록이 없다 — 다른 데서 쓴 증표다 (지운 계정의 옛 구매 등)
      if (p.used) return { ok: false, why: 'used' };
      const now = Date.now(), today = dayKey();
      const patch = {}, grant = {};
      if (it.own){
        const own = { ...(v.own && typeof v.own === 'object' ? v.own : {}) };
        for (const [k, add] of Object.entries(it.own)) own[k] = [...new Set([...ids(own[k]), ...add])].sort((a, b) => a - b);
        patch.own = own; grant.own = it.own;
      }
      if (it.noads){ patch.noads = true; grant.noads = true; }
      // [stated] 산 티켓은 기본 장수 위에 얹는다 (코인으로 산 티켓과 같다 — 돈을 낸 것이라 버리지 않는다)
      if (it.tk){
        const g = grown(v, now), n = it.tk * (p.qty || 1);
        Object.assign(patch, { tk: g.tk + n, at: g.at, ffa: g.ffa, day: g.day }); grant.tk = n;
      }
      if (it.soc){
        const n = it.soc * (p.qty || 1);
        patch.soc = socOf(v, today) + n; patch.socDay = today; grant.soc = n;
      }
      setPlayer(patch);
      setPay({ uid, sku: p.sku, order: p.order || '', test: !!p.test, token, at: now, granted: true, done: false, grant });
      return { ok: true, grant };
    });
  } catch (e){
    fail('urgent', 'grant', '결제했는데 지급을 못 함 (저장 실패) — 앱을 다시 켜면 다시 시도한다', e,
      `계정 ${uid} · 상품 ${p.sku} · 주문 ${p.order || '-'}`);
    return { ok: false, why: 'err' };
  }
}

/** 구글에 마무리(확인·소모)까지 끝났다고 적는다 */
export async function payDone(token){
  const h = tokenKey(token);
  if (FAKE){ if (FAKE_PAYS.has(h)) FAKE_PAYS.set(h, { ...FAKE_PAYS.get(h), done: true }); return true; }
  if (!db) return false;
  try { await db.doc('pays/' + h).set({ done: true }, { merge: true }); return true; }
  catch (e){ fail('warn', 'paydone', '결제 마무리 기록 실패', e); return false; }
}

/** [stated] **환불된 구매는 회수한다** — 사서 받고 환불만 받아 가는 것을 막는다.
 *  같은 것을 다른 구매로도 받았으면(세트와 낱개 등) 그건 남긴다. 티켓은 남은 만큼만 뺀다(0 아래로 안 간다) */
export async function revokePurchase(token){
  const h = tokenKey(token);
  let uid = '';
  if (FAKE) uid = (FAKE_PAYS.get(h) || {}).uid || '';
  else if (db){
    // [stated] **실패는 '우리 구매 아님(null)' 과 구분한다** (2026-11-01) — 예전엔 둘 다 null 이라
    // 환불 확인이 '어디까지 봤는지' 를 그대로 앞으로 옮겨, 한 번 실패한 환불은 **영영 다시 안 봤다**
    try { const s = await db.doc('pays/' + h).get(); uid = s.exists ? s.data().uid || '' : ''; }
    catch (e){ fail('warn', 'revoke', '환불 회수 실패 (읽기)', e); return { err: true }; }
  }
  if (!uid) return null;                              // 우리가 지급한 적 없는 구매
  try {
    return await payTx(uid, h, ({ pay, v, setPay, setPlayer, others }) => {
      if (!pay || pay.voided || !pay.granted) return null;
      const g = pay.grant || {};
      const keep = others().filter(x => x.granted && !x.voided).map(x => x.grant || {});
      const patch = {};
      if (g.own){
        const own = { ...(v.own && typeof v.own === 'object' ? v.own : {}) };
        for (const [k, gone2] of Object.entries(g.own)){
          const still = new Set(keep.flatMap(x => (x.own && x.own[k]) || []));
          own[k] = ids(own[k]).filter(n => !gone2.includes(n) || still.has(n));
        }
        patch.own = own;
      }
      if (g.noads && !keep.some(x => x.noads)) patch.noads = false;
      if (g.tk){ const gr = grown(v, Date.now()); Object.assign(patch, { tk: Math.max(0, gr.tk - g.tk), at: gr.at, ffa: gr.ffa, day: gr.day }); }
      if (g.soc){ const today = dayKey(); patch.soc = Math.max(0, socOf(v, today) - g.soc); patch.socDay = today; }
      setPlayer(patch);
      setPay({ voided: true, voidedAt: Date.now() });
      return { uid, sku: pay.sku, order: pay.order || '' };
    });
  } catch (e){
    fail('warn', 'revoke', '환불 회수 실패', e, `계정 ${uid}`);
    return { err: true };
  }
}

/** 환불 목록을 어디까지 봤는지 (서버가 다시 켜져도 이어서 본다) */
export async function voidMark(set){
  if (FAKE){ if (set) fakeVoidAt = set; return fakeVoidAt; }
  if (!db) return 0;
  try {
    const ref = db.doc('meta/payVoided');
    if (set){ await ref.set({ t: set }, { merge: true }); return set; }
    const s = await ref.get();
    return s.exists ? (+s.data().t || 0) : 0;
  } catch (e){ fail('warn', 'voidmark', '환불 확인 시점 읽기·쓰기 실패', e); return 0; }
}
