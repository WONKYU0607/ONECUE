import { WsTransport } from '../game/net.js';
import { SELF } from '../game/config.js';
import { verGap } from '../state/update.js';
import { getNick } from '../state/profile.js';
import { t } from '../i18n/index.js';
// **firebase를 직접 부르면 안 된다.** 그러면 게임 본체에 SDK가 딸려 들어와
// 첫 로딩이 gzip 90KB → 258KB가 된다. 로그인이 끝나면 sync가 여기에 값을 넣어준다
let myUid = '';
export const setUid = v => { myUid = String(v || ''); };
const getUid = () => myUid;
// [stated] **게임 소켓도 로그인 증표를 같이 보낸다** (2026-11-01) — 서버는 이제 주소의 uid 를 믿지 않고
// 이 증표로 계정을 확인한다. 증표를 꺼내는 함수도 sync 가 넣어 준다(여기서 firebase 를 부르지 않으려고)
let tokOf = async () => '';
export const setTokenSource = fn => { tokOf = typeof fn === 'function' ? fn : (async () => ''); };
/** 증표를 받아 온다. **늦으면(3초) 증표 없이 간다** — 계정 없는 판이 될 뿐 판은 열린다 */
const freshTok = () => Promise.race([
  Promise.resolve().then(() => tokOf()).then(v => String(v || '')).catch(() => ''),
  // 증표가 만료돼(앱을 1시간 넘게 쉬었다 켬) 새로 받아야 할 때 느린 망에서 3초를 넘길 수 있다 —
  // 빈 증표로 붙으면 서버가 빠른 매칭을 '로그인 확인 안 됨' 으로 거절하므로 넉넉히 기다린다
  new Promise(r => setTimeout(() => r(''), 8000))
]);

// [stated] 버전이 다를 때 **사용자 말로** 알린다 (예전엔 "서버 재배포 필요" 같은 개발자 문구였다).
// `code` 로 화면이 [업데이트] 버튼을 붙일지 정한다
function verError(serverVer){
  const gap = verGap(serverVer);
  const e = new Error(t(gap === 'update' ? 'err.update' : 'err.serverOld'));
  e.code = gap;
  return e;
}

// 서버 연결은 화면 전환보다 오래 살아야 한다 (매칭 화면 -> 게임 화면).
// 그래서 React 밖 모듈에 두고, 게임을 나갈 때만 끊는다.
const BASE = (import.meta.env && import.meta.env.VITE_SERVER_URL) || 'ws://localhost:8080';
const HTTP_URL = BASE.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');

const TRIES = 8;          // 무료 서버가 깨어나는 데 50초 이상 걸린다
const GAP_MS = 4000;
const SID_KEY = 'duel.sid';

let conn = null;          // { transport, slot, room }
let pending = null;       // 매칭 중인 연결 (팀 선택용)
// [stated] **빠른 매칭을 취소했는데 뒤에서 계속 찾고 있었다.** `disconnect()` 가 `conn`(접속이 끝난 연결)만
// 끊어서, 아직 찾는 중인 연결(`pending`)은 대기열에 그대로 남았다 → 4.5초 뒤 서버가 봇을 채워 판을 열고,
// 그 판이 끝난 연결을 `conn` 자리에 올려놓았다. 그다음 친구 대전 방을 만들면 방 화면에 **그 봇 판의 상대가 떴다.**
// → 접속 시도마다 번호를 붙이고, **끊으면 번호를 올려** 옛 시도가 무엇을 받든 버리게 한다
let gen = 0;

export const serverUrl = BASE;
export function getConnection(){ return conn; }
// 화면에 띄울 방 번호·슬롯 (둘이 같은 방인지 눈으로 확인하기 위함)
export function getRoomInfo(){ return conn ? { room: conn.room, slot: conn.slot } : null; }

