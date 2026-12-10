import { useCallback, useEffect, useRef, useState } from 'react';
import Splash from './ui/screens/Splash.jsx';
import Home from './ui/screens/Home.jsx';
import { reopenProfile } from './ui/PlayerBar.jsx';
import RankBoard from './ui/screens/RankBoard.jsx';
import Login from './ui/screens/Login.jsx';
import Friends from './ui/screens/Friends.jsx';
import Quests from './ui/screens/Quests.jsx';
import Mailbox from './ui/screens/Mailbox.jsx';
import AttendPop from './ui/AttendPop.jsx';
import Levels from './ui/screens/Levels.jsx';
import LevelUp from './ui/LevelUp.jsx';
import { matchXpIn, attNow, onLevel } from './state/levelclient.js';
import Shop from './ui/screens/Shop.jsx';
import Costume from './ui/screens/Costume.jsx';
import QuickMatch from './ui/screens/QuickMatch.jsx';
import RoomEnter from './ui/screens/RoomEnter.jsx';
import Result from './ui/screens/Result.jsx';
import SettingsModal from './ui/SettingsModal.jsx';
import Room from './ui/screens/Room.jsx';
import { tutoDone, markTutoDone } from './state/tutorial.js';
import GameCanvas from './ui/GameCanvas.jsx';
import { getSettings, setSetting } from './state/settings.js';
import { onLangChange, t } from './i18n/index.js';
import { initBack, setBackHandler, tryInnerBack, tryOverlayBack, exitApp } from './state/back.js';
import { updateBlocked } from './state/update.js';
import QuitAsk from './ui/QuitAsk.jsx';
import { preloadSfx, playMusic, stopMusic, unlockAudio, sfx } from './game/audio.js';
import { startPlayClock, claimAiRewards, aiPaidOf } from './state/questclient.js';
import { playAgain, setRoomMode, getRoom, onRoom, onGo, onKicked, backToLobby,
         onAgainMsg, onModeMsg, askAgain, answerAgain, onAgainAsk, onAgainNo, onMatchCoin, onRoomGone } from './net/connection.js';
import { scoreDelta } from './game/score.js';
import { recordMatch, streakOf, soccerDelta } from './state/tickets.js';
import { disconnect } from './net/connection.js';
import { recordResult, modeKey } from './state/progress.js';
import { VIEW, SELF, HAND, teamOf, PH_READY, PH_PLAY } from './game/config.js';
import { warmUp, keysFor } from './game/assets.js';
import { quickMatchDone, maybeInterstitial, warmInterstitial } from './state/interad.js';

// 화면 전환은 여기 한 곳에서만 한다.
// GameCanvas는 'game'일 때만 마운트되므로, 화면을 벗어나면 게임 루프·소켓이 자동으로 정리된다.
// **검사 전용 — 개발 서버에서만.** 앱은 켜자마자 구글 로그인을 요구하는데 검사 환경은
// 구글 서버로 못 나간다. `import.meta.env.DEV` 라 **빌드에는 아예 안 들어간다**
// 친구방(방 만들기·코드 입력·초대 입장)인가 — 빠른 매칭과 길이 갈린다
const isRoomMode = sn => sn?.mode === 'create' || sn?.mode === 'join';
// 빠른 매칭에서 **상대가 잡힌** 단계 (관전으로 들어간 것 포함)
const FOUND = new Set(['matched', 'vs', 'watching']);

function e2eSkipLogin(){
  return !!(import.meta.env && import.meta.env.DEV
    && typeof location !== 'undefined'
    && new URLSearchParams(location.search).get('e2e') === '1');
}

