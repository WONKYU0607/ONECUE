// [stated] **우편함·퀘스트·친구 화면 내용을 폰에 저장해 두고, 화면을 열면 먼저 보여준다** (2026-12-03)
//
// 서버는 모두가 같이 쓰는 한 대이고, 15분 동안 아무도 안 쓰면 잠든다(Render 무료). 그 뒤 처음 켠 사람은
// 서버가 깨는 1분쯤 동안 이 화면들이 "서버에 연결하지 못했어요" 로만 보였다 — 서버가 깬 뒤에도 그대로.
// **보여 주는 데는 서버가 필요 없다.** 받기·신청처럼 **바꾸는 일만** 서버가 한다(코인 복사를 막으려고).
// 서버 답이 오면 그 값으로 덮어쓴다 — 기록을 쌓지 않고 마지막 값 한 벌만 든다.
//
// **계정마다 따로.** 한 계정 것만 들고 있다가 다른 계정이 저장하면 통째로 갈아 끼운다 —
// 로그아웃하고 다른 계정으로 들어와도 남의 우편함·친구가 보이지 않게
const KEY = 'duel.view.v1';

function readAll(){
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && typeof v === 'object' && v.v && typeof v.v === 'object' ? v : null;
  } catch { return null; }
}

/** 이 계정이 저장해 둔 `name` 값 (없으면 null) */
export function loadView(uid, name){
  if (!uid) return null;
  const a = readAll();
  return a && a.uid === uid && a.v[name] != null ? a.v[name] : null;
}

export function saveView(uid, name, val){
  if (!uid) return;
  try {
    let a = readAll();
    if (!a || a.uid !== uid) a = { uid, v: {} };
    a.v[name] = val;
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch { /* 저장이 막혀도 화면은 돈다 */ }
}

/** 지금 로그인한 계정 (없으면 null). 검사(개발 서버)에서는 주소의 계정 */
export async function myUid(){
  try { return (await import('../cloud/firebase.js')).getUid() || null; } catch { return null; }
}