// 재접속할 때 "누구였는지" 알려면 세션 id가 필요하다. 없으면 남이 내 자리를 채간다
export function getSid(){
  try {
    let sid = localStorage.getItem(SID_KEY);
    if (!sid){
      sid = (crypto.randomUUID?.() || String(Math.random()).slice(2) + Date.now());
      localStorage.setItem(SID_KEY, sid);
    }
    // 탭마다 다른 사람으로 취급해야 한 컴퓨터에서 여러 명으로 테스트할 수 있다.
    // 탭 안에서는 유지되므로 새로고침 후 재접속은 그대로 된다
    let tab = sessionStorage.getItem(SID_KEY + '.tab');
    if (!tab){
      tab = String(Math.random()).slice(2, 8);
      sessionStorage.setItem(SID_KEY + '.tab', tab);
    }
    return sid + '-' + tab;
  } catch {
    return String(Math.random()).slice(2) + Date.now();   // 저장소가 막힌 환경
  }
}

// **닉네임도 같이 보낸다.** 게임 중 상대 이름은 서버가 뿌려야 한다 —
// 저장소(Firebase)를 조회해서는 상대가 누군지 알 수도, 실시간으로 받을 수도 없다
const wsUrl = (mode = 'queue', code = '', resume = false, n = 2, melee = false, ffa = false, color = -1, soccer = false, tok = '') =>
  BASE + '?sid=' + encodeURIComponent(getSid()) +
  '&nick=' + encodeURIComponent(getNick()) +
  // 점수는 **서버가** 이 계정으로 쓴다. 클라가 쓰면 자기 점수를 자기가 올릴 수 있다.
  // 계정은 **증표(`tok`)로 서버가 확인한다** — `uid` 는 검사용 서버만 본다
  (getUid() ? '&uid=' + encodeURIComponent(getUid()) : '') +
  (tok ? '&tok=' + encodeURIComponent(tok) : '') +
  '&mode=' + mode + (code ? '&code=' + encodeURIComponent(code) : '') +
  (n !== 2 ? '&n=' + n : '') + (melee ? '&melee=1' : '') + (ffa ? '&ffa=1' : '') +
  (soccer ? '&soccer=1' : '') +
  (color >= 0 ? '&color=' + color : '') + (resume ? '&resume=1' : '') + WIRE;
// [stated] **판 도중 메시지를 숫자로 묶어 받는다** (2026-10-19 보내는 양·서버 CPU 줄이기, `wire.js`).
// 스냅샷 압축은 브라우저가 풀 수 있을 때만(`DecompressionStream`) 받는다 — 못 풀면 서버가 글자로 보낸다
// [stated] `w=3` (2026-11-02) — 틱 프레임 **묶음**과 **몇 틱마다 오는 검사값**을 읽는다. 옛 서버는 `w=3` 을 몰라 글자(JSON)로 보내는데
// 그것도 읽으므로 서버를 먼저 올리든 앱을 먼저 올리든 붙는다
const WIRE = '&w=3' + (typeof DecompressionStream === 'function' ? '&z=1' : '');

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 잠든 서버는 HTTP 요청으로도 깨어난다. 소켓보다 먼저 두드려 둔다.
// 시간 제한이 없으면 잠든 서버가 요청을 붙잡고 있는 동안 화면이 멈춘 것처럼 보인다.
// **서버가 깨어난 순간을 다른 화면도 알아야 한다.**
// 순위표가 잠든 서버에 대고 헛되이 두드리는 대신 여기서 알려주면 한 번에 받는다
const wakeWaiters = [];
let awake = false;
/** 서버가 깨면 한 번 불린다. 이미 깨어 있으면 즉시 부른다.
 *  **그만 듣겠다는 함수를 돌려준다** — 화면이 사라진 뒤에도 남아 있으면 안 된다 */
export function onServerAwake(fn){
  if (awake){ try { fn(); } catch { /* 무시 */ } return () => {}; }
  wakeWaiters.push(fn);
  return () => {
    const i = wakeWaiters.indexOf(fn);
    if (i >= 0) wakeWaiters.splice(i, 1);
  };
}
function markAwake(){
  if (awake) return;
  awake = true;
  const list = wakeWaiters.splice(0);
  for (const fn of list){ try { fn(); } catch { /* 무시 */ } }
}

export async function wakeServer(timeoutMs = 9000){
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(HTTP_URL + '/health', { cache: 'no-store', signal: ac.signal });
    if (!res.ok) return null;
    const j = await res.json();
    markAwake();                       // 이제 순위표가 받아도 된다
    return j;
  } catch {
    return null;                     // 실패해도 소켓 쪽에서 다시 시도한다
  } finally {
    clearTimeout(timer);
  }
}