export default function App(){
  // **언어가 바뀌면 화면을 통째로 다시 그린다.** 문구가 여기저기 흩어져 있어
  // 각자 구독하게 하면 빠뜨리는 곳이 생긴다
  const [, bumpLang] = useState(0);
  useEffect(() => onLangChange(() => bumpLang(v => v + 1)), []);
  const [screen, setScreen] = useState('splash');   // splash|login|home|practice|pvp|room|game|result|ranks|friends|quests|mail|shop|costume|levels
  const screenNow = useRef(screen);                 // 한 번만 거는 소켓 알림 처리가 지금 화면을 보려고
  screenNow.current = screen;
  const [rankKind, setRankKind] = useState('gun');  // 순위표에서 먼저 볼 종목
  const [session, setSession] = useState(null);     // { mode:'pvp'|'ai', stage?:number }
  const [result, setResult] = useState(null);
  const [isHost, setIsHost] = useState(false);   // [stated] 방장이면 결과 화면에 '다시 하기'
  // [stated] **방(로비)** — 소켓으로 흘러오는 방 상태를 그대로 담는다
  const [room, setRoom] = useState(null);
  // 강퇴 알림 · 방이 서버 오류로 닫힘 알림 — 띄울 문구의 열쇠(없으면 '')
  const [kickedNote, setKickedNote] = useState('');
  // [stated] **다시 하기는 묻고 시작한다** — 신청 받은 사람에게 뜨는 창 / 신청한 사람의 대기 표시
  const [againAsk, setAgainAsk] = useState(null);        // { from }
  const [againWait, setAgainWait] = useState(false);
  // [stated] **결과 화면에 이번 판에 받은 코인** — 빠른 매칭은 서버가 준 값, AI 는 단계 첫 클리어 보상.
  // 판에 들어갈 때 비운다 (지난 판 값이 남으면 안 된다)
  const [gain, setGain] = useState(0);
  // [stated] **이번 판에 받은 경험치** (2026-12-06) — 코인 옆에. 레벨이 오르면 레벨업 창이 뜬다(`matchXpIn`)
  const [gainXp, setGainXp] = useState(0);
  useEffect(() => {
    onRoom(r => setRoom(r));
    onMatchCoin((n, m) => {
      setGain(n > 0 ? n : 0);
      setGainXp(m && m.xp > 0 ? m.xp | 0 : 0);
      try { matchXpIn(m); } catch { /* 레벨은 다음에 퀘스트를 읽을 때 맞춰진다 */ }
    });
    onGo(() => setScreen('game'));
    // [stated] **강퇴당하면 홈으로 보내고 알린다**
    // [stated] **화면과 상관없이** 받는다 (결과 화면에서도)
    onAgainMsg(() => { setAgainAsk(null); setAgainWait(false); setResult(null); setScreen('game'); });
    onAgainAsk(from => setAgainAsk({ from }));
    onAgainNo(() => {                      // 누군가 거절 → 모두 로비로
      // **방이 있는지는 서버가 준 방 상태로 본다** — 콜백이 들고 있는 `session` 은 옛 값일 수 있다
      setAgainAsk(null); setAgainWait(false); setResult(null);
      setScreen(getRoom() ? 'room' : 'home');
    });
    onModeMsg(m => onMode(m));
    onKicked(() => {
      disconnect();
      setRoom(null);
      setKickedNote('room.kickedMsg');
      setScreen('home');
    });
    // [stated] **서버가 이 방을 오류로 닫았다** (2026-11-01) — 다른 방은 그대로 돈다. 홈으로 보내고 알린다
    onRoomGone(why => {
      disconnect();
      // 빠른 매칭 결과 화면에서 오래 끊겼다 돌아온 것 — 판은 이미 끝났다. 결과는 그대로 두고 연결만 끊는다
      // ([다시 하기]·[홈] 은 연결 없이도 동작한다)
      if (why === 'seat' && screenNow.current === 'result') return;
      setRoom(null);
      setAgainAsk(null); setAgainWait(false); setResult(null); setSearch(null);
      setKickedNote(why === 'seat' ? 'err.seatGone' : 'err.roomGone');
      setScreen('home');
    });
    return () => { onRoom(null); onGo(null); onKicked(null); onRoomGone(null); onAgainMsg(null); onModeMsg(null);
      onAgainAsk(null); onAgainNo(null); onMatchCoin(null); };
  }, []);
  useEffect(() => { if (screen === 'game'){ setGain(0); setGainXp(0); } }, [screen]);
  // 지금 판이 어느 단계인가 (게임 화면이 알려준다). 나가기 창이 전투 전인지 보고 안내를 바꾼다
  const [gPhase, setGPhase] = useState(PH_READY);
  useEffect(() => { if (screen === 'game') setGPhase(PH_READY); }, [screen]);
  // [stated] **빠른 매칭은 홈에서 찾는다** — 따로 로딩 화면이 없다. 찾는 중이면 {stage, sec, err}
  const [search, setSearch] = useState(null);
  const [summary, setSummary] = useState(null);   // 결과 창에 띄울 한 판 요약
  const [score, setScore] = useState(null);       // 이번 판 점수 변화 (PVP만)
  const [showSettings, setShowSettings] = useState(false);
  const [askQuit, setAskQuit] = useState(false);
  const [askExit, setAskExit] = useState(false);   // 홈에서 앱을 닫을까   // 게임 중 나가기 확인
  // **뒤로가기 효과가 의존성 목록에서 먼저 읽는다** — 아래에 두면 정의 전에 읽혀 화면이 터진다
  const [askTuto, setAskTuto] = useState(false);   // 튜토리얼을 시작하시겠습니까?
  const [askRoom, setAskRoom] = useState(false);   // [stated] 방을 나가시겠습니까?
  const [exitHint, setExitHint] = useState(false); // 홈에서 "한 번 더" 안내
  // [stated] **월 출석 창** (2026-12-06) — 홈 달력 칸으로 열고, **앱을 켜고 홈에 오면 오늘 출석을 안 했을 때 자동으로 맨 먼저** 뜬다.
  // 자동으로는 하루 한 번만(닫으면 그날은 다시 안 띄운다 — 달력 칸으로 열 수 있다).
  // 튜토리얼 질문·빠른 매칭·다른 창이 떠 있으면 그게 끝난 뒤에. 출석 값을 서버에게 받은 뒤에야 안다(못 받았으면 안 띄운다)
  const [attOpen, setAttOpen] = useState(false);
  const attAutoDay = useRef('');
  const [attTick, setAttTick] = useState(0);
  useEffect(() => onLevel(() => setAttTick(n => n + 1)), []);
  useEffect(() => {
    const id = setInterval(() => setAttTick(n => n + 1), 60000);   // 켜 둔 채 날이 바뀌어도(한국 아침 9시)
    return () => clearInterval(id);
  }, []);


  useEffect(() => {
    const st = getSettings();
    VIEW.grid = st.showGrid;
    HAND.left = st.leftStick;
  }, []);
  // 처음 온 사람에게는 진입창이 끝난 뒤 조작 안내를 한 번 띄운다
  const goHomeFirst = useCallback(() => {
    // [stated] **앱을 처음 켰을 때만** 튜토리얼을 물어본다
    if (!tutoDone()) setAskTuto(true);
    // [stated] **현금 결제** — 가격을 받아 두고, 마무리 안 된 구매(앱이 죽었다·결제 대기가 끝났다)가
    // 있으면 서버로 다시 보낸다. 화면을 막지 않는다 (웹은 아무것도 안 한다)
    import('./state/pay.js').then(m => m.payInit()).catch(() => {});
  }, []);

  // [stated] **모든 버튼에 누르는 소리.** 화면마다 붙이면 빠뜨리는 곳이 생기므로
  // 문서 전체에서 한 번만 듣는다. 캔버스 안 버튼은 캔버스가 따로 소리를 낸다
  // [stated] **누를 때(pointerdown)가 아니라 눌렸을 때(click)** (2026-11-30) — 목록을 끌어 넘기다
  // 손가락이 버튼 위에서 시작하면 끌기만 했는데도 누르는 소리가 났다. 끌면 click 이 안 생긴다
  useEffect(() => {
    const onTap = e => {
      const el = e.target && e.target.closest && e.target.closest('button, .menu-btn, .rank-card');
      if (el && !el.disabled) sfx.tap?.();
    };
    document.addEventListener('click', onTap, true);
    return () => document.removeEventListener('click', onTap, true);
  }, []);

  // [stated] **로비 배경음.** 게임 화면에서는 게임이 알아서 갈아탄다(축구 곡).
  // 소리는 사용자가 한 번 만져야 열리므로(브라우저 규칙) 진입창 탭에서 풀린다
  useEffect(() => {
    // 진입창에서는 아직 소리가 안 열려 있고, 게임 화면은 게임이 알아서 튼다
    if (screen === 'splash') return;
    // **게임 화면에서는 아무것도 하지 않는다.** 곡은 게임이 정한다(축구는 전용 곡, 나머지는 없음).
    // 여기서 껐더니 **게임이 켠 곡을 부모 효과가 곧바로 꺼버렸다** —
    // React 는 자식 효과가 먼저, 부모가 나중에 돈다
    if (screen === 'game') return;
    playMusic('lobby');
  }, [screen]);

  const goHome    = useCallback(() => {
    disconnect();
    SELF.watching = false;          // **반드시 끈다** — 안 끄면 다음 판에서 조작이 막힌다
    setSearch(null);
    // [stated] **[다시 하기] 신청·수락 창을 같이 지운다** (2026-11-01) — 예전엔 방에서 [다시 하기]를 누르고
    // 답이 오기 전에 홈으로 나가면 '기다리는 중' 이 남아, 그 뒤 모든 결과 화면이 멈추고 자동으로 안 돌아갔다
    setAgainWait(false); setAgainAsk(null);
    setSession(null); setResult(null); setScreen('home');
  }, []);
  // [stated] **레벨·친구 화면은 프로필 창에서 들어간다 → 뒤로가기(왼쪽 위 ‹·하단 뒤로가기) = 프로필 창** (2026-12-10).
  // 예전엔 홈으로 통째로 나가 버렸다
  const backToProfile = useCallback(() => { reopenProfile(); goHome(); }, [goHome]);
  // [stated] 찾는 도중 **홈을 떠나면**(상점·AI 등) 찾기도 끝낸다. 찾는 컴포넌트가 사라지며 연결을 끊는다
  // [stated] **빠른 매칭을 찾는 중에도 퀘스트는 들어가서 받을 수 있다** (2026-11-23) — 퀘스트 화면에서는 계속 찾는다
  const qSearch = !!search && session?.mode === 'queue';
  const keepSearch = sc => sc === 'home' || sc === 'game' || (sc === 'quests' && qSearch);
  useEffect(() => { if (search && !keepSearch(screen)) setSearch(null); }, [screen, search, qSearch]);
  // [stated] 퀘스트 화면에 있다가 **상대가 잡히면 바로 게임으로** — 퀘스트를 닫고 홈 위에 VS 화면이 뜬다.
  // 홈에서 잡힌 것과 똑같은 길이다 (VS 화면에서 티켓을 쓴다)
  useEffect(() => {
    if (screen === 'quests' && qSearch && FOUND.has(search.stage)) setScreen('home');
  }, [screen, qSearch, search && search.stage]);
  // 찾기 취소 — 홈에 그대로 있는다
  const cancelSearch = useCallback(() => {
    disconnect();
    setSearch(null); setSession(null);
  }, []);
  // [stated] **찾는 중에 앱 화면을 나가면 찾기를 취소한다** (홈 버튼·다른 앱으로 넘어감).
  // 안 그러면 자리를 비운 사이 상대가 잡혀 VS 화면이 지나가고(티켓) 판이 그대로 진행된다.
  // VS 화면이 뜬 뒤(이미 잡힌 판)는 건드리지 않는다 — 금방 돌아올 수 있고, 판을 나가는 건 묻고 한다
  const searchNow = useRef(null);
  searchNow.current = (qSearch && (screen === 'home' || screen === 'quests')) ? search : null;
  useEffect(() => {
    const away = () => { const s = searchNow.current; if (s && s.stage !== 'vs') cancelSearch(); };
    const onVis = () => { if (document.visibilityState === 'hidden') away(); };
    document.addEventListener('visibilitychange', onVis);
    // 앱(Capacitor) — 화면이 가려지는 신호를 따로 준다. 웹에는 없으므로 전역에 있을 때만
    let sub = null;
    try {
      const A = globalThis.Capacitor?.Plugins?.App;
      if (A?.addListener) sub = A.addListener('appStateChange', st => { if (st && st.isActive === false) away(); });
    } catch { /* 웹 — 무시 */ }
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      Promise.resolve(sub).then(h => { try { h && h.remove && h.remove(); } catch { /* 무시 */ } }).catch(() => {});
    };
  }, [cancelSearch]);

  // **`goHome` 아래에 두어야 한다.** const 는 정의 전에 읽을 수 없어(TDZ),
  // 위에 두면 화면이 뜨자마자 ReferenceError 로 앱이 통째로 죽는다
  // 하단 뒤로가기. **위에 뜬 것부터 닫고**, 마지막에 홈에서 두 번 눌러야 나간다.
  // 한 번에 꺼지면 매칭 중이던 것도 날아가므로 반드시 두 단계로 둔다
  const exitAt = useRef(0);
  const settingsBack = useRef(null);   // 설정 창이 걸어 두는 자기 뒤로가기 (안에 열린 창 닫기)
  // [방으로] 와 같은 동작 — 아래에서 정의되므로 참조로 건다 (여기서 바로 쓰면 정의 전에 읽혀 화면이 터진다)
  const backToRoomRef = useRef(null);
  const quitAt = useRef(0);   // 게임에서 나간 시각 — 직후 뒤로가기를 무시하는 데 쓴다
  useEffect(() => { initBack(); }, []);
  useEffect(() => {
    // [stated] **뒤로가기가 먹으면 소리를 낸다** (2026-11-23) — 소리가 없어 눌린 건지 알기 어려웠다.
    // 화면마다 붙이면 빠뜨리므로 **여기 한 곳에서** — 무언가 했으면(`true`) 버튼과 같은 누르는 소리,
    // 아무 일도 안 했으면(`'skip'`) 조용히. 앱을 닫는 길은 소리를 낼 틈이 없어 그냥 둔다
    const onBack = () => {
      // [stated] **강제 업데이트 화면에서 뒤로가기는 앱 종료** — 업데이트 말고는 할 수 있는 게 없다
      if (updateBlocked()){ exitApp(); return 'skip'; }
      // 게임에서 막 나온 직후의 뒤로가기는 흘려보낸다 (창을 닫은 그 입력이 또 오는 경우)
      if (Date.now() - quitAt.current < 700) return 'skip';
      if (askExit){ setAskExit(false); return true; }
      if (askQuit){ setAskQuit(false); return true; }
      if (askRoom){ setAskRoom(false); return true; }
      if (kickedNote){ setKickedNote(''); return true; }
      // [stated] **처음 켰을 때 튜토리얼 질문에서 뒤로가기 = [건너뛰기]** (2026-11-01) — 예전엔 목록에 없어
      // 그 위에 '게임 종료' 창이 겹쳐 떴다
      if (askTuto){ markTutoDone(); setAskTuto(false); return true; }
      // [stated] **위에 뜬 창(프로필 등)부터 닫는다** — 프로필에서 뒤로가기를 누르면 "게임 종료" 창이 떴다
      if (tryOverlayBack()) return true;
      // 설정 안에 열린 창(개인정보처리방침)이 있으면 그것부터 닫는다
      if (showSettings){ if (settingsBack.current && settingsBack.current()) return true; setShowSettings(false); return true; }
      if (screen === 'game'){ setAskQuit(true); return true; }
      // [stated] 홈에서 찾는 중이면 뒤로가기는 **찾기 취소**. VS 화면이 떠 있으면(이미 잡힌 판) 홈으로 —
      // 그건 판을 나가는 것이라 서버가 기권으로 처리한다
      // [stated] **VS 화면에서는 바로 나가지 않고 한 번 묻는다** — 실수로 눌러 기권패가 되지 않게.
      // 판은 이미 잡혔으므로 나가기를 고르면 게임 중 나가기와 똑같이 패배 처리된다
      if (search && screen === 'home'){ if (search.stage === 'vs') setAskQuit(true); else cancelSearch(); return true; }
      // [stated] 찾는 중 퀘스트 화면에서 뒤로가기 = **홈으로 (찾기는 계속)**
      if (qSearch && screen === 'quests'){ if (search.stage === 'vs') setAskQuit(true); else setScreen('home'); return true; }
      // [stated] **방에서 뒤로가기** — 바로 나가지 않고 물어본다
      if (screen === 'room'){ setAskRoom(true); return true; }
      // **화면 안에 단계가 있으면 거기부터 돌아간다** (PVP 색 고르기 → 모드 고르기 → 홈).
      // 이걸 안 물어보면 어느 단계에 있든 통째로 홈으로 나가버린다
      if (tryInnerBack()) return true;
      // [stated] **하단바 뒤로가기는 말 안 해도 넣어야 하는 기본**이다.
      // 새 화면을 만들 때 여기 목록에 넣지 않으면 앱이 그냥 닫힌다
      // [stated] PVP·연습은 **홈 칸 안에서** 고른다 — 따로 화면이 없다 (옛 `PvpMenu`·`PracticeMenu` 삭제)
      // 순위·친구 화면이 이 목록에서 빠져 있어 **하단 뒤로가기를 눌러도 아무 일도 안 났다**
      // [stated] **친구방 결과 화면에서 뒤로가기 = [방으로]** (2026-11-01) — 예전엔 홈으로 가서 확인 없이 방을 나갔다
      // 빠른 대전이면 3판마다 전면 광고 뒤에 (`leaveResult` 가 빠른 대전인지 본다 — 친구방은 바로 넘어간다)
      if (screen === 'result'){ leaveResultRef.current(getRoom() && backToRoomRef.current ? backToRoomRef.current : goHome); return true; }
      // [stated] 출석·레벨 보상 화면도 (2026-12-06) — 목록에 없으면 뒤로가기가 아무 일도 안 한다
      if (screen === 'result' || screen === 'ranks'
          || screen === 'shop' || screen === 'costume' || screen === 'quests' || screen === 'mail'){
        goHome(); return true;
      }
      if (screen === 'levels' || screen === 'friends'){ backToProfile(); return true; }
      // [stated] 홈에서도 **종료 확인 창**이 떠야 한다.
      // 예전엔 "한 번 더 누르면 종료" 안내만 띄워서, 창을 기대한 사용자에게는
      // 아무 일도 안 일어난 것처럼 보였다
      if (screen === 'home'){ setAskExit(true); return true; }
      // [stated] **첫 화면(로그인)에서도 종료 확인 창** (2026-11-23) — 목록에 없어 뒤로가기를 눌러도
      // 아무 일도 안 일어났고 나갈 방법이 없었다. 진입창(splash)도 같다
      if (screen === 'login' || screen === 'splash'){ setAskExit(true); return true; }
      return 'skip';
    };
    setBackHandler(() => {
      const r = onBack();
      if (r === true){ try { sfx.tap?.(); } catch { /* 소리가 안 나도 뒤로가기는 된다 */ } }
      return true;
    });
  }, [screen, showSettings, askQuit, askExit, askRoom, kickedNote, askTuto, goHome, backToProfile, search, cancelSearch, qSearch]);

  // [stated] 출석 창 자동으로 띄우기 — 홈에서, 아무것도 안 떠 있을 때, 오늘 출석 전이면 하루 한 번
  useEffect(() => {
    if (attOpen || screen !== 'home' || search || askTuto || askExit || askRoom || kickedNote || showSettings) return;
    // 검사(개발 서버 `?e2e=1`)는 이 창이 홈 버튼을 가려 다른 검사가 깨진다 — 출석 검사만 켠다(`duel.e2e.att`)
    if (import.meta.env.DEV && new URLSearchParams(location.search).get('e2e') === '1'){
      try { if (localStorage.getItem('duel.e2e.att') !== '1') return; } catch { return; }
    }
    const a = attNow();
    if (!a || a.done) return;
    const day = new Date().toISOString().slice(0, 10);
    if (attAutoDay.current === day) return;
    attAutoDay.current = day;
    setAttOpen(true);
  }, [screen, search, askTuto, askExit, askRoom, kickedNote, showSettings, attOpen, attTick]);
  // 홈을 떠나면(빠른 매칭이 잡혀 게임으로 등) 창은 닫힌 것으로 — 돌아와 다시 열리지 않게
  useEffect(() => { if (screen !== 'home') setAttOpen(false); }, [screen]);
  const beginPvp  = useCallback(opt => {
    disconnect();
    // kind는 게임 종류(pvp/ai), mode는 접속 방식(queue/create/join).
    // 예전엔 둘 다 mode라 펼치기에서 덮어써져 온라인인지 판정이 깨졌다
    warm({ melee: opt?.melee, soccer: opt?.soccer, n: opt?.n });
    setSession({ kind: 'pvp', ...opt });      // opt: {mode:'queue'|'create'|'join', code, n, melee}
    // [stated] **로딩 화면이 없다 — 빠른 매칭도 방도 홈에 머문다.**
    // 빠른 매칭은 PVP 칸에서 찾고 잡히면 곧장 VS 화면, 방은 친구 대전 칸에서 접속하고 들어가면 곧장 방.
    // 길은 **아래에서 갈린다** (빠른 매칭 `QuickMatch` / 방 `RoomEnter`) — 둘은 아무것도 공유하지 않는다
    setSearch({ stage: 'waking', sec: 0, err: '' }); setScreen('home');
  }, []);
  const startPractice = useCallback(opt => {
    // [stated] 연습은 **홈 칸에서 바로** 시작한다 — 찾던 빠른 매칭이 있으면 끝낸다
    disconnect(); setSearch(null);
    SELF.slot = 0;
    warm({ melee: opt?.melee, soccer: opt?.soccer, n: 2 });
    setSession({ kind: 'practice', ...opt });   // opt: { melee }
    setScreen('game');
  }, []);
  // [stated] **튜토리얼** — 총격전만. 실제 판을 돌리며 단계별로 안내한다
  const startTuto = useCallback(() => {
    disconnect();
    setResult(null);
    setAskTuto(false);
    // [stated] **한 번 물어봤으면 다시 안 묻는다.** 시작하기를 눌러도 표시를 남긴다 —
    // 안 남기면 튜토리얼을 하다 앱을 껐을 때 다음에 또 물어본다
    markTutoDone();
    // [stated] **연습 모드로 열면 안 된다** — 준비 단계가 건너뛰어져 배치·신청을 못 해본다.
    // 진짜 1대1 판(AI 1단계)을 열고 안내만 얹는다
    setSession({ kind: 'ai', stage: 1, n: 2, tuto: true });
    setScreen('game');
  }, []);
  const startAi   = useCallback((stage, n = 2) => {
    // [stated] AI 도 **홈 칸에서 바로** 시작한다 — 찾던 빠른 매칭이 있으면 끝낸다 (연습과 같다)
    disconnect(); setSearch(null);
    SELF.slot = 0;                       // AI전은 항상 내가 아래쪽
    // [stated] 그림을 미리 받아 둔다 — 안 하면 판이 열릴 때 한 박자 멈춘다.
    // 칼전 AI 를 없애면서 그쪽에 있던 준비 호출이 같이 사라져 여기에 남긴다
    warm({ melee: false, n });
    setSession({ kind: 'ai', stage, n });
    setScreen('game');
  }, []);
  // [stated] **관전으로 들어왔으면 세션에 표시한다** — 결과 화면이 조작 버튼을 안 그린다
  // [stated] **친구방이면 로비로**, 빠른 매칭이면 바로 게임으로
  // [stated] **방에 들어갔다 → 로비로.** 빠른 매칭과 길이 아예 갈려 있어 조건이 필요 없다
  const toRoom = useCallback(() => {
    setSession(sn => (sn && SELF.watching ? { ...sn, watching: true } : sn));
    setSearch(null);                     // 홈에서 접속하던 표시를 끈다
    setScreen(SELF.watching ? 'game' : 'room');
  }, []);
  // [stated] **판이 시작되기 전에 그림을 미리 준비한다** — 모든 모드에 적용.
  // 안 그러면 시작하는 순간 압축을 풀고 올리느라 몇 초가 걸린다
  const warm = useCallback(o => {
    try { warmUp(keysFor(o || {})); } catch { /* 실패해도 그냥 진행한다 */ }
  }, []);
  const toGame    = useCallback(() => {
    setSession(sn => (sn && SELF.watching ? { ...sn, watching: true } : sn));
    setSearch(null);
    setScreen('game');
  }, []);
  // [stated] **AI 단계 보상이 결과 화면에 안 뜨고 다음 단계에서 합쳐 떴다** — 판이 끝날 때 보낸
  // 보상 요청이 한 번 실패하면(서버가 덜 깼거나 망이 끊김) 다시 받는 장치가 없어, 다음 판을 이길 때
  // 밀린 것까지 같이 받아졌다. → **못 받으면 잠깐씩 기다렸다 다시 받는다.**
  // 받은 코인은 **그 판 결과 화면에 아직 있을 때만** 보여준다 (다음 판 화면에 섞이지 않게)
  const claimSeq = useRef(0);
  const showGainFor = useRef(0);       // 결과 화면에 코인을 보여줄 요청 번호 (결과 화면을 떠나면 0)
  useEffect(() => { if (screen !== 'result') showGainFor.current = 0; }, [screen]);
  const claimAiWithRetry = useCallback(stage => {
    const my = ++claimSeq.current;
    showGainFor.current = my;
    const waits = [0, 2000, 4000, 8000, 15000, 30000];
    const step = k => {
      if (my !== claimSeq.current) return;            // 다음 판이 시작돼 새로 받는 중
      claimAiRewards().then(x => {
        if (my !== claimSeq.current) return;
        if (x && x.ok && x.coin > 0 && showGainFor.current === my) setGain(g => g + x.coin);
        // 이번 단계를 받았거나(이미 받은 단계 포함) 받을 게 없으면 끝
        if (aiPaidOf(stage) === true || x === null || (x && x.why === 'none')) return;
        if (k + 1 < waits.length) setTimeout(() => step(k + 1), waits[k + 1]);
      }).catch(() => { if (k + 1 < waits.length) setTimeout(() => step(k + 1), waits[k + 1]); });
    };
    step(0);
  }, []);
  const onFinish  = useCallback((r, summary, host) => {
    // **PVP만 점수를 매긴다.** AI·연습은 연습이므로 기록하지 않는다
    let sc = null;
    // [stated] **축구를 이겼는데 총격전 점수가 올랐다.** 여기서 `summary.state.soccer` 만 봤는데
    // 그 값이 비면 아래 총격전 갈래로 새어 나간다.
    // `session.soccer` 는 결과 화면도 쓰는 확실한 값이라 **둘 중 하나만 켜져 있어도 축구**로 본다
    const isSoccer = !!(summary?.state?.soccer || session?.soccer);
    // [stated] **친구방(방 만들기·코드 입장)은 점수를 올리지 않는다** — 짜고 하면 순위를 만들 수 있다.
    // 승패는 결과 화면에 그대로 보이고, 점수·전적만 안 건드린다 (서버도 똑같이 막는다)
    const friendly = session?.mode === 'create' || session?.mode === 'join';
    if (!friendly && session?.kind === 'pvp' && summary?.state && isSoccer){
      // [stated] **축구는 점수 계산이 다르다** — 이기면 골x100x연승, 지면 골x50.
      // 순위표·티어 없이 0점에서 시작하고 1대1·2대2 구분도 없다
      const st = summary.state;
      const myT = teamOf(SELF.slot, st.n);
      const goals = (st.score && st.score[myT]) | 0;
      // **기기에만 반영한다.** 구름에는 서버가 쓴다 — 여기서 올리면 서버 값과 부딪히고,
      // 자기 점수를 자기가 올리는 길이 열린다 (총·칼과 같은 규칙)
      const delta = soccerDelta(r, goals, streakOf('soccer'));
      const moved = recordMatch('soccer', r, delta, { local: true });
      sc = { delta, ...moved, kind: 'soccer' };
    } else if (!friendly && session?.kind === 'pvp' && summary?.state){
      const kind = summary.melee ? 'melee' : 'gun';
      const d = scoreDelta(summary.state, SELF.slot, {
        streak: streakOf(kind) + (r === 'win' ? 1 : 0),
        left: false, teamLeft: (summary.rows || []).some(x => x.mine && !x.self && x.off)
      });
      // **기기에만 반영한다.** 구름에는 서버가 쓴다 —
      // 여기서 올리면 서버 값과 부딪히고, 자기 점수를 자기가 올리는 길이 열린다
      const moved = recordMatch(kind, r, d.delta, { local: true });
      sc = { ...d, ...moved, kind };
    }
    setScore(sc);
    setSummary(summary || null);
    // [stated] **프로필 점수와 순위표 점수가 달랐다.** 위 계산은 결과 화면을 바로 보여주기 위한
    // 기기 값이고, **구름에는 서버가 쓴다.** 둘이 어긋난 채로 쌓이지 않게 **끝나고 다시 맞춘다**
    if (session?.kind === 'pvp' && !friendly){
      const kindNow = isSoccer ? 'soccer' : (summary?.melee ? 'melee' : 'gun');
      import('./cloud/sync.js').then(m => m.resyncAfterMatch && m.resyncAfterMatch(kindNow))
        .catch(() => {});
    }
    // AI 모드에서 이기면 다음 단계가 열린다
    // 모드별로 따로 기록한다 (1대1을 깼다고 3대3까지 열리면 안 된다)
    // [stated] **튜토리얼은 AI 1단계 판을 빌려 쓸 뿐이다** — 마지막 자유 연습에서 이겨도(2026-11-23) AI 단계 기록·첫 클리어 보상은 없다
    if (session?.kind === 'ai' && !session.tuto){
      recordResult(session.stage, r, modeKey(session.n || 2, !!session.melee));
      // [stated] **단계 첫 클리어 보상** — 이기면 바로 서버에 알려 받는다 (못 받으면 홈에 올 때 다시).
      // 받았으면 결과 화면에 보여준다 (이미 받은 단계면 0 이라 안 뜬다)
      if (r === 'win') claimAiWithRetry(session.stage);
    }
    // [stated] **관전자는 판이 끝나면 로비로** — 결과 화면은 선수의 것이다
    if (SELF.watching){
      setResult(null);
      if (getRoom()){ backToLobby(); setScreen('room'); } else goHome();
      return;
    }
    // [stated] **빠른 대전 3판마다 전면 광고** (2026-11-02) — 결과 화면까지 온 빠른 대전만 센다 (친구방·AI 제외)
    if (session?.kind === 'pvp' && session?.mode === 'queue') quickMatchDone();
    setResult(r); setIsHost(!!host); setScreen('result');
  }, [session, goHome]);
  // **검사 전용(개발 서버 `?e2e=1`)** — 판을 이긴/진 것으로 끝낸다. 승패 판정(시뮬)은 건드리지 않고
  // **그 뒤**(AI 단계 기록 → 보상 받기 → 결과 화면)를 진짜로 돌려 보려는 것. 빌드에는 안 들어간다
  useEffect(() => {
    if (!e2eSkipLogin()) return undefined;
    window.__e2eFinish = r => onFinish(r, null, false);
    return () => { delete window.__e2eFinish; };
  }, [onFinish]);
  // [stated] **판이 끝나면 방으로 돌아온다** — 친구방이면 로비 화면으로
  const backToRoom = useCallback(() => {
    setResult(null);
    setAgainWait(false); setAgainAsk(null);   // 신청을 걸어 둔 채 로비로 와도 '기다리는 중' 이 남지 않게 (goHome 과 같은 이유)
    // **방으로 들어온 경우에만** 방으로 돌아간다 (빠른 매칭은 방이 없다)
    if (session?.mode === 'create' || session?.mode === 'join'){
      // [stated] **한 판 뒤 방으로 돌아와 강퇴하니 안 먹었다.** 내 화면만 로비로 바뀌고
      // 서버는 "판 끝남" 에 머물러 있었다 (강퇴·시작 모두 로비 상태를 요구한다) → 서버도 로비로
      backToLobby();
      setScreen('room');
    } else goHome();
  }, [goHome, session]);
  backToRoomRef.current = backToRoom;
  // [stated] **빠른 대전 결과 화면을 떠날 때**(홈·다시 하기·뒤로가기·5초 자동) 3판마다 전면 광고 (2026-11-02).
  // 광고가 닫힌 **뒤에** 다음 화면으로 간다 — 광고 도중 다른 누름·자동 복귀는 무시한다(한 번만 넘어간다)
  const leaving = useRef(false);
  const leaveResult = useCallback(next => {
    if (leaving.current) return;
    if (session?.mode !== 'queue'){ next(); return; }
    leaving.current = true;
    maybeInterstitial().catch(() => false).then(() => { leaving.current = false; next(); });
  }, [session]);
  const leaveResultRef = useRef(leaveResult);
  leaveResultRef.current = leaveResult;
  const again     = useCallback(() => {
    setResult(null);
    // [stated] **빠른 매칭의 '다시 하기' 는 새 상대를 찾는 것이다.**
    // 예전엔 같은 사람과 또 붙어서, 이미 이긴 판이 다시 열리고 점수가 또 올라갔다.
    // 방(친구방)에서만 같은 사람들로 새 판을 차린다
    if (session?.mode === 'queue'){
      disconnect();
      // 처음부터 다시 찾는다 — **홈에서** (로딩 화면이 없다)
      setSearch({ stage: 'waking', sec: 0, err: '' });
      setScreen('home');
      return;
    }
    // [stated] **방에서는 묻고 시작한다** — 예전엔 누르는 순간 모두 게임으로 끌려갔다.
    // 신청만 보내고 **상대가 수락하면** 서버가 새 판을 차린다
    if (session?.mode === 'create' || session?.mode === 'join'){
      askAgain();
      setAgainWait(true);
      return;
    }
    setScreen('game');                        // AI·연습은 그냥 다시
  }, [session]);
  // [stated] 방장이 다시 시작하면 결과 화면을 닫는다 (방장이 아닌 사람 쪽)
  const onAgain   = useCallback(() => { setResult(null); setScreen('game'); }, []);
  // [stated] **AI 모드에서 이겼으면 바로 다음 단계로.** 마지막 단계면 안 보여준다
  const nextStage = useCallback(() => {
    setResult(null);
    setSession(sn => (sn ? { ...sn, stage: (sn.stage || 1) + 1 } : sn));
    setScreen('game');
  }, []);
  // [stated] **방장이 종목을 바꾸면** 세션을 갈아끼운다 — 인원수는 그대로라 자리는 안 흔들린다
  // [stated] **종목·인원이 바뀌어도 화면은 안 바꾼다.** 예전엔 여기서 게임으로 넘겨서,
  // 로비에서 종목만 눌러도 경기가 시작되고 결과 화면의 상대만 게임으로 끌려갔다.
  // 새 판은 **[시작하기]·[다시 하기]** 로만 시작한다
  const onMode    = useCallback(m => {
    setSession(sn => (sn ? { ...sn, melee: !!m.melee, ffa: !!m.ffa, soccer: !!m.soccer,
                            n: m.n || sn.n,
                            // 인원이 줄어 자리에서 밀려났으면 관전으로 바뀐다
                            watching: SELF.watching || sn.watching } : sn));
  }, []);

  return (
    <>
      {/* [stated] **진입할 때 로그인시킨다.** 익명 계정이 없어서 로그인 전에는
          순위표·점수 기록·이름 바꾸기가 전부 안 된다 */}
      {screen === 'splash'   && <Splash onDone={() => {
        // **첫 탭에서 소리를 연다.** 브라우저는 사용자가 만지기 전엔 소리를 못 낸다
        unlockAudio(); preloadSfx();
        startPlayClock();   // [stated] 게임 누적 접속 시간 — 화면이 보일 때만 센다
        warmInterstitial();  // 지난번에 빠른 대전을 2판 이상 해 뒀으면 전면 광고를 미리 불러 둔다
        if (e2eSkipLogin()){ goHome(); goHomeFirst(); return; }   // 검사 전용(개발 서버)
        setScreen('login');
      }} />}
      {screen === 'login'    && <Login onDone={() => { goHome(); goHomeFirst(); }} />}
      {screen === 'home'     && <Home onStart={beginPvp} search={search && session?.mode === 'queue' ? { ...search, session } : null} onCancelSearch={cancelSearch}
                                     joining={search && isRoomMode(session) ? search : null} onAi={startAi} onPractice={startPractice}
                                     onSettings={() => setShowSettings(true)}
                                     onRanks={k => { setRankKind(k); setScreen('ranks'); }}
                                     onJoin={beginPvp}
                                     onFriends={() => setScreen('friends')}
                                     onQuests={() => setScreen('quests')}
                                     onMail={() => setScreen('mail')}
                                     onAttend={() => setAttOpen(true)}
                                     onLevels={() => setScreen('levels')}
                                     onShop={() => setScreen('shop')}
                                     onCostume={() => setScreen('costume')} />}
      {screen === 'ranks'    && <RankBoard kind={rankKind} onBack={goHome} />}
      {screen === 'friends'  && <Friends onBack={backToProfile} />}
      {screen === 'quests'   && <Quests onBack={qSearch ? () => setScreen('home') : goHome} search={qSearch ? search : null} />}
      {screen === 'mail'     && <Mailbox onBack={goHome} />}
      {screen === 'levels'   && <Levels onBack={backToProfile} />}
      {screen === 'shop'     && <Shop onBack={goHome} />}
      {screen === 'costume'  && <Costume onBack={goHome} />}
      {/* [stated] **빠른 매칭과 방은 길이 다르다.** 한 화면에서 갈래를 나누다 계속 샜다 */}
      {/* [stated] 빠른 매칭은 **홈 위에서** 돈다. 찾는 동안엔 아무것도 안 그리고, 잡히면 VS 화면을 덮는다 */}
      {qSearch && (screen === 'home' || screen === 'quests') &&
        <QuickMatch session={session} onMatched={toGame}
                    onStatus={st => setSearch(p => (p ? { ...p, ...st } : p))} />}
      {/* [stated] 방도 **홈 위에서** 접속한다 — 들어가는 순간 방 화면으로. 접속 화면이 따로 없다 */}
      {search && screen === 'home' && isRoomMode(session) &&
        <RoomEnter session={session} onEntered={toRoom}
                   onStatus={st => setSearch(p => (p ? { ...p, ...st } : p))} />}
      {/* [stated] **방(로비)** — 판이 끝나면 여기로 돌아온다 */}
      {screen === 'room'     && <Room room={room || getRoom()} onLeave={() => setAskRoom(true)} />}
      {screen === 'game'     && <GameCanvas session={session} onExit={goHome}
                                          onBack={() => setAskQuit(true)} onFinish={onFinish} onAgain={onAgain} onMode={onMode} onTuto={goHome}
                                          onPhaseChange={setGPhase} />}
      {screen === 'result'   && <Result result={result} summary={summary} score={score} session={session} host={isHost} gain={gain} gainXp={gainXp}
                                       waiting={againWait} paused={!!againAsk}
                                       autoHome={!(getRoom() && (session?.mode === 'create' || session?.mode === 'join'))}
                                       onAuto={() => {
                                         // [stated] **5초가 지나면 결판난다** — 수락 창이 떠 있으면 거절과 같게
                                         if (againAsk){ setAgainAsk(null); answerAgain(false); return; }
                                         // 빠른 대전도 방 상태(`roomst`)가 있어 `getRoom()` 이 참일 수 있다 — 어느 쪽이든 `leaveResult` 를 거친다
                                         leaveResult(getRoom() ? backToRoom : goHome);
                                       }}
                                       onAgain={() => leaveResult(again)} onMode={setRoomMode} onRoom={(session?.mode === 'create' || session?.mode === 'join') ? backToRoom : null}
        onNext={(session?.kind === 'ai' && !session.tuto && result === 'win' && (session.stage || 1) < 30) ? nextStage : null} onHome={() => leaveResult(goHome)} />}
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} onTuto={startTuto}
                                      regBack={fn => { settingsBack.current = fn; }} />}
      {/* [stated] **다시 하기 신청을 받았다** — 예: 그 판 다시, 아니오: 모두 로비로 */}
      {againAsk && (
        <div className="modal-back">
          <div className="kick-ask">
            <p>{againAsk.from ? t('again.ask', { nick: againAsk.from }) : t('again.askAnon')}</p>
            <div className="kick-row">
              <button className="room-btn" onClick={() => { setAgainAsk(null); answerAgain(false); }}>
                {t('common.no')}
              </button>
              <button className="room-btn kick-yes" onClick={() => { setAgainAsk(null); answerAgain(true); }}>
                {t('common.yes')}
              </button>
            </div>
          </div>
        </div>
      )}
      {kickedNote && (
        <div className="modal-back" onClick={() => setKickedNote('')}>
          <div className="kick-ask"><p>{t(kickedNote)}</p>
            <button className="room-btn" onClick={() => setKickedNote('')}>{t('common.ok')}</button>
          </div>
        </div>
      )}
      {/* [stated] 처음 켰을 때 — 시작하기 / 건너뛰기 */}
      {askTuto && (
        <div className="modal-back">
          <div className="modal ask">
            <p className="ask-t">{t('tuto.ask')}</p>
            <div className="ask-btns">
              <button className="menu-btn primary" onClick={startTuto}>
                <span className="t">{t('tuto.start')}</span>
              </button>
              <button className="menu-btn ghost"
                      onClick={() => { markTutoDone(); setAskTuto(false); }}>
                <span className="t">{t('tuto.skip')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* [stated] 방에서 뒤로가기 — 취소 / 나가기 */}
      {askRoom && (
        <div className="modal-back">
          <div className="modal ask">
            <p className="ask-t">{t('room.leaveAsk')}</p>
            <div className="ask-btns">
              <button className="menu-btn ghost" onClick={() => setAskRoom(false)}>
                <span className="t">{t('quit.no')}</span>
              </button>
              <button className="menu-btn primary"
                      onClick={() => { setAskRoom(false); goHome(); }}>
                <span className="t">{t('quit.yes')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {askExit && <QuitAsk exit
                           onQuit={() => { setAskExit(false); exitApp(); }}
                           onStay={() => setAskExit(false)} />}
      {/* [stated] **빠른 매칭에서 전투 전(VS·준비·카운트다운)에 나가면 패배가 아니다** — 쓴 티켓만 안 돌아온다 */}
      {askQuit && <QuitAsk pvp={session?.kind === 'pvp'} practice={session?.kind === 'practice'}
                           room={session?.kind === 'pvp' && isRoomMode(session)}
                           soccer={!!session?.soccer}
                           pre={session?.kind === 'pvp' && session?.mode === 'queue'
                                && (screen !== 'game' || gPhase < PH_PLAY)}
                           onQuit={() => {
                             setAskQuit(false);
                             // [stated] 나가기를 눌렀는데 **앱이 통째로 꺼졌다.**
                             // 창을 닫는 순간 안드로이드 기본 뒤로가기가 한 번 더 먹으면
                             // 홈에서 종료 확인으로 이어진다 → 잠깐 뒤로가기를 무시한다
                             quitAt.current = Date.now();
                             goHome();
                           }}
                           onStay={() => setAskQuit(false)} />}
      {exitHint && <p className="exit-hint">{t('quit.again')}</p>}
      {/* [stated] 레벨업 창 — 어느 화면 위에든. 게임 중·첫 화면·빠른 매칭이 잡힌 동안(VS 화면)은 기다린다 */}
      {/* [stated] 출석 창 — 홈 위에만. 레벨업 창은 출석 창이 닫힌 뒤에 */}
      {attOpen && screen === 'home' && <AttendPop onClose={() => setAttOpen(false)} />}
      <LevelUp hold={screen === 'game' || screen === 'splash' || screen === 'login' || !!(search && FOUND.has(search.stage))
                     || (attOpen && screen === 'home')} />
    </>
  );
}
