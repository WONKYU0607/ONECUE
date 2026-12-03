// [stated] **서버에 못 닿았으면(자는 중) 서버가 깨는 순간 알아서 다시 받는다** (2026-12-03)
//
// 예전엔 우편함·퀘스트·친구가 처음 한 번만 물어보고, 그때 서버가 자고 있으면 깬 뒤에도
// "연결하지 못했어요" 로 굳어 있었다(나갔다 다시 들어와야 보였다).
//  - 서버가 깨면(`onServerAwake`) 바로 한 번, 그 사이에는 5초마다 다시 묻는다
//  - **망에 못 닿았을 때만** 다시 묻는다 — 서버가 답은 했는데 거절한 것(로그인 풀림 등)은 다시 물어도 같다.
//    못 닿은 요청은 서버가 DB 를 안 읽으므로 비용이 없다
//  - 2분 30초(30번) 동안 안 되면 그만두고 `true` 를 돌려준다 — 그때 화면이 "연결하지 못했어요" 를 띄운다
//    (앱을 켤 때 깨우기도 약 2분까지 두드린다)
//  - **폰 자체가 인터넷이 끊겼으면**(`navigator.onLine === false`) 기다리지 않고 바로 `true` —
//    "접속 중" 이라고 2분 넘게 띄우면 거짓말이 된다. 다시 연결되면(`online`) 바로 한 번 묻는다
import { useEffect, useState } from 'react';

const GAP_MS = 5000, TRIES = 30;
const noInternet = () => typeof navigator !== 'undefined' && navigator.onLine === false;

export default function useServerRetry(failed, reload){
  const [gaveUp, setGaveUp] = useState(false);
  const [offline, setOffline] = useState(noInternet);
  useEffect(() => {
    const upd = () => setOffline(noInternet());
    window.addEventListener('online', upd); window.addEventListener('offline', upd);
    return () => { window.removeEventListener('online', upd); window.removeEventListener('offline', upd); };
  }, []);
  useEffect(() => {
    if (!failed){ setGaveUp(false); return undefined; }
    let live = true, n = 0, off = null;
    const id = setInterval(() => {
      if (!live) return;
      if (++n >= TRIES){ clearInterval(id); setGaveUp(true); }
      reload();
    }, GAP_MS);
    const back = () => { if (live) reload(); };
    window.addEventListener('online', back);
    import('../net/connection.js')
      .then(m => { if (live) off = m.onServerAwake(() => { if (live) reload(); }); })
      .catch(() => { /* 무시 — 5초마다 묻는 것만으로도 된다 */ });
    return () => { live = false; clearInterval(id); window.removeEventListener('online', back); if (off) off(); };
  }, [failed, reload]);
  return gaveUp || offline;
}
