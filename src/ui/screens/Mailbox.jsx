// 우편함. [stated] 퀘스트 보상을 기간 안에 안 받으면 여기로 온다.
//
// 지금은 퀘스트 보상만 들어오지만, 나중에 쿠폰·이벤트 선물도 같은 자리를 쓴다.
import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchQuest, claimMail, setCoin, cachedQuest } from '../../state/questclient.js';
import useServerRetry, { sendWhenUp, isOffline } from '../useServerRetry.js';
import { agoOf } from '../../state/viewcache.js';
import { setInnerBack, releaseInnerBack } from '../../state/back.js';
// 이 화면 안에는 접을 단계가 없다 — 하단 뒤로가기는 App 이 홈으로 보낸다
const NO_INNER = () => false;
import { t } from '../../i18n/index.js';
import FitText from '../FitText.jsx';

const FROM = { d: 'q.tab.d', w: 'q.tab.w', m: 'q.tab.m' };

export default function Mailbox({ onBack }){
  const [box, setBox] = useState(null);
  const [coin, setC] = useState(0);
  const [busy, setBusy] = useState(true);
  const [msg, setMsg] = useState('');
  const [off, setOff] = useState(false);   // 서버에 못 붙었다 (그때는 '비어 있음' 이 아니라 그렇다고 알린다)
  // [stated] **서버에 못 닿았다(자는 중)** — '연결 못 함' 이 아니라 '접속 중', 깨면 알아서 다시 받는다 (2026-12-03)
  const [net, setNet] = useState(false);
  const [cached, setCached] = useState(false);   // 지금 보이는 건 지난번에 받아 둔 것
  const [cAt, setCAt] = useState(0);             // 그걸 받은 시각 ("3분 전에 받은 내용이에요")
  const [pend, setPend] = useState(null);        // 받는 중인 우편 번호('' = 전부) — 그 버튼에 "받는 중…"

  setInnerBack(NO_INNER);
  // **내가 건 것일 때만** 푼다 — 그냥 null 로 지우면 먼저 그려진 홈의 것까지 지워진다 (`back.js`)
  useEffect(() => () => releaseInnerBack(NO_INNER), []);

  const fresh = useRef(false);    // 서버 답을 한 번이라도 받았다 — 그 뒤엔 저장해 둔 걸로 덮지 않는다
  // 받는 중이다 — 그사이 '서버 깸' 으로 다시 받은 것이 끝나도 버튼을 다시 켜지 않는다(두 번 눌림 방지)
  const taking = useRef(false);
  const mounted = useRef(true);   // 화면을 나가면 기다리던 받기를 더 보내지 않는다
  useEffect(() => () => { mounted.current = false; }, []);
  const load = useCallback(async () => {
    const r = await fetchQuest();
    if (r && r.ok){
      fresh.current = true;
      setBox(r.mail || []); setC(r.coin | 0); setCoin(r.coin, (r.mail || []).length);
      setOff(false); setNet(false); setCached(false);
      // 서버에 닿았으니 "접속 중이라 다시 눌러 달라" 는 알림은 이제 틀린 말이다
      setMsg(m => (m === t('err.waitClaim') ? '' : m));
    } else {
      setBox(b => b || []);
      const n = !!(r && r.net);
      setNet(n); setOff(!n);
    }
    if (!taking.current) setBusy(false);
    return r;
  }, []);
  useEffect(() => {
    // [stated] **지난번 우편함을 먼저 보여 준다** (2026-12-03) — 서버가 자고 있어도 화면이 찬다
    let live = true;
    cachedQuest().then(c => {
      if (!live || !c || fresh.current) return;
      setBox(c.mail); setC(c.coin); setCached(true); setCAt(c.at || 0);
    }).catch(() => {});
    load();
    return () => { live = false; };
  }, [load]);
  const gaveUp = useServerRetry(net, load);
  // "3분 전에 받은 내용이에요" 가 화면을 켜 둔 동안에도 맞게 — 저장본을 보여 주는 동안만 30초마다 다시 그린다
  const [, reTick] = useState(0);
  useEffect(() => {
    if (!(net && cached)) return undefined;
    const id = setInterval(() => reTick(n => n + 1), 30000);
    return () => clearInterval(id);
  }, [net, cached]);

  const take = async id => {
    if (busy) return;
    setBusy(true); setMsg(''); setPend(id);
    taking.current = true;
    // [stated] 받기는 서버만 할 수 있다. **서버가 자는 중이면 보내지 않고 "받는 중…" 으로 기다렸다가,
    // 깨면 알아서 보낸다** (2026-12-04 — 예전엔 "잠시 후 다시 눌러 주세요"). 나가면 취소
    const r = await sendWhenUp(() => claimMail(id), {
      waitFirst: net, alive: () => mounted.current, onWait: () => setMsg(t(isOffline() ? 'err.waitNet' : 'err.waitAuto')) });
    if (r.cancelled) return;
    taking.current = false; setPend(null);
    // [stated] **"N 코인을 받았습니다" 알림은 안 띄운다.** 위쪽 코인 숫자가 바로 오르고
    // 받은 줄은 목록에서 사라지므로 그걸로 충분하다. 실패했을 때만 알린다
    if (r.ok){ setCoin(r.total, (r.mail || []).length); setMsg(''); }
    else if (r.gaveUp) setMsg(t('err.waitClaim'));
    else if (!r.unknown) setMsg(t('q.fail'));
    const now = await load();
    // 앞서 보낸 게 **답만 끊긴 채 받아졌을 수 있다** — 그럴 땐 짐작하지 않고 **다시 받아 온 우편함으로** 판단한다:
    // 그 우편이 빠졌으면 받아진 것(알림 없음), 남아 있으면 실패
    if (!r.ok && !r.gaveUp && r.unknown){
      const box2 = now && now.ok ? (now.mail || []) : null;
      const still = !box2 || (id ? box2.some(m => m.id === id) : box2.length > 0);
      setMsg(still ? t('q.fail') : '');
    }
  };

  const total = (box || []).reduce((s, m) => s + (m.coin | 0), 0);

  return (
    <div className="screen list mailbox">
      <header className="bar-top">
        <button className="icon-btn" onClick={onBack} aria-label={t('common.back')}>‹</button>
        <span className="title ic"><i className="head-ic m" />{t('mail.title')}</span>
        <span className="coin-tag">{(off || net) && !coin && !cached ? '-' : coin.toLocaleString()}</span>
      </header>

      <div className="menu wide-menu q-wrap">
      <div className="q-list">
        {(off || (net && gaveUp)) && <p className="hint q-off">{t('err.offline')}</p>}
        {net && !gaveUp && <p className="hint q-off">{t(cached ? 'err.waitCache' : 'err.waking', { ago: agoOf(t, cAt) })}</p>}
        {/* [stated] 없으면 **그냥 비운다** — '비어 있음' 을 크게 띄우지 않는다 */}
        {(box || []).map(m => (
          <div key={m.id} className="q-row">
            <div className="q-nm"><FitText>{t('mail.from', { p: t(FROM[m.p] || 'q.tab.d') })}</FitText></div>
            <div className="q-pay">+{(m.coin | 0).toLocaleString()}</div>
            {/* 받는 중이면 **버튼 크기는 그대로** 글자 자리에 도는 표시(`.pend`) — 글자를 바꾸면 폭이 달라져 줄이 밀린다 */}
            <button className={'room-btn' + (pend === m.id ? ' pend' : '')} onClick={() => take(m.id)} disabled={busy}
                    aria-busy={pend === m.id} aria-label={pend === m.id ? t('q.taking') : undefined}>
              <span className="t">{t('mail.take')}</span>
            </button>
          </div>
        ))}
        {/* 못 받았고 저장본도 없으면 비었는지 모른다 — '비어 있음' 대신 위의 접속 안내만 */}
        {box && !box.length && (cached || !(off || net)) && <p className="res-wait">{t('mail.empty')}</p>}
      </div>

      {/* [stated] **퀘스트의 [보상 한번에 받기] 와 같은 버튼으로** (2026-10-21 — 예전엔 금속 틀 [전부 받기 (N 코인)]).
          목록 바로 밑에 늘 있고, 받을 게 없으면 꺼진다 */}
      <button className={'q-takeall' + (pend === '' ? ' pend' : '')} disabled={busy || !total} onClick={() => take('')}
              aria-busy={pend === ''} aria-label={pend === '' ? t('q.taking') : undefined}>
        {t('q.takeAll')}
      </button>
      {/* 위 줄이 이미 "서버에 접속 중이에요" 라고 하면 기다림 안내는 뒷말만 — 같은 말을 두 번 안 한다 */}
      {msg && <p className="res-wait">{net && !gaveUp && msg === t('err.waitAuto') ? t('err.waitAutoShort') : msg}</p>}
      </div>
    </div>
  );
}
