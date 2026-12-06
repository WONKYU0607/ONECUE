// [stated] **월 출석 창** (2026-12-06) — 홈 위에 뜨는 창.
//
// [stated] **앱을 켜고 홈에 오면 오늘 출석을 안 했을 때 자동으로 맨 먼저 뜬다** (App 이 연다). 홈 달력 칸으로도 연다.
// [stated] **누를 것 없이 창이 뜨면 알아서 오늘 칸에 도장이 찍히고 보상이 들어간다** (2026-12-06 — 처음엔 [출석하기] 를
// 눌러야 했다). 창이 다 펼쳐진 뒤(`AUTO_MS`) 받으러 가고, 서버가 받았다고 하면 도장이 내려온다.
// 서버가 자는 중이면 깰 때까지 기다렸다가 찍는다. 끝내 못 받았으면 그때만 [출석하기] 로 다시 할 수 있다
//
// 이번 달 **n번째 출석이 n번째 칸** (빠진 날이 있어도 다음 칸부터). 칸 수는 그 달 날짜 수. 1일(한국 아침 9시)에 처음부터.
// 코인만 준다 — 보통 200 · 7번째 1,000 · 14번째 1,500 · 21번째 2,000 · 28번째 3,000 · 29~31번째 300.
// 광고를 보면 그날 보상을 한 번 더 (하루 한 번).
// 받기는 서버가 판정한다. 서버가 자는 중이면 우편함처럼 기다렸다가 깨면 알아서 보낸다.
// [stated] "N 코인을 받았습니다" 알림은 안 띄운다 — 칸에 도장이 찍히고 창 위쪽 코인이 오른다
import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchQuest, setCoin, coinNow, coinKnown, onCoin, whoAmI, adTicket, noadsNow, onNoads } from '../state/questclient.js';
import { attNow, onLevel, claimAttend, setLevelData } from '../state/levelclient.js';
import { attReward, attBig, attDays } from '../state/level.js';
import useServerRetry, { sendWhenUp, isOffline } from './useServerRetry.js';
import useOverlayBack from './useOverlayBack.js';
import { showRewardedFor, preloadRewarded } from '../state/ads.js';
import { sfx } from '../game/audio.js';
import { t, getLang } from '../i18n/index.js';
// 광고 제거를 샀으면 '광고' 를 뺀 글 (문구 열쇠를 이어붙이지 않는다 — 번역 검사가 못 찾는다)
const AD_TXT = { on: 'att.ad', free: 'att.adFree' };
// 도장이 내려와 칸에 닿는 순간 (CSS `attStampIn` 의 55%) — 그때 소리를 낸다
const STAMP_HIT_MS = 260;
// 창이 튀어나오는 움직임(.34초)이 끝난 뒤 받으러 간다 — 도장이 창과 같이 흔들리지 않게
const AUTO_MS = 380;

/** 그 달 이름 — 한국어 "12월", 영어 "December" */
function monthName(m){
  const mo = +String(m).slice(5, 7);
  if (!(mo >= 1 && mo <= 12)) return '';
  try { return new Intl.DateTimeFormat(getLang() === 'ko' ? 'ko-KR' : 'en-US', { month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, mo - 1, 15))); } catch { return String(mo); }
}

