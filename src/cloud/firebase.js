// Firebase 연결. **한 곳에서만 초기화한다** — 여러 번 하면 앱이 두 개 뜬다.
//
// 설정값은 공개돼도 괜찮다. 웹 앱에 어차피 박혀 나가는 값이고,
// 보안은 Firestore 규칙으로 막는다(자기 문서만 읽기·쓰기, 점수는 서버만).
import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInAnonymously, linkWithCredential, linkWithPopup,
  GoogleAuthProvider, signInWithCredential, signInWithPopup, signOut,
  reauthenticateWithCredential, reauthenticateWithPopup,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const config = {
  apiKey: 'AIzaSyBEsDLYLaCAjSTkM7uadAtOFJTU1yLlUS0',
  authDomain: 'gunsword-arena.firebaseapp.com',
  projectId: 'gunsword-arena',
  storageBucket: 'gunsword-arena.firebasestorage.app',
  messagingSenderId: '808229714277',
  appId: '1:808229714277:web:4b071c56bc2b7fda7dc98c'
};

export const app = initializeApp(config);
export const auth = getAuth(app);
export const db = getFirestore(app);

// 로그인 상태. 앱을 켜면 익명 계정이 자동으로 생기고, 그 뒤로는 같은 계정이 유지된다
let uid = null;
let ready = null;              // 로그인 완료를 기다리는 약속 (여러 번 불러도 하나만)
const waiters = [];

// **검사 전용 — 개발 서버에서만.** 검사에서는 로그인을 건너뛰므로 계정이 없다.
// 계정이 없으면 서버가 퀘스트·점수를 건너뛰어 **화면 검사가 아무것도 못 본다**.
// `import.meta.env.DEV` 라 빌드에는 아예 안 들어간다
function e2eUid(){
  if (!(import.meta.env && import.meta.env.DEV)) return '';
  if (typeof location === 'undefined') return '';
  const q = new URLSearchParams(location.search);
  // `u` 로 화면마다 다른 계정을 준다 — 둘이 같은 계정이면 한 방에 못 앉는다
  return q.get('e2e') === '1' ? 'e2e-user' + (q.get('u') || '') : '';
}
export const getUid = () => uid || e2eUid();
/** [stated] **게임 소켓에 실을 로그인 증표** (2026-11-01) — 서버가 이걸로 계정을 확인한다.
 *  로그인 전이면 빈 값(계정 없는 판). 검사에서는 계정 이름을 그대로 증표로 쓴다(검사용 서버가 그렇게 받는다) */
export async function idToken(){
  const e = e2eUid();
  if (e) return e;
  try { return auth.currentUser ? await auth.currentUser.getIdToken() : ''; } catch { return ''; }
}

/** **이미 로그인돼 있으면 그 계정을 쓴다. 없으면 그냥 없는 채로 둔다.**
 *
 *  [stated] 출시 빌드라 **익명 계정은 안 만든다** — 구글 로그인만 쓴다.
 *  예전엔 켤 때마다 익명 계정을 만들었고, 그게 구글 세션을 밀어내서
 *  로그인이 안 붙는 것처럼 보였다. 이제 그 충돌 자체가 없다.
 *
 *  로그인 안 한 상태로도 **게임은 돌아간다** — 기기 저장만 쓰고 구름·순위표만 빠진다 */
export function signIn(){
  if (ready) return ready;
  ready = new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done){ done = true; resolve(v); } };
    onAuthStateChanged(auth, u => {
      uid = u ? u.uid : null;
      if (u) waiters.splice(0).forEach(f => f(u.uid));
      finish(uid);
    }, () => finish(null));
    // 망이 느리면 무한정 기다리지 않는다. 게임 시작을 막으면 안 된다
    setTimeout(() => finish(uid), 6000);
  });
  return ready;
}

// 로그인될 때까지 기다렸다가 uid를 준다 (없으면 null)
export const whenSignedIn = () =>
  (uid ? Promise.resolve(uid)
       // **검사 전용** — 검사에서는 구글 로그인을 못 하므로 여기서 계정을 준다.
       // 이게 없으면 서버가 계정 없는 사람으로 보고 **점수·퀘스트를 통째로 건너뛴다**
       : (e2eUid() ? Promise.resolve(e2eUid()) : signIn()));

