// 실시간 대전 서버. 클라이언트와 완전히 같은 시뮬레이션 코드를 쓴다.
// (src/game/sim.js, config.js를 그대로 import — 규칙이 갈라지면 즉시 데싱크가 나므로)
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { Server } from '../src/game/net.js';
import { PROTO_VER, COLOR_COUNT, teamOf, PH_PLAY, PH_OVER, PH_READY, readyLimit, setArena, MAXHP } from '../src/game/config.js';
import { scoreDelta } from '../src/game/score.js';
import { ffaResult } from '../src/game/ffa.js';
import { fromWeb } from './webgate.js';
import { verifySsv } from './adssv.js';
import { createAI } from '../src/game/ai.js';
import { createSoccerAI, soccerLevel } from '../src/game/soccer-ai.js';
import { BOTS, pickBot } from './bots.js';
import * as store from './store.js';
import { matchCoin } from '../src/state/quests.js';
import { matchXp } from '../src/state/level.js';
import { matchAch } from '../src/state/achieve.js';
import { forfeit, setOff, resetForNextRound, newState } from '../src/game/sim.js';
import { alert, bug, hookProcess, setStatus, setTickProbe, startWatch, alarmWhy, alertStats } from './alert.js';
import * as pay from './pay.js';
import { deflateSync } from 'zlib';
import { frameEncoder, encodeFrame, frameSent, decodeIn, decodeIns, encodePong, packBundle, W_IN, W_INS, W_SNAP } from '../src/net/wire.js';

// [stated] **틱 프레임 묶어 보내기** (2026-11-02 트래픽·서버 CPU 줄이기) — 새 앱(`w=3`)에는 프레임을 이만큼씩 묶는다.
// 재 보니 서버 CPU 의 절반 가까이가 '소켓에 쓰기'(1초에 60번 × 사람 수)였다. 묶으면 그만큼 줄고 보내는 양도 준다.
// 화면 매끄러움은 1·2·3 이 같았다(상대가 0~2px 더 뒤에 보일 뿐). 기본 3(50ms 에 한 번). Render 환경변수 `DUEL_BUNDLE` 로 바꾼다 — 1 이면 안 묶는다
const BUNDLE = Math.max(1, Math.min(4, +process.env.DUEL_BUNDLE || 3));
// 새 앱만 있는 방은 검사값(ck)을 이 틱마다만 싣는다 (옛 앱이 하나라도 있으면 매 틱)
const CK_EVERY = 6;
// [stated] **이 서버가 받을 줄 아는 것** — hello 에 실어 알린다. 앱은 이걸 보고서만 새 꼴을 쓴다
// (서버를 옛 버전으로 되돌려도 새 앱이 안 깨지게). `ins` = 입력 여러 틱 묶음(`W_INS`)
const CAPS = { ins: 1 };
// [stated] 빠른 대전이 끝나고 이만큼 지나면 틱 프레임을 그만 보낸다 (`Room.quiet`) — 앱은 1.4초 뒤 결과 화면으로 간다
const OVER_QUIET_MS = 2500;

// [stated] **장애 알림(디스코드)** — `DUEL_ALERT_URL` 이 없으면 아무것도 안 건다 (alert.js)
hookProcess();

const PORT = process.env.PORT || 8080;
const WATCH_MAX = 10;   // [stated] 방 하나에 관전 최대 10명 (관전자마다 보내는 양이 늘어난다)
const TICK_MS = 1000 / 60;
const EMPTY_ROOM_TTL = 30_000;   // 둘 다 나간 방을 정리하기까지
const GRACE_MS = 10_000;         // 끊긴 사람을 기다리는 시간. 판이 1~2분이라 30초는 너무 길었다
// [stated] **광고 보상은 AdMob 서버 확인으로만** (2026-11-01). AdMob 콘솔에 확인 주소를 넣고 알림이 오는 걸 본 뒤
// Render 환경변수 `DUEL_AD_SSV=1` 로 켠다. 켜기 전에는 예전처럼 앱이 다 봤다고 하면 준다
// (AdMob 설정 전에 켜면 광고를 봐도 티켓이 안 들어온다 — 그래서 스위치로 둔다)
const AD_SSV = process.env.DUEL_AD_SSV === '1';
// 우리 보상형 광고 단위 번호(`ca-app-pub-…/` 뒤). 다른 단위로 온 알림은 안 받는다
const AD_UNIT = String(process.env.DUEL_AD_UNIT || '7007383086');

let nextRoomId = 1;
const rooms = new Map();         // id -> Room
const codes = new Map();         // 코드 -> Room (친구방)
// 지금 붙어 있는 사람들 (uid -> 소켓 수). 친구 목록의 '접속 중' 표시에 쓴다.
// **소켓을 들고 있는 이 서버만 알 수 있다** — Firestore 로는 알 방법이 없다
const online = new Map();
const waiting = new Map();       // '인원수:모드' -> 대기 소켓 목록. 섞이면 안 된다
// [stated] **티켓 한 장을 기기 두 대로 두 번 쓰던 틈 막기** (2026-11-09 사용자 결정).
// 티켓은 VS 화면을 본 뒤에 깎는다(`charge`). 그래서 깎기 전에 다른 기기로 줄을 서면 둘 다 '1장 있음' 을 보고
// 들어와, 두 번째 판은 깎을 게 없어 공짜로 했다. → 줄을 세우기 전에 **이 계정이 아직 안 낸 자리**를 세어 빼고 본다
const checking = new Set();      // 티켓 확인 중인 소켓 (`canQueue` 를 기다리는 동안)
const spending = new Map();      // uid -> { tk, ffa, soc } 깎는 중(저장이 끝나기 전)인 수
// **축구는 대기열이 따로여야 한다** — 같은 인원수라도 규칙이 완전히 달라 섞이면 안 된다
const qkey = (n, melee, ffa, soccer) => `${n}:${soccer ? 'b' : (melee ? 'm' : 's')}${ffa ? ':f' : ''}`;
// [stated] 사람이 모자랄 때 빈 자리를 AI 로 채우기까지 기다리는 시간 (7초)
const BOT_FILL_MS = 4500;   // [stated] 7초 → 5초. 접속·왕복 시간을 더해도 5초를 안 넘게
const queueOf = k => { if (!waiting.has(k)) waiting.set(k, []); return waiting.get(k); };
// [stated] **사람끼리 잡히게 — 사람이 올 것 같으면 봇을 미룬다** (2026-10-08, 최대 10초).
//  - 같은 종목을 다른 인원으로 찾는 사람이 있거나, 같은 대기열 판이 막 끝났거나 곧 끝나면
//    ([다시 하기] 로 들어올 수 있다) → 최대 10초
//  - 앱을 켜 둔 다른 사람이 있으면 → 8초
//  - 아무도 없으면 → 지금처럼 4.5초
const BOT_WAIT_MAX = 10_000;
const BOT_WAIT_SOME = 8_000;
// **앱을 켜 둔 사람** — 홈에는 소켓이 없어서, 앱이 보내는 요청(퀘스트·티켓·1분마다 오는 접속 시간)으로 본다.
// 접속 시간은 1분마다 오므로 90초 안에 본 사람을 '켜 둔 사람' 으로 친다
const seen = new Map();          // uid -> 마지막으로 본 시각
const SEEN_MS = 90_000;
const sawUid = uid => { if (uid) seen.set(uid, Date.now()); };
const waitingCount = () => [...waiting.values()].reduce((a, q) => a + q.length, 0);

// [stated] **방 하나·사람 하나의 문제로 서버 전체가 꺼지면 안 된다** (2026-11-01 출시 전 검증).
// 예전엔 소켓으로 `null` 한 줄만 보내도, 이상한 주소로 접속해도 서버가 통째로 꺼졌다(재현함) —
// 방이 전부 한 프로그램 안에서 돌아서, 처리 못 한 오류 하나가 모든 판을 끊었다.
// → 받은 것은 모양부터 보고(`cleanIn`), 방마다 오류를 가둔다(`Room.fail`)

/** [stated] **종목·인원 조합이 말이 되는가** — `setMode` 와 같은 규칙.
 *  예전엔 접속 주소의 `n=3`(팀전)을 그대로 받아 팀 범위가 1.5 같은 값이 되고, 팀을 고르는 순간 서버가 꺼졌다 */
function validMode(n, melee, ffa, soccer){
  if (![2, 3, 4, 5, 6].includes(n)) return false;
  if (soccer && n > 4) return false;               // 축구는 1대1·2대2 뿐
  if (ffa && (!melee || soccer)) return false;     // 개인전은 칼전만
  if (!ffa && n % 2) return false;                 // 팀전은 짝수여야 반으로 갈린다
  return true;
}

const int = v => (Number.isFinite(+v) ? Math.trunc(+v) : 0);
/** [stated] **조작 입력은 모양을 다시 만든다** — 앱이 보낸 객체를 그대로 시뮬에 넣지 않는다.
 *  놓기(`place`)·던지기(`thr`)는 아는 칸만, 틱은 지금 근처만(먼 미래 틱을 보내 서버 메모리를 채우지 못하게) */
const IN_AHEAD = 600;      // 10초 앞까지. 앱의 입력 지연은 최대 몇십 틱이다
function cleanIn(m, s){
  const tick = Number(m.tick);
  if (!Number.isInteger(tick) || tick > s.tick + IN_AHEAD) return null;
  const pl = m.place && typeof m.place === 'object' ? m.place : null;
  const th = m.thr && typeof m.thr === 'object' ? m.thr : null;
  const from = pl && pl.from && typeof pl.from === 'object' ? { c: int(pl.from.c), r: int(pl.from.r) } : null;
  return {
    t: 'in', pid: m.pid, tick,
    dx: int(m.dx), dy: int(m.dy), fire: m.fire ? 1 : 0, fch: m.fch == null ? 100 : int(m.fch),
    tkl: m.tkl ? 1 : 0, sh: m.sh ? 1 : 0, ready: m.ready ? 1 : 0, go: m.go ? 1 : 0,
    place: pl ? { k: int(pl.k), c: int(pl.c), r: int(pl.r), from } : null,
    thr: th ? { k: int(th.k), ch: Math.max(0, Math.min(100, int(th.ch))) } : null,
    fastReq: int(m.fastReq), fastAns: int(m.fastAns), bareReq: int(m.bareReq), bareAns: int(m.bareAns)
  };
}

// 헷갈리는 글자 없이 숫자 4자리
function newCode(){
  for (let i = 0; i < 200; i++){
    const c = String(Math.floor(1000 + Math.random() * 9000));
    if (!codes.has(c)) return c;
  }
  return String(Date.now() % 10000);
}

