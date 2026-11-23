import { useEffect, useRef, useState } from 'react';
import { createGame } from '../game/game.js';
import { PH_READY, SHOW_NETINFO, SELF } from '../game/config.js';
import { negText } from '../game/ui-state.js';
import Tutorial from './Tutorial.jsx';
import { tutoAllows } from '../state/tutorial.js';
import { getConnection, disconnect, getRoomInfo } from '../net/connection.js';
import { getSettings } from '../state/settings.js';
import { t } from '../i18n/index.js';
import FitText from './FitText.jsx';

// 캔버스를 마운트하고 게임을 붙였다 떼는 얇은 껍데기.
// 게임 루프 상태는 ref에만 두고, React state는 "페이즈"처럼 드물게 바뀌는 것만 쓴다.
// **화면 안 '‹' 와 하단 뒤로가기는 같은 동작이어야 한다.**
// 예전엔 '‹' 가 확인 없이 바로 나가서, 나가기 창이 안 뜬다는 신고를 받았다
export default function GameCanvas({ session, onExit, onBack, onFinish, onAgain, onMode, onTuto, onPhaseChange }){
  const canvasRef = useRef(null);
  const gameRef = useRef(null);
  const [phase, setPhase] = useState(PH_READY);
  const [crash, setCrash] = useState(null);   // 루프가 죽으면 검은 화면 대신 이걸 보여준다
  const [link, setLink] = useState({ self: 'ok', peer: 'here' });
  const [graceLeft, setGraceLeft] = useState(0);   // 상대 복귀까지 남은 초

  const [ready, setReady] = useState({ me: false, peer: false });
  const [box, setBox] = useState(null);   // 버튼을 놓을 자리 (아이템 칸 위 여백)
  // [stated] **총격전 배치 단계 줄** 자리 (`layout.placeBar`). 그 단계가 아니면 null
  const [bar, setBar] = useState(null);
  // [stated] **튜토리얼에서 아직 안 배운 버튼은 잠근다** (2026-11-23) — 1단계에서 '이대로 시작' → '준비 완료' 를
  // 누르면 판이 시작되고 안내는 배치 단계에 멈춰 꼬였다. 튜토리얼이 지금 단계를 알려준다
  const [tutoStep, setTutoStep] = useState(null);
  const tutoLock = what => !!session?.tuto && !tutoAllows(tutoStep, what);
  // 판 안(배치·던지기) 잠금은 게임에 넘긴다. **튜토리얼 효과가 게임보다 먼저 돈다**(자식 먼저) —
  // 그때는 게임이 아직 없으니 담아 두었다가 게임을 만들 때 넣는다
  const tutoGateRef = useRef(null);
  const setGate = g => { tutoGateRef.current = g; gameRef.current?.setTutoGate?.(g); };

  // 남은 초를 1초마다 줄인다. 0이 되면 서버가 알아서 판을 끝낸다
  useEffect(() => {
    if (graceLeft <= 0) return;
    const t = setTimeout(() => setGraceLeft(v => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(t);
  }, [graceLeft]);

  // **페이즈로 거르지 않는다.** 예전엔 PH_READY에서만 돌려서, 배치 단계를 건너뛰는
  // 칼전은 신청 버튼이 아예 안 떴다. 무엇을 띄울지는 prompt()가 정하므로
  // 여기서는 그냥 계속 확인만 하면 된다 (100ms 폴링은 부담이 없다)
  useEffect(() => {
    const iv = setInterval(() => {
      const g = gameRef.current; if (!g) return;
      const info = getRoomInfo();
      const cnt = g.readyCount();
      const melee = g.isMelee?.() || false;
      setReady({
        me: g.isReady(), peer: g.peerReady(), srv: g.confirmedReady(), all: g.allPlaced(),
        cnt, melee,
        prompt: g.prompt(),
        room: info ? info.room : null, slot: g.mySlot(), net: g.netStats()
      });
    }, 100);   // 남은 초를 표시하므로 조금 더 자주
    return () => clearInterval(iv);
  }, []);

  // 버튼 자리는 캔버스 크기·패널 높이에 따라 달라진다
  useEffect(() => {
    const upd = () => { const g = gameRef.current; if (g){ setBox(g.uiBox()); setBar(g.placeBar ? g.placeBar() : null); } };
    upd();
    const iv = setInterval(upd, 400);
    addEventListener('resize', upd);
    return () => { clearInterval(iv); removeEventListener('resize', upd); };
  }, [phase]);

  // [stated] 축구는 준비완료 버튼이 **타이머와 겹친다** → 경기장 안, **내 진영 1/4 지점**으로 내린다.
  // 캔버스가 차지한 자리를 기준으로 계산한다(축구장은 화면 위쪽 canvas 영역)
  const soccerReadyStyle = () => {
    const c = canvasRef.current;
    if (!c) return { display: 'none' };
    const r = c.getBoundingClientRect();
    // [stated] **글자에 딱 맞는 박스**로. 여백이 많아 너무 컸다
    const w = Math.min(120, r.width * 0.34);
    // 내 진영 1/4 에서 [stated] **250px 위로** (200 + 50)
    const top = r.top + r.height * 0.75 - 250;
    return {
      left: (r.left + (r.width - w) / 2) + 'px', top: top + 'px',
      width: w + 'px', height: '28px', fontSize: '13px', padding: '0',
      // [stated] **배경이 없어 잘 안 보였다** → 진한 박스 + 테두리
      background: 'rgba(10,16,26,0.92)', border: '1px solid #5a96c8',
      borderRadius: '3px', color: '#cfe4ff', lineHeight: '26px'
    };
  };

  const soccer = !!(gameRef.current && gameRef.current.isSoccer && gameRef.current.isSoccer());
  const boxStyle = box ? {
    left: box.left + 'px', top: box.top + 'px',
    width: box.width + 'px', height: box.height + 'px',
    // 상자는 체력바 사이 칸에 딱 맞춰져 있다. 글씨가 그 폭을 넘지 않게
    // **높이와 폭 둘 다** 보고 정한다 ("설치 완료"는 공백 포함 5글자 폭)
    fontSize: Math.max(11, Math.min(
      Math.round(box.height * 0.5),
      Math.floor((box.width - 12) / 4.8)   // 자간 1px까지 감안
    )) + 'px'
  } : { display: 'none' };

  useEffect(() => {
    // StrictMode가 개발 중 effect를 두 번 실행하므로, cleanup에서 반드시 정리해야
    // 서버·루프가 두 개 생겨 총알이 두 배로 나오는 일이 없다
    const conn = session?.kind === 'pvp' ? getConnection() : null;
    const game = createGame(canvasRef.current, {
      // 판 단계를 앱에도 알린다 — 나가기 창이 전투 전/중에 따라 다른 안내를 띄운다
      onPhase: p => { setPhase(p); onPhaseChange?.(p); },
      onCrash: e => setCrash(String(e && e.message || e)),
      session,
      transport: conn?.transport,
      onLink: u => {
        setLink(prev => ({ ...prev, ...u }));
        // 상대가 끊기면 서버가 알려준 유예 시간을 초 단위로 센다
        if (u.peer === 'gone') setGraceLeft(Math.ceil((u.grace || 0) / 1000));
        if (u.peer === 'back' || u.peer === 'here') setGraceLeft(0);
      },
      // [stated] 방장이면 결과 화면에 '다시 하기' 가 뜬다
      onFinish: (r, summary, host) => setTimeout(() => onFinish?.(r, summary, host), 1400),  // 결과 연출을 잠깐 보여준 뒤
      // [stated] **방장이 다시 시작하면** 결과 화면을 닫고 새 판으로
      onAgain: () => onAgain?.(),
      // [stated] 방장이 종목을 바꾸면 세션을 갈아끼워 화면을 다시 차린다
      onMode: m => onMode?.(m),
      softFlash: () => getSettings().softFlash   // 번쩍임이 부담되면 옅은 안개로
    });
    gameRef.current = game;
    if (session?.tuto) game.setTutoGate?.(tutoGateRef.current);
    // **검사 전용(개발 서버)** — 캔버스에 그려진 것(캐릭터 등)의 화면 자리를 검사가 잴 수 있게. 빌드에는 안 들어간다
    if (import.meta.env && import.meta.env.DEV){
      window.__e2eSpot = w => game.spotRect?.(w) || null;
      window.__e2eGame = game;   // 상태를 일부러 만들어 보는 검사용 (예: 깜빡임이 꺼진 순간)
    }
    return () => { game.stop(); gameRef.current = null; };
  }, [session, onFinish]);

  const placing = phase === PH_READY;
  // 2배속 신청 UI는 칼전(카운트다운 중)에서도 떠야 한다
  // [stated] **총격전 배치 단계는 아레나 위에 아무것도 안 띄운다** — 신청·준비 버튼을
  // 체력바·스틱 자리로 내린다(`barMode`). 칼전·축구·관전은 예전 그대로
  const barMode = placing && !!bar && !SELF.watching;
  const pos = r => ({ left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  const cntText = ready.cnt ? t('ready.waitN', { a: ready.cnt.go, b: ready.cnt.n }) : t('ready.waitMe');

  return (
    <div className="game-root">
      <div className="wrap"><canvas ref={canvasRef} /></div>
      {/* [stated] 연습 모드에는 **나가기 버튼**을 둔다 — 화면 안 '‹' 를 없앤 뒤로 나갈 길이
          폰 뒤로가기뿐이었다. 폰 뒤로가기도 같은 확인 창을 띄운다 */}
      {session?.kind === 'practice' && (
        <button className="prac-out ui-overlay" onClick={onBack}>{t('game.leave')}</button>
      )}
      {crash && (
        <div className="modal-back">
          <div className="modal ask">
            <p className="ask-t">{t('link.crash')}</p>
            <p className="ask-d crashmsg">{crash}</p>
            <div className="ask-row">
              <button className="menu-btn primary" onClick={onExit}>{t('common.leave')}</button>
            </div>
          </div>
        </div>
      )}
      {/* [stated] 게임 안 '‹' 는 뺐다 — 나가기는 폰 뒤로가기로 한다.
          `back.js` 가 그 버튼과 같은 확인 창을 띄우므로 나갈 길은 그대로 있다 */}
      {link.self === 'noconn' && (
        <div className="link-note ui-overlay">{t('link.noconn')}</div>
      )}
      {link.self === 'reconnecting' && (
        <div className="link-note ui-overlay">{t('link.reconnecting')}</div>
      )}
      {link.self === 'ok' && link.peer === 'gone' && (
        <div className="link-note ui-overlay">{t('link.peerGoneL1')}<br />
          {t('link.peerGoneL2', { n: graceLeft })}
        </div>
      )}
      {link.peer === 'left' && (
        <div className="link-note ui-overlay">{t('link.peerLeft')}</div>
      )}

      {/* 전투 전 안내·신청은 prompt() 하나가 정한다. 종류마다 마크업을 따로 쓰면
           한쪽만 틀리게 되므로(실제로 그래서 노템전 창이 안 떴다) 한 갈래로 그린다 */}
      {/* [stated] 신청·안내 상자를 **한 자리에 세로로 모은다.**
          예전엔 배너(`.link-note`)와 신청 줄(`.topbar`)이 각자 떠 있어서
          칼전에서는 배너가 준비 상자 위에 따로 놀았다. 하나로 묶어야 순서·크기가 맞는다 */}
      {/* [stated] **튜토리얼** — 실제 판 위에 얹혀 단계별로 안내한다 */}
      {session?.tuto && (
        <Tutorial getState={() => ({ st: gameRef.current?.client?.pred, prompt: ready.prompt, ready,
                                   // **멈춤 표시는 서버 상태에 넣어야 한다** — `pred` 는 매 프레임 새로 만들어진다
                                   sim: gameRef.current?.server?.s,
                                   // **클라 예측에도 같이 걸어야 한다** — 서버에만 걸면
                                   // 예측은 움직였다가 되돌려져 캐릭터가 제자리로 튄다
                                   pred: gameRef.current?.client?.s })}
                  spotRect={w => gameRef.current?.spotRect?.(w) || null}
                  onStep={setTutoStep}
                  onGate={setGate}
                  onQuit={() => onTuto?.()} />
      )}
      {/* [stated] **관전 중**임을 알려준다 — 왜 조작이 안 되는지 알 수 있게 */}
      {SELF.watching && <div className="watch-tag ui-overlay">{t('room.watching')}</div>}
      {/* [stated] **관전자에게는 조작·신청 UI 를 안 그린다** — 보기만 한다 */}
      {!SELF.watching && !barMode && (((ready.prompt?.banner || []).length > 0) || placing ||
        (ready.prompt?.offer || []).length > 0) && (
        <div className="gtop ui-overlay">
          {placing && (
            <div className="topbox">
              <FitText>
                {ready.cnt ? t('ready.waitN', { a: ready.cnt.go, b: ready.cnt.n })
                           : t('ready.waitMe')}
              </FitText>
            </div>
          )}
          {(ready.prompt?.banner || []).map(k => (
            <div key={k} className="topbox on"><FitText>{negText(k, 'on', ready.prompt?.melee)}</FitText></div>
          ))}
          {(ready.prompt?.offer || []).map((k, i) => (
            <button key={k} className={'topbox btn' + (i ? ' bare' : '') + (tutoLock('offer') ? ' tuto-lock' : '')}
                    disabled={tutoLock('offer')}
                    onClick={() => gameRef.current?.request(k)}>
              <FitText>{negText(k, 'btn', ready.prompt?.melee)}</FitText>
            </button>
          ))}
        </div>
      )}
      {/* [stated] 수락되면 화면 가운데에 알림 문구를 잠깐 띄운다 */}
      {/* [stated] **알림 색은 그 종류 색으로** — 2배속은 보라, 노템전은 초록.
          예전엔 늘 초록이라 노템전이 초록이 된 뒤로 2배속 알림이 노템전처럼 보였다 */}
      {ready.prompt?.done && (
        <div className={'negdone ui-overlay ' + (ready.prompt.done.kind === 'bare' ? 'bare' : 'fast')}>
          {/* [stated] 문구가 반대로 나왔다. `done.mine` 은 **내가 신청했다**는 뜻이므로
              그때는 "상대방이 수락했다"가 맞다 */}
          {t(ready.prompt.done.mine ? 'ready.donePeer' : 'ready.doneMine',
             { what: negText(ready.prompt.done.kind, 'name', ready.prompt.done.melee) })}
        </div>
      )}
      {/* [stated] 내 신청이 밀렸을 때 — 다음 창을 내 것으로 오해하지 않게 */}
      {ready.prompt?.lost && (
        <div className="negdone ui-overlay lost">{t('ready.lost')}</div>
      )}
      {ready.prompt?.waiting && !barMode && (
        <div className="link-note ui-overlay">
          {negText(ready.prompt.waiting.kind, 'wait', ready.prompt?.melee)} · {t('ready.waitPeer', { n: ready.prompt.waiting.sec })}
          {ready.prompt.waiting.vote && ready.prompt.waiting.vote.total > 1 && (
            <span className="votes">
              {t('ready.votes', ready.prompt.waiting.vote)}
            </span>
          )}
        </div>
      )}
      {ready.prompt?.ask && !barMode && (
        <div className="modal-back">
          <div className="modal ask">
            <p className="ask-t">{negText(ready.prompt.ask.kind, 'title', ready.prompt?.melee)}</p>
            {/* 답하는 쪽에도 지금까지의 투표를 보여준다 */}
            {ready.prompt.ask.vote && ready.prompt.ask.vote.total > 1 && (
              <span className="votes">{t('ready.votes', ready.prompt.ask.vote)}</span>
            )}
            <p className="ask-d">{negText(ready.prompt.ask.kind, 'desc', ready.prompt?.melee)}</p>
            <p className="ask-d">{t('ready.askTimeout', { n: ready.prompt.ask.sec })}</p>
            <div className="ask-row">
              <button className="menu-btn ghost"
                      onClick={() => gameRef.current?.answer(ready.prompt.ask.kind, false)}>{t('common.decline')}</button>
              <button className="menu-btn primary"
                      onClick={() => gameRef.current?.answer(ready.prompt.ask.kind, true)}>{t('common.accept')}</button>
            </div>
          </div>
        </div>
      )}

      {/* [stated] **총격전 배치 단계 줄** — 체력바 자리에 신청 버튼, 스틱 자리에 크게 시작 버튼.
          상대가 신청하면 신청 버튼 자리가 [거절] [수락] 으로, 내가 신청했으면 기다리는 표시로 바뀐다.
          튜토리얼이 짚는 이름(`.topbox.btn` · `.panelbtn.place` · `.go`)은 그대로 쓴다 */}
      {barMode && (ready.prompt?.ask ? (
        <div className={'pb-ask ui-overlay' + (ready.prompt.ask.kind === 'bare' ? ' bare' : '')} style={pos(bar.ask)}>
          <div className="q"><FitText>
            {t('ready.askShort', { what: negText(ready.prompt.ask.kind, 'name', ready.prompt?.melee) })} · {ready.prompt.ask.sec}
            {ready.prompt.ask.vote && ready.prompt.ask.vote.total > 1 ? ' · ' + t('ready.votesShort', ready.prompt.ask.vote) : ''}
          </FitText></div>
          <div className="r">
            <button className="no" onClick={() => gameRef.current?.answer(ready.prompt.ask.kind, false)}>{t('common.decline')}</button>
            <button className="yes" onClick={() => gameRef.current?.answer(ready.prompt.ask.kind, true)}>{t('common.accept')}</button>
          </div>
        </div>
      ) : ready.prompt?.waiting ? (
        <div className={'pb-wait ui-overlay' + (ready.prompt.waiting.kind === 'bare' ? ' bare' : '')} style={pos(bar.ask)}>
          <FitText>{negText(ready.prompt.waiting.kind, 'wait', ready.prompt?.melee)} · {t('ready.waitPeer', { n: ready.prompt.waiting.sec })}</FitText>
          {ready.prompt.waiting.vote && ready.prompt.waiting.vote.total > 1 && (
            <span className="votes"><FitText>{t('ready.votesShort', ready.prompt.waiting.vote)}</FitText></span>
          )}
        </div>
      ) : ['fast', 'bare'].map((k, i) => (
        (ready.prompt?.offer || []).includes(k) ? (
          <button key={k} className={'topbox btn pb-chip ui-overlay' + (k === 'bare' ? ' bare' : '') + (tutoLock('offer') ? ' tuto-lock' : '')}
                  style={pos(bar.chips[i])} disabled={tutoLock('offer')}
                  onClick={() => gameRef.current?.request(k)}>
            <FitText>{negText(k, 'btn', ready.prompt?.melee)}</FitText>
          </button>
        ) : (ready.prompt?.banner || []).includes(k) ? (
          <div key={k} className={'topbox on pb-chip ui-overlay' + (k === 'bare' ? ' bare' : '')} style={pos(bar.chips[i])}>
            <FitText>{negText(k, 'on', ready.prompt?.melee)}</FitText>
          </div>
        ) : null
      )))}
      {barMode && !ready.cnt?.meDone && (
        <button className={'panelbtn place big ui-overlay' + (tutoLock('place') ? ' tuto-lock' : '')} style={pos(bar.go)}
                disabled={tutoLock('place')}
                onClick={() => gameRef.current?.ready()}>
          <span className="t">{t('ready.placeDone')}</span>
          <span className="sub">{cntText}</span>
        </button>
      )}
      {barMode && ready.cnt?.meDone && (
        <button className={'panelbtn place go big ui-overlay' + (ready.me ? ' done' : '') + (tutoLock('go') ? ' tuto-lock' : '')}
                disabled={ready.me || tutoLock('go')} style={pos(bar.go)}
                onClick={() => gameRef.current?.go()}>
          <span className="t">{t('ready.goDone')}</span>
          <span className="sub">{ready.me && ready.peer ? t('ready.soon') : cntText}</span>
        </button>
      )}

      {/* 1단계. **다 놓으면 저절로 넘어가므로** 이 버튼은 덜 놓고 건너뛸 때만 쓴다 */}
      {!SELF.watching && placing && !barMode && !ready.cnt?.meDone && (
        <button className={'panelbtn place ui-overlay' + (tutoLock('place') ? ' tuto-lock' : '')} style={boxStyle}
                disabled={tutoLock('place')}
                onClick={() => gameRef.current?.ready()}>
          {t('ready.placeDone')}
        </button>
      )}
      {/* 2단계: 전원이 눌러야 시작한다 */}
      {/* [stated] **모두가 준비돼 시작할 때 버튼이 한꺼번에 사라져야 한다.**
          예전엔 내가 누르는 순간 이 버튼만 먼저 사라지고 신청 버튼은 나중에 없어져
          따로따로 없어지는 것처럼 보였다. 눌러도 남겨두되 눌린 표시만 하고,
          카운트다운이 시작되면(=`placing` 이 꺼지면) 다 같이 사라진다 */}
      {!SELF.watching && placing && !barMode && ready.cnt?.meDone && (
        <button className={'panelbtn place go ui-overlay' + (ready.me ? ' done' : '') + (tutoLock('go') ? ' tuto-lock' : '')}
                disabled={ready.me || tutoLock('go')}
                style={soccer ? soccerReadyStyle() : boxStyle}
                onClick={() => gameRef.current?.go()}>
          {t('ready.goDone')}
        </button>
      )}
      {placing && ready.me && !ready.peer && SHOW_NETINFO && ready.srv && (
        <div className="link-note ui-overlay">
          <span className="sub">
            서버 확정 · 나 {ready.srv.me ? 'O' : 'X'} / 나머지 {ready.srv.peer ? 'O' : 'X'}
            {ready.room != null && <><br />방 {ready.room} · 내 자리 {ready.slot}</>}
            {ready.net && (
              <><br />
              소켓 {ready.net.sock} · 프레임 {ready.net.f} · 핑응답 {ready.net.q} · 스냅 {ready.net.snap}
              <br />
              RTT {ready.net.rtt} · 지연 {ready.net.delay} · 보냄 {ready.net.sent} · 막힘 {ready.net.blocked}
              <br />
              내틱 {ready.net.ctick} · 다음입력틱 {ready.net.nit}
              </>
            )}
          </span>
        </div>
      )}
      {placing && !barMode && ready.me && ready.peer && (
        <div className="link-note ui-overlay">{t('ready.soon')}</div>
      )}
      {/* [stated] 조율 패널(⚙)도 뺐다 — 값을 맞추려고 만든 개발용이라
          출시 화면에 있을 것이 아니다. 파일은 남겨둔다(다시 붙일 수 있게) */}
    </div>
  );
}