// ── 구글 로그인 ───────────────────────────────────────────────────
// [stated] 익명 계정을 **구글 계정으로 승격(link)** 한다 — 지금 점수·닉네임이 그대로 따라간다.
// 앱을 지우거나 기기를 바꿔도 같은 구글 계정으로 들어오면 기록이 살아난다.
//
// **앱(Capacitor)과 웹이 가는 길이 다르다.**
//  - 앱: WebView 라 팝업이 안 뜬다 → 네이티브 플러그인이 구글 인증만 받아오고,
//        실제 로그인은 우리가 JS SDK 로 한다 (`skipNativeAuth: true` 로 둔 이유).
//        **여기서 JS SDK 로 해야** Firestore·서버 증표가 같은 계정을 본다
//  - 웹: 그냥 팝업

/** [stated] **구글 창을 닫은 것(취소)인가** (2026-11-01). 웹 팝업은 오류 코드로 오지만, 앱(안드로이드)의
 *  구글 로그인 플러그인은 취소에 **코드 없이 글자만** 준다("... cancelled by the user", "Authorization canceled." 등).
 *  예전엔 코드만 봐서 앱에서 창을 닫기만 해도 "로그인 실패" 가 떴다 — 계정 삭제 확인(`reauthForDelete`)만 글자를 봤다 */
export const isCancel = e => {
  const code = String((e && e.code) || ''), msg = String((e && e.message) || e || '');
  // 옛 구글 로그인 방식(Credential Manager 를 끈 경우)은 취소를 상태 번호 12501 로만 준다
  return code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request'
    || /cancel/i.test(msg) || /^12501\b/.test(msg);
};

const isNative = async () => {
  try {
    const { Capacitor } = await import('@capacitor/core');
    return Capacitor.isNativePlatform();
  } catch { return false; }
};

// 앱에서 구글 인증만 받아 Firebase 자격증명으로 바꾼다
async function nativeGoogleCredential(){
  const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
  const r = await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
  const idToken = r && r.credential && r.credential.idToken;
  if (!idToken) throw new Error('구글 인증을 받지 못했다');
  return GoogleAuthProvider.credential(idToken, r.credential.accessToken);
}

/**
 * 구글 로그인.
 *
 * 게스트(익명)는 **"로그인 없이 시작"을 눌렀을 때만** 생긴다. 게스트가 구글로 옮기려면
 * 여기가 아니라 `linkGoogle` 을 쓴다 — 여기로 로그인하면 **다른 계정**이 되어 기록이 안 따라간다
 *
 *  돌려주는 값: `{ok:true}` 또는 `{ok:false, reason:'cancel'|'fail'}` */
export async function signInGoogle(){
  const native = await isNative();
  try {
    const cred = native ? await nativeGoogleCredential() : null;
    if (native){
      await signInWithCredential(auth, cred || await nativeGoogleCredential());
    } else {
      await signInWithPopup(auth, new GoogleAuthProvider());
    }
    uid = auth.currentUser ? auth.currentUser.uid : null;
    // 익명이 없으니 옮겨올 옛 기록도 없다 (`mergeFrom` 을 받는 쪽은 null 이면 그냥 넘어간다)
    return { ok: true, mergeFrom: null };
  } catch (e){
    const code = (e && e.code) || '';
    if (isCancel(e)) return { ok: false, reason: 'cancel' };
    console.warn('[firebase] 구글 로그인 실패', code || e);
    return { ok: false, reason: 'fail' };
  }
}

/** 로그아웃. 앱에서는 네이티브 쪽 계정 선택도 같이 지워야 다른 계정으로 바꿀 수 있다 */
export async function signOutAll(){
  try {
    if (await isNative()){
      const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
      await FirebaseAuthentication.signOut().catch(() => {});
    }
  } catch { /* 무시 */ }
  try { await signOut(auth); } catch { /* 무시 */ }
  uid = null;
}

/** [stated] **로그인 없이 시작(게스트).** 서버에 익명 계정이 생겨 **순위표·PVP 가 다 된다.**
 *
 *  예전에 익명을 뺀 이유: **켤 때마다 자동으로** 익명을 만들어 구글 세션을 밀어냈다.
 *  이제는 **이 버튼을 눌렀을 때만** 만든다. 켤 때(`signIn`)는 여전히 만들지 않는다 —
 *  이미 있는 계정(구글이든 게스트든)을 그대로 쓸 뿐이다 */
export async function signInGuest(){
  try {
    const r = await signInAnonymously(auth);
    uid = r && r.user ? r.user.uid : (auth.currentUser ? auth.currentUser.uid : null);
    return { ok: !!uid };
  } catch (e){
    console.warn('[firebase] 게스트 시작 실패', (e && e.code) || e);
    return { ok: false, reason: 'fail' };
  }
}