class Room {
  constructor(id, code = null, n = 2, melee = false, ffa = false, soccer = false){
    this.id = id;
    this.code = code;
    this.n = n;
    this.melee = melee;          // 칼전 방인가 (총격전과 규칙이 다르다)
    this.ffa = ffa;              // 개인전인가 (각자 한 팀, 칼전 3~4인)
    this.soccer = soccer;        // 축구 미니게임인가
    // 자리마다 세션 id를 기억한다. 소켓이 끊겨도 sid가 남아 있으면 그 자리는 예약 상태
    this.seats = Array.from({ length: n }, () => ({ sid: null, ws: null, goneAt: 0, uid: '' }));
    // 이 방에서 이미 티켓을 깎은 사람 — 재접속으로 또 깎지 않게
    this.charged = new Set();
    // 판 시작 전 점수·연승. **매칭 때 한 번만 읽는다** — 판마다 읽으면 할당량이 닳는다
    this.preScore = Array.from({ length: n }, () => ({ score: 1000, streak: 0 }));
    this.settled = false;        // 점수를 이미 썼는가 (한 판에 한 번만)
    // [stated] **총·칼 점수가 자꾸 같은 값(900)으로 돌아갔다.** 판 시작 전 점수를 **방당 한 번만**
    // 읽고 `primed` 를 영영 안 껐다 → 같은 방의 두 번째 판부터 **첫 판 시작 전 점수**로 계산해
    // 덮어썼다. 새 판이 차려질 때마다 다시 읽는다
    this.primed = false;
    this.emptyAt = 0;
    // [stated] **방장** — 판이 끝나도 방이 유지되고, 방장이 다시 시작한다.
    // 나가면 남아 있는 사람에게 자동으로 넘어간다
    this.hostSid = null;
    // [stated] **강퇴한 사람** — 자동 재접속이나 같은 코드로 다시 못 들어오게.
    // 접속 아이디(sid)는 **탭마다 달라서** 앱을 껐다 켜면 새 사람이 된다 → **계정(uid)으로도** 막는다
    this.kicked = new Set();
    this.kickedUid = new Set();
    this.waitingList = [];      // 아직 팀을 안 고른 사람들
    this.watchers = new Set();  // [stated] 관전자 — 자리 없이 보기만 한다. 인원 제한 없음
    this.wid = 0;               // 관전자 강퇴용 방 안 번호 (sid 를 밖으로 내보내지 않으려고)
    // 팀을 고르기 전에는 자리가 없어서 sid를 남길 데가 없다.
    // 그 상태로 끊기면 방장이 새 방·새 코드를 받아 나머지가 옛 방에 갇힌다.
    // 그래서 **방에 들어온 순간부터** sid를 여기 적어두고 유예 시간 동안 지킨다
    this.pending = new Map();   // sid -> goneAt(0이면 아직 접속 중)
    // Server는 net.serverSend(msg, pid?)만 쓴다. pid를 주면 그 슬롯에게만 보낸다.
    this.server = new Server({
      // [stated] **빠른 대전은 판이 끝나고 조금 뒤부터 엔진의 틱 프레임·주기 스냅샷을 모두에게 뿌리지 않는다** (2026-11-02 보내는 양 줄이기).
      // 앱은 끝나고 1.4초 뒤 결과 화면으로 넘어가 게임을 멈춘다 — 그 뒤 홈으로 갈 때까지(5초 · 광고 보는 동안 수십 초)
      // 아무도 안 쓰는 프레임이 계속 나갔다. 판 끝남(PH_OVER)에선 시뮬도 멈춰 있어 실을 것도 없고,
      // 빠른 대전은 다시 열리지 않는다(`ROOM_ONLY` — 다시 하기·로비로가 안 먹는다).
      // **엔진이 보내는 것만** 거른다 — 한 사람에게 보내는 것(`snap` 요청·핑 응답)과 방이 직접 보내는 것
      // (재접속한 사람에게 맞추는 스냅샷 `syncAll` 등)은 그대로 간다. 끝난 판에 다시 붙어도 결과 화면이 뜬다.
      // [stated] **친구방은 로비(시작 전·[방으로] 뒤)와 판이 끝난 뒤에도** (2026-11-04 사용자 결정) — `quiet`.
      // 관전자에게는 그대로 보낸다: 꽉 찬 방에 관전으로 들어오면 로비 중이어도 게임 화면이 뜨고,
      // 그 화면은 프레임이 와야 스냅샷을 달라고 해 상태를 맞춘다(관전은 방마다 최대 10명이라 적다)
      serverSend: (msg, pid) => {
        if (pid === undefined && (msg.t === 'f' || msg.t === 's') && this.quiet()){
          if (this.watchers.size) this.sendWatchers(msg);
          return;
        }
        this.send(msg, pid);
      },
      toServer: null
    }, n, melee, ffa, soccer);
    // 버프가 뜨는 자리를 정하는 씨앗. **서버가 정해 모두에게 내려보낸다** —
    // 클라마다 다르면 서로 다른 칸에 버프가 보인다.
    // Server 를 만든 **뒤에** 넣어야 한다 (앞에 두면 this.server 가 아직 없다)
    this.server.s.seed = (Math.random() * 0x7fffffff) | 0;
    // [stated] **전원이 게임 화면에 들어올 때까지 준비 시간을 세지 않는다.**
    // 방이 차는 순간부터 세면 VS 화면(3초)만큼 이미 지나 있어 10 이 아니라 7 부터 보인다
    this.server.s.hold = true;
    // [stated] **판이 열려 있는가** — 빠른 매칭은 자리가 다 차 시작 신호가 나간 뒤,
    // 친구방은 방장이 [시작] 한 뒤부터 판이 끝나 로비로 돌아갈 때까지.
    // 친구방 로비에서 나가는 것은 **판을 나가는 게 아니다** — 자리만 비운다 (`vacate`)
    this.live = false;
    // 판 전 점수를 읽는 중이면 그 약속 (점수를 쓰기 전에 기다린다)
    this.primeP = null;
    this.preOk = new Set();      // 판 전 점수를 실제로 읽어 온 자리
    this.fenc = frameEncoder();  // 틱 프레임을 숫자로 묶을 때 앞 틱 값 (wire.js)
  }
  send(msg, pid){
    const pk = this.pack(msg);
    const targets = pid === undefined ? this.seats.map((_, i) => i) : [pid];
    for (const i of targets){
      const ws = this.seats[i] && this.seats[i].ws;
      if (ws && ws.readyState === 1) pk.to(ws);
    }
    // [stated] **관전자에게도 같이 보낸다.** 한 사람에게만 보내는 것(`pid`)은 빼고
    if (pid === undefined) for (const w of this.watchers){
      if (w.readyState === 1) pk.to(w); else this.watchers.delete(w);
    }
    pk.done();
  }
  /** 엔진의 틱 프레임·주기 스냅샷을 자리에 앉은 사람에게 안 뿌릴 때인가.
   *  빠른 대전: 끝나고 `OVER_QUIET_MS` 뒤부터. 친구방: 그것에 더해 **판이 안 열린 동안**(로비) 내내 —
   *  로비 화면은 판 상태를 안 쓰고(방 소식 `roomst`·`lobby` 로 그린다), [시작]·다시 하기 때 스냅샷을 먼저 보낸다 */
  quiet(){
    const over = this.overAt > 0 && this.server.s.phase === PH_OVER && Date.now() - this.overAt > OVER_QUIET_MS;
    if (!this.code) return over;
    return !this.live || over;
  }
  /** 관전자에게만 (조용한 동안 엔진 메시지) — 자리에 앉은 사람은 다음에 받을 때 키프레임으로 받는다(`lastF` 가 어긋나므로) */
  sendWatchers(msg){
    const pk = this.pack(msg);
    for (const w of this.watchers){
      if (w.readyState === 1) pk.to(w); else this.watchers.delete(w);
    }
    pk.done();
  }
  /** 한 사람(소켓)에게만 — 방 메시지와 같은 꼴로 */
  sendTo(ws, msg){
    if (!ws || ws.readyState !== 1) return;
    const pk = this.pack(msg); pk.to(ws);
  }
  /** [stated] **받는 쪽에 맞는 꼴로, 꼴마다 한 번만 만든다** (2026-10-19 보내는 양 줄이기, `src/net/wire.js`).
   *  새 앱(`w=2`)에는 틱 프레임을 숫자로 묶어(앞 틱과 다른 것만), 스냅샷은 압축해서(`z=1`) 보낸다.
   *  옛 앱·검사 도구는 예전처럼 글자(JSON) 그대로.
   *  틱 프레임은 **바로 앞 틱을 받은 소켓에만 '바뀐 것만'** 보낸다 — 앞 틱을 못 받았으면(막 들어옴·자리 옮김)
   *  전부 싣는다(키프레임). 안 그러면 받는 쪽이 모르는 값을 '같음' 으로 채워 계산이 갈린다 */
  pack(msg){
    const room = this;
    let raw = null, bin = null, key = null, z = null, bin3 = null, key3 = null;
    return {
      to(ws){
        try {
          if (msg.t === 'f' && ws.bin){
            let out;
            const fresh = ws.lastF !== room.fenc.tick || !room.fenc.inp;
            // 새 앱은 더 줄인 꼴(인원수 바이트 생략), 옛 앱은 예전 꼴 — 꼴마다 한 번만 만든다
            if (ws.v3) out = fresh ? (key3 = key3 || encodeFrame(room.fenc, msg, true, true)) : (bin3 = bin3 || encodeFrame(room.fenc, msg, false, true));
            else out = fresh ? (key = key || encodeFrame(room.fenc, msg, true)) : (bin = bin || encodeFrame(room.fenc, msg, false));
            ws.lastF = msg.tick;
            // 새 앱은 모았다가 묶어서 보낸다 (`flushWs` · 틱 끝의 `flushFrames`)
            if (ws.v3 && BUNDLE > 1){
              (ws.fq || (ws.fq = [])).push(out);
              if (ws.fq.length >= BUNDLE) room.flushWs(ws);
              return;
            }
            ws.send(out);
            return;
          }
          // **순서를 지킨다** — 모아 둔 프레임이 있으면 먼저 보낸다 (스냅샷·방 소식이 프레임을 앞지르면 안 된다)
          if (ws.fq && ws.fq.length) room.flushWs(ws);
          // 핑 응답 — 새 앱에는 숫자 3바이트로 (`wire.encodePong`)
          if (msg.t === 'q' && ws.v3){ ws.send(encodePong(msg.id)); return; }
          if (msg.t === 's' && ws.z){
            if (!z){ const d = deflateSync(Buffer.from(JSON.stringify(msg)), { level: 6 }); z = Buffer.concat([Buffer.from([W_SNAP]), d]); }
            ws.send(z);
            return;
          }
          raw = raw || JSON.stringify(msg);
          ws.send(raw);
        } catch { /* 끊긴 소켓 — 정리는 close 가 한다 */ }
      },
      done(){ if (msg.t === 'f') frameSent(room.fenc, msg); }
    };
  }
  /** 이 소켓에 모아 둔 틱 프레임을 지금 보낸다 (하나면 그대로, 여럿이면 묶음 하나로) */
  flushWs(ws){
    const q = ws.fq;
    if (!q || !q.length) return;
    ws.fq = []; ws.fqHeld = 0;
    try { ws.send(q.length === 1 ? q[0] : packBundle(q)); } catch { /* 끊긴 소켓 — 정리는 close 가 한다 */ }
  }
  /** 틱 끝마다 — 프레임이 `BUNDLE` 개 안 모였어도 **루프를 `BUNDLE-1` 번 넘게 기다리진 않는다** (늦어도 한두 틱) */
  flushFrames(){
    if (BUNDLE <= 1) return;
    const visit = ws => {
      if (!ws || !ws.fq || !ws.fq.length) return;
      ws.fqHeld = (ws.fqHeld | 0) + 1;
      if (ws.fqHeld >= BUNDLE) this.flushWs(ws);
    };
    for (const x of this.seats) visit(x && x.ws);
    for (const w of this.watchers) visit(w);
  }
  /** 방에 붙은 사람이 **전부 새 앱**(`w=3`)인가 — 그래야 검사값을 몇 틱마다만 실어도 된다 */
  allV3(){
    for (const x of this.seats) if (x && x.ws && !x.ws.v3) return false;
    for (const w of this.watchers) if (!w.v3) return false;
    return true;
  }
  snapshotTo(slot){
    this.send({ t: 's', tick: this.server.s.tick, st: JSON.parse(JSON.stringify(this.server.s)) }, slot);
  }
  /** [stated] **판 밖에서 상태를 바꿨으면 모두에게 그 틱의 스냅샷을 보낸다** (2026-10-19).
   *  들어옴·나감·끊김·복귀·기권은 틱 프레임에 안 실린다. 예전엔 0.5초마다 오는 스냅샷이 곧 덮었는데,
   *  스냅샷을 3초로 늘린 뒤로는 그사이 다른 사람 화면이 서버와 갈렸다(끊김 표시는 판정에도 들어간다).
   *  앱은 그 틱에 닿으면 이걸로 갈아 끼우고 굴린다 (`net.js` applyFrames) */
  syncAll(){
    this.send({ t: 's', tick: this.server.s.tick, st: JSON.parse(JSON.stringify(this.server.s)) });
  }
  /** [stated] **팀 판정(`teamOf`)은 '지금 아레나' 를 본다 — 방마다 먼저 맞춘다** (2026-11-01).
   *  아레나는 프로그램 전체에 하나라, 마지막으로 돈 방(예: 칼전 개인전)의 설정이 남아 있으면
   *  2대2 점수가 엉뚱하게 계산됐다(이긴 두 명이 +110/+110 이 아니라 +210/-20 — 재현함).
   *  점수·퀘스트·팀 이동·봇 AI 처럼 틱 밖에서 팀을 보는 곳은 전부 이걸 먼저 부른다 */
  arena(st = this.server.s){ setArena(st.n, st.melee, st.ffa, st.soccer, st.vsAll); }
  /** 이 자리의 봇(AI)을 뺀다. 자리를 사람에게 돌려줄 때 — 안 빼면 AI 가 그 사람 입력을 계속 덮어썼다 */
  dropBot(slot){
    if (this.server.bots) this.server.bots = this.server.bots.filter(b => b.slot !== slot);
  }
  /** 방 안에 **연결된 사람**이 있는가 — 앉은 사람·팀 고르는 사람·관전자 (봇은 안 센다) */
  occupied(){
    const on = w => w && w.readyState === 1;
    return this.seats.some(x => x && !x.bot && on(x.ws))
      || this.waitingList.some(on) || [...this.watchers].some(on);
  }
  /** [stated] **이 방에서 처리 못 한 오류가 났다 — 이 방만 닫는다.** 다른 방은 그대로 돈다.
   *  안에 있던 사람에게는 판이 끝났다고 알리고(`roomgone`, 앱은 다시 붙지 않고 홈으로) 연결을 끊는다 */
  fail(where, e){
    if (this.failed) return;
    this.failed = true;
    alert('urgent', 'roomfail:' + where, `방 하나에서 오류 — 그 방만 닫음 (${where})`,
      `방 ${this.id}${this.code ? ' · 코드 ' + this.code : ''} · ${this.n}인 ${this.soccer ? '축구' : (this.melee ? '칼전' : '총격전')}` +
      `${this.ffa ? ' 개인전' : ''}\n${String((e && e.stack) || e).slice(0, 900)}`);
    const people = new Set([...this.seats.map(x => x && x.ws), ...this.waitingList, ...this.watchers].filter(Boolean));
    for (const w of people){
      try { if (w.readyState === 1) w.send(JSON.stringify({ t: 'roomgone' })); } catch { /* 무시 */ }
      w.room = null; w.slot = -1; w.watching = false;
      try { w.close(4500, 'room error'); } catch { /* 무시 */ }
    }
    this.dispose();
    rooms.delete(this.id);
  }
  // 이 sid가 예약해 둔 자리 (재접속용)
  seatOf(sid){ return sid ? this.seats.findIndex(x => x.sid === sid) : -1; }
  // 자리에 앉았든 팀 고르는 중이든, 이 방에 속한 사람인가
  holds(sid){ return !!sid && (this.seatOf(sid) >= 0 || this.pending.has(sid)); }
  // 새 사람이 앉을 수 있는 자리 (예약된 자리는 제외)
  freeSeat(){ return this.seats.findIndex(x => !x.sid); }
  get full(){ return this.seats.every(x => !!x.sid) || this.seats.filter(x => !x.sid).length <= this.pending.size; }
  // 팀별 슬롯 범위 (앞 절반 = 팀0 = 아래 진영)
  teamRange(team){
    const per = this.n / 2;
    return team === 0 ? [0, per - 1] : [per, this.n - 1];
  }
  freeSeatIn(team){
    const [a, b] = this.teamRange(team);
    for (let i = a; i <= b; i++) if (!this.seats[i].sid) return i;
    return -1;
  }
  // 판이 끝나면 **서버가** 점수를 계산해 Firestore에 쓴다.
  // 클라이언트가 쓰면 자기 점수를 자기가 올릴 수 있어 순위표가 무너진다.
  // 한 판에 한 번만 부르고, 실패해도 게임은 그대로 굴러간다
  // 빈 자리를 봇으로 채운다. **봇인 걸 드러내지 않는다** —
  // 이름을 사람과 같은 꼴(player##)로 지어 구분이 안 되게 한다
  // 사람이 앉을 자리(앞쪽 humans 개)만 비워두고 나머지를 봇으로 채운다
  addBotsFirst(humans, wants = []){
    // **사람이 고를 색을 미리 그 자리에 적어둔다.** 예약 목록만 피하게 하면
    // 색이 모자랄 때(6인전) 결국 겹친다 — 자리에 넣어두면 colorTaken 이 알아서 피한다
    const st = this.server.s;
    for (let i = 0; i < humans; i++){
      const c = wants[i];
      if (Number.isInteger(c) && c >= 0 && !this.colorTaken(c)){
        this.seats[i].sid = this.seats[i].sid || 'hold:' + i;   // 자리를 잠깐 잡아둔다
        st.color[i] = c;
        this.seats[i].held = true;
      }
    }
    for (let i = humans; i < this.n; i++) this.seatBot(i);
    // 잡아둔 자리를 되돌린다 (사람이 곧 진짜로 앉는다)
    for (let i = 0; i < humans; i++)
      if (this.seats[i].held){ this.seats[i].sid = null; this.seats[i].held = false; }
  }
  addBots(){
    const st = this.server.s;
    this.server.bots = this.server.bots || [];
    for (let i = 0; i < this.n; i++){
      const seat = this.seats[i];
      if (seat && seat.sid) continue;                 // 사람이 앉은 자리
      if (this.server.bots.some(b => b.slot === i)) continue;
      this.seatBot(i);
    }
  }
  // 한 자리를 봇으로 만든다
  seatBot(i){
    const st = this.server.s;
    const seat = this.seats[i];
    if (!seat || seat.sid) return;
    this.server.bots = this.server.bots || [];
    if (this.server.bots.some(b => b.slot === i)) return;
    seat.sid = 'bot:' + this.id + ':' + i;          // 자리를 잡아둔다 (다른 사람이 못 앉게)
    seat.bot = true;
    // [stated] **봇도 계정을 쓴다** — 점수·전적이 실제로 쌓이고 순위표에도 올라간다.
    // 한 방에 같은 계정이 두 번 앉지 않게 이미 쓴 uid 는 건너뛴다
    const used = new Set(this.seats.map(x => x && x.uid).filter(Boolean));
    const bot = pickBot(this.id, i, used);
    seat.uid = bot.uid;
    if (!Array.isArray(st.nick)) st.nick = new Array(this.n).fill('');
    st.nick[i] = bot.nick;
    if (st.color){
      // **자기 자리는 빼고 본다.** 자리를 잡자마자 그 자리의 초기 색(=슬롯 번호)이
      // '이미 쓰는 색'으로 잡혀 엉뚱하게 밀린다
      st.color[i] = this.freeColor(i);
    }
    setOff(st, i, false);
    // 단계는 전투가 시작될 때 사람 점수에 맞춰 정한다. 그전엔 중간값
    // [stated] 축구는 **공을 쫓는 봇**이 따로 있다. 총·칼 봇은 공을 아예 안 본다
    this.server.bots.push({ slot: i, stage: 5,
      // [stated] 축구 봇은 **쉬움(0)** 으로. 1 은 사람이 이기기 버거웠다
      // [stated] **PVP 봇은 사람과 피지컬이 같다** → `fair: true`
      ai: this.soccer ? createSoccerAI(i, 0) : createAI(5, true) });
  }

  // 사람 점수에 맞춰 봇 단계를 정한다. 점수를 모르면 중간값 그대로
  tuneBots(){
    if (!this.server.bots || !this.server.bots.length) return;
    let sum = 0, cnt = 0;
    for (let i = 0; i < this.n; i++){
      const seat = this.seats[i];
      if (!seat || seat.bot || !seat.uid) continue;
      sum += this.preScore[i].score; cnt++;
    }
    if (!cnt) return;
    const avg = sum / cnt;
    // 1000점 = 5단계 기준, 400점마다 한 단계
    const stage = Math.max(1, Math.min(10, Math.round(5 + (avg - 1000) / 400)));
    for (const b of this.server.bots){
      b.stage = stage;
      // [stated] 축구 봇은 **점수와 상관없이 늘 쉬움** (`soccerLevel`, 2026-11-23)
      b.ai = this.soccer ? createSoccerAI(b.slot, soccerLevel(stage))
                         : createAI(stage, true);   // PVP 봇 — 이동 속도는 사람과 같다
    }
    console.log(`봇 단계 ${stage} (사람 평균 ${Math.round(avg)}점)`);
  }

  // 전투가 시작되는 순간 참가자 점수를 한 번 읽는다.
  // **매칭 때가 아니라 여기서** 읽어야 재접속·팀 변경까지 반영된다
  prime(){
    if (this.primed || this.server.s.phase !== PH_PLAY) return;
    this.primed = true;
    // [stated] **VS 화면을 본 사람만 티켓을 쓴다** — 보통은 VS 화면이 뜰 때(`vsSeen`)나
    // 게임 화면에 들어올 때 이미 깎였다. 그 신호 없이 전투까지 온 사람(앉아 있는 사람)도 여기서 깎는다
    for (let i = 0; i < this.n; i++) if (this.seats[i] && this.seats[i].ws) this.charge(i);
    if (!store.isOn()) return;
    this.primeP = this.loadPre().then(() => this.tuneBots()).catch(bug('판 전 점수 읽기'));   // 사람 점수를 알았으니 봇 난이도를 맞춘다
  }

  /** 앉은 사람들의 **판 전 점수·연승**을 읽어 둔다. 읽어 온 자리는 `preOk` 에 적는다 */
  loadPre(){
    const uids = this.seats.map(x => x && x.uid).filter(Boolean);
    if (!uids.length || !store.isOn()) return Promise.resolve();
    // 축구도 자기 종목 점수를 읽어야 한다 (안 그러면 총격전 점수로 계산된다)
    const kind = this.soccer ? 'soccer' : (this.melee ? 'melee' : 'gun');
    return store.readPlayers(uids).then(m => {
      this.seats.forEach((seat, i) => {
        const v = seat && seat.uid && m.get(seat.uid);
        if (v){ this.preScore[i] = { score: v.score[kind], streak: v.streak[kind], xp: v.xp, lvGot: v.lvGot, ach: v.ach }; this.preOk.add(i); }
      });
    });
  }

  /** [stated] **티켓은 VS 화면을 본 뒤에 깎는다** — 잡혔어도 VS 화면이 뜨기 전에 나가면 안 깎는다.
   *  예전엔 자리에 앉는 순간(=서버에서 잡히는 순간) 깎아서, 화면엔 아직 "찾는 중" 인데
   *  다른 화면으로 가면 판도 안 했는데 티켓이 사라졌다.
   *  **한 사람에 한 번만** (재접속·VS 신호·게임 입력이 겹쳐도). 친구방은 안 깎는다 */
  charge(slot){
    if (this.code) return;
    const seat = this.seats[slot];
    if (!seat || !seat.uid || seat.bot || this.charged.has(seat.uid)) return;
    this.charged.add(seat.uid);
    // 저장이 끝날 때까지는 '깎는 중' 으로 센다 — 그 사이 다른 기기의 티켓 확인이 아직 안 깎인 수를 읽는다 (`heldOf`)
    const uid = seat.uid, sp = spending.get(uid) || { tk: 0, ffa: 0, soc: 0 };
    const kind = this.soccer ? 'soc' : 'tk', ffa = !this.soccer && !!this.server.s.ffa;
    sp[kind]++; if (ffa) sp.ffa++;
    spending.set(uid, sp);
    // [stated] **축구는 전용 티켓**이라 일반 티켓을 안 건드린다 — 둘 다 빠지던 문제
    const spend = this.soccer ? store.spendSoccer(uid)
                              : store.spendTicket(uid, ffa);
    spend.then(r => { if (r && !r.ok && r.why) console.log('[티켓]', uid.slice(0, 6), r.why); })
         .catch(bug('티켓 빼기'))
         .finally(() => {
           sp[kind]--; if (ffa) sp.ffa--;
           if (!sp.tk && !sp.ffa && !sp.soc && spending.get(uid) === sp) spending.delete(uid);
         });
  }

  /** 이 자리를 **중간에 나간 사람**으로 적는다 — 처음 나간 순간 것만 남긴다.
   *  `play`: 전투 중에 나갔는가 (전투 전이면 그 판은 그 사람에게 없던 판이다) */
  markGone(slot){
    const seat = this.seats[slot];
    if (!seat || seat.gone) return;
    seat.gone = { play: this.server.s.phase === PH_PLAY };
  }

  settle(){
    const st = this.server.s;
    if (!st.over || this.settled) return;
    this.settled = true;
    if (!store.isOn()) return;
    // [stated] **친구방(코드 방)은 점수를 올리지 않는다** — 아는 사람끼리 짜고 하면
    // 순위를 얼마든지 만들 수 있다. 승패는 그 자리에서 보이고, **기록은 남기지 않는다**.
    // 빠른 매칭(코드 없는 방)만 점수·전적에 반영한다
    const kind = st.soccer ? 'soccer' : (st.melee ? 'melee' : 'gun');
    // [stated] **판을 끝까지 하지 않은 사람** — 나갔거나, 끊긴 채 판이 끝났다.
    // 퀘스트·코인을 안 준다. 전적·점수(패배)는 **전투 중에 나갔을 때만** — 전투 전이면 없던 판이다
    const gone = this.seats.map((x, i) => (x && x.uid && !x.bot)
      ? (x.gone || (st.off[i] ? { play: true } : null)) : null);
    // [stated] **퀘스트는 친구방도 인정한다** — 점수만 동결이다.
    // 점수 계산(`if (this.code) return`)보다 **먼저** 해야 친구방에서도 쌓인다
    this.bumpQuests(kind, gone);
    if (this.code) return;
    // **판 전 점수를 읽은 뒤에 쓴다.** 점수는 '판 전 점수 + 변화량' 을 통째로 쓰는데,
    // 전투 전에 끝난 판(기권)은 읽은 적이 없어 기본값(1000)으로 덮어 점수가 날아갔다
    const snap = JSON.parse(JSON.stringify(st));
    const seats = this.seats.map(x => (x ? { uid: x.uid, bot: !!x.bot } : null));
    (this.primeP || this.loadPre()).catch(() => {}).then(() => this.writeRows(kind, snap, seats, gone))
      .catch(bug('점수 쓰기'));
  }

