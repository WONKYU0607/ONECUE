// 친구 화면. [stated] 이름으로 찾아 신청하고, **상대가 수락해야** 친구가 된다.
//
// 세 덩어리로 나뉜다: 이름으로 찾기 / 받은 신청 / 친구 목록.
// 보낸 신청은 목록 아래에 작게 — 내가 기다리는 중이라는 것만 알면 된다.
//
// **못 받아도 화면은 떠야 한다** — 서버가 자고 있을 수 있다.
// 실패를 조용히 삼키면 "눌렀는데 아무 일도 안 일어난다"가 되어 사용자가 앱을 의심한다.
import { useState, useEffect, useCallback, useRef } from 'react';
import { listFriends, addFriend, acceptFriend, rejectFriend, removeFriend, cachedFriends } from '../../state/friends.js';
import useServerRetry, { sendWhenUp, isOffline } from '../useServerRetry.js';
import { agoOf } from '../../state/viewcache.js';
import { setInnerBack, releaseInnerBack } from '../../state/back.js';
// 이 화면 안에는 접을 단계가 없다 — 하단 뒤로가기는 App 이 홈으로 보낸다
const NO_INNER = () => false;
import { t } from '../../i18n/index.js';

const WHY = { none: 'fr.none', self: 'fr.self', already: 'fr.already' };

