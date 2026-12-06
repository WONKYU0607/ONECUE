import { useEffect, useRef, useState } from 'react';
import { TEAMS } from '../../game/config.js';
import { ffaRanks } from '../../game/ffa.js';
import { t } from '../../i18n/index.js';
import { sfx } from '../../game/audio.js';
import { leftFor, socLeft } from '../../state/tickets.js';

// [stated] 점수가 굴러가는 시간
const ROLL_MS = 1000;

// 라운드 결과 창.
// 예전엔 캔버스에 YOU WIN만 띄우고 끝이라 **뭘 잘했는지 알 수가 없었다.**
// 점수제가 붙으면 여기에 증감·연승·광고 방어가 들어가므로 자리를 미리 잡아둔다.
// 열쇠만. 그릴 때 번역한다 (언어를 바꿔도 따라오게)
const LABEL = { win: 'res.win', lose: 'res.lose', draw: 'res.draw' };

// **닉네임이 있으면 그걸 쓴다.** 서버가 슬롯별로 실어 보낸다.
// 없으면(AI·연습·옛 서버) 예전처럼 나/팀원1/상대2 식으로 부른다
function name(r, sum){
  if (r.nick) return r.nick;
  if (r.self) return t('common.me');
  if (sum.ffa) return t('res.slotN', { n: r.slot + 1 });
  const same = sum.rows.filter(x => x.mine === r.mine && !x.self);
  const idx = same.findIndex(x => x.slot === r.slot) + 1;
  const base = r.mine ? t('res.mate') : t('res.foe');
  return same.length > 1 ? `${base}${idx}` : base;
}