  writeRows(kind, st, seats, gone){
    this.arena(st);                                     // 점수를 기다리는 사이 다른 방이 아레나를 바꿨다
    const rows = [];
    const missed = [];                                  // 판 전 점수를 못 읽어 못 적은 사람
    for (let i = 0; i < this.n; i++){
      const seat = seats[i];
      if (!seat || !seat.uid) continue;                 // 로그인 안 한 사람은 건너뛴다
      // [stated] **전투 전에 나간 사람은 전적·점수 없음** (티켓은 VS 화면을 봤으면 이미 깎였다)
      if (gone[i] && !gone[i].play) continue;
      // **판 전 점수를 못 읽은 자리는 쓰지 않는다** — 기본값으로 덮으면 점수가 날아간다
      if (!this.preOk.has(i)){ if (!seat.bot) missed.push(seat.uid); continue; }
      // 봇 계정은 점수를 쌓는다. 다만 **사람이 나가 AI 가 이어받은 자리**는 uid 가 없어 저절로 건너뛴다
      const before = this.preScore[i];
      // [stated] **중간에 나간 사람은 코인 없음** (`writeResults` 가 본다)
      const noCoin = !!gone[i];
      // [stated] **축구는 점수 규칙이 다르다** — 이기면 골x100x연승, 지면 골x50.
      // 티어도 강약 차등도 없다
      if (st.soccer){
        const team = teamOf(i, st.n);
        const goals = (st.score && st.score[team]) | 0;
        const win = st.winner === team + 1;
        const streak = win ? before.streak + 1 : 0;
        const delta = win ? goals * 100 * Math.max(1, streak) : goals * 50;
        rows.push({
          uid: seat.uid, kind, result: win ? 'win' : 'lose',
          score: Math.max(0, before.score + delta),
          streak, bot: seat.bot, slot: i, noCoin, xpPre: before.xp, lvGot: before.lvGot,
          ach: matchAch(st, i, win ? 'win' : 'lose', teamOf(i, st.n), MAXHP), achPre: before.ach
        });
        continue;
      }
      const d = scoreDelta(st, i, {
        streak: before.streak + 1,
        left: !!st.off[i],
        teamLeft: this.teamHasLeaver(i, st),
        // [stated] 강약 차등 — 상대가 얼마나 센지를 넣는다
        myScore: before.score,
        foeScore: this.foeScoreOf(i)
      });
      const res = d.result;
      rows.push({
        uid: seat.uid, kind, result: res,
        score: Math.max(0, before.score + d.delta),      // [stated] 하한 0
        streak: res === 'win' ? before.streak + 1 : 0,
        // 봇에게는 코인을 주지 않는다 (`writeResults` 가 본다)
        bot: seat.bot, slot: i, noCoin,
        xpPre: before.xp, lvGot: before.lvGot,          // 판 전 경험치 — 지금 잡아 둔다(쓰는 사이 다음 판이 덮을 수 있다)
        ach: matchAch(st, i, res, teamOf(i, st.n), MAXHP), achPre: before.ach   // [stated] 업적 통계 (2026-12-06)
      });
    }
    // [stated] 장애 알림 — 판 전 점수를 못 읽어 **조용히 건너뛰던** 사람. 그 판 점수·전적·코인이 없다
    if (missed.length) alert('urgent', 'missed', '점수를 못 적음 — 판 전 점수를 못 읽어 이 판 결과를 건너뜀',
      `${kind} 방 ${this.id}\n계정 ${missed.join(', ')}`);
    if (!rows.length) return;
    store.writeResults(rows)
      .then(ok => {
        if (!ok) return;
        store.queueRanks(kind, rows);      // 상위 30명이 바뀔 수 있을 때만 다시 만든다
        // [stated] **결과 화면에 받은 코인을 보여준다** — 실제로 준 값(`writeResults` 와 같은 식)을
        // 그 사람에게만 알린다. **쓰기가 끝난 뒤에** 보낸다(실패했으면 안 준 코인을 보여주지 않게)
        for (const r of rows){
          if (r.bot || r.noCoin) continue;
          const ws = this.seats[r.slot] && this.seats[r.slot].ws;
          if (ws && ws.readyState === 1){
            // [stated] **경험치도 같이** (2026-12-06) — 받은 것(`xp`)과, 판 전 값을 읽어 뒀으면 지금 누적(`xpNow`)·받은 레벨(`lvGot`).
            // 앱은 그걸로 레벨이 올랐는지 보고 `lvl` 로 보상을 받는다 (판정은 그때 서버가 다시 한다)
            const xp = matchXp(r.result);
            const known = typeof r.xpPre === 'number';
            try { ws.send(JSON.stringify({ t: 'coin', n: matchCoin(r.result, r.streak), xp,
                                           ...(known ? { xpNow: r.xpPre + xp, lvGot: Math.max(1, r.lvGot | 0) } : {}) })); } catch { /* 무시 */ }
          }
        }
      })
      .catch(bug('점수 쓰기'));
  }

  /** [stated] 판이 끝나면 **퀘스트 진행도**를 올린다 (친구방 포함).
   *  이기고 지는 것만 알면 되므로 점수 계산과 따로 둔다 — 점수는 빠른 매칭에서만 돈다.
   *  연승은 서버가 `sall` 로 통합해서 센다.
   *  [stated] **판을 끝까지 한 사람만** — "경기를 모두 마쳐야 퀘스트를 깬 건데".
   *  전투 중에 나간 사람은 진 판이라 통합 연승만 끊는다 (판수·승리는 안 센다) */
  bumpQuests(kind, gone = []){
    const st = this.server.s;
    this.arena(st);
    for (let i = 0; i < this.n; i++){
      const seat = this.seats[i];
      // [stated] 봇은 퀘스트가 없다 — 예전엔 봇 문서에도 진행도를 읽고 써서 판마다 DB 를 헛되이 썼다 (2026-10-19)
      if (!seat || !seat.uid || seat.bot) continue;
      if (gone[i]){
        if (gone[i].play) store.bumpQuest(seat.uid, { leave: true }).catch(bug('퀘스트 갱신'));
        continue;
      }
      const team = teamOf(i, st.n);
      const goals = st.soccer ? ((st.score && st.score[team]) | 0) : 0;
      // `winner` 는 **팀+1**, 0 이면 무승부.
      // [stated] 개인전은 결과 화면·코인과 **같은 판정**(`ffa.js`)을 쓴다 — 예전엔 시간 만료 때
      // 승리 퀘스트가 화면에 승리로 뜬 엉뚱한 사람에게 올라갔다 (2026-10-21)
      const res = st.ffa ? ffaResult(st, i)
        : ((st.winner | 0) === 0 ? 'draw' : ((st.winner | 0) === team + 1 ? 'win' : 'lose'));
      store.bumpQuest(seat.uid, { kind, res, goals }).catch(bug('퀘스트 갱신'));
    }
  }

  // 상대 팀 평균 점수. **봇은 내 점수와 같다고 본다** —
  // 봇 난이도가 이미 사람 점수에 맞춰지므로 동급(배율 1.0)이 맞고,
  // [stated] 봇인 걸 몰라야 하니 사람과 붙은 것과 같은 점수가 나와야 한다
  foeScoreOf(slot){
    const st = this.server.s;
    const bots = this.server.bots || [];
    const mine = (this.preScore[slot] || {}).score || 1000;
    let sum = 0, cnt = 0;
    for (let i = 0; i < this.n; i++){
      if (teamOf(i, this.n) === teamOf(slot, this.n)) continue;
      sum += bots.some(b => b.slot === i) ? mine : ((this.preScore[i] || {}).score || 1000);
      cnt++;
    }
    return cnt ? sum / cnt : mine;
  }

  // 우리 편에 중도 이탈자가 있었는가 (있으면 져도 점수가 안 깎인다)
  teamHasLeaver(slot, st = this.server.s){
    for (let i = 0; i < this.n; i++){
      if (i === slot) continue;
      if (teamOf(i, this.n) !== teamOf(slot, this.n)) continue;
      if (st.off[i]) return true;
    }
    return false;
  }

  // except: 그 자리는 빼고 본다. **자기 자리에 미리 적어둔 색은 '남이 쓰는 색'이 아니다**
  colorTaken(c, except = -1){
    return this.seats.some((st, i) => i !== except && st.sid && this.server.s.color[i] === c);
  }
  freeColor(except = -1){
    for (let c = 0; c < COLOR_COUNT; c++) if (!this.colorTaken(c, except)) return c;
    return 0;
  }
  teamCounts(){
    const c = [0, 0];
    this.seats.forEach((x, i) => { if (x.sid) c[i < this.n / 2 ? 0 : 1]++; });
    return c;
  }
  // 팀 선택 중인 사람들에게 현재 인원 구성을 알린다
  /**
   * 앉아 있는 사람이 **전부 게임 화면에 들어왔는지** 본다.
   * 다 들어왔으면 준비 시간을 세기 시작한다
   */
  checkHold(){
    const st = this.server.s;
    const waiting = this.seats.some(x => x.ws && x.ws.readyState === 1 && !x.ws.seen);
    const hold = waiting && st.phase === PH_READY;
    if (st.hold !== hold){
      st.hold = hold;
      this.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
    }
  }

  /**
   * [stated] **로비 화면에 쓸 방 상태**를 각자에게 보낸다.
   * 자리·명단·관전자·방장·종목·인원을 한 덩어리로 — 화면이 이 값만 보고 그린다
   */
  sendRoom(){
    this.ensureHost();
    const st = this.server.s;
    const names = [[], []];
    this.seats.forEach((x, i) => {
      if (!x.sid) return;
      names[i < this.n / 2 ? 0 : 1].push({ slot: i, nick: ((st.nick || [])[i] || '').trim() });
    });
    const watchList = [];
    for (const w of this.watchers) if (w.readyState === 1)
      watchList.push({ slot: -1, wid: (w.wid = w.wid || ++this.wid), nick: (w.nick || '').trim() });
    const base = { t: 'roomst', code: this.code, n: this.n,
                   melee: this.melee, ffa: this.ffa, soccer: this.soccer,
                   names, watchList };
    for (const st2 of this.seats) if (st2.ws && st2.ws.readyState === 1)
      st2.ws.send(JSON.stringify({ ...base, host: st2.sid === this.hostSid, mySlot: st2.ws.slot }));
    for (const w of this.watchers) if (w.readyState === 1)
      w.send(JSON.stringify({ ...base, host: false, mySlot: -1 }));
  }

  /** 방장이 누구인지 각자에게 알린다 (자기가 방장인지만 알면 된다) */
  sendHost(){
    this.ensureHost();
    for (const st of this.seats) if (st.ws && st.ws.readyState === 1)
      st.ws.send(JSON.stringify({ t: 'host', mine: st.sid === this.hostSid }));
  }

  sendLobby(){
    // **팀을 고를 일이 없으면 보내지 않는다.** 보내면 클라가 팀 선택 화면을 띄우고
    // 거기서 멈춘다. 개인전뿐 아니라 **1대1도 팀이 없고**, 봇으로 채운 방도
    // 이미 자리가 다 찼으므로 고를 게 없다
    if (this.ffa || this.n <= 2 || this.hasBots) return;
    const c = this.teamCounts();
    const taken = Array.from({ length: COLOR_COUNT }, (_, c) => c).filter(c => this.colorTaken(c));
    // [stated] **누가 어느 팀에 있는지 닉네임으로 보여준다** — 인원수만으로는 알 수 없다
    const st0 = this.server.s;
    const names = [[], []];
    this.seats.forEach((x, i) => {
      if (!x.sid) return;
      const nick = ((st0.nick || [])[i] || '').trim();
      names[i < this.n / 2 ? 0 : 1].push({ slot: i, nick });
    });
    const raw = { t: 'lobby', teams: c, need: this.n / 2, taken, names };
    for (const ws of this.waitingList) if (ws.readyState === 1) ws.send(JSON.stringify(raw));
    for (const st of this.seats) if (st.ws && st.ws.readyState === 1){
      st.ws.send(JSON.stringify({ ...raw, mine: st.ws.slot < this.n / 2 ? 0 : 1,
        myColor: this.server.s.color[st.ws.slot] }));
    }
  }
  /** [stated] **방장이 나가면 남은 사람에게 넘긴다.** 자리 순서대로 첫 사람 */
  ensureHost(){
    // [stated] **방을 만든 사람이 방장이 아니게 됐다** (2대2). 팀을 골라야 자리에 앉는데,
    // 방장이 아직 고르는 중(또는 관전 중)이면 "자리가 없다" 고 보고 **앉아 있는 친구에게 넘겼다.**
    // → 자리가 없어도 **방 안에 있으면**(팀 고르는 중·관전 중) 방장을 유지한다
    const inRoom = sid => this.waitingList.some(w => w.sid === sid && w.readyState === 1)
      || [...this.watchers].some(w => w.sid === sid && w.readyState === 1);
    if (this.hostSid && (this.seats.some(x => x.sid === this.hostSid) || inRoom(this.hostSid))) return;
    const seat = this.seats.find(x => x.sid && x.ws);
    this.hostSid = seat ? seat.sid : null;
  }

  /** [stated] **판이 끝나면 방으로 돌아온다.** 방장이 누르면 같은 사람들로 새 판을 시작한다 */
  again(){
    const st = this.server.s;
    if (st.phase !== PH_OVER) return false;
    resetForNextRound(st);
    // 다시 시작할 때도 **전원이 화면에 들어올 때까지** 준비 시간을 세지 않는다
    for (const x of this.seats) if (x.ws) x.ws.seen = false;
    st.hold = true;
    this.settled = false;
    this.primed = false;                  // **판 시작 전 점수를 다시 읽는다**
    this.primeP = null; this.preOk.clear();
    this.live = true;                     // 같은 사람들로 새 판이 열린다
    for (const x of this.seats) x.gone = null;
    // **`charged` 를 비우면 안 된다** — 빠른 매칭에서 다시 하기로 무한히 돌 수 있다.
    // 친구방은 애초에 안 깎으므로 그대로 두면 된다
    this.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
    this.send({ t: 'again' });
    return true;
  }

  /** [stated] **다시 하기 신청을 받아줄 사람이 없어졌다** — 나가거나 끊기면 거절로 친다.
   *  안 그러면 신청한 사람이 "응답을 기다리는 중" 에서 안 빠져나온다 */
  dropAgainAsk(){
    if (this.againBy == null) return;
    this.againBy = null; this.againOk = null;
    this.send({ t: 'againNo' });
    this.toLobby();
  }

  /** [stated] **결과 화면에서 [방으로]** — 판 끝남(OVER) 을 로비(READY)로 되돌린다. 시작은 안 한다.
   *  안 하면 서버가 판 끝난 상태에 머물러 **강퇴·시작이 안 먹었다** (둘 다 로비 상태를 요구한다).
   *  **준비 시간이 저절로 흐르지 않게** `seen` 을 지운다 — 한 판 뒤엔 다들 이미 들어왔던 표시가
   *  남아 있어, 그대로 두면 로비에서 준비 시간이 흘러 판이 저절로 시작된다 */
  toLobby(){
    const st = this.server.s;
    if (st.phase !== PH_OVER) return false;
    resetForNextRound(st);
    for (const x of this.seats) if (x.ws) x.ws.seen = false;
    st.hold = true;
    this.settled = false;
    this.primed = false;                  // 새 판이면 점수를 다시 읽는다
    this.primeP = null; this.preOk.clear();
    this.live = false;                    // 로비 — 여기서 나가는 건 자리만 비우는 것
    for (const x of this.seats) x.gone = null;
    this.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
    this.sendLobby();
    this.sendRoom();
    return true;
  }

  /**
   * [stated] **방장이 종목을 바꾼다.** 인원수는 그대로라 자리·팀·색이 안 흔들린다.
   * (인원수까지 바꾸려면 자리를 다시 짜야 해서 따로 손봐야 한다)
   */
  setMode({ melee, ffa, soccer, n }){
    const st = this.server.s;
    if (st.phase === PH_PLAY) return false;        // 전투 중에는 못 바꾼다
    const n2 = Number.isInteger(n) && n >= 2 && n <= 6 ? n : this.n;
    // 축구는 1대1·2대2 뿐이다
    if (soccer && n2 > 4) return false;
    // 총격전은 진영이 위아래로 나뉘어 개인전이 성립하지 않는다
    if (ffa && !melee) return false;
    if (!ffa && n2 % 2) return false;              // 팀전은 짝수여야 반으로 갈린다
    // [stated] **인원을 줄이면 뒤에 앉은 사람부터 관전으로 보낸다.**
    // 관전이 있으니 밀려난 사람이 갈 곳이 있다
    if (n2 < this.n){
      for (let i = n2; i < this.n; i++){
        const seat = this.seats[i];
        if (seat.ws && seat.ws.readyState === 1){
          const w = seat.ws;
          w.slot = -1; w.watching = true;
          this.watchers.add(w);
          w.send(JSON.stringify({ t: 'watch', code: this.code, n: n2,
                                  melee: !!melee, ffa: !!ffa, soccer: !!soccer }));
        }
        seat.sid = null; seat.ws = null; seat.bot = false; seat.uid = ''; seat.goneAt = 0;
      }
    }
    this.n = n2;
    this.seats.length = n2;
    for (let i = 0; i < n2; i++){
      if (!this.seats[i]) this.seats[i] = { sid: null, ws: null, goneAt: 0, bot: false, uid: '' };
    }
    this.preScore = Array.from({ length: n2 }, (_, i) => this.preScore[i] || { score: 1000, streak: 0 });
    this.melee = !!melee; this.ffa = !!ffa; this.soccer = !!soccer;
    const keepNick = (st.nick || []).slice();
    const keepColor = (st.color || []).slice();
    const keepOff = (st.off || []).slice();
    const fresh = newState(this.n, this.melee, this.ffa, this.soccer);
    for (const k of Object.keys(fresh)) st[k] = fresh[k];
    // [stated] **엔진(인원·봇)도 새 인원·종목에 맞춘다** (2026-11-01, 재현함).
    // 예전엔 상태만 갈아 끼워서 ① 1대1 → 2대2 면 새 자리가 못 움직였고 ② 축구에서 나간 사람 자리를
    // AI 가 이어받은 뒤 방장이 총격전으로 바꾸면 **축구 AI 가 총격전에서 돌다 서버가 꺼졌다**
    // ③ 2대2 → 1대1 로 줄이면 없는 자리의 봇을 굴리다 꺼졌다
    this.server.resize(this.n);
    const keepBots = (this.server.bots || []).filter(b => b.slot < this.n && this.seats[b.slot] && this.seats[b.slot].bot);
    for (const b of keepBots) b.ai = this.soccer ? createSoccerAI(b.slot, 0) : createAI(b.stage || 5, true);
    this.server.bots = keepBots;
    // **길이를 맞춘다** — 인원이 바뀌면 옛 배열이 남거나 모자란다
    const fit = (arr, fill) => Array.from({ length: this.n }, (_, i) => (arr[i] === undefined ? fill : arr[i]));
    st.nick = fit(keepNick, ''); st.color = fit(keepColor, 0); st.off = fit(keepOff, false);
    st.rdy = readyLimit(this.melee, this.soccer);
    this.settled = false;
    // [stated] **종목만 바꿨는데 판이 저절로 시작됐다** — 한 판 뒤엔 다들 "게임 화면에 들어옴"
    // 표시가 남아 있어 준비 시간이 그냥 흘렀다. 새 상태를 차릴 때 그 표시를 지운다
    for (const x of this.seats) if (x.ws) x.ws.seen = false;
    this.server.s.hold = true;
    this.primed = false;                  // 종목이 바뀌면 점수를 다시 읽는다
    this.primeP = null; this.preOk.clear();
    this.live = false;
    this.send({ t: 'mode', melee: this.melee, ffa: this.ffa, soccer: this.soccer, n: this.n });
    this.sendRoom();
    this.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
    return true;
  }

