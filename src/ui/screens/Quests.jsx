// 퀘스트 화면. [stated] 일일 6 · 주간 8 · 월간 7.
//
// 진행도·보상은 **서버가 쥔다** — 여기서는 받아 와서 보여주고, [받기] 를 누르면 서버가 판정한다.
// **못 받아도 화면은 떠야 한다** (서버가 자고 있을 수 있다).
import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchQuest, claimQuest, setCoin, withTime, cachedQuest } from '../../state/questclient.js';
import useServerRetry, { sendWhenUp, isOffline } from '../useServerRetry.js';
import { agoOf } from '../../state/viewcache.js';
import { questsOf, PAY, doneOf, allDone, claimable } from '../../state/quests.js';
import { setInnerBack, releaseInnerBack } from '../../state/back.js';
// 이 화면 안에는 접을 단계가 없다 — 하단 뒤로가기는 App 이 홈으로 보낸다
const NO_INNER = () => false;
import { t } from '../../i18n/index.js';
import FitText from '../FitText.jsx';

const TABS = [['d', 'q.tab.d'], ['w', 'q.tab.w'], ['m', 'q.tab.m']];
// **문구 열쇠를 이어붙이지 말 것** — 변수를 더해 만들면 번역 검사가 못 찾는다
const ALL_KEY = { d: 'q.allD', w: 'q.allW', m: 'q.allM' };

/** 초를 `분:초` 로. 시간 퀘스트만 이렇게 보여준다 */
const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

// 빠른 매칭 찾는 단계 문구 (홈 PVP 칸과 같은 열쇠)
const STAGE = { waking: 'home.sWaking', connecting: 'home.sWaking', retrying: 'home.sWaking',
                waiting: 'home.sSearch', matched: 'home.sFound', vs: 'home.sFound' };