// [stated] **앱을 켜는 순간 뒤에서 깨운다.** 예전엔 PVP 를 눌러야 깨우기가 시작돼서,
// 그 전까지 홈은 코인·등수를 못 받고 그대로 굳어 있었다.
// 화면을 막지 않는다 — 깨어나면 `onServerAwake` 가 울려서 각자 다시 받아 간다.
// 무료 서버가 깨는 데 1분쯤 걸리므로 넉넉히 두드린다 (9초 제한 + 4초 쉼 x 10)
let waking = null;
export function startWaking(tries = 10, gapMs = 4000){
  if (awake) return Promise.resolve(true);
  if (waking) return waking;              // 여러 화면이 불러도 한 번만 돈다
  waking = (async () => {
    for (let i = 0; i < tries; i++){
      if (await wakeServer()) return true;
      if (awake) return true;
      await sleep(gapMs);
    }
    return false;
  })().finally(() => { waking = null; });
  return waking;
}

function openOnce(transport){
  return new Promise((resolve, reject) => {
    let done = false;
    transport.onStatus = st => {
      if (done) return;
      if (st === 'open'){ done = true; resolve(); }
      if (st === 'error' || st === 'closed'){ done = true; reject(new Error(st)); }
    };
    transport.connect().catch(() => { /* onStatus가 처리 */ });
  });
}