  dispose(){ if (this.code) codes.delete(this.code); }

  // 팀 선택 대기줄에 넣는다. 돌아온 사람이면 hello에 back을 실어 화면이 알아채게 한다
  waitJoin(ws, sid, back = false){
    this.pending.set(sid, 0);
    this.waitingList.push(ws);
    ws.send(JSON.stringify({ t: 'hello', pid: -1, room: this.id, n: this.n, melee: this.melee, ffa: this.ffa, soccer: this.soccer, back, ver: PROTO_VER, ...CAPS }));
    this.sendLobby(); this.sendRoom();
  }
  join(ws, sid, team, wantColor, nick){
    const back = this.seatOf(sid);
    const slot = back >= 0 ? back
               : (team === undefined ? this.freeSeat() : this.freeSeatIn(team));
    if (slot < 0) return -1;

    const seat = this.seats[slot];
    const reconnected = back >= 0;
    if (seat.ws && seat.ws !== ws) seat.ws.close();   // 같은 sid로 중복 접속하면 옛 소켓을 끊는다

    seat.sid = sid; seat.ws = ws; seat.goneAt = 0;
    // [stated] **앞사람 계정을 물려받지 않는다** — 같은 사람이 돌아온 것(`reconnected`)만 원래 계정을 지킨다
    // (돌아올 때 증표가 만료돼 계정을 못 읽었어도 자리 주인은 접속 아이디로 확인된다)
    seat.uid = reconnected ? (ws.uid || seat.uid || '') : (ws.uid || '');
    if (!this.hostSid) this.hostSid = sid;          // 먼저 들어온 사람이 방장
    // 돌아왔으면 '나간 사람' 표시를 지운다 (끊겼다 유예 시간 안에 다시 붙은 경우)
    seat.gone = null;
    // [stated] 티켓을 서버가 쥔다. **자리에 앉을 때가 아니라 VS 화면을 본 뒤에** 깎는다 (`charge`).
    // 실패해도 판은 그대로 진행한다(서버가 자거나 저장소가 꺼져 있을 수 있다) —
    // 여기서 막으면 **첫 사람이 아무것도 못 한다**
    // [stated] **친구방(코드가 있는 방)은 티켓을 안 깎는다.** 빠른 매칭만 깎는다 —
    // 티켓은 서버 부하 조절과 광고 노출이 목적인데, 지인끼리 하는 방은 사람이 적다
    // 슬롯별 닉네임을 상태에 실어 모두에게 전달한다
    if (!Array.isArray(this.server.s.nick)) this.server.s.nick = new Array(this.n).fill('');
    if (nick) this.server.s.nick[slot] = nick;
    // 1대1·개인전은 팀 로비가 없어서 색을 메뉴에서 고른다.
    // **고른 색을 그대로 둔다.** 색은 그리기에만 쓰이므로 겹쳐도 판정에 영향이 없고,
    // 겹치는 건 화면에서 각자 다르게 그려 푼다(팀 구분이 필요한 2대2·3대3만 선착순).
    // 예전엔 `wantColor < 4`라 보라·검정을 고르면 아예 무시됐다
    if (!reconnected){
      const c = Number.isInteger(wantColor) && wantColor >= 0 && wantColor < COLOR_COUNT ? wantColor : -1;
      const teamMode = this.n > 2 && !this.ffa;
      this.server.s.color[slot] = c < 0 ? this.freeColor()
        : (teamMode && this.colorTaken(c, slot)) ? this.freeColor() : c;
    }
    this.pending.delete(sid);                 // 자리를 받았으니 대기 기록은 필요 없다
    setOff(this.server.s, slot, false);       // 돌아왔으면 표시를 지운다
    ws.roomId = this.id; ws.slot = slot;
    this.emptyAt = 0;

    ws.send(JSON.stringify({ t: 'hello', pid: slot, room: this.id, n: this.n, melee: this.melee, ffa: this.ffa, soccer: this.soccer, back: reconnected, ver: PROTO_VER, ...CAPS }));
    // 방은 이미 돌고 있으므로 현재 상태를 먼저 보내 시작점을 맞춘다.
    // **다른 사람에게도** — 이름·색·끊김 표시가 바뀌었다 (`syncAll`)
    this.syncAll();
    if (reconnected) this.send({ t: 'peer', slot, state: 'back' });
    // **봇 자리는 소켓이 없다.** `x.ws` 만 보면 봇이 낀 방은 영원히 안 차서
    // 클라가 매칭 화면에서 멈춘다 ("상대를 전혀 못 찾는다")
    // [stated] **방(코드가 있는 방)은 자리가 차도 자동으로 시작하지 않는다** —
    // 방장이 로비에서 [시작 하기] 를 눌러야 한다. 빠른 매칭만 자동으로 시작한다
    else if (!this.code && this.seats.every(x => x.ws || x.bot)){
      this.live = true;
      this.send({ t: 'go' });
      this.sendVs();                       // [stated] 매칭되면 서로의 정보를 보여준다
    }
    else this.sendLobby();
    this.sendRoom();                       // 방 상태는 **어느 경우든** 보낸다
    return slot;
  }

  // 연결이 끊긴 경우: 자리는 그대로 두고 시간만 기록 (재접속 대기)
  leave(slot){
    const seat = this.seats[slot];
    // 판이 열려 있을 때 끊긴 것만 '나간 사람' 후보로 적는다 — 유예 시간 안에 돌아오면 지워진다.
    // 친구방 로비에서 끊긴 것은 판과 상관없다 (유예가 지나면 자리만 비운다)
    if (!this.code || this.live) this.markGone(slot);
    seat.ws = null;
    seat.goneAt = Date.now();
    setOff(this.server.s, slot, true);        // 그 자리에 멈춰 선다. 화면엔 끊김 표시
    this.syncAll();                           // 끊김 표시는 판정에도 들어간다 — 남은 사람 화면도 맞춘다
    this.send({ t: 'peer', slot, state: 'gone', grace: GRACE_MS });
    if (this.seats.every(x => !x.ws)) this.emptyAt = Date.now();
  }

  // 사용자가 직접 나간 경우: 자리를 바로 비운다.
  // 이걸 구분 안 하면 다시 매칭을 눌러도 옛 방의 예약석으로 돌아가 상대를 못 만난다
  /** [stated] 매칭 성사 뒤 **양쪽 정보**를 보낸다 — 닉네임·점수·전적·연승.
   *  구름을 읽어야 하므로 늦게 도착할 수 있다. 클라는 없으면 없는 대로 그린다 */
  sendVs(){
    if (this.vsSent) return;               // 한 번만
    this.vsSent = true;
    const st = this.server.s;
    const kind = st.soccer ? 'soccer' : (st.melee ? 'melee' : 'gun');
    // **봇도 계정이 있으므로 uid 를 그대로 쓴다.** 예전엔 봇을 빈 값으로 지웠는데,
    // 계정을 붙인 뒤에도 그 줄이 남아 VS 화면에서 봇 점수가 계속 `-` 로 떴다
    const uids = this.seats.map(x => (x && x.uid) || '');
    store.publicOf(uids).then(list => {
      const rows = list.map((v, i) => ({
        slot: i,
        bot: !!this.seats[i].bot,
        nick: (v && v.nick) || (Array.isArray(st.nick) ? st.nick[i] : '') || '',
        score: (v && v.score && v.score[kind]) != null ? v.score[kind] : null,
        streak: (v && v.streak && v.streak[kind]) | 0,
        record: (v && v.record && v.record[kind]) || null,
        lv: (v && v.lv) || null,                        // [stated] 레벨 (2026-12-06)
        title: (v && v.title) || ''                     // [stated] 칭호 (2026-12-06) — 사람은 장착한 것, 봇은 깬 업적 중 하나
      }));
      this.send({ t: 'vs', kind, ffa: !!st.ffa, rows });
    }).catch(bug('VS 화면 정보'));
  }

  /** 나간 자리를 AI 가 이어받는다 (축구). 이름 뒤에 표시를 붙여 사람이 아님을 알린다 */
  takeOver(slot){
    const st = this.server.s;
    const seat = this.seats[slot];
    seat.sid = 'bot:' + this.id + ':' + slot;   // 다른 사람이 못 앉게 자리를 잡아둔다
    seat.bot = true; seat.ws = null;
    // 나간 사람의 uid 는 지운다 — 그 사람 점수에 봇 결과가 쌓이면 안 된다
    seat.uid = '';
    setOff(st, slot, false);                   // 유령 표시를 지운다 — 다시 공을 다룬다
    st.p[slot].stun = 0;
    this.server.bots = this.server.bots || [];
    if (!this.server.bots.some(b => b.slot === slot))
      this.server.bots.push({ slot, stage: 5, ai: createSoccerAI(slot, 0) });
  }

  quit(slot){
    const seat = this.seats[slot];
    // [stated] **친구방 로비(판이 안 열렸거나 끝난 뒤)에서 나가면 자리만 비운다.**
    // 예전엔 여기서도 기권으로 처리해 1대1 방이 '판 끝남' 이 되면서 ① 판도 안 했는데 둘 다
    // 퀘스트가 오르고 ② 새 사람이 들어와 [시작] 을 눌러도 아무 일도 안 일어났다
    if (this.code && (!this.live || this.server.s.phase === PH_OVER)){ this.vacate(slot); return; }
    this.markGone(slot);
    this.pending.delete(seat.sid);
    seat.sid = null; seat.ws = null; seat.goneAt = 0;
    // [stated] **축구는 나간 자리를 AI 가 이어받는다** — 판이 끊기지 않게.
    // 나간 사람은 점수를 못 받는다(그 클라가 결과를 기록하지 못하므로 저절로 그렇게 된다)
    if (this.soccer && this.server.s.phase !== PH_OVER){
      this.takeOver(slot);
      this.syncAll();                         // 봇이 이어받았다 — 남은 사람 화면도 맞춘다
      this.send({ t: 'peer', slot, state: 'left' });
      if (this.seats.every(x => !x.ws)) this.emptyAt = Date.now();
      return;
    }
    forfeit(this.server.s, slot);             // 1대1은 나간 사람 패배, 2대2는 계속 진행
    this.server.s.color[slot] = slot;        // 색을 다시 고를 수 있게
    this.syncAll();                           // 기권은 틱 프레임에 안 실린다 — 남은 사람 화면도 맞춘다
    this.send({ t: 'peer', slot, state: 'left' });
    if (this.seats.every(x => !x.ws)) this.emptyAt = Date.now();
  }

  /** [stated] **관전자도 강퇴한다** — 자리가 없으니 목록에서 빼고 연결을 끊는다.
   *  다시 못 들어오게 접속 아이디·계정을 강퇴 목록에 넣는 것은 자리 강퇴와 같다 */
  kickWatcher(wid){
    for (const w of this.watchers){
      if (w.wid !== (wid | 0)) continue;
      this.kicked.add(w.sid);
      if (w.uid) this.kickedUid.add(w.uid);
      this.watchers.delete(w);
      try { w.send(JSON.stringify({ t: 'kicked' })); } catch { /* 무시 */ }
      w.room = null; w.kicked = true;
      try { w.close(); } catch { /* 무시 */ }
      this.sendRoom();
      return true;
    }
    return false;
  }

  /** 친구방 로비에서 나간 자리를 **완전히 비운다** — 다른 사람이 바로 앉을 수 있게.
   *  기권이 아니므로 판 상태는 건드리지 않는다. 방장이었으면 남은 사람에게 넘어간다 */
  vacate(slot){
    const st = this.server.s;
    const seat = this.seats[slot];
    this.pending.delete(seat.sid);
    if (seat.sid === this.hostSid) this.hostSid = null;
    this.dropBot(slot);
    seat.sid = null; seat.ws = null; seat.goneAt = 0; seat.bot = null; seat.uid = ''; seat.gone = null;
    st.color[slot] = slot;                      // 색을 다시 고를 수 있게
    if (st.nick) st.nick[slot] = '';
    setOff(st, slot, false);
    // 다 비었으면 정리 시계를 건다 — **이미 걸려 있으면 그대로** (끊긴 뒤 유예가 지나 비운 경우
    // 시계를 다시 걸면 빈 방이 그만큼 더 남는다)
    if (!this.emptyAt && this.seats.every(x => !x.ws)) this.emptyAt = Date.now();
    this.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
    this.sendLobby();
    this.sendRoom();
  }

  /** [stated] **방장이 강퇴한다.** 로비(시작 전)에서만 — 판 중에 빼면 판이 깨진다.
   *  `quit` 을 쓰지 않는다: 축구는 나간 자리를 AI 가 채우는데, 강퇴는 **빈자리**가 돼야
   *  다른 사람이 들어올 수 있다 */
  kick(slot){
    if (this.server.s.phase !== PH_READY) return false;
    const seat = this.seats[slot];
    if (!seat || !seat.sid || seat.sid === this.hostSid) return false;   // 빈자리·방장은 못 뺀다
    const ws = seat.ws;
    this.kicked.add(seat.sid);
    if (ws && ws.uid) this.kickedUid.add(ws.uid);
    this.pending.delete(seat.sid);
    // [stated] **AI 가 이어받은 자리를 빼면 AI 도 같이 뺀다** — 안 빼면 그 자리에 앉은 친구 입력을 AI 가 덮어썼다.
    // 계정도 지운다 — 남겨 두면 그 자리에 계정 없이 앉은 사람의 판이 앞사람 계정으로 적혔다
    this.dropBot(slot);
    seat.sid = null; seat.ws = null; seat.goneAt = 0; seat.bot = null; seat.uid = '';
    this.server.s.color[slot] = slot;          // 색을 다시 고를 수 있게
    if (this.server.s.nick) this.server.s.nick[slot] = '';
    if (ws){
      try { ws.send(JSON.stringify({ t: 'kicked' })); } catch { /* 무시 */ }
      ws.room = null; ws.slot = -1; ws.kicked = true;
      try { ws.close(); } catch { /* 무시 */ }
    }
    this.send({ t: 's', tick: this.server.s.tick, st: JSON.parse(JSON.stringify(this.server.s)) });
    this.sendLobby();
    this.sendRoom();
    return true;
  }

  // 유예 시간이 지난 자리는 비운다
  sweep(now){
    for (const [sid, goneAt] of this.pending){
      if (goneAt && now - goneAt > GRACE_MS) this.pending.delete(sid);
    }
    for (let i = 0; i < this.n; i++){          // 2명 고정이었음. 2대2에서 3·4번이 영영 안 정리됨
      const seat = this.seats[i];
      if (seat.bot) continue;                  // **봇은 소켓이 없다.** 나간 것으로 보면 안 된다
      if (seat.sid && !seat.ws && now - seat.goneAt > GRACE_MS){
        // 친구방 로비에서 끊긴 채 안 돌아왔다 — 기권이 아니라 자리만 비운다 (`quit` 과 같은 규칙)
        if (this.code && (!this.live || this.server.s.phase === PH_OVER)){ this.vacate(i); continue; }
        if (seat.sid === this.hostSid) this.hostSid = null;   // 방장이 나갔다 → 아래에서 넘긴다
        seat.sid = null; seat.goneAt = 0;
        // 축구는 자리를 비우지 않고 AI 가 이어받는다
        if (this.soccer && this.server.s.phase !== PH_OVER) this.takeOver(i);
        else forfeit(this.server.s, i);         // 유예 시간이 지나면 완전히 나간 것으로
        // [stated] **기권·봇 이어받기는 틱 프레임에 안 실린다 — 남은 사람 화면도 맞춘다** (`quit`·`leave` 와 같게, 2026-11-02).
        // 여기만 빠져 있었다 — 3초마다 오던 주기 스냅샷이 가려 주다가, 30초로 늘리자 드러났다
        // (새 앱은 검사값이 어긋나 스냅샷을 달라고 해서 맞췄지만 그건 '갈림' 으로 한 번 세어진다)
        this.syncAll();
        this.send({ t: 'peer', slot: i, state: 'left' });
      }
    }
  }
}