export default function Quests({ onBack, search }){
  const [tab, setTab] = useState('d');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  // [stated] **서버에 못 붙었으면 그렇다고 보여 준다** (2026-11-01) — 예전엔 0/목표·코인 0 으로 그려
  // 진행이 날아간 것처럼 보였다
  const [off, setOff] = useState(false);
  // [stated] 접속 시간은 **창을 보고 있는 동안 초 단위로 올라간다**.
  // 서버에는 1분마다 몰아서 보내므로, 그 사이는 이번에 켠 뒤 쌓인 초를 더해 보여준다
  const [, tickNow] = useState(0);

  setInnerBack(NO_INNER);
  // **내가 건 것일 때만** 푼다 — 그냥 null 로 지우면 먼저 그려진 홈의 것까지 지워진다 (`back.js`)
  useEffect(() => () => releaseInnerBack(NO_INNER), []);

  // [stated] **서버에 못 닿았다(자는 중)** — 이때는 '연결 못 함' 이 아니라 '접속 중' 이고, 깨면 알아서 다시 받는다 (2026-12-03)
  const [net, setNet] = useState(false);
  const [msg, setMsg] = useState('');
  // 받는 중이다 — 그사이 '서버 깸' 으로 다시 받은 것이 끝나도 버튼을 다시 켜지 않는다(두 번 눌림 방지)
  const taking = useRef(false);
  const mounted = useRef(true);   // 화면을 나가면 기다리던 받기를 더 보내지 않는다
  useEffect(() => () => { mounted.current = false; }, []);
  // 받는 중인 것 `{tab, id}` (id '' = 한번에) — 그 버튼에 "받는 중…". **탭도 같이 본다** —
  // 기다리는 동안 다른 탭으로 가면 그 탭의 [받기]·[한번에] 는 받는 중이 아니다
  const [pend, setPend] = useState(null);
  const isPend = id => !!pend && pend.tab === tab && pend.id === id;

  const load = useCallback(async () => {
    const r = await fetchQuest();
    if (r && r.ok){
      setData(r); setCoin(r.coin, (r.mail || []).length); setOff(false); setNet(false);
      setMsg(m => (m === t('err.waitClaim') ? '' : m));   // 서버에 닿았으니 이제 틀린 말
    }
    else {
      setData(d => d || { d: { v: {}, got: [] }, w: { v: {}, got: [] }, m: { v: {}, got: [] }, coin: 0 });
      const n = !!(r && r.net);
      setNet(n); setOff(!n);
    }
    if (!taking.current) setBusy(false);
    return r;
  }, []);
  useEffect(() => {
    // [stated] **지난번 내용을 먼저 보여 준다** (2026-12-03) — 서버가 자고 있어도 화면이 찬다. 서버 답이 오면 덮어쓴다
    let live = true;
    cachedQuest().then(c => { if (live && c) setData(d => (d && d.ok && !d.cached ? d : c)); }).catch(() => {});
    load();
    return () => { live = false; };
  }, [load]);
  const gaveUp = useServerRetry(net, load);
  useEffect(() => {
    const id = setInterval(() => tickNow(v => v + 1), 1000);
    return () => clearInterval(id);
  }, []);

  // 시간 퀘스트는 **서버 값에 아직 안 들어간 초까지** 얹어 보여준다 —
  // 서버에는 1분마다 몰아 보내므로 그 사이 숫자가 멈추거나 되돌아가면 안 올라가는 줄 안다
  const per = withTime(tab, (data && data[tab]) || { v: {}, got: [] });
  const list = questsOf(tab);
  const pay = PAY[tab];
  // [stated] **보상 한번에 받기** — 이 탭에서 지금 받을 수 있는 걸 전부(전부 완료 보상 포함)
  const ready = claimable(tab, per);

  // [stated] **퀘스트마다 [받기]**. `id` 없이 부르면 이 탭 전부 ([보상 한번에 받기]).
  // 받을 자격은 서버가 다시 판정한다
  const take = async (id = '') => {
    if (busy) return;
    setBusy(true);
    // [stated] **"N 코인을 받았습니다" 알림은 안 띄운다.** 코인 숫자와 [받음] 표시로 충분하다
    setMsg(''); setPend({ tab, id });
    taking.current = true;
    // [stated] 받기는 서버만 할 수 있다. **서버가 자는 중이면 보내지 않고 "받는 중…" 으로 기다렸다가,
    // 깨면 알아서 보낸다** (2026-12-04 — 예전엔 "잠시 후 다시 눌러 주세요"). 나가면 취소
    const r = await sendWhenUp(() => claimQuest(tab, id), {
      waitFirst: net, alive: () => mounted.current, onWait: () => setMsg(t(isOffline() ? 'err.waitNet' : 'err.waitAuto')) });
    if (r.cancelled) return;
    taking.current = false; setPend(null);
    if (r.ok){ setCoin(r.total); setMsg(''); }
    else if (r.gaveUp) setMsg(t('err.waitClaim'));
    const now = await load();
    // [stated] **서버가 안 된다고 하면 알린다** (2026-12-04 — 예전엔 아무 말도 없었다). 다만 짐작하지 않고
    // **다시 받아 온 퀘스트로** 판단한다: 이미 [받음] 이면(답만 끊겼거나 다른 기기에서 받음) 알리지 않고,
    // 아직 받을 수 있으면 "받지 못했습니다"
    if (!r.ok && !r.gaveUp){
      const per2 = now && now.ok ? now[tab] : null;
      const got2 = (per2 && per2.got) || [];
      const done = !!per2 && (id === '' ? !claimable(tab, per2) : got2.includes(id));
      setMsg(done ? '' : t('q.fail'));
    }
  };

  const valOf = q => (per.v && per.v[q.id]) | 0;

  return (
    <div className="screen list quests">
      <header className="bar-top">
        <button className="icon-btn" onClick={onBack} aria-label={t('common.back')}>‹</button>
        <span className="title ic"><i className="head-ic q" />{t('q.title')}</span>
        <span className="coin-tag">{(off || net) && !(data && data.ok) ? '-' : (data ? data.coin : 0).toLocaleString()}</span>
      </header>

      {/* [stated] **찾는 중에도 퀘스트를 볼 수 있다** — 계속 찾고 있다는 걸 한 줄로 보여준다 */}
      {search && (
        <p className={'q-searching' + (search.stage === 'error' ? ' err' : '')}>
          {search.stage === 'error'
            ? (search.err || t('match.failed'))
            : `${t(STAGE[search.stage] || 'home.sSearch')} ${t('match.sec', { s: search.sec | 0 })}`}
        </p>
      )}

      <div className="menu wide-menu q-wrap">
      <div className="q-tabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={'room-btn' + (tab === k ? ' on' : '')}
                  onClick={() => setTab(k)}>
            <span className="t">{t(label)}</span>
          </button>
        ))}
      </div>

      <div className="q-list">
        {(off || (net && gaveUp)) && <p className="hint q-off">{t('err.offline')}</p>}
        {net && !gaveUp && <p className="hint q-off">{t(data && data.cached ? 'err.waitCache' : 'err.waking', { ago: agoOf(t, data && data.at) })}</p>}
        {/* 위 줄이 이미 "서버에 접속 중이에요" 라고 하면 기다림 안내는 뒷말만 — 같은 말을 두 번 안 한다 */}
        {msg && <p className="hint q-off">{net && !gaveUp && msg === t('err.waitAuto') ? t('err.waitAutoShort') : msg}</p>}
        {list.map(q => {
          const v = valOf(q);
          const done = doneOf(q, { [q.id]: v });
          const got = (per.got || []).includes(q.id);
          return (
            <div key={q.id} className={'q-row' + (done ? ' done' : '') + (got ? ' got' : '')}>
              <div className="q-nm"><FitText>{t(q.k)}</FitText></div>
              <div className="q-bar">
                <i style={{ width: Math.min(100, v / q.goal * 100) + '%' }} />
                <span>{q.time ? `${mmss(v)} / ${mmss(q.goal)}` : `${v} / ${q.goal}`}</span>
              </div>
              <div className="q-pay">{`+${pay.each}`}</div>
              {/* 받는 중이면 **버튼 크기는 그대로** 글자 자리에 도는 표시(`.pend`) — 글자를 "받는 중…" 으로 바꾸면
                  영어(Claiming…)에서 버튼이 넓어져 퀘스트 이름이 잘렸다 */}
              <button className={'q-get' + (isPend(q.id) ? ' pend' : '')} disabled={busy || off || !done || got}
                      aria-busy={isPend(q.id)} aria-label={isPend(q.id) ? t('q.taking') : undefined}
                      onClick={() => take(q.id)}>{got ? t('q.done') : t('q.get')}</button>
            </div>
          );
        })}

        {/* [stated] **전부 완료 보상**은 마지막 퀘스트 바로 밑에 한 줄로 붙인다
            (예전엔 목록 밖에 점선 상자로 따로 떠 있었다) */}
        {(() => {
          const on = allDone(tab, per);
          const gotAll = (per.got || []).includes('all');
          return (
            <div className={'q-row q-bonus' + (on ? ' done' : '') + (gotAll ? ' got' : '')}>
              <div className="q-nm"><FitText>{t(ALL_KEY[tab])}</FitText></div>
              <div className="q-pay">{`+${pay.all}`}</div>
              <button className={'q-get' + (isPend('all') ? ' pend' : '')} disabled={busy || !on || gotAll}
                      aria-busy={isPend('all')} aria-label={isPend('all') ? t('q.taking') : undefined}
                      onClick={() => take('all')}>{gotAll ? t('q.done') : t('q.get')}</button>
            </div>
          );
        })()}
      </div>

      {/* [stated] 전부 완료 보상 줄 **바로 밑**. 목록이 길어 굴러가도 이 버튼은 늘 보인다 */}
      <button className={'q-takeall' + (isPend('') ? ' pend' : '')} disabled={busy || !ready} onClick={() => take()}
              aria-busy={isPend('')} aria-label={isPend('') ? t('q.taking') : undefined}>
        {t('q.takeAll')}
      </button>
      </div>
    </div>
  );
}