// [stated] **받은 코인 — 아이콘과 숫자, 숫자는 0 에서 굴러 올라간다(1초 안).**
// 빠르게 시작해 끝에서 느려진다(마지막 자리가 또렷이 멈추게). 소리는 따로 안 낸다
const COIN_MS = 800;
function CoinGain({ n, xp = 0 }){
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now();
    const step = now => {
      const k = Math.min(1, (now - t0) / COIN_MS);
      setV(Math.round(n * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [n]);
  return (
    <div className="res-coin" data-n={n}>
      <i className="res-coin-ico" />
      <b>+{v.toLocaleString()}</b>
      {/* [stated] 이번 판 경험치 (2026-12-06) — 코인 옆에 작게 */}
      {xp > 0 && <span className="res-xp" data-xp={xp}>{t('res.xp', { n: xp })}</span>}
    </div>
  );
}

export default function Result({ result, summary, score, session, host, waiting, paused, onAuto, autoHome,
                                onAgain, onMode, onRoom, onNext, onHome, gain = 0, gainXp = 0 }){
  // [stated] **결과 화면에서 아무것도 안 누르면 다음 판을 못 한다** → 5초 뒤 저절로 로비로.
  // 다시 하기 신청을 받았거나(수락 창) 상대 응답을 기다리는 동안에는 **세지 않는다**
  // **`session.online` 은 앱 어디에서도 안 채우는 옛 값이다** — PVP 판인지로 본다
  const auto = session?.kind === 'pvp';
  const [left, setLeft] = useState(5);
  // [stated] **수락 창이 떠 있어도 5초는 센다** — 예전엔 창이 뜨면 세는 걸 멈춰서,
  // 상대가 답을 안 하면 신청한 쪽이 영영 기다렸다. 다 되면 **거절과 같게** 처리한다.
  // 신청해 놓고 기다리는 동안(`waiting`)만 멈춘다 — 상대의 5초가 대신 흐른다
  useEffect(() => {
    if (!auto || waiting) return undefined;
    const id = setInterval(() => setLeft(v => (v > 0 ? v - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [auto, waiting]);
  // **화면 전환은 그리는 도중이 아니라 따로** 부른다 (그리는 중에 부르면 React 가 경고한다)
  useEffect(() => {
    if (auto && left === 0 && !waiting) onAuto?.();
  }, [auto, left, waiting, onAuto]);
  // 빠른 매칭이면 티켓이 남아야 다시 찾을 수 있다. 그 밖(방·AI·연습)은 늘 가능
  // [stated] **튜토리얼을 끝낸 결과 화면엔 다시 하기가 없다** (2026-11-23) — 홈으로만. 다시 보려면 설정에서
  const canAgain = !session?.tuto && (session?.mode !== 'queue'
    || (session?.soccer ? socLeft() > 0 : leftFor(!!session?.ffa) > 0));
  // [stated] **기존 점수에서 1점씩 굴러 올라간다.** 걸리는 시간은 1초.
  // 소리도 같이 나는데, 300점이 오르면 300번을 낼 수 없으므로
  // **소리만 45ms 간격으로 솎아낸다** — 귀에는 '따르르륵' 으로 이어져 들린다
  const from = score ? (score.before | 0) : 0;
  const to = score ? (score.after | 0) : 0;
  const [shown, setShown] = useState(from);
  const lastBeep = useRef(0);
  useEffect(() => {
    setShown(from);
    if (!score || from === to) return;
    const up = to > from;
    const t0 = performance.now();
    let raf = 0;
    const step = now => {
      const k = Math.min(1, (now - t0) / ROLL_MS);
      const v = Math.round(from + (to - from) * k);
      setShown(v);
      if (now - lastBeep.current >= 45){ lastBeep.current = now; sfx.roll?.(up); }
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [score, from, to]);

  // [stated] **레트로 레벨업 음** — 점수가 올랐을 때 한 번. 승패 소리 뒤에 겹치지 않게 늦춘다
  useEffect(() => {
    if (!score || !(score.delta > 0)) return;
    // 굴림이 끝나고 나서 울린다 (겹치면 둘 다 안 들린다)
    const id = setTimeout(() => sfx.rankUp?.(), ROLL_MS + 120);
    return () => clearTimeout(id);
  }, [score]);
  const label = t(LABEL[result] || 'res.draw');
  const rows = summary?.rows || [];
  const total = summary?.totalDealt || 0;
  // 개인전은 팀이 없으니 한 줄로, 팀전은 우리 편 먼저
  // 개인전 줄 순서 = 등수. 승자·코인과 **같은 등수**(`ffa.js`)를 쓴다 — 화면이 따로 정렬하면 또 어긋난다
  const rk = summary?.ffa && summary.state ? ffaRanks(summary.state) : null;
  const ordered = summary?.ffa
    ? [...rows].sort((a, b) => (rk ? rk[a.slot] - rk[b.slot] : 0) || b.hp - a.hp || b.dealt - a.dealt || a.slot - b.slot)
    : [...rows].sort((a, b) => (b.mine - a.mine) || (b.hp - a.hp));

  return (
    <div className="screen list">
      <header className="bar-top">
        <span className="spacer" />
        <span className={'title res-' + (result || 'draw')}>{label}</span>
        <span className="spacer" />
      </header>

      <div className="menu wide-menu">
        {session?.tuto && <p className="res-wait">{t('res.tutoDone')}</p>}
        {/* [stated] **이번 판에 받은 코인** — 빠른 매칭(이기면 100·연승 가산, 지면 50)과
            AI 모드 단계 첫 클리어. 친구방·연습·이미 받은 AI 단계는 코인이 없어 안 뜬다 */}
        {gain > 0 && <CoinGain n={gain} xp={gainXp} />}
        {/* 점수 변화 — PVP만. 어떻게 나온 값인지 같이 보여준다 */}
        {score && (
          <div className="resbox scorebox">
            <div className="sc-main">
              {/* [stated] **축구를 이겼는데 '총격전 +900' 으로 떴다** — 여기서 `soccer` 를
                  안 봐서 축구가 총격전으로 찍혔다. 점수 계산(골x100x연승)은 맞았고 이름만 틀렸다 */}
              <span className="sc-kind">
                {score.kind === 'melee' ? t('mode.melee')
                  : (score.kind === 'soccer' ? t('mode.soccer') : t('mode.gun'))}
              </span>
              <b className={'sc-delta ' + (score.delta > 0 ? 'up' : score.delta < 0 ? 'down' : '')}>
                {score.delta > 0 ? '+' : ''}{score.delta}
              </b>
              <span className="sc-after">{shown.toLocaleString()}</span>
            </div>
            <div className="sc-why">
              {score.reason === 'leave' && <span>{t('res.leaveP')}</span>}
              {score.reason === 'teamLeft' && <span>{t('res.teamLeft')}</span>}
              {!score.reason && score.rank > 0 && <span>{t('res.rank', { n: score.rank })}</span>}
              {!score.reason && score.total > 0 &&
                <span>{t('res.myShare', { n: Math.round(score.mine / score.total * 100) })}</span>}
              {score.odds > 1 && <span className="hi">{t('res.odds', { m: score.odds.toFixed(1) })}</span>}
              {score.streakMul > 1 && <span className="hi">{t('res.streak', { n: score.streak, m: score.streakMul.toFixed(1) })}</span>}
            </div>
          </div>
        )}

        {/* [stated] **축구는 체력·기여도가 없다** — 결과와 점수만 보여준다 */}
        {summary && summary.soccer && (
          <div className="resbox">
            <div className="res-sum">
              <span className="res-goals">
                {summary.myGoals | 0} : {summary.foeGoals | 0}
              </span>
              {summary.timeout && <span className="res-tag">{t('res.timeUp')}</span>}
            </div>
          </div>
        )}

        {summary && !summary.soccer && (
          <div className="resbox">
            <div className="res-sum">
              {summary.ffa
                ? <span>{t('res.ffaN', { n: summary.n })}</span>
                : <span>{t('res.hpLeft', { a: summary.myHp, b: summary.foeHp })}</span>}
              {summary.timeout && <span className="res-tag">{t('res.timeUp')}</span>}
            </div>

            {/* 막대는 **기여도**. 남은 체력은 대부분 0이라 막대로는 정보가 없다 */}
            <div className="res-head">
              <span className="who" />
              <span className="bar">{t('res.share')}</span>
              <span className="num">{t('res.hp')}</span>
              <span className="num dmg">{t('res.dmg')}</span>
            </div>
            <div className="res-rows">
              {ordered.map(r => (
                <div key={r.slot} className={'res-row' + (r.self ? ' me' : '') + (r.mine ? '' : ' foe')}>
                  <span className="dot" style={{ background: TEAMS[r.color % TEAMS.length].m }} />
                  <span className="who">{name(r, summary)}</span>
                  <span className="bar">
                    <span className="fill" style={{ width: (total ? r.dealt / total * 100 : 0) + '%' }} />
                  </span>
                  <span className="num">{r.hp}</span>
                  <span className="num dmg">{r.dealt}</span>
                  {r.off && <span className="res-tag">{t('res.left')}</span>}
                </div>
              ))}
            </div>
            {total > 0 && (
              <p className="res-mine">
                {t('res.myShare', { n: Math.round((rows.find(r => r.self)?.dealt || 0) / total * 100) })}
              </p>
            )}
          </div>
        )}

        {/* [stated] **판이 끝나면 방으로 돌아온다** — 온라인에서는 방장만 다시 시작한다.
            나머지는 기다린다(방장이 누르면 저절로 넘어간다) */}
        {/* 관전자는 자리가 없으므로 다시 하기도 없다 */}
        {/* [stated] **티켓이 없으면 버튼을 아예 안 그린다** — '티켓 없음' 을 띄워봐야
            누를 수도 없는 자리만 차지한다 */}
        {/* [stated] 신청해 놓고 기다리는 중 */}
        {waiting && <p className="res-wait">{t('again.wait')}</p>}
        {!waiting && (!session?.online || (host && !session?.watching)) && canAgain && (
          <button className="menu-btn primary" onClick={onAgain}>
            <span className="t">{t('res.again')}</span>
          </button>
        )}
        {/* [stated] **판이 끝나면 방으로 돌아온다** — 종목·인원은 로비에서 고른다 */}
        {!waiting && onRoom && (
          <button className="menu-btn primary" onClick={onRoom}>
            <span className="t">{t('res.toRoom')}</span>
          </button>
        )}
        {/* [stated] 버튼 밑에 남은 시간 */}
        {auto && !waiting && (
          // [stated] **빠른 매칭은 홈으로 간다** — 예전엔 늘 "로비로 돌아갑니다" 라고 해 놓고 홈으로 갔다 (2026-10-21).
          // 어디로 갈지는 App 이 `onAuto`·`backToRoom` 과 같은 조건(방 + 만든·들어간 방)으로 정해 준다
          <p className="res-auto">{t(autoHome ? 'res.autoHome' : 'res.autoBack', { s: left })}</p>
        )}
        {!onRoom && (<>
        {/* [stated] 아래 종목·인원 단추는 **빠른 매칭에서는 안 보인다** (2026-11-01) — 빠른 매칭의 다시 하기는 새로 찾기라
            여기서 바꿔도 쓸 데가 없었고, 서버도 이제 빠른 매칭 방의 종목·인원 바꾸기를 받지 않는다(티켓 없이 새 판을 여는 길이었다) */}
        {/* [stated] **방장은 종목도 바꿀 수 있다** — 인원수는 그대로라 자리가 안 흔들린다.
            축구는 1대1·2대2 뿐, 개인전은 칼전만 */}
        {session?.online && host && !session?.watching && session?.mode !== 'queue' && (
          <div className="res-modes">
            {[['gun', { melee: false, ffa: false, soccer: false }, 'mode.gun'],
              ['melee', { melee: true, ffa: false, soccer: false }, 'mode.melee'],
              ['soccer', { melee: false, ffa: false, soccer: true }, 'mode.soccer']]
              .filter(([k]) => !(k === 'soccer' && (session.n || 2) > 4))
              .map(([k, m, label]) => {
                const now = k === 'soccer' ? !!session.soccer
                          : k === 'melee' ? (!!session.melee && !session.soccer)
                          : (!session.melee && !session.soccer);
                return (
                  <button key={k} className={'menu-btn pick' + (now ? ' primary' : '')}
                          disabled={now} onClick={() => onMode?.(m)}>
                    <span className="t">{t(label)}</span>
                  </button>
                );
              })}
          </div>
        )}
        {/* [stated] **인원 바꾸기** — 줄이면 뒤에 앉은 사람부터 관전으로 간다.
            축구는 1대1·2대2 뿐, 개인전은 3~6명 */}
        {session?.online && host && !session?.watching && session?.mode !== 'queue' && (
          <div className="res-modes">
            {(session.soccer ? [2, 4] : session.ffa ? [3, 4, 5, 6] : [2, 4, 6]).map(k => {
              const now = (session.n || 2) === k;
              return (
                <button key={k} className={'menu-btn pick' + (now ? ' primary' : '')}
                        disabled={now}
                        onClick={() => onMode?.({ melee: !!session.melee, ffa: !!session.ffa,
                                                  soccer: !!session.soccer, n: k })}>
                  <span className="t">{session.ffa ? t('pvp.players', { n: k }) : `${k / 2} vs ${k / 2}`}</span>
                </button>
              );
            })}
          </div>
        )}
        {session?.online && (!host || session?.watching) && (
          <p className="res-wait">{t(session?.watching ? 'room.watching' : 'res.waitHost')}</p>
        )}
        </>)}
        {/* [stated] **AI 모드에서 이겼으면 바로 다음 단계로** — 목록으로 돌아갔다 다시 고를 필요가 없다 */}
        {onNext && (
          <button className="menu-btn primary" onClick={onNext}>
            <span className="t">{t('res.next')}</span>
          </button>
        )}
        <button className="menu-btn ghost" onClick={onHome}>
          <span className="t">{t('res.home')}</span>
        </button>
      </div>
    </div>
  );
}
