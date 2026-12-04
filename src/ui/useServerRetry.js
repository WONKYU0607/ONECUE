// [stated] **서버에 못 닿았으면(자는 중) 서버가 깨는 순간 알아서 다시 받는다** (2026-12-03)
//
// 예전엔 우편함·퀘스트·친구가 처음 한 번만 물어보고, 그때 서버가 자고 있으면 깬 뒤에도
// "연결하지 못했어요" 로 굳어 있었다(나갔다 다시 들어와야 보였다).
//  - **깼는지는 `/health` 로만 본다** (DB 를 안 읽는 가벼운 요청). 깬 것을 확인한 뒤에만 진짜 요청(`reload`)을 한 번 보낸다.
//    자는 서버에 진짜 요청을 몇 초마다 보내면, 서버가 깬 뒤 그 요청들이 한꺼번에 처리될 수 있다(그만큼 DB 읽기)
//  - **망에 못 닿았을 때만** 이 훅을 켠다 — 서버가 답은 했는데 거절한 것(로그인 풀림 등)은 다시 물어도 같다
//  - 2분 30초 동안 안 깨면 그만두고 `true` 를 돌려준다 — 그때 화면이 "연결하지 못했어요" 를 띄운다
//    (무료 서버가 깨는 데 1분쯤. 앱을 켤 때 깨우기도 약 2분까지 두드린다)
//  - **폰 자체가 인터넷이 끊겼으면**(`navigator.onLine === false`) 기다리지 않고 바로 `true` —
//    "접속 중" 이라고 2분 넘게 띄우면 거짓말이 된다. 다시 연결되면(`online`) 바로 다시 본다
import { useEffect, useState } from 'react';

const GIVE_UP_MS = 150000, GAP_MS = 4000, PING_MS = 9000, MAX_RELOAD = 3;
const noInternet = () => typeof navigator !== 'undefined' && navigator.onLine === false;
/** 폰 인터넷이 끊겼는가 — 기다림 안내를 '서버' 대신 '인터넷' 으로 */
export const isOffline = noInternet;
const nap = ms => new Promise(r => setTimeout(r, ms));

/** 서버가 지금 깨어 있는가 (`/health`, 최대 `ms`) */
export async function serverUp(ms = 3000){
  try { return !!(await (await import('../net/connection.js')).wakeServer(ms)); } catch { return false; }
}

/** [stated] **받기·신청을 서버가 받을 때까지 이어서 보낸다** (2026-12-04 — 예전엔 "잠시 후 다시 눌러 주세요")
 *
 *  다른 게임들처럼 버튼은 "받는 중…" 으로 두고, 서버가 깨면 알아서 보낸다. 사용자에게 다시 누르라고 하지 않는다.
 *  - `waitFirst` (서버가 자는 중인 걸 화면이 알 때): 깼는지(`/health`) 먼저 보고 보낸다 — **자는 서버에는 안 보낸다**
 *  - 보냈는데 **답이 끊겼으면**(망) 서버가 받았는지 모른다 → 깨어 있는 걸 확인하고 **같은 요청을 다시** 보낸다.
 *    서버는 이미 준 것을 두 번 주지 않는다(우편은 목록에서 빠지고, 퀘스트는 `got` 에 적힌다).
 *    그래서 다시 보낸 답이 '없음' 이면 **앞서 받아진 것**일 수 있다 → 결과에 `unknown: true` 를 붙인다(화면은 '실패' 라고 안 한다)
 *  - 깬 걸 확인하고 보낸 것도 계속 끊기면 3번까지만(서버 쪽 문제다)
 *  - 2분 30초 안에 안 되면 그만둔다(`gaveUp`). 화면을 나가면(`alive()` 가 거짓) 더 보내지 않는다(`cancelled`)
 *  - `onWait()` 는 **정말 기다리게 될 때** 한 번 불린다(화면 안내용) */
export async function sendWhenUp(send, { waitFirst = false, alive = () => true, onWait = () => {} } = {}){
  const t0 = Date.now();
  let unknown = false, check = waitFirst, told = false, sent = 0;
  const wait = () => { if (!told){ told = true; try { onWait(); } catch { /* 무시 */ } } };
  while (alive()){
    if (check){
      if (!(await serverUp(PING_MS))){
        if (!alive()) break;
        wait();
        if (Date.now() - t0 >= GIVE_UP_MS) return { ok: false, gaveUp: true, unknown };
        await nap(GAP_MS);
        continue;
      }
      if (!alive()) break;
    }
    let r;
    try { r = await send(); } catch { r = { ok: false }; }   // 보내는 쪽 코드가 터져도 버튼이 '받는 중' 에 굳지 않게
    if (r && r.ok) return { ...r, unknown };
    if (!(r && r.net)) return { ...(r || { ok: false }), unknown };   // 서버가 답했다 — 그게 결과다
    unknown = true; check = true; wait();
    if (++sent >= MAX_RELOAD || Date.now() - t0 >= GIVE_UP_MS) return { ...r, gaveUp: true, unknown };
    await nap(GAP_MS);
  }
  return { ok: false, cancelled: true, unknown };
}

export default function useServerRetry(failed, reload){
  const [gaveUp, setGaveUp] = useState(false);
  const [offline, setOffline] = useState(noInternet);
  const [round, setRound] = useState(0);       // 인터넷이 다시 붙으면 처음부터 다시 본다
  useEffect(() => {
    const upd = () => { setOffline(noInternet()); if (!noInternet()) setRound(n => n + 1); };
    window.addEventListener('online', upd); window.addEventListener('offline', upd);
    return () => { window.removeEventListener('online', upd); window.removeEventListener('offline', upd); };
  }, []);
  useEffect(() => {
    if (!failed){ setGaveUp(false); return undefined; }
    setGaveUp(false);
    let live = true, tries = 0;
    const t0 = Date.now();
    (async () => {
      while (live){
        // 깬 게 확인되면 진짜로 받는다. 받기에 성공하면 `failed` 가 꺼져 이 고리는 끝난다.
        // **서버는 깨어 있는데 받기만 계속 실패하면**(서버 쪽 오류·아주 느림) 자는 게 아니다 —
        // 3번까지만 하고 그만둔다(순위는 받을 때마다 DB 를 읽을 수 있다)
        if (await serverUp(PING_MS)){
          if (!live) return;
          await reload();
          if (live && ++tries >= MAX_RELOAD){ setGaveUp(true); return; }
        }
        if (!live) return;
        if (Date.now() - t0 >= GIVE_UP_MS){ setGaveUp(true); return; }
        await nap(GAP_MS);
      }
    })();
    return () => { live = false; };
  }, [failed, reload, round]);
  return gaveUp || offline;
}