// 접속해서 상대가 들어올 때까지 기다린다. onStage로 진행 상황을 알린다.
// mode: 'queue'(랜덤) | 'create'(방 만들기) | 'join'(코드 입장)
export async function connectAndWait({ onStage, onCode, onJoined, onLobby, onVs, mode = 'queue', code = '', n = 2, melee = false, ffa = false, color = -1, soccer = false } = {}){
  SELF.watching = false;    // 새 접속마다 초기화 — 지난 판의 관전 상태가 남으면 안 된다
  const my = ++gen;
  const stale = () => my !== gen;       // 그 사이 취소됐거나 새 접속이 시작됐다
  const cancelled = () => new Error('cancelled');
  // 깨우기를 여러 번 두드린다. 한 번에 응답이 없어도 화면이 멈추지 않게 진행 상황을 알린다
  let health = null;
  for (let i = 0; i < 4 && !health; i++){
    onStage?.('waking', i + 1, 4);
    health = await wakeServer();
    if (stale()) throw cancelled();     // 깨우는 동안 취소하면 소켓을 아예 안 연다
  }
  // 서버가 살아 있는데 버전이 다르면 소켓을 열어봐야 소용없다. 여기서 바로 알린다
  if (health && verGap(health.ver)) throw verError(health.ver);

  let transport = null;
  // 로그인 증표 — 서버가 이걸로 계정을 확인한다. 자동 재접속 주소에도 같은 것을 싣는다
  // (증표가 만료돼도 재접속은 접속 아이디로 원래 자리를 찾으므로 계정이 바뀌지 않는다)
  const tok = await freshTok();
  if (stale()) throw cancelled();
  for (let i = 0; i < TRIES; i++){
    onStage?.(i === 0 ? 'connecting' : 'retrying', i + 1, TRIES);
    transport = new WsTransport(wsUrl(mode, code, false, n, melee, ffa, color, soccer, tok));
    try { await openOnce(transport); }
    catch { transport.close(); transport = null; await sleep(GAP_MS); if (stale()) throw cancelled(); continue; }
    // 여는 동안 취소했으면 방금 연 소켓을 닫는다 — 안 닫으면 대기열에 들어가 봇 판이 열린다
    if (stale()){ transport.close(); throw cancelled(); }
    break;
  }
  if (!transport) throw new Error(t('err.noServer'));
  pending = transport;   // 팀 선택 메시지를 보낼 통로

  return new Promise((resolve, reject) => {
    let slot = -1, room = -1, settled = false;
    // [stated] **로비에 들어왔는가.** 방장은 코드를 받자마자, 입장자는 방에 들어오자마자 로비로 가는데
    // 그때 `settled`(접속 끝)는 아직 false 다. `settled` 만 보고 시작 알림을 걸렀더니
    // **방장이 [시작하기] 를 눌러도 로비에 남았다.** 로비에 있음을 따로 표시한다.
    // 빠른 매칭은 로비가 없으므로 이 값이 false 로 남아 VS 화면이 먼저 뜬다 (예전 그대로)
    let lobby = false;
    transport.onStatus = st => {
      if (st === 'closed' && !settled){ settled = true; reject(new Error(t('err.lost'))); }
    };
        let watching = false;   // [stated] 관전으로 들어왔는지
    const done = () => {
      if (settled) return;
      // 취소된 시도는 절대 `conn` 이 되지 않는다
      if (stale()){ settled = true; transport.close(); reject(cancelled()); return; }
      settled = true;
      transport.auto = true;                // 이제부터 끊기면 자동으로 다시 붙는다
      // 자동 재접속은 '복귀'로 표시해야 서버가 원래 자리로 되돌려준다.
      // 반대로 사용자가 직접 새 매칭을 시작할 땐 이 표시가 없어야 새 방을 받는다
      transport.url = wsUrl(mode, code, true, n, melee, ffa, color, soccer, tok);
      conn = { transport, slot, room, watching };
      onStage?.('matched');
      resolve(conn);
    };
    // [stated] **방 상태는 늘 받아야 한다.**
    // `Client` 가 만들어지면 `toClient` 를 통째로 가져가서, 한 번 게임에 들어갔다 나오면
    // 방 화면 버튼이 전부 죽었다(방장·자리 정보가 안 와서) → **먼저 여기서 가로챈다**
    const always = m => {
      if (stale()) return;              // 취소된 연결이 보내는 방 상태·시작 알림은 버린다
      if (m.t === 'roomst'){
        roomState = m;
        // [stated] **자리를 여러 번 옮기면 버튼이 전부 죽었다** — 옮긴 자리를 클라가 몰라
        // 방장 판정·조작이 어긋났다. 방 상태가 알려주는 **내 자리로 늘 맞춘다**
        if (Number.isInteger(m.mySlot) && m.mySlot >= 0) SELF.slot = m.mySlot;
        SELF.watching = m.mySlot === -1;
        try { roomWatch?.(m); } catch { /* 무시 */ }
      }
      // [stated] **빠른 매칭에서 VS 화면이 안 떴다** — 이 알림이 매칭 순간에도 발동해
      // 화면을 바로 게임으로 넘겨버렸다. **접속이 끝난 뒤**(= 로비에 있을 때)만 쓴다
      if (m.t === 'go' && (settled || lobby)){ try { goWatch?.(); } catch { /* 무시 */ } }
      // [stated] **칼전을 시작하면 잠깐 총격전 맵이 보였다.** 게임은 `SELF.melee/soccer` 로
      // 경기장을 정하는데, 이 값을 방에 처음 들어올 때만 정해서 로비에서 방장이 종목을 바꿔도
      // 그대로였다 → 첫 상태가 오기 전까지 **옛 종목 맵**을 그렸다. 방 상태가 올 때마다 맞춘다
      if (m.t === 'roomst' || m.t === 'mode'){
        if (m.n) SELF.n = m.n | 0;
        if ('melee' in m) SELF.melee = !!m.melee;
        if ('soccer' in m) SELF.soccer = !!m.soccer;
        if ('ffa' in m) SELF.ffa = !!m.ffa;
      }
      // [stated] **결과 화면에서 [다시 하기]·종목 변경이 엉망이었다** — 이 알림들이
      // **게임 화면이 떠 있을 때만** 앱에 전달돼서, 결과 화면에 있는 사람은 못 받거나
      // 한쪽만 게임으로 들어갔다. 화면과 상관없이 여기서 받는다
      if (m.t === 'again'){ try { againWatch?.(); } catch { /* 무시 */ } }
      if (m.t === 'againAsk'){ try { askWatch?.(m.from || ''); } catch { /* 무시 */ } }
      if (m.t === 'againNo'){ try { noWatch?.(); } catch { /* 무시 */ } }
      // [stated] 빠른 매칭에서 **이번 판에 받은 코인** — 결과 화면이 보여준다
      // [stated] 경험치도 같이 온다 (`{ xp, xpNow, lvGot }` — 2026-12-06). 두 번째 인자로 통째로 넘긴다
      if (m.t === 'coin'){ try { coinWatch?.(m.n | 0, m); } catch { /* 무시 */ } }
      if (m.t === 'mode'){
        try { modeWatch?.({ melee: !!m.melee, ffa: !!m.ffa, soccer: !!m.soccer, n: m.n | 0 }); }
        catch { /* 무시 */ }
      }
      // [stated] **강퇴당했다** — 자동 재접속을 꺼야 한다. 안 끄면 끊기자마자 같은 방으로 다시 붙는다
      if (m.t === 'kicked'){
        transport.auto = false;
        try { kickWatch?.(); } catch { /* 무시 */ }
      }
      // [stated] **서버가 이 판(방)에서 오류를 만나 그 방만 닫았다** (2026-11-01) — 다시 붙지 않고 홈으로.
      // 다른 방은 그대로 돈다. 다시 붙으면 없는 방 대신 새 판에 끌려 들어간다
      if (m.t === 'roomgone'){
        transport.auto = false;
        try { goneWatch?.(m.why === 'seat' ? 'seat' : ''); } catch { /* 무시 */ }   // seat = 오래 끊겨 자리가 풀렸다
      }
      // 티켓 거절은 다시 붙어도 또 거절된다 — 어느 화면에서 받든 자동 재접속을 끈다
      if (m.t === 'noticket') transport.auto = false;
    };
    transport.always = always;
    transport.toClient = m => {
      always(m);
      // **방(로비·자리)에 들어왔다** — 이제 나갈 때는 서버에 '나간다' 고 알려야 자리가 바로 빈다
      if (m.t === 'hello' || m.t === 'room' || m.t === 'lobby' || m.t === 'watch') transport.inRoom = true;
      if (m.t === 'hello'){
        // 서버가 옛 코드면 아이템·준비 같은 새 기능이 통째로 동작하지 않는다.
        // 조용히 멈추는 대신 원인을 알려준다
        if (verGap(m.ver)){
          settled = true;
          transport.close();
          reject(verError(m.ver));
          return;
        }
        slot = m.pid; room = m.room;
        SELF.slot = slot;                   // 내 슬롯과 인원수는 서버가 정한다
        SELF.n = m.n || 2;
        SELF.melee = !!m.melee;   // 스냅샷 전에도 아레나를 맞출 수 있게
        SELF.soccer = !!m.soccer;
        SELF.ffa = !!m.ffa;
        // 방에 들어온 순간부터 자동 재접속을 켠다. 2대2는 팀을 고르기 전엔 자리가 없어서
        // done()까지 기다리면 팀 선택 중 끊겼을 때 아예 안 돌아온다
        transport.auto = true;
        transport.url = wsUrl(mode, code, true, n, melee, ffa, color, soccer, tok);
        onStage?.('waiting');
        if (m.back && m.pid >= 0) done();    // 자리까지 돌려받은 재접속. 서버가 go를 다시 보내지 않는다
        // [stated] **코드로 들어간 사람이 "서버에 연결하는 중" 에서 안 넘어갔다.**
        // 방은 방장이 [시작하기] 를 눌러야 시작하므로 서버가 `go` 를 안 보낸다 — 그런데 입장자는
        // `go` 를 받아야만 로비로 가게 돼 있었다. 방장이 시작을 누를 때까지 갇혀 있다가
        // 로비를 건너뛰고 곧장 게임으로 들어갔다.
        // → **방장이 코드를 받는 순간 로비로 가는 것과 똑같이**, 입장자는 방에 들어온 순간 로비로
        else if (mode === 'join'){ lobby = true; onJoined?.(); }
      } else if (m.t === 'watch'){
        // [stated] **자리가 다 차서 관전으로 들어왔다** — 조작 없이 보기만 한다
        SELF.slot = -1; SELF.n = m.n | 0; SELF.melee = !!m.melee;
        SELF.ffa = !!m.ffa; SELF.soccer = !!m.soccer;
        SELF.watching = true;
        transport.auto = true;
        transport.url = wsUrl(mode, code, true, n, melee, ffa, color, soccer, tok);
        onStage?.('watching');
        watching = true;
        done();                      // 관전도 접속 완료로 본다 — 화면이 게임으로 넘어간다
      } else if (m.t === 'lobby'){
        onLobby?.(m);                       // 팀별 인원 현황
        onStage?.('team');
      } else if (m.t === 'teamfull'){
        onLobby?.({ full: m.team });
      } else if (m.t === 'colortaken'){
        onLobby?.({ colorFail: m.color });
      } else if (m.t === 'room'){
        lobby = true;
        onCode?.(m.code);
        onStage?.('hosting');
      } else if (m.t === 'joinfail'){
        settled = true;
        transport.close();
        // [stated] **강퇴당한 방에 다시 들어가려 하면 "진입할 수 없습니다" 만.**
        // 화면이 구분할 수 있게 표시(`code`)를 달아 보낸다
        if (m.reason === 'kicked'){
          const e = new Error(t('room.noEntry')); e.code = 'kicked'; reject(e);
        } else {
          reject(new Error(m.reason === 'full' ? t('err.roomFull')
            : m.reason === 'watchFull' ? t('err.watchFull') : t('err.noRoom')));
        }
      } else if (m.t === 'noticket'){
        // [stated] **서버가 티켓을 보고 막았다** (2026-11-01) — 앱 화면의 티켓 수가 서버보다 늦었을 때 등.
        // 다시 붙지 않고 까닭을 알린다. 화면은 서버 티켓 수로 다시 맞춘다(`code`)
        settled = true;
        transport.auto = false;
        transport.close();
        // `busy` = 티켓은 있지만 같은 계정이 다른 기기에서 그 티켓으로 판을 잡는 중 (2026-11-09)
        const e = new Error(t(m.why === 'login' ? 'err.needLogin' : m.why === 'busy' ? 'err.ticketBusy'
          : m.why === 'noSoccer' ? 'err.noSocTicket' : m.why === 'noFfa' ? 'err.noFfa' : 'err.noTicket'));
        e.code = 'noticket';
        reject(e);
      } else if (m.t === 'queued'){
        onStage?.('waiting', m.ahead);
      } else if (m.t === 'vs'){
        // [stated] 매칭 뒤 **양쪽 정보**. 구름을 읽어야 해서 `go` 보다 늦게 올 수 있다
        onVs?.(m);
      } else if (m.t === 'go'){
        done();
      }
    };
  });
}