/** 지금 게스트(익명)인가 */
export function isGuest(){ return !!(auth.currentUser && auth.currentUser.isAnonymous); }

/** [stated] **게스트를 구글 계정으로 잇는다.** 같은 계정(uid)이 유지되므로 점수·닉네임·
 *  스킨이 **그대로** 따라간다. 이미 다른 기기에서 쓰던 구글 계정이면 이을 수 없다 —
 *  그때는 `taken` 을 돌려주고, 부르는 쪽이 "그 계정으로 로그인" 을 권한다 */
export async function linkGoogle(){
  const u = auth.currentUser;
  if (!u || !u.isAnonymous) return { ok: false, reason: 'notGuest' };
  try {
    if (await isNative()) await linkWithCredential(u, await nativeGoogleCredential());
    else await linkWithPopup(u, new GoogleAuthProvider());
    uid = auth.currentUser ? auth.currentUser.uid : uid;
    return { ok: true };
  } catch (e){
    const code = (e && e.code) || '';
    if (code === 'auth/credential-already-in-use' || code === 'auth/email-already-in-use')
      return { ok: false, reason: 'taken' };
    if (isCancel(e)) return { ok: false, reason: 'cancel' };
    console.warn('[firebase] 구글 잇기 실패', code || e);
    return { ok: false, reason: 'fail' };
  }
}

/** [stated] **계정 삭제 전 본인 확인** — 구글 계정은 구글 로그인을 한 번 더 한다.
 *  폰을 잠깐 빌린 사람이 지우지 못하게. **같은 계정이어야** 통과한다(다른 계정을 고르면 `mismatch`).
 *  게스트는 다시 확인할 방법이 없어 그대로 통과한다. 통과하면 **새 증표**(로그인 시각이 지금)를 준다 —
 *  서버는 5분이 지난 증표로는 안 지운다
 *  돌려주는 값: `{ok:true, token}` 또는 `{ok:false, reason:'cancel'|'mismatch'|'fail'}` */
export async function reauthForDelete(){
  const u = auth.currentUser;
  if (!u) return { ok: false, reason: 'fail' };
  try {
    if (!u.isAnonymous){
      if (await isNative()) await reauthenticateWithCredential(u, await nativeGoogleCredential());
      else await reauthenticateWithPopup(u, new GoogleAuthProvider());
    }
    return { ok: true, token: await u.getIdToken(true) };
  } catch (e){
    const code = (e && e.code) || '';
    const msg = String((e && e.message) || '');
    if (code === 'auth/user-mismatch') return { ok: false, reason: 'mismatch' };
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || /cancel/i.test(msg))
      return { ok: false, reason: 'cancel' };
    console.warn('[firebase] 삭제 전 확인 실패', code || e);
    return { ok: false, reason: 'fail' };
  }
}

/** [stated] **로그아웃 — 일반 앱과 같게.** 계정에 붙은 기록은 기기에서 지우고
 *  기기 설정(소리·언어·화면 배치)은 남긴다. 다음에 같은 계정으로 들어오면 서버에서 다시 받는다.
 *  기기에 남겨 두면 **다른 계정으로 들어갈 때 기록이 섞인다** */
// [stated] **코인·등수 기록도 지운다** (2026-11-01) — 계정 삭제(`account.js`)는 지우는데 로그아웃은 빠뜨려,
// 다음 계정 화면에 앞 계정의 코인·우편 빨간 점·등수가 서버 답이 올 때까지(서버가 자면 계속) 남았다
const ACCOUNT_KEYS = ['duel.play.v2', 'duel.profile.v1', 'duel.progress.v2', 'duel.tryskin', 'duel.sid',
                      'duel.coin.v1', 'duel.rank.v1', 'duel.noads', 'duel.lv.v1', 'duel.attpend.v1', 'duel.ach.v1'];
export async function logOut(){
  await signOutAll();
  for (const k of ACCOUNT_KEYS){ try { localStorage.removeItem(k); } catch { /* 무시 */ } }
}

/** 지금 구글로 로그인돼 있는가 */
export function googleLinked(){
  const u = auth.currentUser;
  return !!(u && (u.providerData || []).some(p => p.providerId === 'google.com'));
}

/** 화면에 보여줄 계정 이름 (없으면 null) */
export function accountName(){
  const u = auth.currentUser;
  return u ? (u.displayName || u.email || null) : null;
}