export default function AttendPop({ onClose }){
  const [att, setAtt] = useState(attNow());
  const [coin, setC] = useState(coinNow());
  const [cKnown, setCKnown] = useState(coinKnown());
  const [busy, setBusy] = useState(false);
  const [pend, setPend] = useState('');          // 'take' | 'ad' — 그 버튼에 도는 표시
  const [msg, setMsg] = useState('');
  const [net, setNet] = useState(false);
  const [off, setOff] = useState(false);
  const [noads, setNoads] = useState(noadsNow());
  const [stamp, setStamp] = useState(0);         // 방금 도장을 찍는 칸 번호 (연출 중)
  const [failed, setFailed] = useState(false);   // 알아서 받기가 끝내 안 됐다 → [출석하기] 로 다시

  useOverlayBack(true, () => { onClose(); return true; });
  useEffect(() => onNoads(v => setNoads(v)), []);
  useEffect(() => onLevel(() => setAtt(attNow())), []);
  useEffect(() => onCoin(c => { setC(c); setCKnown(true); }), []);

  const mounted = useRef(true);
  // 개발 화면의 StrictMode 는 붙였다 뗐다 다시 붙인다 — 다시 붙을 때 살아 있다고 되돌린다
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const load = useCallback(async () => {
    const r = await fetchQuest();
    if (r && r.ok){
      setCoin(r.coin, (r.mail || []).length);
      setAtt(attNow()); setNet(false); setOff(false);
      setMsg(m => (m === t('err.waitClaim') ? '' : m));
    } else {
      const n = !!(r && r.net);
      setNet(n); setOff(!n);
    }
    return r;
  }, []);
  useEffect(() => { load(); }, [load]);
  const gaveUp = useServerRetry(net, load);

  // 날이 바뀌면(한국 아침 9시) 칸·버튼을 다시 본다 — 창을 켜 둔 채 넘어가도
  useEffect(() => {
    const id = setInterval(() => setAtt(attNow()), 30000);
    return () => clearInterval(id);
  }, []);

  const a = att;                                  // null = 서버에게 한 번도 못 받았다
  const done = !!(a && a.done);
  const n = a ? a.n | 0 : 0;

  const take = async () => {
    if (busy || !a || done) return;
    setBusy(true); setPend('take'); setMsg(''); setFailed(false);
    const r = await sendWhenUp(() => claimAttend(), {
      waitFirst: net, alive: () => mounted.current, onWait: () => setMsg(t(isOffline() ? 'err.waitNet' : 'err.waitAuto')) });
    if (r.cancelled) return;
    setPend(''); setBusy(false);
    if (r.ok){
      // [stated] **도장 찍히는 연출** — 새 칸에 도장이 위에서 내려와 쾅. 닿는 순간 소리
      const now = attNow();
      setAtt(now); setMsg('');
      if (now && now.n > 0){
        setStamp(now.n);
        setTimeout(() => { try { sfx.stamp(); } catch { /* 소리가 안 나도 도장은 찍힌다 */ } }, STAMP_HIT_MS);
        setTimeout(() => { if (mounted.current) setStamp(0); }, 1200);
      }
      return;
    }
    if (r.gaveUp){ setMsg(t('err.waitClaim')); setFailed(true); return; }
    // 서버가 "이미 했다" 고 하면(다른 기기·답만 끊김) 실패가 아니다 — 받아 온 값이 칸을 채운다
    await load();
    const now = attNow();
    const ok = !!(now && now.done);
    setMsg(ok ? '' : t('q.fail'));
    if (!ok && mounted.current) setFailed(true);
  };

  // [stated] **창이 뜨면 알아서 받는다** — 한 번만 (실패하면 [출석하기] 로 다시)
  const autoTried = useRef(false);
  const takeRef = useRef(take);
  takeRef.current = take;
  // 기다리는 동안 `a` 가 새 값으로 바뀌어도(서버 답·30초 확인) 걸어 둔 시계를 지우지 않는다 — 지우면 다시 안 건다.
  // 창이 닫혔으면 시계가 울려도 아무것도 안 한다
  useEffect(() => {
    if (autoTried.current || !a || done) return;
    autoTried.current = true;
    setTimeout(() => { if (mounted.current) takeRef.current(); }, AUTO_MS);
  }, [a, done]);

  // 받으러 가기 전·받는 중에는 [출석하기] 대신 도는 표시 (눌러야 하는 것처럼 보이지 않게).
  // 서버에 끝내 못 닿았거나(`off`·포기) 받기가 실패했을 때만 [출석하기]
  const auto = !done && !failed && !off && !(net && gaveUp);

  // ── 광고 보고 한 번 더 ──
  const canAd = !!a && done && !a.ad;
  useEffect(() => {
    if (!canAd || noads) return undefined;
    let live = true;
    whoAmI().then(u => { if (live && u) preloadRewarded('att', u.uid); }).catch(() => {});
    return () => { live = false; };
  }, [canAd, noads]);
  const watchAd = async () => {
    if (busy || !canAd) return;
    setBusy(true); setPend('ad'); setMsg('');
    const finish = note => { if (!mounted.current) return; setMsg(note); setPend(''); setBusy(false); };
    // [stated] **AdMob 이 서버로 직접 알려 준 것만 보상이 된다** — 티켓 광고와 같은 길 (`PvpBox` `watchAd`).
    // 광고 제거를 샀으면 광고 없이 바로 받는다
    const who = noads ? null : await whoAmI().catch(() => null);
    const r = noads ? { ok: true, nonce: Math.random().toString(36).slice(2, 12) + Date.now().toString(36) }
      : await showRewardedFor('att', who ? who.uid : '');
    const nonce = (r && r.nonce) || '';
    if (!r || !r.ok){ finish(t(r && r.why === 'skip' ? 'att.adSkip' : 'ad.loadFail')); return; }
    let g = await adTicket('att', nonce);
    for (let i = 0; i < 10 && g && g.why === 'wait'; i++){
      if (mounted.current) setMsg(t('ad.checking'));
      await new Promise(res => setTimeout(res, 1500));
      g = await adTicket('att', nonce);
    }
    if (g && g.att) setLevelData({ att: g.att });
    if (g && typeof g.total === 'number') setCoin(g.total);
    if (mounted.current) setAtt(attNow());
    if (g && g.why === 'wait'){ finish(t('att.adLate')); return; }
    finish(g && (g.ok || g.why === 'full') ? '' : t('q.fail'));
  };

  // [stated] 칸 수는 **이번 달 날짜 수** (28·29·30·31) — 달은 퀘스트와 같은 열쇠(UTC = 한국 아침 9시)
  const month = a ? a.m : new Date().toISOString().slice(0, 7);
  const days = attDays(month);
  const cells = [];
  for (let i = 1; i <= days; i++){
    const got = i <= n;
    const next = !done && i === n + 1;           // 오늘 출석하면 채워질 칸
    const pay = attReward(i);
    cells.push(
      <div key={i} data-n={i}
           className={'att-cell' + (got ? ' got' : '') + (next ? ' next' : '') + (attBig(i) ? ' hi' : '')
             + (stamp === i ? ' stamping' : '')}>
        <span className="att-no">{i}</span>
        <i className={'att-coin' + (pay >= 1000 ? ' pile' : '')} />
        <span className="att-pay">{pay.toLocaleString()}</span>
        {next && <span className="att-today">{t('att.today')}</span>}
        {got && <span className={'att-stamp' + (stamp === i ? ' new' : '')} aria-label={t('att.gotCell')} />}
      </div>
    );
  }

  const adLabel = a && a.ad ? t('att.adDone')
    : t(noads ? AD_TXT.free : AD_TXT.on, { c: attReward(done ? n : n + 1).toLocaleString() });

  return (
    <div className="gpop-back att-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="gpop att-pop" role="dialog" aria-label={t('att.title')}>
        <div className="att-head">
          <i className="att-hic" />
          <div className="att-ht">
            <h2>{t('att.title')}</h2>
            <span className="att-sub">{monthName(month)}</span>
          </div>
          <span className="att-coins"><i className="coin-ico" />{cKnown ? coin.toLocaleString() : '-'}</span>
          <button className="sheet-x att-x" aria-label={t('common.close')} onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8"
                 strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        {(off || (net && gaveUp)) && <p className="att-note">{t('err.offline')}</p>}
        {net && !gaveUp && <p className="att-note">{t('err.waking')}</p>}

        {/* 이번 달 몇 번 — 글 · 막대 · n/날짜 수 */}
        {a && (
          <div className="att-prog">
            <span className="att-prog-t">{t('att.count', { n })}</span>
            <span className="att-prog-bar"><i style={{ width: Math.round(n / days * 100) + '%' }} /></span>
            <span className="att-prog-n">{n}/{days}</span>
          </div>
        )}
        <div className="att-grid">{cells}</div>
        <p className="att-rule">{t('att.rule')}</p>

        <div className="att-acts">
          {/* 받는 중이면 도는 표시, 받았으면 창을 닫는 [확인]. 자동으로 못 받았을 때만 [출석하기] */}
          {done
            ? <button className="sheet-go att-take ok" onClick={onClose}>{t('common.ok')}</button>
            : <button className={'sheet-go att-take' + (pend === 'take' || auto ? ' pend' : '')} disabled={busy || !a || auto}
                      onClick={take} aria-busy={pend === 'take' || auto}
                      aria-label={pend === 'take' || auto ? t('q.taking') : undefined}>
                {t('att.take')}
              </button>}
          {/* 오늘 출석한 뒤에만 켜진다. 받았으면 꺼지고 글이 바뀐다 */}
          <button className={'sheet-go att-ad' + (pend === 'ad' ? ' pend' : '')} disabled={busy || !canAd} onClick={watchAd}
                  aria-busy={pend === 'ad'}>
            {!noads && !(a && a.ad) && <i className="att-adic" aria-hidden="true" />}
            <span>{adLabel}</span>
          </button>
        </div>
        {msg && <p className="att-note">{net && !gaveUp && msg === t('err.waitAuto') ? t('err.waitAutoShort') : msg}</p>}
      </div>
    </div>
  );
}