// 사용자가 직접 나갈 때. 서버에 알려서 자리를 즉시 비운다
// 2대2 방에서 팀을 고른다
/** [stated] **판이 끝나면 방으로 돌아온다** — 방장이 같은 사람들로 새 판을 시작한다 */
// [stated] **로비 버튼이 아무 일도 안 했다.** 보내는 통로가 `conn` 과 `pending` 둘로
// 갈려 있는데, 방 만들기는 코드를 받자마자 로비로 가서 그때 `conn` 이 아직 없다.
// **살아 있는 쪽으로 보낸다**
const line = () => (conn ? conn.transport : pending);
const tell = msg => { const t = line(); if (t) t.clientSend(msg); };

export function playAgain(){ tell({ t: 'again' }); }
/** [stated] **VS 화면이 떴다** — 서버는 이때 티켓을 깎는다 (그 전에 나가면 안 깎는다) */
export function sawVs(){ tell({ t: 'vsSeen' }); }
/** [stated] **다시 하기는 묻고 시작한다** — 신청 / 수락 / 거절 */
export function askAgain(){ tell({ t: 'againAsk' }); }
export function answerAgain(ok){ tell({ t: ok ? 'againOk' : 'againNo' }); }

// [stated] **로비 화면이 쓰는 방 상태.** 소켓으로 흘러오는 것을 여기 담아 두고,
// 화면은 `getRoom()` 으로 읽는다. 바뀌면 `onRoom` 으로 알린다
let roomState = null;
let roomWatch = null;
export const getRoom = () => roomState;
export function onRoom(fn){ roomWatch = fn; }
let goWatch = null;
/** 방장이 시작을 누르면 모두 이걸 받는다 */
export function onGo(fn){ goWatch = fn; }

