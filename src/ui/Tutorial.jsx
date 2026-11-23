// [stated] **튜토리얼 안내.** 실제 판 위에 얹혀서 단계별로 알려준다.
//
// 원칙:
//   - **손가락이 실제 동작을 그려 보인다** — "배치하세요" 라고만 하면 어떻게 하는지 모른다.
//     아이템 칸에서 우리 진영까지 끌어가는 것까지 손가락이 움직여 보여 준다
//   - **안내문은 설명 대상 바로 위** — 가리면 안 된다
//   - **나가기는 좌상단 하나** — 단계마다 붙이면 지저분하다
//   - **다음 버튼은 없다** — 시킨 걸 해야만 넘어간다. 그래야 손에 남는다
import { useEffect, useRef, useState } from 'react';
import { TUTO_STEPS, TUTO_BATTLE_AT, TUTO_HOLD_GATE, tutoGate, makeWatch, markTutoDone } from '../state/tutorial.js';
import { t } from '../i18n/index.js';
import { PH_PLAY, MAXHP } from '../game/config.js';

/** 상단바·하단바 높이 (`safearea.js` 가 `--sat`·`--sab` 에 넣어 둔다) */
const cssPx = name => {
  try { return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0; }
  catch { return 0; }
};

/** 손가락이 훑는 길. `from` 에서 `to` 까지 반복해 움직인다 */
function useHand(path){
  const [pos, setPos] = useState(null);
  useEffect(() => {
    if (!path){ setPos(null); return; }
    let raf = 0;
    const t0 = performance.now();
    const CYCLE = 1900;                 // 한 번 훑는 데 걸리는 시간
    const loop = now => {
      const k = ((now - t0) % CYCLE) / CYCLE;
      // 앞 15% 는 누르는 시늉, 그다음 65% 는 끌기, 나머지는 쉼
      const e = k < 0.15 ? 0 : (k < 0.8 ? (k - 0.15) / 0.65 : 1);
      const ease = e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2;
      setPos({
        x: path.from.x + (path.to.x - path.from.x) * ease,
        y: path.from.y + (path.to.y - path.from.y) * ease,
        down: k < 0.85
      });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [path]);
  return pos;
}

export default function Tutorial({ getState, spotRect, onQuit, onStep, onGate }){
  const [step, setStep] = useState(0);
  // [stated] **던진 뒤 기다리는 3초 동안은 안내 상자를 내린다** (2026-11-23) — 설명은 끝났는데 상자가 남아
  // 내 캐릭터를 가렸다. 날아가 터지는 것만 보이게 한다
  const [holding, setHolding] = useState(false);
  // 게임 화면이 **아직 안 배운 버튼을 잠글 수 있게** 지금 단계를 알린다 (`tutoAllows`)
  useEffect(() => { onStep && onStep(TUTO_STEPS[step] ? TUTO_STEPS[step].key : null); }, [step]);
  // [stated] **판 안의 배치·던지기도 그 단계 것만** (`tutoGate`) — 던진 뒤 기다리는 동안은 아무것도 못 던진다
  useEffect(() => {
    onGate && onGate(holding ? TUTO_HOLD_GATE : tutoGate(TUTO_STEPS[step] ? TUTO_STEPS[step].key : null));
  }, [step, holding]);
  const [hi, setHi] = useState(null);
  const [path, setPath] = useState(null);
  // 안내 상자가 **가리면 안 되는 띠**(세로 구간). 강조한 것 말고도 —
  //   끌어다 놓을 자리(내 진영·상대 진영), 배치 단계 줄(신청 버튼·시작 버튼)
  const [avoid, setAvoid] = useState([]);
  const watch = useRef(null);
  if (!watch.current) watch.current = makeWatch();

  // **`getState` 는 매 렌더마다 새 함수다.** 의존성에 넣으면 효과가 계속 지워졌다 다시 걸려
  // **120ms 가 차기 전에 초기화돼 한 번도 안 돌았다** — 그래서 단계가 영영 안 넘어갔다.
  // 최신 것을 상자에 담아 두고 효과는 **한 번만** 건다
  const holdRef = useRef(false);      // 다음 단계로 넘어가기 전 기다리는 중인가
  const getRef = useRef(getState);
  getRef.current = getState;
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    const id = setInterval(() => {
      const s = getRef.current && getRef.current();
      if (!s) return;
      const v = watch.current.tick(s.st, s.prompt, s.ready);
      // [stated] **판이 이미 시작됐는데 배치 단계에 남아 있으면 전투 첫 단계로 건너뛴다** (2026-11-23) —
      // 배치 단계 안내는 전투 중엔 할 수 없는 일이라 영영 안 넘어간다. 버튼을 잠가 두지만(`tutoAllows`)
      // 그래도 판이 시작되는 길이 생기면 여기서 바로잡는다
      if (v.phase === PH_PLAY && TUTO_BATTLE_AT > 0 && stepRef.current < TUTO_BATTLE_AT){
        setStep(TUTO_BATTLE_AT);
        return;
      }
      const cur = TUTO_STEPS[stepRef.current];
      if (!cur || !cur.done(v)) return;
      // [stated] **던진 뒤 3초는 기다린다** — 날아가서 터지는 것을 다 보고 넘어가야 한다.
      // 바로 넘기면 다음 단계가 판을 멈춰서 투척물이 공중에서 끊긴다
      if (holdRef.current) return;              // 이미 기다리는 중
      const wait = cur.after || 0;
      if (!wait){ setStep(n => Math.min(TUTO_STEPS.length - 1, n + 1)); return; }
      holdRef.current = true;
      setHolding(true);
      setTimeout(() => {
        holdRef.current = false;
        setHolding(false);
        setStep(n => Math.min(TUTO_STEPS.length - 1, n + 1));
      }, wait);
    }, 120);
    return () => clearInterval(id);
  }, []);

  const cur = TUTO_STEPS[step];

  // [stated] **투척 설명 중에는 판을 멈추고 화면을 어둡게 한다.**
  // 던지는 순간 시뮬이 스스로 풀고(`tutoPause = 0`), 화면도 같이 밝아진다
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    // **`pred` 가 아니라 `sim`(서버 상태)에 넣는다** — `pred` 는 매 프레임 새로 만들어져 지워진다
    const g = getRef.current && getRef.current();
    const sim = g && g.sim;
    if (!sim) return;
    const also = v => { sim.tutoPause = v; if (g.pred) g.pred.tutoPause = v; };
    // [stated] **마지막 자유 연습에서는 상대를 쓰러뜨리면 판이 끝난다** (2026-11-23 "3으로") — 그 전 단계는 되살아난다
    const free = cur && cur.key === 'free' ? 1 : 0;
    // 자유 연습은 **상대 체력이 가득 찬 채로** 시작한다 — 9단계 화염병 불길에 깎인 채 넘어오면 시작하자마자 끝나 버린다
    if (free && !sim.tutoFree) for (const st of [sim, g.pred]) if (st && st.p) st.p.forEach((q, i) => { if (i !== 0) q.hp = MAXHP; });
    sim.tutoFree = free; if (g.pred) g.pred.tutoFree = free;
    if (!(cur && cur.pause)){ also(0); setPaused(false); return; }
    // **바로 걸면 안 된다** — 앞 단계에서 던진 입력이 아직 그 틱에 남아 있어
    // 멈춤이 걸리자마자 풀린다. 그 입력이 지나간 뒤에 건다
    const id = setTimeout(() => {
      const g2 = getRef.current && getRef.current();
      if (!g2 || !g2.sim) return;
      g2.sim.tutoPause = 1;
      if (g2.pred) g2.pred.tutoPause = 1;    // 예측도 같이 얼린다
      setPaused(true);
    }, 350);
    return () => clearTimeout(id);
    // **`step` 으로 걸어야 한다** — `cur` 은 같은 표에서 꺼낸 객체라
    // 단계가 바뀌어도 React 가 "안 바뀌었다"로 봐서 효과가 안 돌았다
  }, [step]);
  useEffect(() => {
    if (!paused) return;
    // 시뮬이 풀렸는지 지켜본다 (던지면 풀린다)
    const id = setInterval(() => {
      const sim = getRef.current && getRef.current()?.sim;
      if (sim && !sim.tutoPause) setPaused(false);
    }, 80);
    return () => clearInterval(id);
  }, [paused]);

  // 강조할 자리와 손가락이 훑을 길
  useEffect(() => {
    const spot = cur && cur.spot;
    if (!spot){ setHi(null); setPath(null); return; }
    // 신청·투척은 화면 요소, 배치 칸·스틱·진영은 캔버스라 게임이 좌표를 준다
    // [stated] `.topbox` 는 **몇 명이 준비했는지 보여주는 표시**일 뿐이다.
    // 진짜 준비 버튼은 아래쪽 `.panelbtn.place`
    // `.panelbtn.place` 는 '이대로 시작', 거기에 `.go` 가 붙으면 '준비 완료'
    const sel = { offer: '.topbox.btn',
                  placeDone: '.panelbtn.place:not(.go)',
                  goDone: '.panelbtn.place.go' }[spot];
    const find = () => {
      let r = null;
      if (sel){
        const el = document.querySelector(sel);
        if (el) r = el.getBoundingClientRect();
      } else {
        r = spotRect && spotRect(spot);
      }
      if (!r){ setHi(null); setPath(null); setAvoid([]); return; }
      // **화면 밖으로 나가지 않게 자른다** — 스틱은 아래 끝에 붙어 있어 그냥 넓히면 삐져나간다
      const vw = window.innerWidth, vh2 = window.innerHeight;
      const L = Math.max(2, r.left - 4), T = Math.max(2, r.top - 4);
      const R = Math.min(vw - 2, r.right + 4), B = Math.min(vh2 - 2, r.bottom + 4);
      setHi({ left: L, top: T, width: R - L, height: B - T });
      // **끌어다 놓는 단계는 길까지 보여 준다**
      const dst = cur.drag && spotRect && spotRect(cur.drag);
      if (dst){
        setPath({ from: { x: r.left + r.width * 0.18, y: r.top + r.height / 2 },
                  to:   { x: dst.left + dst.width / 2, y: dst.top + dst.height / 2 } });
      } else {
        setPath(null);
      }
      // [stated] **배치 단계 줄로 버튼 자리가 바뀌었으면 안내 상자 자리도 맞춰야 한다.**
      // 예전 자리 계산(강조 바로 위)대로 두니 벽·드럼통 단계에서 상자가 신청·시작 버튼을 덮었다
      const zones = [];
      if (dst) zones.push({ top: dst.top, bottom: dst.top + dst.height });
      document.querySelectorAll('.pb-chip, .pb-ask, .pb-wait, .panelbtn.place').forEach(e => {
        const q = e.getBoundingClientRect();
        if (q.height > 0) zones.push({ top: q.top, bottom: q.bottom });
      });
      // [stated] **전투 중엔 체력바 줄도 피한다** — 투척 단계(수류탄·섬광탄·화염병)에서 상자가 체력바를 덮었다.
      // 배치 단계엔 그 자리에 신청 줄(`.pb-chip`)이 있어 위에서 이미 피한다
      const g = getRef.current && getRef.current();
      if (g && g.st && g.st.phase === PH_PLAY){
        const hp = spotRect && spotRect('hp');
        if (hp && hp.height > 0) zones.push({ top: hp.top, bottom: hp.top + hp.height });
        // [stated] **전투 중엔 캐릭터도 피한다** (2026-11-23) — 수류탄 단계에서 상자가 내 캐릭터를 덮어
        // 던지고 나서 캐릭터가 안 보였다. 상대도 맞히는 대상이라 같이 피한다
        const n = (g.st.p || []).length;
        for (let i = 0; i < n; i++){
          const pr = spotRect && spotRect('player:' + i);
          if (pr && pr.height > 0) zones.push({ top: pr.top, bottom: pr.top + pr.height });
        }
      }
      setAvoid(prev => (JSON.stringify(prev) === JSON.stringify(zones) ? prev : zones));
    };
    find();
    const id = setInterval(find, 300);
    return () => clearInterval(id);
  }, [cur, spotRect]);

  const hand = useHand(path);
  // 이 단계에서 상자를 놓은 자리 — **가리게 될 때만 옮긴다**. 캐릭터가 움직일 때마다 따라 옮기면 상자가 춤춘다
  const keep = useRef({ step: -1, top: null });
  // [stated] **안내문은 설명 대상을 가리면 안 되고 화면을 벗어나도 안 된다.**
  // 위에 자리가 있으면 위, 없으면 아래에 붙인다
  // **높이를 짐작하면 화면을 벗어난다** — 그려진 뒤 실제 높이를 재서 자리를 잡는다
  // (훅은 아래 `return null` 보다 **위에** 둔다 — 조건에 따라 훅 수가 달라지면 React 가 깨진다)
  const boxRef = useRef(null);
  const [boxH, setBoxH] = useState(74);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const h = Math.ceil(el.getBoundingClientRect().height);
    if (h && Math.abs(h - boxH) > 2) setBoxH(h);
  });
  if (!cur) return null;

  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const boxStyle = (() => {
    if (!hi) return { bottom: 'calc(var(--sab) + 84px)', left: 10, right: 10 };
    // 상자는 가로로 꽉 차므로 **세로 구간**만 보면 된다.
    // 가릴 수 없는 띠: 강조한 것 + 끌어다 놓을 자리 + 배치 단계 줄 + (전투 중) 체력바·캐릭터.
    // 그 띠들의 위·아래와 화면 맨 위를 후보로 놓고, **아무것도 안 가리는 자리 중 강조에 가장 가까운 곳**을 고른다
    const zones = [{ top: hi.top, bottom: hi.top + hi.height }, ...avoid];
    // [stated] **폰 하단바 밑으로 들어가면 안 된다** (2026-11-23 — 화염병 설명 둘째 줄이 하단바에 가려 안 보였다).
    // 안드로이드 15부터 웹뷰가 하단바 밑까지 그려서 `innerHeight` 에 하단바가 들어 있다 → 그만큼 뺀다.
    // 위쪽도 상태바(`--sat`) 아래 좌상단 [나가기] 밑부터
    const sat = cssPx('--sat'), sab = cssPx('--sab');
    const lo = sat + 52, hiLim = vh - sab - boxH - 12;
    const clear = top => top >= lo && top <= hiLim &&
      zones.every(z => top + boxH <= z.top - 2 || top >= z.bottom + 2);
    const at = top => { keep.current = { step, top }; return { top, left: 10, right: 10 }; };
    // 지금 자리가 아직 아무것도 안 가리면 그대로 둔다
    if (keep.current.step === step && keep.current.top != null && clear(keep.current.top)) return at(keep.current.top);
    const cands = [lo];
    for (const z of zones) cands.push(z.top - 10 - boxH, z.bottom + 10);
    const mid = hi.top + hi.height / 2;
    const ok = cands.filter(clear).sort((a, b) => Math.abs(a + boxH / 2 - mid) - Math.abs(b + boxH / 2 - mid));
    if (ok.length) return at(ok[0]);
    // 어디에도 못 놓으면 예전처럼: 위에 자리가 있으면 위, 없으면 아래
    const above = hi.top - 10 - boxH;
    if (above >= lo) return at(above);
    const below = hi.top + hi.height + 10;
    return at(Math.max(lo, Math.min(below, hiLim)));
  })();

  return (
    <>
      {/* 설명 중에는 판을 어둡게 — 던지면 풀린다 */}
      {paused && <div className="tuto-dim" aria-hidden="true" />}
      {hi && <div className={'tuto-hi' + (paused ? ' dark' : '')} style={hi} />}
      {/* 끌어다 놓을 길 — 점선과 손가락 */}
      {path && (
        <svg className="tuto-path" aria-hidden="true">
          <line x1={path.from.x} y1={path.from.y} x2={path.to.x} y2={path.to.y}
                stroke="#ffd34d" strokeWidth="2" strokeDasharray="6 6" opacity="0.75" />
        </svg>
      )}
      {hand && (
        // **원 하나로는 손가락처럼 안 보였다** → 손 모양을 실제로 그린다
        <svg className={'tuto-hand' + (hand.down ? ' down' : '')}
             style={{ left: hand.x, top: hand.y }} viewBox="0 0 44 56" aria-hidden="true">
          {/* 짚는 자리 표시 */}
          <circle cx="13" cy="9" r="7" fill="rgba(255,211,77,.35)" />
          {/* 검지 */}
          <path d="M9 9 L9 26 Q9 29 12 29 L17 29 L17 9 Q17 5 13 5 Q9 5 9 9 Z"
                fill="#f3f6ff" stroke="#0b1220" strokeWidth="1.6" strokeLinejoin="round" />
          {/* 손바닥과 접힌 손가락들 */}
          <path d="M17 20 L28 22 Q34 23 34 29 L34 40 Q34 50 24 50 L18 50
                   Q10 50 8 42 L6 34 Q5 30 9 29 L12 29"
                fill="#f3f6ff" stroke="#0b1220" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      )}
      {/* [stated] 나가기는 **좌상단 하나**. 마지막 단계에서는 '튜토리얼 종료하기' 로 바뀐다 */}
      {/* 마지막 단계에서는 눈에 띄는 버튼으로 — 여기가 끝내는 자리다.
          [stated] 2026-11-23 금속 틀 이미지 대신 **CSS 틀**로 (`.tuto-end`) */}
      {cur.key === 'free' ? (
        <button className="tuto-end"
                onClick={() => { markTutoDone(); onQuit && onQuit(); }}>
          <span className="t">{t('tuto.end')}</span>
        </button>
      ) : (
        <button className="tuto-quit" onClick={() => { markTutoDone(); onQuit && onQuit(); }}>
          {t('tuto.quit')}
        </button>
      )}
      {/* [stated] **마지막 단계에는 안내 상자를 안 그린다** — 마음껏 해보는 단계인데
          상자가 조작을 가린다. 좌상단 종료 버튼 하나만 남긴다 */}
      {cur.key !== 'free' && !holding && (
        <div className="tuto ui-overlay" style={boxStyle}>
          <div className="tuto-box" ref={boxRef}>
            <span className="tuto-n">{step + 1} / {TUTO_STEPS.length}</span>
            <p className="tuto-msg">{t(cur.msg)}</p>
          </div>
        </div>
      )}
    </>
  );
}
