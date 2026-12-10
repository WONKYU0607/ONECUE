import { useState, useEffect } from 'react';
import TierIcon from './TierIcon.jsx';
import ProfileTab from './ProfileTab.jsx';
import { getNick } from '../state/profile.js';
import ProfAvatar from './ProfAvatar.jsx';
import { scoreOf, ticketsLeft, nextTicketIn, fmtLeft } from '../state/tickets.js';
import { fitBar } from '../state/homeLayout.js';
import { getSettings, setSetting } from '../state/settings.js';
import { coinNow, coinKnown, onCoin, refreshCoin } from '../state/questclient.js';
import { levelNow, onLevel } from '../state/levelclient.js';
import { playMusic, stopMusic, unlockAudio } from '../game/audio.js';
import { t } from '../i18n/index.js';

// [stated] **레벨·친구 화면에서 뒤로가기 = 프로필 창으로** (2026-12-10) — 프로필 창에서 들어갔는데
// 홈으로 통째로 나가 버렸다. 다음에 홈이 그려질 때 프로필 창을 연 채로 시작하게 표시해 둔다
let profAgain = false;
export function reopenProfile(){ profAgain = true; }

// 화면 맨 윗줄 한 줄.
//   [캐릭터 이름] [총격전 트로피 점수] [칼전 트로피 점수] [티켓 | 타이머]
// **틀 안쪽 폭을 그대로 쓴다.** 예전엔 기둥 사이를 21%~78%로 박아 절반만 써서
// 두 줄로 나눠야 했는데, 실측하니 기둥 사이는 화면의 8%~92%였다
export default function PlayerBar({ onSettings, onFriends, onLevels }){
  const [, tick] = useState(0);
  const [prof, setProf] = useState(() => profAgain);
  useEffect(() => { profAgain = false; }, []);              // 한 번만 (다음 홈부터는 닫힌 채로)
  useEffect(() => {
    const iv = setInterval(() => tick(v => v + 1), 1000);   // 충전 시간 갱신
    return () => clearInterval(iv);
  }, []);
  useEffect(() => {
    fitBar();
    window.addEventListener('resize', fitBar);
    return () => window.removeEventListener('resize', fitBar);
  });
  // [stated] 티켓은 서버가 쥔다 → **화면을 켤 때 서버 값으로 맞춘다.**
  // 판이 끝나고 돌아올 때도 다시 받아야 방금 깎인 게 반영된다
  // [stated] **서버가 깨면 다시 받는다.** 예전엔 화면을 켤 때 한 번 두드려 보고 끝이라,
  // 자고 있으면 코인 0 · 티켓 기기값으로 굳은 채 영영 안 고쳐졌다 (순위표는 이미 이 방식이다)
  // [stated] **레벨·경험치 막대·%** (2026-12-06) — 프로필 칸 안, 이름 밑 줄
  const [lv, setLv] = useState(levelNow());
  useEffect(() => onLevel(() => setLv(levelNow())), []);
  const [coin, setCoin] = useState(coinNow());
  const [known, setKnown] = useState(coinKnown());
  useEffect(() => {
    let live = true;
    const pull = () => {
      import('../state/friends.js')
        .then(m => m.pullTickets())
        .then(ok => { if (ok && live) tick(v => v + 1); })
        .catch(() => {});
      refreshCoin().then(() => { if (live) setKnown(coinKnown()); }).catch(() => {});
    };
    const off = onCoin(c => { setCoin(c); setKnown(true); });
    pull();                                    // 서버가 깨어 있으면 바로 들어온다
    let offWake = null;
    import('../net/connection.js')
      .then(m => { if (live) offWake = m.onServerAwake(() => { if (live) pull(); }); })
      .catch(() => {});
    return () => { live = false; off(); if (offWake) offWake(); };
  }, []);

  const wait = nextTicketIn();
  // [stated] 상단바에 뜨는 **기본 티켓은 5개.** 예전엔 일반 5 + 개인전 3 을 더해
  // 8 로 떠서, 성격이 다른 두 주머니가 한 숫자로 섞여 보였다.
  // 개인전 남은 판은 PVP 메뉴의 개인전 칸에 이미 따로 뜬다
  const total = ticketsLeft();
  const sound = getSettings().sound;

  return (
    <>
      <div className="pbar">
        <button className="pcell prof-btn" onClick={() => setProf(true)} aria-label={t('home.profile')}>
          {/* [stated] 코스튬에서 고른 **프로필 캐릭터** (기본 또는 보유 스킨) */}
          <ProfAvatar />
          {/* [stated] **이름 밑에 레벨 · 경험치 막대 · %** (2026-12-06). 레벨을 모르면(서버에게 못 받음) 이름만 */}
          <span className="prof-txt">
            <span className="prof-name">{getNick()}</span>
            {lv.known && (
              <span className="plv-row">
                <span className="plv">{t('lv.short', { n: lv.lv })}</span>
                <span className="pxp"><i style={{ width: lv.pct + '%' }} /></span>
                <span className="ppct">{lv.pct}%</span>
              </span>
            )}
          </span>
        </button>

        <span className="pcell pscore">
          <TierIcon score={scoreOf('gun')} />
          <b>{scoreOf('gun').toLocaleString()}</b>
        </span>
        <span className="pcell pscore">
          <TierIcon score={scoreOf('melee')} />
          <b>{scoreOf('melee').toLocaleString()}</b>
        </span>

        <span className="pcell ptk">
          <span className="tk-ico" />
          <b>{total}</b>
          {wait > 0 && <><i className="sep" /><span className="ptime">{fmtLeft(wait)}</span></>}
        </span>

        {/* [stated] **코인은 티켓 옆 빈자리에.** 예전엔 홈 가운데에 따로 떠 있었다 */}
        <span className="pcell pcoin">
          <i className="coin-ico" />
          <b>{known ? coin.toLocaleString() : '—'}</b>
        </span>

        {/* 오른쪽 빈 자리에 붙인다. 예전엔 상단바 아래에 따로 떠 있었다 */}
        <span className="pgap" />
        {/* **스피커 아이콘.** 음표(♪)나 X는 소리 상태로 안 읽힌다 — 조사에서도
            가장 흔한 실패가 "지금 켜진 건지 꺼진 건지 모르겠다"였다.
            켜짐은 음파를 그리고, 꺼짐은 사선 + 색을 죽여 상태를 두 겹으로 알린다 */}
        <button className={'pcell pico' + (sound ? '' : ' off')}
                onClick={() => {
                  const next = !sound;
                  setSetting('sound', next);
                  // [stated] **밖에 있는 음소거 토글이 배경음을 안 껐다** — 설정 창에만
                  // 배경음 처리가 있었다. 여기서도 똑같이 처리한다
                  if (next){ unlockAudio(); playMusic('lobby'); } else stopMusic();
                  tick(v => v + 1);
                }}
                aria-label={sound ? t('home.muteOn') : t('home.muteOff')}
                title={sound ? t('home.soundOn') : t('home.soundOff')}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
            {sound ? (
              <>
                <path d="M16.5 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                <path d="M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </>
            ) : (
              <path d="M16 9l6 6M22 9l-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            )}
          </svg>
        </button>
        {/* 톱니도 그림으로. JSX 본문에 \u2699 처럼 쓰면 **글자 그대로** 나오고,
            문자로 넣어도 기기마다 모양이 달라진다 */}
        <button className="pcell pico" onClick={onSettings} aria-label={t('home.settings')} title={t('home.settings')}>
          {/* [stated] **톱니바퀴 느낌이 안 났다.** 이빨을 사다리꼴로 크게 물리고
              가운데 구멍을 뚫는다 — 실루엣만으로 톱니바퀴로 읽히게 */}
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" fillRule="evenodd" clipRule="evenodd"
              d="M12 1.6 L9.6 3.0 A9 9 0 0 0 8.0 3.7 L5.3 3.0 L3.0 5.3 L3.7 8.0
                 A9 9 0 0 0 3.0 9.6 L1.6 12 L3.0 14.4 A9 9 0 0 0 3.7 16.0 L3.0 18.7
                 L5.3 21.0 L8.0 20.3 A9 9 0 0 0 9.6 21.0 L12 22.4 L14.4 21.0
                 A9 9 0 0 0 16.0 20.3 L18.7 21.0 L21.0 18.7 L20.3 16.0
                 A9 9 0 0 0 21.0 14.4 L22.4 12 L21.0 9.6 A9 9 0 0 0 20.3 8.0
                 L21.0 5.3 L18.7 3.0 L16.0 3.7 A9 9 0 0 0 14.4 3.0 Z
                 M12 8.4 A3.6 3.6 0 1 0 12 15.6 A3.6 3.6 0 1 0 12 8.4 Z" />
          </svg>
        </button>
      </div>
      {prof && <ProfileTab onClose={() => setProf(false)} onFriends={onFriends} onLevels={onLevels} />}
    </>
  );
}