/** [stated] **결과 화면에서 [방으로]** — 서버도 "판 끝남" 에서 로비로 되돌린다.
 *  안 알리면 서버가 판 끝난 상태에 머물러 강퇴·시작이 안 먹는다 */
export function backToLobby(){
  tell({ t: 'toroom' });
}

// **검사 전용 — 개발 서버에서만.** 화면 흐름 검사에서 판을 끝내는 신호를 보내려고 연다.
// `import.meta.env.DEV` 라 빌드에는 안 들어간다
if (import.meta.env && import.meta.env.DEV && typeof window !== 'undefined'){
  window.__e2eSend = m => tell(m);
}

/** [stated] **다른 사람이 다시 하기를 신청했다** — 수락을 묻는 창을 띄운다 */
let askWatch = null;
export function onAgainAsk(fn){ askWatch = fn; }
/** [stated] **누군가 거절했다** — 모두 로비로 */
let noWatch = null;
export function onAgainNo(fn){ noWatch = fn; }

/** [stated] **방장이 다시 시작했다** — 화면과 상관없이 불린다 */
let againWatch = null;
export function onAgainMsg(fn){ againWatch = fn; }
/** [stated] **종목·인원이 바뀌었다** — 화면과 상관없이 불린다. **화면을 바꾸지는 않는다** */
let modeWatch = null;
export function onModeMsg(fn){ modeWatch = fn; }