// 웹소켓만 열어두면 브라우저로 살아있는지 확인할 방법이 없다.
// Render 무료 플랜은 HTTP 요청으로도 깨어나므로 상태 확인용 엔드포인트를 둔다.
// [stated] **요청 하나 처리하다 난 오류로 서버를 끄지 않는다** — 그 요청에만 500 을 돌려준다
const http = createServer((req, res) => {
  try { onHttp(req, res); }
  catch (e){
    bug('HTTP 요청')(e);
    try { if (!res.headersSent) res.writeHead(500); res.end(); } catch { /* 무시 */ }
  }
});
function onHttp(req, res){
  // [stated] **웹판에서 온 요청은 받지 않는다** — 출시 후 게임은 앱으로만 (`webgate.js`)
  if (fromWeb(req.headers.origin)){
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, web: true }));
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', '*');   // 브라우저 fetch로 깨울 수 있어야 함
  // [stated] 닉네임은 **유일**해야 한다 (친구를 이름으로 찾는다).
  // **쓰기라서 증표(token)로 본인 확인을 한다** — uid 만 받으면 남의 이름을 바꿀 수 있다
  if (req.url && req.url.startsWith('/nick')){
    const q = new URL(req.url, 'http://x').searchParams;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    const nick = q.get('nick') || '';
    store.uidFromToken(q.get('token'))
      .then(uid => uid ? store.claimNick(uid, nick) : { ok: false, auth: true })
      .then(r => res.end(JSON.stringify(r)))
      .catch(e => { bug('요청 /nick')(e); res.end(JSON.stringify({ ok: false, err: true })); });
    return;
  }

  // [stated] 친구 기능. **전부 쓰기라 증표(token)로 본인 확인**을 한다 —
  // uid 만 받으면 남의 이름으로 신청을 보내거나 남의 친구를 끊을 수 있다.
  // 목록에는 **접속 중인지**를 얹어 준다 (소켓을 들고 있는 이 서버만 안다)
  // [stated] 티켓을 서버가 쥔다. 화면에 보여줄 값은 여기서 받아 간다.
  // **증표로 본인 확인** — uid 만 받으면 남의 티켓을 들여다볼 수 있다
  if (req.url && req.url.startsWith('/ticket')){
    const q = new URL(req.url, 'http://x').searchParams;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    store.uidFromToken(q.get('token'))
      .then(me => { sawUid(me); return me ? store.readTickets(me) : null; })
      .then(v => res.end(JSON.stringify(v ? { ok: true, ...v } : { ok: false })))
      .catch(e => { bug('요청 /ticket')(e); res.end(JSON.stringify({ ok: false })); });
    return;
  }

  // [stated] **퀘스트·우편함·구매.** 전부 쓰기라 **증표(token)로 본인 확인**을 한다 —
  // uid 만 받으면 남의 코인을 쓰거나 남의 보상을 받아갈 수 있다
  if (req.url && req.url.startsWith('/quest')){
    const q = new URL(req.url, 'http://x').searchParams;
    const act = q.get('act') || 'read';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    store.uidFromToken(q.get('token')).then(async me => {
      if (!me) return { ok: false, auth: true };
      sawUid(me);                                  // 앱을 켜 둔 사람 (봇을 미룰지 정할 때 본다)
      // [stated] 퀘스트마다 [받기] — `id` 가 오면 그 하나만, `'all'` 이면 전부완료 보너스
      if (act === 'claim') return store.claimQuest(me, q.get('p') || 'd', q.get('id') || '');
      if (act === 'mail')  return store.claimMail(me, q.get('id') || '');
      // [stated] AI 모드 단계 보상 — `st=1,2,3` (깬 단계들). 안 받은 것만 준다
      if (act === 'ai')    return store.claimAi(me, String(q.get('st') || '').split(',').slice(0, 40).map(Number));
      if (act === 'time')  return { ok: await store.addPlayTime(me, +q.get('sec') || 0) };
      // [stated] **'켜 둔 사람' 표시만** (1분마다) — DB 는 안 건드린다. 접속 시간은 4분마다 'time' 으로 온다
      if (act === 'here')  return { ok: true };
      // [stated] 광고를 끝까지 봤다 → 그 모드 티켓 한 장 (하루 5번, 개인전 판수 풀기는 3번).
      // AdMob 확인이 켜져 있으면 **AdMob 이 이 광고 번호(`n`)로 알려 온 것만** 준다 (`adClaim`)
      if (act === 'ad')    return store.adClaim(me, q.get('kind') || '', q.get('n') || '', AD_SSV);
      // [stated] 레벨 보상 받기 · 월 출석 (2026-12-06) — 받을 자격은 서버가 자기 값으로 판정한다
      if (act === 'lvl')   return store.claimLevel(me);
      if (act === 'att')   return store.claimAttend(me, q.get('day') || '');
      // [stated] 칭호 장착 (2026-12-06) — 깬 업적의 칭호만 (서버가 판정한다). 빈 값이면 벗는다
      if (act === 'title') return store.setTitle(me, q.get('id') || '');
      // **검사 전용** — 가짜 저장소에 값을 얹는다. `E2E_DEBUG=1` 이고 가짜 저장소일 때만 (Render 에는 둘 다 없다)
      if (act === '__put' && process.env.E2E_DEBUG === '1'){
        try { return store.fakePut(me, JSON.parse(q.get('v') || '{}')); } catch { return { ok: false }; }
      }
      // **검사 전용** — 가짜 저장소 문서를 그대로 본다 (같은 조건)
      if (act === '__get' && process.env.E2E_DEBUG === '1') return { ok: true, v: store.fakeGet(me) };
      if (act === 'buy'){
        if (q.get('what') === 'ticket') return store.buyTicket(me, q.get('soccer') === '1');
        return store.buySkin(me, q.get('kind') || '', +q.get('id') || 0);
      }
      const v = await store.readQuest(me);
      return v ? { ok: true, ...v } : { ok: false };
    })
      .then(r => res.end(JSON.stringify(r)))
      .catch(e => { bug('요청 /quest')(e); res.end(JSON.stringify({ ok: false, err: true })); });
    return;
  }

  if (req.url && req.url.startsWith('/friend')){
    const q = new URL(req.url, 'http://x').searchParams;
    const act = q.get('act') || 'list';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    store.uidFromToken(q.get('token')).then(async me => {
      if (!me) return { ok: false, auth: true };
      if (act === 'add')    return store.friendRequest(me, q.get('nick') || '');
      if (act === 'accept') return store.friendAccept(me, q.get('uid') || '');
      if (act === 'reject') return store.friendReject(me, q.get('uid') || '');
      if (act === 'remove') return store.friendRemove(me, q.get('uid') || '');
      // [stated] 친구를 방으로 초대한다. **친구인지 서버가 확인**하고 넣는다
      if (act === 'invite') return store.friendInvite(me, q.get('uid') || '', {
        code: q.get('code'), n: +q.get('n') || 2,
        melee: q.get('melee') === '1', ffa: q.get('ffa') === '1'
      });
      if (act === 'invites'){
        const list = await store.invitesFor(me);
        return { ok: !!list, invites: list || [] };
      }
      if (act === 'inviteClear') return store.inviteClear(me, q.get('uid') || '');
      const v = await store.friendList(me);
      if (!v) return { ok: false, why: 'err' };
      const mark = a => a.map(x => ({ ...x, on: online.has(x.uid) }));
      return { ok: true, friends: mark(v.friends), reqIn: mark(v.reqIn), reqOut: mark(v.reqOut) };
    })
      .then(r => res.end(JSON.stringify(r)))
      .catch(e => { bug('요청 /friend')(e); res.end(JSON.stringify({ ok: false, why: 'err' })); });
    return;
  }

  // 이름으로 친구 찾기. 유일하므로 한 명 아니면 없음.
  // 읽기만이라 증표는 안 받는다 — 대신 **공개해도 되는 것만** 돌려준다
  if (req.url && req.url.startsWith('/find')){
    const q = new URL(req.url, 'http://x').searchParams;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    store.findByNick(q.get('nick') || '')
      .then(v => res.end(JSON.stringify(v ? { ok: true, ...v } : { ok: false, why: '없음' })))
      .catch(e => { bug('요청 /find')(e); res.end(JSON.stringify({ ok: false, why: '실패' })); });
    return;
  }

  // [stated] **정확한 등수.** 클라는 규칙에 막혀 못 세므로 서버가 대신 세어 준다.
  // 순위표 목록(상위 30명)은 `ranks/{kind}` 문서를 클라가 직접 읽으면 되고,
  // 여기서 주는 건 **내 등수 하나뿐**이다
  if (req.url && req.url.startsWith('/rank')){
    const q = new URL(req.url, 'http://x').searchParams;
    const uid = q.get('uid') || '';
    // [stated] **축구를 물어도 총격전 등수가 왔다** — 여기서 `soccer` 를 안 받아
    // 전부 `gun` 으로 떨어졌다
    const k0 = q.get('kind');
    const kind = k0 === 'melee' ? 'melee' : (k0 === 'soccer' ? 'soccer' : 'gun');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    if (!uid){ res.end(JSON.stringify({ ok: false, why: 'uid 없음' })); return; }
    // [stated] **상위 30명 목록도 같이 준다** (2026-11-02) — 앱이 `ranks/{종목}` 문서를 따로 읽지 않게(읽기 1회 아낌).
    // 서버가 아직 목록을 안 만들었으면 빼고 준다 → 앱이 예전처럼 문서를 읽는다
    const list = store.rankListOf(kind);
    const more = list ? { list } : {};
    store.myRank(uid, kind)
      .then(r => res.end(JSON.stringify(r ? { ok: true, kind, ...r, ...more } : { ok: false, why: '기록 없음', ...more })))
      .catch(e => { bug('요청 /rank')(e); res.end(JSON.stringify({ ok: false, why: '실패' })); });
    return;
  }

  // [stated] **계정 삭제** — 앱 안 [계정 삭제]. 증표로 본인을 확인하고, 구글 계정은
  // **5분 안에 다시 로그인한 증표**만 받는다 (앱이 삭제 직전에 구글 확인을 한 번 더 한다)
  if (req.url && req.url.startsWith('/account')){
    const q = new URL(req.url, 'http://x').searchParams;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    store.tokenInfo(q.get('token')).then(async me => {
      if (!me) return { ok: false, auth: true };
      if (q.get('act') !== 'delete') return { ok: false, why: 'act' };
      if (!me.anon && me.age > 300) return { ok: false, why: 'recent' };
      const r = await store.deleteAccount(me.uid);
      if (r && r.ok){ seen.delete(me.uid); }
      return r;
    })
      .then(r => res.end(JSON.stringify(r)))
      .catch(e => { bug('요청 /account')(e); res.end(JSON.stringify({ ok: false, why: 'err' })); });
    return;
  }

  // [stated] **현금 결제 확인·지급** (2026-10-19). 앱이 구글 결제 창에서 받은 구매 증표를 보낸다.
  // **서버가 구글에 직접 물어 확인한 뒤** 지급하고, 구글에 마무리(소모)까지 한다 (`pay.js`).
  // 본문은 글자(text/plain)로 받는다 — JSON 형식으로 보내면 브라우저가 사전 요청(OPTIONS)을 한 번 더 한다
  // **검사 전용** — 환불 확인을 지금 돌린다 (평소엔 6시간마다). Render 에는 E2E_DEBUG 가 없다
  if (req.url === '/__voided' && process.env.E2E_DEBUG === '1'){
    checkVoided().then(() => { res.writeHead(200); res.end('ok'); });
    return;
  }
  // [stated] **AdMob 서버 확인 알림** (2026-11-01) — 보상형 광고를 끝까지 본 사람이 생기면 AdMob 이 여기로 알린다.
  // 서명이 맞아야만 받는다. 꺼져 있으면(`DUEL_AD_SSV` 없음) 확인만 하고 주지 않는다 — 앱이 예전처럼 바로 받는다.
  // 우리 쪽 오류면 500 으로 답한다 → AdMob 이 다시 보낸다(1초 간격 5번). 같은 거래는 한 번만 준다
  if (req.url && req.url.startsWith('/admob-ssv')){
    const raw = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
    verifySsv(raw).then(async v => {
      if (!v.ok){
        alert('warn', 'ssvbad', `AdMob 확인 알림 거절 (${v.why}) — 서명이 안 맞음`, raw.slice(0, 300));
        res.writeHead(400); res.end(); return;
      }
      const p = v.p;
      // 콘솔의 '확인 주소 시험' 은 계정·값 없이 온다 → 200 으로 받아 준다
      const [kind, nonce] = String(p.custom_data || '').split('.');
      const unitOk = !p.ad_unit || String(p.ad_unit).endsWith(AD_UNIT);
      if (!AD_SSV || !unitOk || !p.user_id || !kind || !nonce){
        alert('info', 'ssvseen', `AdMob 확인 알림 받음${AD_SSV ? '' : ' (아직 꺼짐 — DUEL_AD_SSV=1 로 켜면 이걸로 준다)'}`,
          `단위 ${p.ad_unit || '-'}${unitOk ? '' : ' (우리 단위 아님)'} · 계정 ${p.user_id ? '있음' : '없음'} · 값 ${p.custom_data ? '있음' : '없음'}`);
        res.writeHead(200); res.end('ok'); return;
      }
      await store.adSsvGrant(p.user_id, kind, nonce, p.transaction_id);
      res.writeHead(200); res.end('ok');
    }).catch(e => { bug('AdMob 확인 알림')(e); try { res.writeHead(500); res.end(); } catch { /* 무시 */ } });
    return;
  }
  if (req.url && req.url.startsWith('/pay')){
    if (req.method !== 'POST'){ res.writeHead(405); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    readBody(req, 8192)
      .then(async raw => {
        let b = {};
        try { b = JSON.parse(raw || '{}'); } catch { return { ok: false, why: 'bad' }; }
        const me = await store.uidFromToken(b.token);
        if (!me) return { ok: false, auth: true };
        // [stated] **현금 결제는 구글 계정만** (2026-11-01). 게스트 구매는 받지 않는다 — 마무리를 안 하므로
        // 구글이 3일 뒤 자동 환불한다. 확인이 실패하면 거절하지 않고 다음에 다시 받는다
        let g;
        try { g = await store.isGoogle(me); }
        catch (e){ bug('결제 — 계정 확인')(e); return { ok: false, why: 'err' }; }
        if (!g) return { ok: false, why: 'guest' };
        return payFlow(me, String(b.sku || ''), String(b.ptoken || ''));
      })
      .then(r => res.end(JSON.stringify(r)))
      .catch(e => { bug('요청 /pay')(e); res.end(JSON.stringify({ ok: false, why: 'err' })); });
    return;
  }

  // [stated] **홈 PVP 칸에 "지금 N명 찾는 중"** — 대기열마다 지금 찾고 있는 사람 수.
  // 사람들이 같은 칸으로 모이게 해 서로 잡히기 쉽게 한다. 수만 준다 (누가 찾는지는 안 준다)
  if (req.url && req.url.startsWith('/searching')){
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    const out = {};
    for (const [k, q] of waiting){
      const c = q.filter(w => w.readyState === 1).length;
      if (c) out[k] = c;
    }
    res.end(JSON.stringify({ ok: true, q: out }));
    return;
  }

  // [stated] **바깥 감시(UptimeRobot)용** — 5분마다 찌른다. 서버가 죽었거나(응답 없음) 문제가 있으면(503)
  // UptimeRobot 이 메일·폰·디스코드로 알린다. **서버가 아예 죽으면 서버가 직접 알릴 수 없어서** 필요하다.
  // 찌르는 것만으로 Render 무료 서버가 잠들지도 않는다(15분 무입력이면 잠든다). 몇 바이트만 돌려준다
  if (req.url === '/alarm' || req.url.startsWith('/alarm?')){
    const why = alarmWhy(store.brokenOff() ? 'store off' : '');
    res.writeHead(why ? 503 : 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(why || 'ok');
    return;
  }

  if (req.url === '/' || req.url === '/health' || req.url.startsWith('/health?')){
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    // [stated] **앱은 켤 때·판을 찾을 때마다 여기로 서버를 깨운다** — 예전엔 방 목록 전체(방마다 수백 바이트)를
    // 돌려줘서 사람이 늘수록 응답이 커졌다 (보내는 양 = 요금). 앱이 쓰는 건 버전뿐이라 **짧게** 준다.
    // 방까지 다 보려면 `/health?d=1` (진단·검사용)
    if (!/[?&]d=1(&|$)/.test(req.url)){
      res.end(JSON.stringify({
        ok: true, ver: PROTO_VER, warm: serverWarm(), tickLate: +tickLate.toFixed(1),
        uptime: Math.round(process.uptime()), players: wss ? wss.clients.size : 0, rooms: rooms.size,
        alert: alertStats()
      }));
      return;
    }
    // 서버가 실제로 무엇을 갖고 있는지 그대로 내보낸다.
    // 클라 화면만 보면 양쪽이 서로 다른 말을 해도 누가 맞는지 알 수 없다
    const detail = [...rooms.values()].map(r => ({
      id: r.id,
      code: r.code || null,
      // **모드를 계기에 띄운다** — 축구를 골랐는데 총격전이 떴을 때
      // 클라가 잘못 보냈는지 서버가 잘못 만들었는지 이걸로 갈린다
      mode: r.soccer ? 'soccer' : (r.melee ? (r.ffa ? 'melee-ffa' : 'melee') : 'gun'),
      n: r.n,
      seats: r.seats.map(x => (x.ws ? 'on' : x.sid ? 'held' : 'empty')),
      ready: r.server.s.ready,
      items: (r.server.s.items || []).length,
      phase: r.server.s.phase,     // 0=배치 1=카운트다운 2=전투 3=종료
      tick: r.server.s.tick,
      // 입력이 아예 안 오는지, 오는데 늦어서 버려지는지 구분하기 위한 값
      drops: r.server.lateDrops,
      dropBy: r.server.dropBy,
      lastIn: r.server.lastIn,
      delay: r.server.delay,
      rxBy: r.server.rxBy          // 슬롯별로 서버가 받은 메시지 종류·개수
    }));
    // 소켓 수준: 방에 속하지 않은 연결이 있는지도 본다
    const socks = [...(wss ? wss.clients : [])].map(w => ({
      slot: w.slot ?? null, room: w.room ? w.room.id : null, state: w.readyState
    }));
    res.end(JSON.stringify({
      ok: true,
      ver: PROTO_VER,
      socks,
      pid: process.pid,            // 서버가 두 벌 돌고 있는지 확인용
      uptime: Math.round(process.uptime()),
      waiting: waitingCount(),
      // 틱 루프 지각(ms). 갓 깬 인스턴스는 여기가 크고, 그동안은 판을 안 연다
      tickLate: +tickLate.toFixed(1),
      warm: serverWarm(),
      alert: alertStats(),          // 디스코드 알림이 켜졌는지(on)·보낸 수·못 보낸 수
      players: wss ? wss.clients.size : 0,
      rooms: detail
    }));
    return;
  }
  res.writeHead(404); res.end();
}

// [stated] **웹소켓 압축(permessage-deflate)은 기본으로 끈다** (2026-10-19).
// 처음엔 이걸로 8~11배 줄였지만, 재 보니 **서버 CPU 를 2배 넘게** 먹었다(메시지마다 압축·풀기, 연결마다
// zlib 메모리 수백 KB). 지금은 틱 프레임을 숫자로 묶고(앞 틱과 다른 것만) 스냅샷만 따로 한 번 압축해서
// (`src/net/wire.js`, `Room.pack`) 그보다 작게 보낸다 — 압축이 더 줄여 줄 게 거의 없다.
//  - 다시 켜기: Render 환경변수 `DUEL_WS_DEFLATE=1` (옛 앱·검사 도구처럼 글자로 받는 쪽만 이득)
const DEFLATE = process.env.DUEL_WS_DEFLATE === '1' ? {
  zlibDeflateOptions: { level: 1, memLevel: 8 },
  serverMaxWindowBits: 15,
  clientMaxWindowBits: 12,
  threshold: 64
} : false;
/** 요청 본문 (길이 제한) */
function readBody(req, max){
  return new Promise((res, rej) => {
    let b = '', n = 0;
    req.on('data', c => { n += c.length; if (n > max){ rej(new Error('본문이 너무 큼')); req.destroy(); return; } b += c; });
    req.on('end', () => res(b));
    req.on('error', rej);
  });
}

// ── [stated] 현금 결제 ──────────────────────────────────────────
// 구글에 확인 → 지급(한 번만) → 구글에 마무리. 마무리를 못 하면 3일 뒤 구글이 환불하므로 [긴급] 으로 알리고,
// 앱은 다음에 켤 때 마무리 안 된 구매를 다시 보낸다(이미 준 것은 다시 안 주고 마무리만 한다)
async function payFlow(uid, sku, ptoken){
  if (!pay.CATALOG.has(sku) || !ptoken || ptoken.length > 4000) return { ok: false, why: 'bad' };
  if (!pay.payOn()){
    alert('urgent', 'paykey', '결제 확인을 못 함 — 서비스 계정 키가 없음', 'Render 환경변수 FIREBASE_KEY 를 확인해야 한다.');
    return { ok: false, why: 'err' };
  }
  let p;
  try { p = await pay.lookup(ptoken); }
  catch (e){
    if (e.status === 400 || e.status === 404 || e.status === 410) return { ok: false, why: 'bad' };   // 없는 증표
    const perm = e.status === 401 || e.status === 403;
    alert('urgent', perm ? 'payperm' : 'paylookup',
      perm ? '결제 확인 권한 없음 — 결제한 사람이 아무것도 못 받음' : '구글에 결제 확인 실패 — 결제한 사람이 아직 못 받음',
      (perm ? '플레이 콘솔 > 사용자 및 권한 에서 서비스 계정에 "재무 데이터 보기"·"주문 및 구독 관리" 를 줬는지, ' +
              '구글 클라우드에서 Google Play Android Developer API 를 켰는지 확인. 권한은 퍼지는 데 최대 하루 걸린다.\n' : '') +
      `계정 ${uid} · 상품 ${sku}\n${e.message}\n앱을 다시 켜면 다시 확인한다.`);
    return { ok: false, why: 'err' };
  }
  if (p.sku !== sku) return { ok: false, why: 'bad' };
  if (p.state === 'PENDING') return { ok: false, why: 'pending' };      // 편의점 결제 등 — 끝나면 다음에 다시 온다
  if (p.state !== 'PURCHASED') return { ok: false, why: 'cancel' };
  if (p.acct && p.acct !== pay.acctOf(uid)) return { ok: false, why: 'other' };   // 다른 게임 계정으로 산 것
  const g = await store.grantPurchase(uid, p, ptoken);
  if (!g.ok) return g;
  if (!g.done){
    try { await pay.finish(sku, ptoken); await store.payDone(ptoken); }
    catch (e){
      alert('urgent', 'payfinish', '결제 마무리(소모) 실패 — 3일 안에 안 되면 구글이 자동 환불함',
        `계정 ${uid} · 상품 ${sku} · 주문 ${p.order || '-'}\n${e.message}\n지급은 됐다. 앱을 다시 켜면 마무리를 다시 시도한다.`);
      return { ok: true, again: !!g.again, grant: g.grant, finish: false };
    }
  }
  if (!g.again) console.log(`[결제] ${uid.slice(0, 6)} ${sku}${p.test ? ' (시험)' : ''}`);
  return { ok: true, again: !!g.again, grant: g.grant };
}

// [stated] **환불된 구매는 회수한다** — 6시간마다 구글의 환불 목록을 본다 (켜지고 1분 뒤 한 번)
async function checkVoided(){
  if (!pay.payOn() || !store.isOn()) return;
  const startedAt = Date.now();
  try {
    const since = Math.max(await store.voidMark(), startedAt - 28 * 864e5);   // 구글은 30일 전까지만 준다 (아래서 하루 더 겹쳐 본다)
    // [stated] **겹쳐 보는 폭을 하루로** (2026-11-01) — 회수는 같은 것을 두 번 해도 한 번만 먹으므로(이미 회수한 건
    // 건너뛴다) 넓게 봐도 손해가 없다. 구글이 환불을 목록에 늦게 올려도 놓치지 않는다
    const list = await pay.voidedSince(since - 24 * 3600_000);
    let failed = 0;
    for (const v of list){
      const r = await store.revokePurchase(v.token);
      if (r && r.err){ failed++; continue; }
      if (r) alert('info', 'void:' + v.token.slice(-12), `환불된 구매를 회수함 (${r.sku})`, `계정 ${r.uid} · 주문 ${r.order || v.order || '-'}`);
    }
    // [stated] **하나라도 실패했으면 '어디까지 봤는지' 를 옮기지 않는다** — 다음 확인(6시간 뒤)에 다시 본다.
    // 예전엔 실패해도 옮겨서 그 환불은 영영 회수되지 않았다
    if (!failed) await store.voidMark(startedAt);
    else alert('warn', 'voidretry', `환불 회수 ${failed}건 실패 — 다음 확인 때 다시 시도`, '');
  } catch (e){
    const perm = e.status === 401 || e.status === 403;
    alert(perm ? 'urgent' : 'warn', 'voided', perm ? '환불 목록을 볼 권한 없음' : '환불 목록 확인 실패', errText2(e));
  }
}
const errText2 = e => String((e && e.message) || e).slice(0, 500);
setTimeout(() => { checkVoided(); setInterval(checkVoided, 6 * 3600_000).unref?.(); }, +process.env.DUEL_VOID_FIRST_MS || 60_000).unref?.();

// [stated] **한 메시지 최대 64KB** — 기본값(100MB)이면 큰 덩어리 하나로 서버 메모리를 채울 수 있다.
// 앱이 보내는 것은 조작 입력·짧은 명령뿐이라 1KB 도 안 된다
const wss = new WebSocketServer({ server: http, perMessageDeflate: DEFLATE, maxPayload: 64 * 1024 });
http.listen(PORT, () => {
  console.log(`듀얼 서버 대기중 :${PORT}`);
  // [stated] 봇 계정 50개를 심는다. **없는 것만** 만들고, 이미 있으면 그동안 쌓인 점수를 둔다
  store.seedBots(BOTS).catch(bug('봇 계정 심기'));
  // [stated] 장애 알림 — 켜질 때 한 번. **직전에 "꺼지는 중" 이 없었다면 갑자기 꺼진 것**(메모리 초과 등)이다
  const commit = String(process.env.RENDER_GIT_COMMIT || '').slice(0, 7);
  alert('info', 'boot', '서버 켜짐',
    `버전 ${PROTO_VER}${commit ? ' · 커밋 ' + commit : ''} · 점수 저장소 ${store.isOn() ? '연결됨' : '꺼짐'}\n` +
    '바로 앞에 "서버 꺼지는 중" 알림이 없었다면 갑자기 꺼졌다가 다시 켜진 것입니다(메모리 초과 등).');
  if (store.brokenOff()) alert('urgent', 'storeoff', '점수 저장소(Firestore)에 못 붙음 — 점수·티켓·퀘스트가 전부 안 됨',
    'Render 환경변수 FIREBASE_KEY 가 깨졌거나 잘못 들어갔다. 서비스 계정 키(JSON)를 다시 넣어야 한다.');
  startWatch();
});
// 알림 밑줄에 붙일 서버 상태
setStatus(() => {
  let playing = 0;
  for (const r of rooms.values()) for (const x of r.seats) if (x && x.ws && !x.bot) playing++;
  return { rooms: rooms.size, playing, sockets: wss ? wss.clients.size : 0 };
});
// 10초 동안 가장 늦은 틱 (알림이 볼 때마다 새로 센다)
setTickProbe(() => { const w = tickWorst; tickWorst = 0; return { worst: w, rooms: rooms.size }; });
store.warmup();   // **첫 판이 아니라 부팅 때** Firestore 연결을 연다
// [stated] **선수 색인** (2026-11-02 DB 비용 줄이기) — 켤 때 모든 선수의 이름·점수를 한 번 읽어 메모리에 둔다.
// 등수·순위표를 세기 쿼리 없이 바로 준다. 다 읽기 전·실패 때는 예전 방식으로 돈다 (store.js `startIndex`)
store.startIndex();

// 대기열: 새로 들어온 사람은 방에 바로 앉히지 않는다.
// 방에 빈 자리가 있다고 바로 넣으면, 상대가 재접속 대기 중인(예약석) 방에 앉아
// 오지 않을 사람을 기다리게 된다. 둘이 모였을 때만 방을 만든다.
// 기다린 사람이 있으면 빈 자리를 봇으로 채워 판을 연다.
// **봇인 걸 드러내지 않는다** — 이름도 사람과 같은 꼴로 짓는다
/** 이 사람(`ws`)을 위해 봇을 얼마나 미룰지 (대기열에 들어온 때부터, 밀리초) */
function botWaitFor(key, ws){
  const mode = key.split(':')[1];          // s 총격전 · m 칼전 · b 축구
  const me = ws.uid || '';
  // ① 같은 종목을 다른 인원으로 찾는 사람
  for (const [k, q] of waiting){
    if (k === key || k.split(':')[1] !== mode) continue;
    if (q.some(w => w !== ws && w.readyState === 1)) return BOT_WAIT_MAX;
  }
  // ② 같은 대기열 판(빠른 매칭)이 막 끝났거나(결과 화면) 10초 안에 끝난다 — 사람이 있는 판만
  const now = Date.now();
  for (const r of rooms.values()){
    if (r.code || r.qkey !== key) continue;
    if (!r.seats.some(x => x.ws && !x.bot && x.uid !== me)) continue;
    const st = r.server.s;
    if (st.phase === PH_OVER && r.overAt && now - r.overAt < 8000) return BOT_WAIT_MAX;
    if (st.phase === PH_PLAY && st.clock > 0 && st.clock <= 10 * 60) return BOT_WAIT_MAX;
  }
  // ③ 앱을 켜 둔 다른 사람 (찾는 중·게임 중인 사람은 연결이 있다)
  for (const u of online.keys()) if (u && u !== me) return BOT_WAIT_SOME;
  for (const [u, t] of seen) if (u !== me && now - t < SEEN_MS) return BOT_WAIT_SOME;
  return BOT_FILL_MS;
}

function fillWithBots(key){
  if (!serverWarm()) return;
  const q = queueOf(key);
  if (!q.length) return;
  const parts = key.split(':');
  const n = +parts[0], melee = parts[1] === 'm', ffa = parts[2] === 'f';
  const soccer = parts[1] === 'b';   // 축구는 대기열이 따로다
  const now = Date.now();
  // 가장 오래 기다린 사람이 기준
  // **한 번 늘린 기다림은 줄이지 않는다** — 막 끝난 판의 사람을 기다리기로 했으면, 결과 화면이
  // 지나 그 조건이 풀려도 끝까지(최대 10초) 기다린다. 조건이 깜빡일 때마다 시각이 흔들리지도 않는다
  const due = ws => {
    ws.waitFor = Math.max(ws.waitFor || BOT_FILL_MS, botWaitFor(key, ws));
    return ws.botAt && now >= ws.botAt + (ws.waitFor - BOT_FILL_MS);
  };
  if (!q.some(due)) return;
  const picked = [];
  // 같은 계정은 한 판에 하나만 (`pairUp` 과 같은 까닭) — 남은 쪽은 대기열에 그대로 둔다
  for (let i = 0; i < q.length && picked.length < n; ){
    const ws = q[i];
    if (ws.readyState !== 1){ q.splice(i, 1); continue; }
    if (ws.uid && picked.some(p => p.uid === ws.uid)){ i++; continue; }
    picked.push(ws); q.splice(i, 1);
  }
  if (!picked.length) return;
  const room = new Room(nextRoomId++, null, n, melee, ffa, soccer);
  room.hasBots = true;
  room.qkey = key;
  rooms.set(room.id, room);
  for (const ws of picked){ ws.room = room; }
  // **봇을 먼저 앉힌 뒤 사람을 앉힌다.** join 이 곧바로 상태를 내려보내므로,
  // 사람을 먼저 앉히면 봇 이름이 비어 있는 상태가 나가고 그대로 남는다
  room.addBotsFirst(picked.length, picked.map(w => w.wantColor));
  for (const ws of picked) room.join(ws, ws.sid, undefined, ws.wantColor, ws.nick);
  console.log(`봇 채움: room ${room.id} ${key} (사람 ${picked.length}/${n})`);
}

// **틱 루프가 제때 도는지 잰다.** 갓 깬 인스턴스는 CPU를 못 받아 타이머가 늦고,
// 그러면 프레임이 뭉쳐서 나가 화면이 끊긴다 — 실측: 갓 깬 동안 프레임 간격 p95 68ms,
// 데워진 뒤 17ms. **이건 넷코드로는 못 고친다.** 판을 그 위에서 열지 않는 수밖에 없다
// **평균이 아니라 '최근 최악'을 본다.** 평균은 버벅임이 드문드문이면 묻힌다 —
// 60ms 씩 막히는 상황에서도 EMA 는 10ms 언저리라 문턱을 아슬아슬하게 넘나들었다.
// 서서히 잦아드는 최댓값이라 한 번 튀면 남고, 조용하면 0.7초쯤에 걸쳐 내려온다
let tickLate = 0;          // 최근 최악의 지각 (ms)
let tickWorst = 0;         // [stated] 장애 알림용 — 알림이 마지막으로 본 뒤 가장 늦은 틱 (ms)
let lastTickAt = 0;
let tickSeen = 0;
const WARM_LATE_MS = 25;   // 정상일 때 실측 최대 16ms — 여유를 두고 25
// **켜지자마자는 '데워졌다'고 할 수 없다** — 표본이 없어 지각이 0 으로 보인다.
// 시계로 재면(예: 1.5초) 멀쩡한 서버도 무조건 그만큼 기다리게 되므로 **틱 표본 수**로 센다.
// 굶는 프로세스는 이 표본을 채우는 데도 오래 걸려서 그 사이 지각이 드러난다
const WARM_MIN_TICKS = 20;
const WARM_WAIT_MAX = 12000;
const bootAt = Date.now();
// 서버가 아직 버벅이면 판을 열지 않는다. **첫 판이 렉 걸리는 진짜 이유**가 이거였다 —
// 갓 깬 인스턴스 위에서 방이 열려 전투가 그대로 돌았다. 매칭 화면에서 조금 더
// 기다리게 하되, 영영 안 열리면 안 되므로 상한을 둔다
function serverWarm(){
  if (Date.now() - bootAt > WARM_WAIT_MAX) return true;   // 상한을 넘기면 그냥 연다
  return tickSeen >= WARM_MIN_TICKS && tickLate < WARM_LATE_MS;
}

/** 이 계정이 **아직 티켓을 안 낸** 빠른 대전 자리 수 (종류별) — 줄 선 것·확인 중인 것·앉았지만 안 깎은 것·깎는 중인 것.
 *  끊긴 소켓은 안 센다(판을 못 하므로). `except` = 지금 확인하는 그 소켓 */
function heldOf(uid, except){
  const h = { tk: 0, ffa: 0, soc: 0 };
  if (!uid) return h;
  const add = (soc, ffa) => { if (soc) h.soc++; else { h.tk++; if (ffa) h.ffa++; } };
  const live = w => !!w && w !== except && w.uid === uid && w.readyState === 1;
  for (const q of waiting.values()) for (const w of q) if (live(w)) add(w.qSoc, w.qFfa);
  for (const w of checking) if (live(w)) add(w.qSoc, w.qFfa);
  for (const room of rooms.values()){
    if (room.code || room.settled || room.server.s.over || room.charged.has(uid)) continue;
    for (const seat of room.seats) if (seat && !seat.bot && seat.uid === uid && live(seat.ws)) add(room.soccer, room.ffa);
  }
  const sp = spending.get(uid);
  if (sp){ h.tk += sp.tk; h.ffa += sp.ffa; h.soc += sp.soc; }
  return h;
}

function pairUp(key){
  if (!serverWarm()) return;                              // 데워질 때까지 대기열에 둔다
  const q = queueOf(key);
  const parts = key.split(':');
  const n = +parts[0], melee = parts[1] === 'm', ffa = parts[2] === 'f';
  const soccer = parts[1] === 'b';   // 축구는 대기열이 따로다
  while (q.length >= n){
    // 끊긴 소켓은 먼저 걷어낸다
    for (let i = q.length - 1; i >= 0; i--) if (q[i].readyState !== 1) q.splice(i, 1);
    if (q.length < n) return;
    // [stated] **점수가 가까운 사람끼리** 붙인다(B안). 대기 인원이 적을 때 범위를 좁히면
    // 아무도 못 만나므로, 기다리게 하지 않고 **지금 대기 중인 사람 중 제일 가까운 쪽**을 고른다.
    // 점수를 모르는 사람(로그인 안 함·못 읽음)은 한가운데로 본다
    const mid = 1000;
    const sc = w => (typeof w.qScore === 'number' ? w.qScore : mid);
    // 가장 오래 기다린 사람을 기준으로, 점수가 가까운 순으로 채운다.
    // **기준을 맨 앞으로 두어야** 오래 기다린 사람이 계속 밀리지 않는다
    const head = q[0];
    // [stated] **같은 계정끼리는 한 판에 안 붙인다** (2026-11-09) — 기기 두 대로 자기 자신과 붙으면
    // 티켓은 한 장만 깎이고(계정마다 한 번) 퀘스트·코인은 두 자리 몫을 받았다
    const rest = q.slice(1).filter(w => !w.uid || w.uid !== head.uid)
      .sort((a, b) => Math.abs(sc(a) - sc(head)) - Math.abs(sc(b) - sc(head)));
    const picked = [head];
    for (const w of rest){ if (picked.length >= n) break; if (!w.uid || !picked.some(p => p.uid === w.uid)) picked.push(w); }
    for (const ws of picked){
      const i = q.indexOf(ws);
      if (i >= 0) q.splice(i, 1);
    }
    if (picked.length < n){ q.unshift(...picked); return; }
    const room = new Room(nextRoomId++, null, n, melee, ffa, soccer);
    room.qkey = key;
    rooms.set(room.id, room);
    for (const ws of picked){ ws.room = room; }
    if (n > 2 && !ffa){          // 개인전은 팀을 고를 게 없다
      // 2대2는 팀을 직접 골라야 하므로 자리를 바로 주지 않는다
      for (const ws of picked) room.waitJoin(ws, ws.sid);
    } else {
      for (const ws of picked) room.join(ws, ws.sid, undefined, ws.wantColor, ws.nick);
    }
    console.log(`매칭: room ${room.id} ${key} (대기 ${waitingCount()}명, 방 ${rooms.size}개)`);
  }
}

// 친구방에서만 받는 명령 (아래 메시지 처리 참고)
const ROOM_ONLY = new Set(['mode', 'kickWatch', 'kick', 'start', 'toroom', 'againAsk', 'againOk', 'againNo', 'again']);

/** [stated] **게임 소켓도 본인 확인을 한다** (2026-11-01 출시 전 검증).
 *  예전엔 접속 주소의 `uid=` 를 그대로 믿었다 — 이름 검색(`/find`)으로 남의 계정 번호를 알아내면
 *  그 사람 계정으로 빠른 매칭을 돌려 **그 사람 티켓을 쓰고, 일부러 져서 점수를 깎을 수 있었다.**
 *  → 앱이 로그인 증표(`tok`)를 같이 보내고, 서버가 구글(Firebase)에 물어 계정을 정한다.
 *  증표가 없거나 틀리면 계정 없는 사람으로 본다(점수·티켓·퀘스트 없음). 늦으면 8초에서 끊는다 */
const WHO_MS = 8000;
async function whoIs(q){
  const tok = String(q.get('tok') || '');
  if (tok && store.isOn()){
    const uid = await Promise.race([store.uidFromToken(tok.slice(0, 4096)), new Promise(r => setTimeout(() => r(null), WHO_MS))]);
    return uid || '';
  }
  // **검사 전용** — 저장소가 아예 없을 때(점수·티켓을 아무 데도 안 쓴다), 또는 가짜 저장소에 증표 없이 붙을 때만
  // 주소의 uid 를 그대로 믿는다. Render 는 저장소가 켜져 있으므로 증표만 받는다
  return (store.isFake() || !store.isOn()) ? String(q.get('uid') || '').slice(0, 64) : '';
}

wss.on('connection', (ws, req) => {
  // [stated] **오류 처리는 맨 먼저 건다** — 아래에서 일찍 끝나는 길(웹 차단·없는 방·강퇴)에도 걸려 있어야 한다.
  // 예전엔 맨 끝에 걸어서, 그 길로 끝난 소켓에 이상한 데이터가 오면 처리 못 한 오류로 서버가 꺼질 수 있었다
  ws.on('error', () => { try { ws.close(); } catch { /* 무시 */ } });
  // [stated] **웹판에서 온 접속은 끊는다** — 출시 후 게임은 앱으로만 (`webgate.js`)
  if (fromWeb(req.headers.origin)){ try { ws.close(4403, 'app only'); } catch { /* 무시 */ } return; }
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  // [stated] **이상한 주소(예: `//`)로 접속하면 주소 읽기가 실패해 서버가 꺼졌다**(재현함) → 그 연결만 끊는다
  let q;
  try { q = new URL(req.url || '/', 'http://x').searchParams; }
  catch { try { ws.close(1008, 'bad url'); } catch { /* 무시 */ } return; }

  // 본인 확인이 끝날 때까지 온 메시지는 모아 뒀다가 확인 뒤에 차례대로 처리한다
  const early = [];
  const hold = (raw, isBin) => { if (early.length < 64) early.push([raw, isBin]); };
  ws.on('message', hold);
  whoIs(q).catch(() => '').then(uid => {
    ws.off('message', hold);
    if (ws.readyState !== 1) return;            // 확인하는 사이 끊겼다
    try { start(uid); }
    catch (e){ bug('접속 처리')(e); try { ws.close(1011, 'error'); } catch { /* 무시 */ } return; }
    for (const [raw, isBin] of early) ws.emit('message', raw, isBin);
  });

  function start(uid){
  const sid = q.get('sid') || String(Math.random());
  // 닉네임. 길이를 서버에서도 자른다 (클라만 믿으면 안 된다)
  const nick = String(q.get('nick') || '').slice(0, 16);
  const mode = q.get('mode') || 'queue';      // queue | create | join
  const code = (q.get('code') || '').trim();
  const resume = q.get('resume') === '1';    // 끊겼다 자동으로 다시 붙는 경우에만 true
  let want = [2, 3, 4, 5, 6].includes(+q.get('n')) ? +q.get('n') : 2;   // 원하는 인원수
  let ffa = q.get('ffa') === '1';           // 개인전
  const soccer = q.get('soccer') === '1';   // 축구 미니게임
  const melee = q.get('melee') === '1';      // 칼전인가
  // 말이 안 되는 조합(팀전 3명, 총격전 개인전, 축구 6명)은 1대1 로 받는다
  if (!validMode(want, melee, ffa, soccer)){ want = 2; ffa = false; }
  const wantColor = q.has('color') ? +q.get('color') : -1;
  ws.nick = nick;      // 모든 경로(대기열·방·팀 로비)가 같이 쓴다
  // [stated] 새 앱은 **숫자로 묶은 틱 프레임**(`w=2`)과 **압축 스냅샷**(`z=1`, 앱이 풀 수 있을 때)을 받는다 (wire.js)
  ws.bin = q.get('w') === '2' || q.get('w') === '3';
  ws.z = ws.bin && q.get('z') === '1';
  // [stated] `w=3` = **묶음·띄엄띄엄 검사값을 읽는 새 앱** (2026-11-02). 옛 앱(`w=2`)은 예전 꼴 그대로 받는다
  ws.v3 = q.get('w') === '3';
  ws.uid = uid || '';   // 로그인 계정 — **서버가 증표로 확인한 값**. 점수는 이 값으로 저장
  // [stated] 친구 목록에 **접속 중인지 표시**한다. 소켓을 들고 있는 서버만 알 수 있다.
  // 같은 사람이 탭을 여러 개 열 수 있으므로 수를 세고, 0 이 되면 지운다.
  // **세는 순간 빼는 것도 건다** — 예전엔 빼는 처리가 맨 끝에 있어서, 없는 방 코드·강퇴·관전 꽉 참으로
  // 일찍 끝난 접속은 영영 안 빠졌다(친구 목록에 계속 '접속 중', 봇 대기가 4.5초 → 8초)
  if (ws.uid){
    online.set(ws.uid, (online.get(ws.uid) || 0) + 1);
    ws.once('close', () => {
      const n = (online.get(ws.uid) || 1) - 1;
      if (n > 0) online.set(ws.uid, n); else online.delete(ws.uid);
    });
  }
  ws.sid = sid;

  // 예약석 복귀는 '자동 재접속'일 때만. 사용자가 직접 매칭/방만들기를 눌렀는데
  // 옛 방으로 되돌리면, 아무도 없는 방에 혼자 들어가 상대를 영영 기다리게 된다
  const held = [...rooms.values()].find(r => r.holds(sid));
  if (held && !resume){
    const slot = held.seatOf(sid);
    if (slot >= 0) held.quit(slot);           // 새로 시작하겠다는 뜻이므로 옛 자리를 비운다
    else held.pending.delete(sid);
    console.log(`옛 자리 정리: room ${held.id} slot ${slot}`);
  }
  const back = resume ? held : null;
  // [stated] **빠른 매칭에서 오래 끊겼다 돌아오면 새 판에 넣지 않는다** (2026-11-01). 자리는 10초만 붙들어서
  // 그 뒤 '복귀' 로 붙으면 대기열로 떨어져, 앱은 옛 판 화면인데 서버에선 **새 판이 몰래 열렸다**(티켓도 깎인다).
  // 티켓 확인을 넣은 뒤로는 티켓 0장이면 거절 → 앱이 8초마다 다시 붙는 것을 끝없이 되풀이했다
  //  → 돌아갈 판이 없다고 알리고 끝낸다 (`seat`). 앱은 판 중이면 홈으로 + 알림, 결과 화면이면 조용히 끊는다
  if (resume && !back && mode === 'queue'){
    try { ws.send(JSON.stringify({ t: 'roomgone', why: 'seat' })); } catch { /* 무시 */ }
    try { ws.close(4410, 'seat gone'); } catch { /* 무시 */ }
    return;
  }
  if (back){
    ws.room = back;
    if (back.seatOf(sid) >= 0){
      back.join(ws, sid, undefined, wantColor, nick);   // 자리가 있으면 원래 슬롯으로
    } else {
      back.waitJoin(ws, sid, true);           // 팀 고르던 중이었으면 같은 방에서 다시 고른다
    }
    console.log(`복귀: room ${back.id} slot ${ws.slot ?? -1} sid ${sid.slice(0, 8)}`);
  } else if (mode === 'create'){
    // 친구방 만들기: 코드를 발급하고 상대가 들어올 때까지 혼자 기다린다
    const room = new Room(nextRoomId++, newCode(), want, melee, ffa, soccer);
    rooms.set(room.id, room);
    codes.set(room.code, room);
    room.hostSid = sid;          // [stated] **만든 사람이 방장** — 먼저 팀을 고른 사람이 아니라
    ws.room = room;
    if (want > 2 && !ffa){
      room.waitJoin(ws, sid);
    } else {
      room.join(ws, sid, undefined, wantColor, nick);   // 개인전은 팀이 없어 바로 앉는다
    }
    ws.send(JSON.stringify({ t: 'room', code: room.code, n: room.n, melee: room.melee, ffa: room.ffa }));
    console.log(`방 개설: ${room.code} ${room.n}인 (room ${room.id})`);
  } else if (mode === 'join'){
    const room = codes.get(code);
    if (!room){ ws.send(JSON.stringify({ t: 'joinfail', reason: 'notfound' })); ws.close(); return; }
    if (room.kicked.has(sid) || (ws.uid && room.kickedUid.has(ws.uid))){
      ws.send(JSON.stringify({ t: 'joinfail', reason: 'kicked' })); ws.close(); return;
    }
    ws.room = room;
    // [stated] **자리가 다 차면 관전으로 들어온다.** 조작 없이 보기만 한다.
    // [stated] **관전은 최대 10명** — 관전자 한 명당 서버가 매 틱 화면 데이터를 하나 더 보낸다
    if (room.full){
      if (room.watchers.size >= WATCH_MAX){
        ws.send(JSON.stringify({ t: 'joinfail', reason: 'watchFull' })); ws.close(); return;
      }
      room.watchers.add(ws);
      ws.slot = -1; ws.watching = true;
      ws.send(JSON.stringify({ t: 'watch', code: room.code, n: room.n,
                               melee: room.melee, ffa: room.ffa, soccer: room.soccer }));
      room.sendTo(ws, { t: 's', tick: room.server.s.tick, st: JSON.parse(JSON.stringify(room.server.s)) });
      // [stated] **관전자가 들어와도 방장 화면 목록이 그대로였다** — 방 상태를 안 보냈다
      room.sendRoom();
      console.log(`관전 입장: ${code} (room ${room.id}, ${room.watchers.size}명)`);
      // [stated] **여기서 `return` 하면 안 된다** (2026-11-01) — 예전엔 끝내 버려서 아래의 메시지·끊김 처리가
      // 안 걸렸다. 관전으로 들어온 사람은 자리가 나도 팀으로 못 옮기고, [나가기]도 서버에 안 닿았다
    } else if (room.n > 2 && !room.ffa){
      // 팀전(2대2·3대3)은 팀을 직접 고른다. 고를 때까지는 자리를 주지 않는다.
      // **개인전은 팀이 없으므로 바로 앉힌다** — 안 그러면 팀 로비에서 자리를 영영 못 받는다
      room.waitJoin(ws, sid);
    } else {
      room.join(ws, sid, undefined, wantColor, nick);
    }
    console.log(`방 입장: ${code} (room ${room.id})`);
  } else {
    // 같은 sid가 이미 대기 중이면 옛 소켓을 정리
    for (const q of waiting.values()){
      for (let i = q.length - 1; i >= 0; i--){
        if (q[i].sid === sid){ q[i].close(); q.splice(i, 1); }
      }
    }
    ws.room = null;
    const key = qkey(want, melee, ffa, soccer);   // 인원수·모드가 같은 사람끼리만 붙인다
    const enter = (pre = null) => {
      ws.qkey = key;
      ws.wantColor = wantColor;
      const q = queueOf(key);
      q.push(ws);
      ws.send(JSON.stringify({ t: 'queued', ahead: q.length - 1 }));
      // [stated] **점수가 가까운 사람끼리 붙인다.** 점수를 알아야 고를 수 있으므로 미리 읽어 둔다.
      // 못 읽어도 매칭은 진행한다 — 그때는 점수를 모르는 사람으로 보고 아무나와 붙는다
      // 티켓 확인(`canQueue`)이 점수를 같이 읽어 왔으면 그걸 쓴다 — 같은 문서를 또 읽지 않는다 (2026-11-02)
      if (pre && typeof pre.score === 'number') ws.qScore = pre.score;
      else if (ws.uid && store.isOn()){
        const kind = soccer ? 'soccer' : (melee ? 'melee' : 'gun');
        store.readPlayers([ws.uid]).then(m => {
          const v = m.get(ws.uid);
          if (v) ws.qScore = (v.score && v.score[kind]);
          pairUp(key);
        }).catch(e => { bug('매칭 점수 읽기')(e); pairUp(key); });
      }
      pairUp(key);
      // [stated] **5초 안에 상대가 잡히게 한다.** 사람이 모자라면 빈 자리를 AI 로 채운다
      ws.botAt = Date.now() + BOT_FILL_MS;
    };
    // [stated] **빠른 매칭은 서버가 티켓을 보고 들여보낸다** (2026-11-01). 예전엔 앱 화면만 막아서, 고친 앱은
    // 티켓 0장으로도 판을 열었다(판이 시작된 뒤 깎으려다 없으면 그냥 넘어갔다).
    //  - 계정이 확인 안 된 접속도 막는다 — 안 그러면 증표를 빼고 붙어서 티켓 확인을 건너뛴다
    //    (검사용 가짜 저장소·저장소가 꺼진 서버는 예전처럼 들인다)
    //  - 티켓을 못 읽으면(저장소 오류) 막지 않는다 — 우리 쪽 문제로 정상 사용자를 막지 않게
    const refuse = why => {
      try { ws.send(JSON.stringify({ t: 'noticket', why })); } catch { /* 무시 */ }
      try { ws.close(4402, 'no ticket'); } catch { /* 무시 */ }
    };
    ws.qSoc = !!soccer; ws.qFfa = !soccer && !!ffa;   // 무슨 티켓을 쓸 자리인가 (`heldOf`)
    if (!store.isOn()) enter();
    else if (!ws.uid) (store.isFake() ? enter() : refuse('login'));
    else {
      // 이 계정이 다른 소켓(다른 기기)에서 아직 안 낸 자리만큼 빼고 본다 — 확인을 **시작하기 전에** 세고,
      // 확인하는 동안 이 소켓도 '확인 중' 으로 세어 다른 기기가 같은 틈에 들어오지 못하게 한다
      const held = heldOf(ws.uid, ws);
      checking.add(ws);
      store.canQueue(ws.uid, { ffa, soccer, kind: soccer ? 'soccer' : (melee ? 'melee' : 'gun'), held })
        .catch(() => ({ ok: true }))
        .then(r => {
          checking.delete(ws);
          if (ws.readyState !== 1) return;          // 확인하는 사이 나갔다
          if (r && !r.ok) refuse(r.why || 'noTicket'); else enter(r);
        });
    }
  }

  // [stated] **메시지 하나 처리하다 난 오류는 그 메시지(그 방)에서 끝낸다** — 서버 전체를 끄지 않는다
  ws.on('message', (raw, isBin) => {
    try { onMessage(raw, isBin); }
    catch (e){
      const room = ws.room;
      if (room && rooms.get(room.id) === room) room.fail('메시지 처리', e);   // 방 상태가 반쯤 바뀌었을 수 있다
      else bug('메시지 처리')(e);
    }
  });
  const onMessage = (raw, isBin) => {
    let m, ms = null;
    try {
      // 새 앱은 조작 입력을 숫자로 묶어 보낸다 (wire.js). 나머지는 글자(JSON)
      if (isBin){
        const u8 = new Uint8Array(raw.buffer, raw.byteOffset, raw.length);
        if (raw[0] === W_INS) ms = decodeIns(u8);
        else if (raw[0] === W_IN) m = decodeIn(u8);
        else return;
      }
      else m = JSON.parse(raw);
    } catch { return; }
    // 입력 여러 틱 묶음 — 다 풀린 뒤에 하나씩 (반쯤 깨진 묶음은 통째로 버린다)
    if (ms){ for (const x of ms) onMsg(x); return; }
    onMsg(m);
  };
  const onMsg = m0 => {
    let m = m0;
    // [stated] **객체가 아닌 것(`null`·숫자·글자·배열)은 버린다** — 예전엔 `null` 한 줄에 서버가 꺼졌다(재현함)
    if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.t !== 'string') return;
    // [stated] **스냅샷은 앱이 필요할 때 달라고 한다** (어긋남·화면 복귀·많이 밀림) — 0.25초에 한 번까지
    if (m.t === 'snap'){
      const now = Date.now();
      if (!ws.room || now - (ws.snapAt || 0) < 250) return;
      ws.snapAt = now;
      const st = ws.room.server.s;
      ws.room.sendTo(ws, { t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
      return;
    }
    // **매칭 중에 오는 왕복 측정용 ping.** 자리에 앉기 전에도 바로 답한다 —
    // 그래야 클라가 시작 전에 지연을 알고, 시작하자마자 렉이 안 걸린다
    if (m.t === 'p' && m.pre){
      try { ws.send(JSON.stringify({ t: 'p', id: m.id })); } catch { /* 무시 */ }
      return;
    }
    // [stated] **로비에서는 1대1도 팀을 옮긴다.** 예전엔 `n > 2` 라 1대1 방에서 아무것도 안 먹었다
    if (m.t === 'team' && ws.room){
      const room = ws.room, team = m.team === 1 ? 1 : 0;
      // [stated] **잘못 눌렀으면 되돌릴 수 있어야 한다.** 같은 팀을 다시 누르면 자리를 비운다
      // [stated] **관전에서 팀으로 돌아올 수 있어야 한다** — 예전엔 나오는 길이 없어 묶였다
      if (!m.watch && ws.watching && room.server.s.phase === PH_READY){
        const team = m.team === 1 ? 1 : 0;
        const dst = room.freeSeatIn(team);
        if (dst < 0){ ws.send(JSON.stringify({ t: 'teamfull', team })); return; }
        room.watchers.delete(ws);
        ws.watching = false;
        const seat = room.seats[dst];
        seat.sid = ws.sid; seat.ws = ws; seat.uid = ws.uid || ''; seat.bot = false; seat.goneAt = 0;
        ws.slot = dst;
        const st0 = room.server.s;
        if (Array.isArray(st0.nick)) st0.nick[dst] = ws.nick || '';
        if (Array.isArray(st0.color) && Number.isInteger(m.color) && m.color >= 0) st0.color[dst] = m.color;
        ws.send(JSON.stringify({ t: 'hello', pid: dst, room: room.id, n: room.n,
          melee: room.melee, ffa: room.ffa, soccer: room.soccer, back: true, ver: PROTO_VER, ...CAPS }));
        room.send({ t: 's', tick: st0.tick, st: JSON.parse(JSON.stringify(st0)) });
        room.ensureHost(); room.sendLobby(); room.sendRoom();
        console.log(`관전 → 팀 ${team} (slot ${dst})`);
        return;
      }
      // [stated] **관전하기** — 자리를 비우고 관전자 목록에 들어간다
      if (m.watch && room.server.s.phase === PH_READY){
        if (ws.slot >= 0){
          const slot = ws.slot, seat = room.seats[slot];
          room.pending.delete(seat.sid);
          seat.sid = null; seat.ws = null; seat.bot = false; seat.uid = ''; seat.goneAt = 0;
          ws.slot = -1;
          room.send({ t: 'peer', slot, state: 'left' });
        }
        const i = room.waitingList.indexOf(ws);
        if (i >= 0) room.waitingList.splice(i, 1);
        ws.watching = true;
        room.watchers.add(ws);
        ws.send(JSON.stringify({ t: 'watch', code: room.code, n: room.n,
                                 melee: room.melee, ffa: room.ffa, soccer: room.soccer }));
        room.sendLobby(); room.sendRoom();
        console.log(`관전으로: room ${room.id}`);
        return;
      }
      if (ws.slot >= 0 && m.undo && room.server.s.phase === PH_READY){
        // **`quit()` 을 쓰면 안 된다** — 축구에서는 나간 자리를 AI 가 이어받는다.
        // 아직 시작도 안 한 팀 고르기 단계에서는 자리만 비우면 된다
        const slot = ws.slot;
        const seat = room.seats[slot];
        room.pending.delete(seat.sid);
        seat.sid = null; seat.ws = null; seat.bot = false; seat.uid = '';
        ws.slot = -1;
        if (!room.waitingList.includes(ws)) room.waitingList.push(ws);
        room.send({ t: 'peer', slot, state: 'left' });
        room.sendLobby(); room.sendRoom();
        console.log(`팀 취소: room ${room.id} slot ${slot}`);
        return;
      }
      // [stated] **이미 앉아 있어도 다른 팀으로 옮길 수 있어야 한다.**
      // 예전엔 자리가 없을 때만 앉혀서, 로비에서 [이동] 을 눌러도 아무 일도 안 났다
      // [stated] **관전에서 팀으로 못 돌아왔다** — 자리에 앉아도 관전자 목록에 남아 있었다.
      // 팀을 고르는 순간 관전을 푼다
      if (ws.watching){
        room.watchers.delete(ws);
        ws.watching = false;
      }
      if (ws.slot >= 0 && room.server.s.phase === PH_READY){
        room.arena();                                // 팀 판정은 이 방 기준으로
        const cur = teamOf(ws.slot, room.n);
        if (cur === team) return;                    // 같은 팀이면 할 일 없음
        const dst = room.freeSeatIn(team);
        if (dst < 0){ ws.send(JSON.stringify({ t: 'teamfull', team })); return; }
        const from = room.seats[ws.slot], to = room.seats[dst];
        const st0 = room.server.s;
        to.sid = from.sid; to.ws = ws; to.uid = from.uid; to.bot = false; to.goneAt = 0;
        from.sid = null; from.ws = null; from.uid = ''; from.bot = false; from.goneAt = 0;
        // 닉네임·색도 같이 옮긴다 (자리마다 붙어 있다)
        if (Array.isArray(st0.nick)){ st0.nick[dst] = st0.nick[ws.slot] || ''; st0.nick[ws.slot] = ''; }
        if (Array.isArray(st0.color)){ st0.color[dst] = st0.color[ws.slot] | 0; }
        ws.slot = dst;
        ws.send(JSON.stringify({ t: 'hello', pid: dst, room: room.id, n: room.n,
          melee: room.melee, ffa: room.ffa, soccer: room.soccer, back: true, ver: PROTO_VER, ...CAPS }));
        room.send({ t: 's', tick: st0.tick, st: JSON.parse(JSON.stringify(st0)) });
        room.sendLobby(); room.sendRoom();
        console.log(`팀 이동: room ${room.id} ${cur} → ${team} (slot ${dst})`);
        return;
      }
      if (ws.slot === undefined || ws.slot < 0){
        const seat = room.freeSeatIn(team);
        if (seat < 0){ ws.send(JSON.stringify({ t: 'teamfull', team })); return; }
        // 색은 겹치면 안 된다. 원하는 색이 이미 쓰이면 남은 색을 준다
        let color = Number.isInteger(m.color) ? m.color : room.freeColor();
        // **`> 3` 으로 박아두면 보라·검정이 통째로 무시된다.** 접속 경로는 고쳤는데
        // 팀 선택 경로에 같은 코드가 하나 더 남아 있었다 (색은 6개다)
        if (color < 0 || color >= COLOR_COUNT || room.colorTaken(color)){
          if (Number.isInteger(m.color)) ws.send(JSON.stringify({ t: 'colortaken', color: m.color }));
          color = room.freeColor();
        }
        const i = room.waitingList.indexOf(ws);
        if (i >= 0) room.waitingList.splice(i, 1);
        room.join(ws, ws.sid, team, undefined, ws.nick);
        room.server.s.color[ws.slot] = color;
        // 색은 시뮬 상태에 들어 있으므로, 바뀐 상태를 전원에게 다시 알린다
        room.send({ t: 's', tick: room.server.s.tick, st: JSON.parse(JSON.stringify(room.server.s)) });
        console.log(`팀 선택: room ${room.id} slot ${ws.slot} (팀 ${team}, 색 ${color})`);
      }
      return;
    }
    // [stated] **판이 끝나면 방으로 돌아온다.** 방장이 누르면 같은 사람들로 새 판
    // [stated] **방장이 종목을 바꾼다** (인원수는 그대로)
    // [stated] **방 전용 명령은 친구방(코드가 있는 방)에서만 먹는다** (2026-11-01). 빠른 매칭 방에 이 명령으로
    // 새 판을 열면(다시 하기·시작·종목 바꾸기) 티켓 없이 계속 할 수 있었다(고친 앱).
    // 앱은 빠른 매칭에서 이 명령들을 보내지 않는다 — 빠른 매칭의 다시 하기는 **새로 찾기**다
    if (ROOM_ONLY.has(m.t) && ws.room && !ws.room.code) return;
    if (m.t === 'mode' && ws.room){
      const room = ws.room;
      room.ensureHost();
      if (ws.sid !== room.hostSid){ ws.send(JSON.stringify({ t: 'nothost' })); return; }
      if (!room.setMode(m)) ws.send(JSON.stringify({ t: 'nomode' }));
      return;
    }
    // [stated] **방장이 강퇴한다** — 방장인지는 서버가 본다 (클라 말을 믿지 않는다)
    // [stated] **관전자도 강퇴한다**
    if (m.t === 'kickWatch' && ws.room){
      const room = ws.room;
      room.ensureHost();
      if (ws.sid !== room.hostSid){ ws.send(JSON.stringify({ t: 'nothost' })); return; }
      if (room.kickWatcher(m.wid)) console.log(`관전 강퇴: room ${room.id} wid ${m.wid | 0}`);
      return;
    }
    if (m.t === 'kick' && ws.room){
      const room = ws.room;
      room.ensureHost();
      if (ws.sid !== room.hostSid){ ws.send(JSON.stringify({ t: 'nothost' })); return; }
      const slot = m.slot | 0;
      if (room.kick(slot)) console.log(`강퇴: room ${room.id} slot ${slot}`);
      return;
    }
    // [stated] **방장이 판을 시작한다** — 자리가 다 차야 한다
    if (m.t === 'start' && ws.room){
      const room = ws.room;
      room.ensureHost();
      if (ws.sid !== room.hostSid) return;
      if (!room.full) return;
      const st = room.server.s;
      if (st.phase !== PH_READY) return;
      for (const x of room.seats) if (x.ws) x.ws.seen = false;
      for (const x of room.seats) x.gone = null;
      room.live = true;                   // 이제부터 나가면 판을 나가는 것이다
      st.hold = true;                     // 전원이 화면에 들어오면 그때부터 센다
      room.send({ t: 'go' });             // 모두 게임 화면으로
      room.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
      return;
    }
    // **검사 전용** — 판을 바로 끝낸다. `E2E_DEBUG=1` 로 띄운 서버에서만 먹는다 (Render 에는 없다).
    // "한 판 뒤 방으로 돌아와서" 를 검사하려면 판이 끝나야 하는데, 끝까지 치르면 너무 오래 걸린다
    if (m.t === '__end' && ws.room && process.env.E2E_DEBUG === '1'){
      // **시계를 1틱만 남긴다** — 판이 시뮬에서 정상적으로 끝나 클라도 똑같이 따라온다.
      // (상태를 직접 바꿔 스냅샷만 보내면 클라가 채택하지 않아 결과 화면이 안 떴다)
      const st = ws.room.server.s;
      if (st.phase === PH_READY){ st.rdy = 1; }
      // `win` 을 주면 **그 팀이 이기게** 상대 체력을 0 으로 (시계만 줄이면 무승부라 점수가 안 움직인다)
      if (typeof m.win === 'number'){
        ws.room.arena();
        const wt = teamOf(m.win | 0, st.n);
        for (let i = 0; i < st.n; i++) if (teamOf(i, st.n) !== wt) st.p[i].hp = 0;
      } else {
        // `hp` 를 주면 자리마다 그 체력으로 두고 **시간 만료**로 끝낸다 — 개인전 시간 만료 승자 검사용 (2026-10-21).
        // 상태를 직접 바꿨으니 스냅샷을 보내 클라도 같은 값에서 끝나게 한다
        if (Array.isArray(m.hp)){
          m.hp.forEach((v, i) => { if (st.p[i]) st.p[i].hp = v | 0; });
          if (Array.isArray(m.dealt)) st.dealt = st.p.map((_, i) => +m.dealt[i] || 0);
        }
        st.clock = 1;
        if (Array.isArray(m.hp)) ws.room.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
      }
      return;
    }
    // **검사 전용** — 저장된 점수를 돌려준다. `E2E_DEBUG=1` 일 때만
    // **검사 전용** — 처리 못 한 오류를 일부러 낸다 (장애 알림이 꺼지기 전에 오는지 본다). Render 에는 E2E_DEBUG 가 없다
    if (m.t === '__crash' && process.env.E2E_DEBUG === '1'){ setImmediate(() => { throw new Error('검사용 충돌'); }); return; }
    // **검사 전용** — 방 하나에서 오류를 일부러 낸다: 그 방만 닫히고 서버·다른 방은 그대로인지 본다.
    // `tick: 1` 이면 판 진행(틱) 도중에, 아니면 메시지 처리 도중에 낸다. `E2E_DEBUG=1` 일 때만
    if (m.t === '__roomfail' && ws.room && process.env.E2E_DEBUG === '1'){
      if (m.tick) { ws.room.boom = true; return; }
      throw new Error('검사용 방 오류 (메시지)');
    }
    if (m.t === '__score' && process.env.E2E_DEBUG === '1'){
      ws.send(JSON.stringify({ t: '__score', uid: m.uid, v: store.fakeGet(m.uid) }));
      return;
    }
    // **검사 전용** — 선수를 정한 자리에 세운다(공 주인까지). `E2E_DEBUG=1` 일 때만
    if (m.t === '__place' && ws.room && process.env.E2E_DEBUG === '1'){
      const st = ws.room.server.s;
      for (const q of (m.at || [])){
        const pl = st.p[q.slot | 0]; if (!pl) continue;
        pl.x = Math.round(q.x * 256); pl.y = Math.round(q.y * 256);
        if (typeof q.face === 'number') pl.face = q.face;
      }
      if (typeof m.owner === 'number'){ st.ballOwner = m.owner; st.freeT = 0; }
      ws.room.send({ t: 's', tick: st.tick, st: JSON.parse(JSON.stringify(st)) });
      return;
    }
    // [stated] **누구든 결과 화면에서 [방으로]** — 판 끝난 방을 로비로 되돌린다 (한 번만 먹는다)
    if (m.t === 'toroom' && ws.room){ ws.room.toLobby(); return; }
    // [stated] **다시 하기는 묻고 시작한다** — 신청하면 나머지에게 "OO님이 신청했습니다" 가 뜬다.
    // 전원이 수락하면 새 판, 한 명이라도 거절하면 **모두 로비로**
    if (m.t === 'againAsk' && ws.room){
      const room = ws.room;
      if (room.server.s.phase !== PH_OVER) return;
      room.againBy = ws.slot;
      room.againOk = new Set([ws.slot]);                  // 신청한 사람은 수락한 셈
      const nick = (room.server.s.nick && room.server.s.nick[ws.slot]) || '';
      for (const st2 of room.seats)
        if (st2.ws && st2.ws !== ws && st2.ws.readyState === 1)
          st2.ws.send(JSON.stringify({ t: 'againAsk', from: nick, by: ws.slot }));
      return;
    }
    if (m.t === 'againOk' && ws.room){
      const room = ws.room;
      if (room.againBy == null) return;
      room.againOk.add(ws.slot);
      const need = room.seats.filter(x => x.ws && x.ws.readyState === 1 && !x.bot).map(x => x.ws.slot);
      if (need.every(sl => room.againOk.has(sl))){        // 전원 수락 → 새 판
        room.againBy = null; room.againOk = null;
        room.again();
      }
      return;
    }
    if (m.t === 'againNo' && ws.room){
      const room = ws.room;
      room.againBy = null; room.againOk = null;
      room.send({ t: 'againNo' });                        // 모두 로비로
      room.toLobby();
      return;
    }
    if (m.t === 'again' && ws.room){
      const room = ws.room;
      room.ensureHost();
      if (ws.sid !== room.hostSid){ ws.send(JSON.stringify({ t: 'nothost' })); return; }
      if (!room.again()) ws.send(JSON.stringify({ t: 'notover' }));
      return;
    }
    if (m.t === 'bye'){
      if (ws.room) ws.room.dropAgainAsk();
      // 관전자는 자리가 없으므로 목록에서만 뺀다
      if (ws.room && ws.watching){ ws.room.watchers.delete(ws); ws.close(); return; }
      if (ws.room && ws.slot >= 0) ws.room.quit(ws.slot);
      else if (ws.room){ const i = ws.room.waitingList.indexOf(ws); if (i >= 0) ws.room.waitingList.splice(i, 1); ws.room.sendLobby(); ws.room.sendRoom(); }
      // **대기열은 모드별 목록(Map)이다.** 예전엔 `waiting.indexOf` 를 불러 예외가 났고,
      // 메시지 처리에 try 가 없어 **서버가 통째로 죽을 수 있었다** (대기 중 'bye' 를 보내면)
      else { const q = ws.qkey ? queueOf(ws.qkey) : null; const i = q ? q.indexOf(ws) : -1; if (i >= 0) q.splice(i, 1); }
      ws.close();
      return;
    }
    // [stated] **VS 화면이 떴다** — 이때 티켓을 깎는다. 그 전에 나가면 안 깎는다
    if (m.t === 'vsSeen'){
      if (ws.room && ws.slot >= 0) ws.room.charge(ws.slot);
      return;
    }
    if (!ws.room || ws.slot === undefined || ws.slot < 0) return;   // 자리가 없으면 입력은 버린다
    // pid는 절대 클라이언트 말을 믿지 않는다 (남의 캐릭터를 조작할 수 있으므로)
    m.pid = ws.slot;
    // [stated] **전원이 게임 화면에 들어올 때까지 준비 시간을 세지 않는다.**
    // 입력이 오기 시작했다 = 그 사람이 게임 화면에 있다는 뜻이다.
    // 서버는 방이 차는 순간부터 셌는데 사용자는 VS 화면 3초 뒤에 들어와,
    // 10 이 아니라 7 부터 보였다
    // 게임 화면에 들어왔다 = VS 화면을 봤거나 건너뛰었다 → 티켓 (이미 깎였으면 그대로)
    if (m.t === 'in' && !ws.seen){ ws.seen = true; ws.room.checkHold(); ws.room.charge(ws.slot); }
    // [stated] **앱이 보낸 설정값(`cfg`)은 받지 않는다** (2026-11-01) — 예전엔 그대로 판 상태에 덮어써서
    // `{over:true, winner:1}` 한 줄로 그 판을 이긴 것으로 만들 수 있었다(재현함). 이동 상한·총알 속도·발사 간격은
    // 서버가 같은 코드(`newState`)로 이미 정해 두었고, 판마다 앱에 내려보낸다
    if (m.t === 'cfg') return;
    if (m.t === 'rtt'){
      const r = Number(m.rtt);
      if (!Number.isFinite(r) || r < 0) return;
      m = { t: 'rtt', pid: ws.slot, rtt: Math.min(r, 5000) };
    } else if (m.t === 'in'){
      m = cleanIn(m, ws.room.server.s);
      if (!m) return;
    }
    ws.room.server.onMsg(m);
  };

  ws.on('close', () => {
    try { onClose(); }
    catch (e){
      const room = ws.room;
      if (room && rooms.get(room.id) === room) room.fail('끊김 처리', e); else bug('끊김 처리')(e);
    }
  });
  const onClose = () => {
    // [stated] **다시 하기 신청 중에 상대가 끊기면** 신청한 사람이 계속 기다린다 → 거절로 친다
    if (ws.room && !ws.watching) ws.room.dropAgainAsk();
    if (ws.room && ws.watching) ws.room.watchers.delete(ws);
    // ('접속 중' 수 빼기는 세는 순간 같이 걸었다 — 위 `online`)
    const q = ws.qkey ? queueOf(ws.qkey) : null;
    const i = q ? q.indexOf(ws) : -1;
    if (i >= 0){ q.splice(i, 1); return; }
    if (ws.room && (ws.slot === undefined || ws.slot < 0)){
      const j = ws.room.waitingList.indexOf(ws);
      if (j >= 0) ws.room.waitingList.splice(j, 1);
      // 팀 고르는 중에 끊긴 것. 자리는 없지만 sid는 유예 시간 동안 지켜서
      // 다시 붙으면 같은 방으로 돌아오게 한다 (방장이면 방이 통째로 흩어진다)
      if (ws.room.pending.has(ws.sid)) ws.room.pending.set(ws.sid, Date.now());
      ws.room.sendLobby(); ws.room.sendRoom();
      return;
    }
    const room = ws.room;
    // [stated] **자리가 없어졌을 수 있다** — 나간 사람의 끊김 신호는 30초까지 늦게 오는데, 그사이 방장이
    // 인원을 줄이면 `seats[3]` 이 없어 서버가 꺼졌다. 자리가 있고 그 자리 주인이 이 소켓일 때만
    if (room && room.seats[ws.slot] && room.seats[ws.slot].ws === ws){
      room.leave(ws.slot);
      console.log(`끊김: room ${room.id} slot ${ws.slot} (${GRACE_MS / 1000}초 대기)`);
    }
  };
  }   // start
});

// 모든 방을 한 타이머로 굴린다. 방마다 setInterval을 두면 방이 늘수록 흔들린다
setInterval(() => {
  const now = performance.now(), wall = Date.now();
  if (lastTickAt){
    const late = Math.max(0, (now - lastTickAt) - TICK_MS);
    tickLate = Math.max(late, tickLate * 0.98);           // 서서히 잦아드는 최댓값
    if (late > tickWorst) tickWorst = late;
    tickSeen++;
  }
  lastTickAt = now;
  for (const [id, room] of rooms){
    // [stated] **방 하나에서 난 오류는 그 방만 닫는다** — 예전엔 처리 못 한 오류 하나가 서버를 꺼서
    // 그 순간 모든 판이 끊겼다 (`Room.fail`)
    try {
      room.sweep(wall);
      // [stated] **연결된 사람이 하나도 없을 때부터 30초 뒤에 지운다** (2026-11-01).
      // 예전엔 '앉은 사람이 나갈 때' 만 시계를 걸어서 ① 팀을 안 고르고 나간 방은 영영 안 지워져 계속 돌았고
      // ② 팀 고르는 중·관전 중인 사람이 남아 있어도 마지막으로 앉은 사람이 나가면 30초 뒤 방이 사라졌다
      if (room.occupied()) room.emptyAt = 0;
      else if (!room.emptyAt) room.emptyAt = wall;
      if (room.emptyAt && wall - room.emptyAt > EMPTY_ROOM_TTL){
        room.dispose();
        rooms.delete(id);
        console.log(`방 정리: ${id}`);
        continue;
      }
      if (room.boom) throw new Error('검사용 방 오류 (틱)');   // 검사 전용 (`__roomfail`)
      room.arena();           // 봇 AI 가 시뮬보다 먼저 팀을 본다 — 이 방 기준으로 맞춰 둔다
      room.server.ckEvery = room.allV3() ? CK_EVERY : 1;   // 옛 앱이 있으면 매 틱 검사값
      room.server.update(now);
      room.flushFrames();     // 묶음이 덜 찼어도 오래 붙들지 않는다
      room.prime();           // 전투가 시작되면 점수를 한 번 읽어둔다
      room.settle();          // 판이 끝났으면 점수를 쓴다 (한 번만)
      // 판이 끝난 순간 **방장이 누구인지 알린다** — 결과 화면에서 다시 시작 버튼을 그린다
      if (room.server.s.phase === PH_OVER && !room.toldHost){ room.toldHost = true; room.overAt = Date.now(); room.sendHost(); }
      if (room.server.s.phase !== PH_OVER) room.toldHost = false;
    } catch (e){ room.fail('판 진행', e); }
  }
}, TICK_MS);

// 끊긴 소켓 정리 (모바일은 연결이 조용히 죽는 경우가 많다)
// [stated] 5초 안에 상대가 잡히게. 대기열을 훑어 오래 기다린 사람이 있으면 봇으로 채운다
setInterval(() => {
  // **`pairUp` 도 여기서 다시 시도해야 한다.** 예전엔 사람이 대기열에 들어올 때만
  // 불렀는데, 서버가 아직 안 데워져 그때 걸러지면 **다시 부르는 곳이 없어서**
  // 둘이 이미 기다리고 있어도 봇 채우기 시각(6.5초)까지 안 붙었다
  for (const key of [...waiting.keys()]){
    try { pairUp(key); fillWithBots(key); }
    catch (e){ bug('매칭')(e); }      // 서버를 끄지 않는다 — 다음 0.15초에 다시 본다
  }
}, 150);   // 0.5초마다 보면 그만큼 늦어져 7초를 넘긴다

setInterval(() => {
  // 오래 안 보인 '켜 둔 사람' 기록은 지운다 (계속 쌓이지 않게)
  const old = Date.now() - SEEN_MS;
  for (const [u, t] of seen) if (t < old) seen.delete(u);
  for (const ws of wss.clients){
    if (!ws.isAlive){ ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15_000);

export { rooms, wss };