export default function Friends({ onBack }){
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  const [nick, setNick] = useState('');
  const [msg, setMsg] = useState('');
  const [off, setOff] = useState(false);   // 서버에 못 붙었다 — '친구 없음' 이 아니라 그렇다고 알린다

  setInnerBack(NO_INNER);
  // **내가 건 것일 때만** 푼다 — 그냥 null 로 지우면 먼저 그려진 홈의 것까지 지워진다 (`back.js`)
  useEffect(() => () => releaseInnerBack(NO_INNER), []);

  // [stated] **서버에 못 닿았다(자는 중)** — '연결 못 함' 이 아니라 '접속 중', 깨면 알아서 다시 받는다 (2026-12-03)
  const [net, setNet] = useState(false);
  // 신청·수락 중이다 — 그사이 '서버 깸' 으로 다시 받은 것이 끝나도 버튼을 다시 켜지 않는다(두 번 눌림 방지)
  const acting = useRef(false);
  const mounted = useRef(true);   // 화면을 나가면 기다리던 신청·수락을 더 보내지 않는다
  useEffect(() => () => { mounted.current = false; }, []);
  const load = useCallback(async () => {
    const r = await listFriends();
    setData(d => (r && r.ok ? r : (d || { friends: [], reqIn: [], reqOut: [] })));
    const n = !!(r && !r.ok && r.net);
    setNet(n); setOff(!(r && r.ok) && !n);
    if (r && r.ok) setMsg(m => (m === t('err.waitClaim') ? '' : m));   // 서버에 닿았으니 이제 틀린 말
    if (!acting.current) setBusy(false);
  }, []);
  useEffect(() => {
    // [stated] **지난번 친구 목록을 먼저 보여 준다** (2026-12-03). 서버 답이 오면 덮어쓴다
    let live = true;
    cachedFriends().then(c => { if (live && c) setData(d => (d && d.ok && !d.cached ? d : c)); }).catch(() => {});
    load();
    return () => { live = false; };
  }, [load]);
  const gaveUp = useServerRetry(net, load);
  // "3분 전에 받은 내용이에요" 가 화면을 켜 둔 동안에도 맞게 — 저장본을 보여 주는 동안만 30초마다 다시 그린다
  const showCached = !!(net && data && data.cached);
  const [, reTick] = useState(0);
  useEffect(() => {
    if (!showCached) return undefined;
    const id = setInterval(() => reTick(n => n + 1), 30000);
    return () => clearInterval(id);
  }, [showCached]);

  const act = async (fn, arg) => {
    if (busy) return;
    setBusy(true); setMsg('');
    acting.current = true;
    // [stated] 신청·수락·삭제는 서버만 할 수 있다. **서버가 자는 중이면 보내지 않고 기다렸다가, 깨면 알아서 보낸다**
    // (2026-12-04 — 예전엔 "잠시 후 다시 눌러 주세요"). 나가면 취소
    const r = await sendWhenUp(() => fn(arg), {
      waitFirst: net, alive: () => mounted.current, onWait: () => setMsg(t(isOffline() ? 'err.waitNet' : 'err.waitAuto')) });
    if (r.cancelled) return;
    acting.current = false;
    if (r.ok) setMsg(fn === addFriend ? t('fr.sent') : '');
    else if (r.gaveUp) setMsg(t('err.waitClaim'));
    // 앞서 보낸 게 답만 끊긴 채 처리됐을 수 있다 — 다시 보내 '이미 신청함' 이면 보낸 것이다. 그 밖엔 다시 받은 목록이 답이다
    // (신청을 다시 보내면 '이미', 수락을 다시 보내면 '없음' 이 온다. 신청의 '없음' 은 없는 이름이라 그대로 알린다.
    //  서버 오류 `err` 도 그대로 실패)
    else if (r.unknown && fn === addFriend && r.why === 'already') setMsg(t('fr.sent'));
    else if (r.unknown && fn !== addFriend && r.why === 'none') setMsg('');
    else setMsg(t(WHY[r.why] || 'fr.fail'));
    await load();
  };

  const row = (p, right) => (
    <div key={p.uid} className="fr-row">
      {/* 접속 중이면 점을 켠다 — 서버가 소켓을 들고 있어서 알 수 있다 */}
      <span className={'fr-dot' + (p.on ? ' on' : '')} />
      <span className="fr-nick">{p.nick || '-'}</span>
      <span className="fr-score">{((p.score && p.score.gun) | 0).toLocaleString()}</span>
      {right}
    </div>
  );
  const btn = (label, fn, uid, cls = '') => (
    <button className={'fr-btn ' + cls} disabled={busy} onClick={() => act(fn, uid)}>{label}</button>
  );

  const d = data || { friends: [], reqIn: [], reqOut: [] };

  return (
    <div className="screen list">
      <header className="bar-top">
        <button className="icon-btn" onClick={onBack} aria-label={t('common.back')}>‹</button>
        <span className="title">{t('fr.title')}</span>
        <span className="spacer" />
      </header>

      <div className="menu wide-menu">
        <div className="pick-row">
          <input className="code-input fr-input" maxLength={16} value={nick}
                 placeholder={t('fr.search')}
                 onChange={e => setNick(e.target.value)}
                 onKeyDown={e => e.key === 'Enter' && nick.trim() && act(addFriend, nick.trim())} />
          <button className="menu-btn join" disabled={busy || !nick.trim()}
                  onClick={() => act(addFriend, nick.trim())}>
            <span className="t">{t('fr.add')}</span>
          </button>
        </div>
        {/* 아래 줄이 "서버에 접속 중이에요 · …" 라고 하면 기다림 안내는 뒷말만 — 같은 말을 두 번 안 한다 */}
        {msg && <p className="hint">{showCached && !gaveUp && msg === t('err.waitAuto') ? t('err.waitAutoShort') : msg}</p>}
        {net && !gaveUp && data && data.cached && <p className="hint">{t('err.waitCache', { ago: agoOf(t, data.at) })}</p>}

        {d.reqIn.length > 0 && (
          <>
            <p className="hint fr-head">{t('fr.reqIn')}</p>
            {d.reqIn.map(p => row(p, (
              <span className="fr-acts">
                {btn(t('fr.accept'), acceptFriend, p.uid, 'ok')}
                {btn(t('fr.reject'), rejectFriend, p.uid)}
              </span>
            )))}
          </>
        )}

        <p className="hint fr-head">{t('fr.list')}</p>
        {d.friends.length === 0 && <p className="hint">{busy ? ''
          : t((off || (net && gaveUp)) ? 'err.offline' : (net ? 'err.waking' : 'fr.empty'))}</p>}
        {d.friends.map(p => row(p, (
          <span className="fr-acts">{btn(t('fr.remove'), removeFriend, p.uid)}</span>
        )))}

        {d.reqOut.length > 0 && (
          <>
            <p className="hint fr-head">{t('fr.reqOut')}</p>
            {d.reqOut.map(p => row(p, null))}
          </>
        )}

      </div>
    </div>
  );
}