/** [stated] **판이 끝나고 서버가 코인을 주면 불린다** (빠른 매칭만) — `(받은 코인 수, 알림 통째)` */
let coinWatch = null;
export function onMatchCoin(fn){ coinWatch = fn; }

/** [stated] **강퇴당하면 불린다** — 홈으로 보내고 알린다 */
let kickWatch = null;
export function onKicked(fn){ kickWatch = fn; }
/** [stated] **서버가 이 방을 오류로 닫았으면 불린다** — 홈으로 보내고 알린다 */
let goneWatch = null;
export function onRoomGone(fn){ goneWatch = fn; }

/** [stated] **방장이 강퇴한다** — 방장 확인·대상 확인은 서버가 한다 */
export function kickPlayer(slot){
  tell({ t: 'kick', slot });
}
/** [stated] **관전자도 강퇴한다** — 방 안에서만 쓰는 번호(`wid`)로 지목한다 */
export function kickWatcher(wid){
  tell({ t: 'kickWatch', wid });
}

/** [stated] **방장이 판을 시작한다** */
export function startRoom(){
  tell({ t: 'start' });
}

/** [stated] **방장이 종목을 바꾼다** — 인원수는 그대로 */
export function setRoomMode({ melee, ffa, soccer, n }){
  tell({ t: 'mode', melee: !!melee, ffa: !!ffa, soccer: !!soccer,
         n: Number.isInteger(n) ? n : undefined });
}

export function pickTeam(team, color){
  // [stated] **관전에서 팀으로 돌아올 때** 화면 쪽 표시도 같이 푼다
  SELF.watching = false;
  tell({ t: 'team', team, color });
}

/** [stated] 팀을 잘못 골랐을 때 되돌린다 — 자리를 비우고 다시 고를 수 있게 */
/** [stated] **관전하기** — 자리를 비우고 보기만 한다 */
export function watchRoom(){ tell({ t: 'team', watch: 1 }); }

export function unpickTeam(){
  tell({ t: 'team', undo: 1 });
}

export function disconnect(){
  gen++;                                // 진행 중인 접속 시도를 모두 무효로
  // **찾는 중인 연결도 끊는다.** 대기열에만 있는 연결엔 'bye' 를 안 보낸다 — 대기열 연결에 'bye' 를 보내면
  // 옛 서버는 대기열을 잘못 뒤지다(`waiting.indexOf`) 예외로 죽는다. 닫기만 해도 서버가 대기열에서 뺀다.
  // [stated] **방(로비)에 들어와 있으면 'bye' 를 보낸다** — 친구방은 시작하기 전까지 `conn` 이 없어
  // 그냥 닫기만 했더니 서버가 '끊김' 으로 보고 자리를 10초 붙들었다(나간 사람이 로비에 남아 보이고,
  // 그사이 들어온 사람은 관전으로 들어갔다)
  if (pending && (!conn || conn.transport !== pending)){
    if (pending.inRoom){ try { pending.clientSend({ t: 'bye' }); } catch { /* 무시 */ } }
    try { pending.close(); } catch { /* 무시 */ }
  }
  pending = null;
  if (!conn) return;
  try { conn.transport.clientSend({ t: 'bye' }); } catch { /* 이미 끊겼으면 무시 */ }
  conn.transport.close();
  conn = null;
}
