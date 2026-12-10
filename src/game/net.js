import {
  EXTRAP_MAX,
  FAST_MUL,
  FP,
  GRID_CH,
  JITTER_MS,
  MAX_DELAY,
  MIN_DELAY,
  NET,
  PH_PLAY,
  PH_READY,
  PING_MS,
  SELF,
  SNAP_EVERY,
  TICK_MS,
  TUNE,
  clampi,
  lerp,
  stepCap,
  teamOf,
  BUFF, BUFF_DEF, MELEE_SPD, PWf, PHf } from './config.js';
import { FOOT_OFF, faceVec, TACKLE_COOL } from './ball.js';
import {
  NOIN,
  checksum,
  cloneState,
  newState,
  normalizeState,
  step } from './sim.js';
import { t } from '../i18n/index.js';
import { canonIn, frameDecoder, decodeFrame, decodeBundle, decodePong, encodeIn, encodeIns, INS_MAX, W_FRAME, W_SNAP, W_BUNDLE, W_PONG } from '../net/wire.js';

// 압축 스냅샷 풀기 (브라우저 내장). zlib 형식 = 'deflate'
async function inflateText(u8){
  const ds = new DecompressionStream('deflate');
  return await new Response(new Blob([u8]).stream().pipeThrough(ds)).text();
}

// ================= TRANSPORT (NET SEAM) =================
// 시계 주입: 브라우저는 실제 시간, 테스트는 가상 시계를 넣어 결정론적으로 돌린다
let CLOCK = { now: () => performance.now(), delay: (fn, ms) => setTimeout(fn, ms) };
// 게임이 핑을 재는 동안 연결 쪽 핑(매칭용)을 쉬는 시간 — 게임 핑(0.5초)이 이만큼 끊기면 다시 잰다
const GAME_PING_HOLD = 3000;
// 지금 하던 일(이번 화면 갱신)이 끝나자마자 — 늦추지 않고 그 안에서 나온 것만 모은다
const soon = typeof queueMicrotask === 'function' ? queueMicrotask : fn => Promise.resolve().then(fn);
export function setClock(c){ CLOCK = c; }

// 실제 온라인에서는 이 클래스만 WebSocket 구현으로 교체하면 됨.
export class Loopback {
  constructor(){ this.toServer = null; this.toClient = null; }
  clientSend(msg){ const d = NET.oneway; CLOCK.delay(() => this.toServer && this.toServer(msg), d); }
  serverSend(msg){ const d = NET.oneway; CLOCK.delay(() => this.toClient && this.toClient(msg), d); }
  close(){ this.toServer = this.toClient = null; }
}

// 실제 온라인용. Loopback과 같은 인터페이스라 Server/Client 코드는 그대로 쓴다.
export class WsTransport {
  constructor(url, opts = {}){
    this.url = url;
    this.toClient = null;
    this.ws = null;
    this.queue = [];              // 연결되기 전에 보낸 메시지
    this.onStatus = () => {};
    this.auto = false;            // 자동 재접속 (게임에 들어간 뒤부터 켠다)
    this.closed = false;
    this.tries = 0;
    this.maxDelay = opts.maxDelay || 8000;
    // **매칭 중에도 왕복 시간을 재둔다.** 예전엔 게임 화면이 뜬 뒤에야 재기 시작해서,
    // 시작하는 바로 그 순간에 RTT 를 모르고 최대 지연(400ms)으로 출발했다 —
    // 매칭에서 몇 초씩 기다리는데도 시작하자마자 렉이 걸리던 이유
    this.rtt = -1;
    this.pings = new Map();
    this.pingId = 1;
    this.pingTimer = null;
    this.gameAt = -1e9;          // 게임(`Client.ping`)이 마지막으로 잰 때
    // [stated] **숫자로 묶은 꼴**(wire.js)을 쓰는가 — 주소에 `w=2`·`w=3` 을 붙인 연결만 (connection.js 가 붙인다)
    this.bin = /[?&]w=[23](&|$)/.test(url);
    // [stated] **새 앱(`w=3`)** — 가만히 있는 입력은 몇 틱만 보내고 쉰다(`Client.sendInputs`) (2026-11-02 서버 CPU 줄이기)
    this.lean = /[?&]w=3(&|$)/.test(url);
    // 서버가 입력 여러 틱 묶음(`W_INS`)을 받는다고 알렸는가 (hello `ins`) — 연결마다 새로 받는다
    this.ins = false;
    this.inq = [];               // 이번 화면 갱신에서 나온 입력 (곧바로 한 메시지로 보낸다)
    this.fdec = null;
  }
  // 접속되면 곧바로 재기 시작한다
  startPing(){
    if (this.pingTimer) return;
    const beat = () => {
      if (this.closed || !this.ws || this.ws.readyState !== 1) return;
      // [stated] **판 중엔 쉰다** (2026-11-02 보내는 양 줄이기) — 게임이 0.5초마다 따로 잰다(`Client.ping`).
      // 둘이 겹쳐 1초에 왕복 3.4번이 오갔다. 게임이 멈추면(결과·로비) 3초 뒤 다시 잰다
      if (CLOCK.now() - this.gameAt < GAME_PING_HOLD) return;
      const id = this.pingId++;
      this.pings.set(id, CLOCK.now());
      try { this.ws.send(JSON.stringify({ t: 'p', id, pre: 1 })); } catch { /* 무시 */ }
      if (this.pings.size > 8) this.pings.clear();
    };
    // [stated] **판이 시작되고 몇 초가 유난히 끊긴다** — 0.7초에 한 번만 재서
    // 3초에 겨우 네 번이다. 그동안 지연 값이 널뛰고, 바뀔 때마다 화면이 뚝 끊긴다.
    // → **처음 스무 번은 0.15초 간격**으로 몰아서 재고(3초), 그 뒤 평소 간격으로
    beat();
    let fast = 20;
    const tickOnce = () => {
      beat();
      if (--fast > 0) return;
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(beat, 700);
    };
    this.pingTimer = setInterval(tickOnce, 150);
  }
  stopPing(){ if (this.pingTimer){ clearInterval(this.pingTimer); this.pingTimer = null; } }
  connect(){
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.ins = false;          // 새 연결 — 이 서버가 받는지 hello 로 다시 듣는다
      this.inq.length = 0;
      // **연결마다 새로** — 서버는 새 연결의 첫 틱 프레임을 전부 실어(키프레임) 보낸다
      this.fdec = frameDecoder();
      // [stated] **받은 순서 그대로 넘긴다** (2026-10-19 판 시작 데싱크).
      // 압축 스냅샷은 푸는 데 시간이 걸린다(비동기). 그 사이 뒤에 온 틱 프레임을 먼저 넘기면
      // 앱이 스냅샷 **다음 틱까지 이미 굴린 뒤에** 스냅샷이 도착해 쓸 수가 없다 —
      // 서버가 판 밖에서 상태를 바꾸고(전원 입장·색·이름) 보낸 스냅샷을 놓치면 1초쯤 갈린다.
      // → 푸는 중이면 뒤에 온 것은 줄을 세워 두었다가 풀린 다음에 차례로 넘긴다
      const rq = [];
      const deliver = m => { if (ws === this.ws && m && this.toClient) this.toClient(m); };
      const drain = async () => {
        while (rq.length){
          const x = rq[0];
          const m = x instanceof Promise ? await x.catch(() => null) : x;
          rq.shift();
          deliver(m);
        }
      };
      const put = x => {
        if (!rq.length && !(x instanceof Promise)){ deliver(x); return; }
        rq.push(x);
        if (rq.length === 1) drain();
      };
      ws.onopen = () => {
        this.tries = 0;
        this.onStatus('open');
        this.startPing();
        for (const m of this.queue) ws.send(m);
        this.queue.length = 0;
        resolve();
      };
      ws.onmessage = e => {
        if (ws !== this.ws) return;                 // 이미 갈아끼운 옛 연결
        let m;
        if (typeof e.data !== 'string'){
          const u8 = new Uint8Array(e.data);
          if (u8[0] === W_SNAP){
            // 압축 스냅샷 — 푸는 건 비동기다. 풀릴 때까지 뒤에 온 메시지는 기다린다 (`put`)
            put(inflateText(u8.subarray(1)).then(txt => { try { return JSON.parse(txt); } catch { return null; } }));
            return;
          }
          // [stated] 틱 프레임 **묶음** — 보낸 순서 그대로 하나씩 넘긴다 (2026-11-02)
          if (u8[0] === W_BUNDLE){
            let ms;
            try { ms = decodeBundle(this.fdec, u8); } catch { return; }
            for (const x of ms) put(x);
            return;
          }
          if (u8[0] === W_PONG){ try { put(decodePong(u8)); } catch { /* 무시 */ } return; }
          if (u8[0] !== W_FRAME) return;
          try { m = decodeFrame(this.fdec, u8); } catch { return; }
        } else {
          try { m = JSON.parse(e.data); } catch { return; }
        }
        if (m && m.t === 'hello') this.ins = !!m.ins;
        // 매칭 중에 보낸 ping 의 답. 여기서 미리 왕복 시간을 재둔다
        if (m.t === 'p' && this.pings.has(m.id)){
          const t0 = this.pings.get(m.id);
          this.pings.delete(m.id);
          const r = CLOCK.now() - t0;
          this.rtt = this.rtt < 0 ? r : this.rtt * 0.6 + r * 0.4;
        }
        put(m);
      };
      ws.onclose = () => {
        this.onStatus('closed');
        reject(new Error(t('err.closed')));
        this.retry();
      };
      ws.onerror = () => { this.onStatus('error'); reject(new Error(t('err.failed'))); };
    });
  }
  // 끊기면 점점 간격을 늘리며 다시 붙는다. 폰은 화면만 꺼도 끊기므로 필수
  retry(){
    if (!this.auto || this.closed) return;
    const wait = Math.min(this.maxDelay, 500 * Math.pow(2, this.tries++));
    this.onStatus('retrying');
    setTimeout(() => {
      if (!this.auto || this.closed) return;
      this.connect().catch(() => {});
    }, wait);
  }
  clientSend(msg){
    if (msg.t === 'p' && !msg.pre) this.gameAt = CLOCK.now();
    // [stated] **한 번의 화면 갱신에서 나온 입력 여러 틱은 메시지 하나로** (2026-11-02 서버 CPU 줄이기).
    // 서버 CPU 의 큰 몫이 '받은 메시지 하나하나' 였다. 화면이 30프레임이면 한 번에 2틱씩 나온다.
    // 기다리지 않는다 — 지금 하던 일이 끝나는 즉시(같은 프레임 안) 보낸다
    if (msg.t === 'in' && this.bin && this.ins){
      this.inq.push(msg);
      if (this.inq.length === 1) soon(() => this.flushIn());
      else if (this.inq.length >= INS_MAX) this.flushIn();
      return;
    }
    if (this.inq.length) this.flushIn();              // 순서를 지킨다 — 모아 둔 입력이 먼저
    // 조작 입력(1초에 60번)은 숫자로 묶어 보낸다 — 서버가 글자를 읽는 CPU 를 아낀다
    const raw = (this.bin && msg.t === 'in') ? encodeIn(msg) : JSON.stringify(msg);
    this.sendRaw(raw);
  }
  sendRaw(raw){
    if (this.ws && this.ws.readyState === 1) this.ws.send(raw);
    else if (this.queue.length < 200) this.queue.push(raw);   // 끊긴 동안 무한정 쌓지 않는다
  }
  flushIn(){
    const q = this.inq;
    if (!q.length) return;
    this.inq = [];
    this.sendRaw(q.length === 1 ? encodeIn(q[0]) : encodeIns(q));
  }
  serverSend(){ /* 클라에는 서버가 없다 */ }
  close(){
    this.closed = true; this.auto = false;
    this.toClient = null;
    if (this.ws) this.ws.close();
  }
}

// ================= SERVER (authoritative) =================
export class Server {
  constructor(net, n = 2, melee = false, ffa = false, soccer = false){
    // 입력이 늦었을 때 이어 쓸 직전 입력과, 몇 틱째 안 왔는지
    // (`lastIn` 은 이미 다른 뜻으로 쓰고 있다 — 이름을 따로 둔다)
    this.heldIn = [];
    this.heldMiss = [];
    this.net = net;
    this.n = n;
    this.s = newState(n, melee, ffa, soccer);
    this.inbox = new Map();     // tick -> 슬롯별 입력
    this.rtt = Array(n).fill(0);
    this.delay = MIN_DELAY;     // 양 플레이어에게 동일 적용되는 공통 입력 지연
    this.rttHist = [];          // 슬롯별 최근 핑 (중앙값을 쓰려고)
    this.extra = 0;             // 지각 입력 발생 시 즉시 늘리는 여유분
    this.lastDrop = -1e9;
    this.lateDrops = 0;
    this.dropBy = Array(n).fill(0);          // 슬롯별 폐기 수 (진단용)
    this.rxBy = Array.from({ length: n }, () => ({}));   // 슬롯별로 받은 메시지 종류·개수
    this.lastIn = Array(n).fill(null);       // 슬롯별 마지막으로 받은 입력
    this.pendingCfg = null;
    this.start = CLOCK.now();
    net.toServer = m => this.onMsg(m);
  }
  /** [stated] **방에서 인원을 바꾸면 엔진도 그 인원으로** (2026-11-01). 예전엔 상태(`s`)만 새로 차리고
   *  엔진의 인원(`n`)·자리별 배열은 옛 값이라, 1대1 → 2대2 로 늘리면 새 자리 입력이 버려져 못 움직였다 */
  resize(n){
    const fit = (a, fill) => Array.from({ length: n }, (_, i) => (a && a[i] !== undefined ? a[i] : fill()));
    this.n = n;
    this.heldIn = fit([], () => undefined); this.heldMiss = fit([], () => 0);
    this.rtt = fit(this.rtt, () => 0); this.rttHist = [];
    this.dropBy = fit([], () => 0);
    this.rxBy = fit([], () => ({}));
    this.lastIn = fit([], () => null);
    this.inbox.clear();
    this.pendingCfg = null;
    this.recalcDelay();
  }
  onMsg(m){
    if (m.pid >= 0 && m.pid < this.n){
      const b = (this.rxBy[m.pid] = this.rxBy[m.pid] || {});
      b[m.t] = (b[m.t] || 0) + 1;
    }
    // 핑 응답은 보낸 클라에게만. 받는 쪽은 `id` 만 본다 — 누구에게 보낼지(`pid`)는 싣지 않는다 (2026-11-02 보내는 양 줄이기)
    if (m.t === 'p'){ this.net.serverSend({ t:'q', id:m.id }, m.pid); return; }
    if (m.t === 'rtt'){
      // [stated] **핑이 한 번 튀면 지연이 세 배가 된다** (RTT 140 → 640 이면 6 → 21틱).
      // 스파이크는 지나가는 건데 그걸로 판 전체 기준을 잡으니 예측이 0.67초를 앞서 달리다
      // 되감기며 순간이동한다. → **최근 5번의 중앙값**을 쓴다. 한 번 튄 값은 무시된다
      const h = (this.rttHist[m.pid] = this.rttHist[m.pid] || []);
      h.push(m.rtt); if (h.length > 5) h.shift();
      const sorted = [...h].sort((x, y) => x - y);
      this.rtt[m.pid] = sorted[sorted.length >> 1];
      this.recalcDelay(); return;
    }
    if (m.t === 'cfg'){ this.pendingCfg = Object.assign(this.pendingCfg || {}, m.cfg); return; }
    // [stated] **스냅샷은 필요할 때 달라고 한다** (어긋났을 때·화면을 다시 볼 때) — 예전엔 0.5초마다 통째로 보냈다
    if (m.t === 'snap'){ this.net.serverSend({ t:'s', tick: this.s.tick, st: cloneState(this.s) }, m.pid); return; }
    if (m.t !== 'in') return;
    this.lastIn[m.pid] = { tick: m.tick, at: this.s.tick, ready: m.ready ? 1 : 0, place: !!m.place };
    if (m.tick <= this.s.tick){                               // 마감 지난 입력은 폐기
      this.lateDrops++;
      this.dropBy[m.pid] = (this.dropBy[m.pid] || 0) + 1;
      // [stated] **전투가 시작되기 전의 지각은 여유분을 늘리지 않는다.**
      // 갓 깬 서버는 접속·배치·카운트다운 동안 느려서 지각이 무더기로 나는데,
      // 그때는 잃을 움직임이 없다. 그걸로 `extra` 를 채워두면 전투가
      // 시작될 때 이미 최대 지연이라 **첫 판만 렉이 걸린다**
      if (this.s.phase === PH_PLAY){
        this.lastDrop = this.s.tick;
        this.extra = Math.min(this.extra + 1, 8);             // 즉시 지연을 늘려 재발 방지
        this.recalcDelay();
      }
      return;
    }
    let f = this.inbox.get(m.tick);
    if (!f){ f = Array(this.n).fill(null); this.inbox.set(m.tick, f); }
    f[m.pid] = { dx: m.dx | 0, dy: m.dy | 0, fire: m.fire ? 1 : 0, fch: m.fch == null ? 100 : (m.fch | 0), tkl: m.tkl ? 1 : 0, sh: m.sh ? 1 : 0, ready: m.ready ? 1 : 0, go: m.go ? 1 : 0, place: m.place || null, thr: m.thr || null, fastReq: m.fastReq|0, fastAns: m.fastAns|0, bareReq: m.bareReq|0, bareAns: m.bareAns|0 };
  }
  // 이 봇이 지금 아이템을 놓아도 되는가.
  // 같은 팀에 **아직 준비완료를 안 누른 사람**이 있으면 안 된다 (끊긴 사람은 기다리지 않는다)
  botMayPlace(slot){
    if (!this.bots) return true;
    const team = teamOf(slot, this.n);
    for (let i = 0; i < this.n; i++){
      if (i === slot || teamOf(i, this.n) !== team) continue;
      if (this.bots.some(b => b.slot === i)) continue;          // 팀원 봇은 기다릴 대상이 아니다
      if (this.s.off && this.s.off[i]) continue;                // 끊긴 사람
      if (!(this.s.ready && this.s.ready[i])) return false;     // 사람이 아직 준비 전
    }
    return true;
  }
  recalcDelay(){
    const worst = Math.max(...this.rtt.map(v => v || 0));     // 가장 느린 사람 기준 = 전원 동일 지연
    const want = clampi(Math.ceil((worst/2 + JITTER_MS) / TICK_MS) + this.extra, MIN_DELAY, MAX_DELAY);
    // [stated] **지연이 확 바뀌는 순간 화면이 뚝 끊긴다.** 핑이 60 → 200 으로 튀면
    // 3 → 8 틱으로 한 번에 뛰었다. **올릴 때는 한 번에, 내릴 때는 한 틱씩** —
    // 늦게 올리면 그 사이 입력이 밀려 더 끊기고, 급히 내리면 또 튄다
    if (this.delay === undefined || want > this.delay) this.delay = want;
    else if (want < this.delay){
      // [stated] **내릴 때 한 틱씩이면 너무 느리다.** RTT 보고가 0.5초마다 오므로
      // 초당 2틱, 갓 깬 13틱에서 원래대로 돌아오는 데 10초가 걸렸다 —
      // 판이 1~2분인데 초반 내내 조작이 무거웠다.
      // → **절반씩 좁힌다** (13 → 8 → 5 → 4 → 3, 약 2초). 한 번에 뛰지 않아 끊김도 덜하다.
      // `extra` 가 이미 쓰는 방식과 같다
      this.delay = Math.max(want, this.delay - Math.max(1, Math.floor((this.delay - want) / 2)));
    }
  }
  update(now){
    // [stated] 회선이 멀쩡해지면 **빨리** 떨군다. 예전엔 2초에 1씩이라
    // 상한 8에서 0까지 16초가 걸렸고, 그 사이 내내 여분 지연을 지고 갔다.
    // 이제 조용하면 1초마다 절반: 8 → 4 → 2 → 1 → 0 (4초).
    // 새 지각이 나면 위에서 즉시 다시 올라가므로 널뛰지는 않는다
    if (this.extra > 0 && this.s.tick - this.lastDrop > 60){
      this.extra = this.extra >> 1;
      this.lastDrop = this.s.tick;
      this.recalcDelay();
    }
    let want = Math.floor((now - this.start) / TICK_MS);
    // [stated] **앱을 잠시 나갔다 오면 그동안 밀린 판이 배속으로 재생됐다.**
    // 폰은 앱이 잠들면 시계가 멈췄다가 깨어날 때 확 뛴다 → `want` 가 수백 틱 앞서고
    // 한 프레임에 8틱씩 몰아 굴리는 게 눈에 보인다.
    // **밀린 시간을 없던 것으로 한다** — 지난 것을 재생하지 않고 지금부터 이어 간다
    if (want - this.s.tick > CATCHUP_SKIP){
      this.start = now - this.s.tick * TICK_MS;
      want = this.s.tick;
    }
    let guard = 0;
    while (this.s.tick < want && guard++ < 8){
      const t = this.s.tick + 1;
      const f = this.inbox.get(t) || [];
      // [stated] **입력이 늦으면 직전 입력을 이어 쓴다.**
      // 예전에는 안 온 자리를 무입력(`NOIN`)으로 뒀는데, 그러면 서버는 "그 틱에 멈춰 있었다"로
      // 확정하고 클라는 계속 움직였다고 예측한다 → **양쪽 화면이 순간이동한다**.
      // 봇은 입력이 서버에서 바로 만들어져 늦는 법이 없어서 **봇전만 멀쩡했다**.
      // 다만 영원히 이어 쓰면 연결이 끊긴 사람이 계속 달린다 → **몇 틱까지만**
      const inp = Array.from({ length: this.n }, (_, i) => {
        if (f[i]){ this.heldIn[i] = f[i]; this.heldMiss[i] = 0; return f[i]; }
        if ((this.heldMiss[i] = (this.heldMiss[i] | 0) + 1) <= HOLD_INPUT && this.heldIn[i]){
          // [stated] **준비완료를 누르지도 않았는데 눌렸다** — 여기서 이어 쓰는 입력에
          // `ready:1, go:1` 을 같이 넣었다(봇 입력 모양을 그대로 베꼈다). 입력이 한 번만 늦어도
          // 서버가 준비완료로 처리했다. → **움직임만** 이어 쓴다.
          // 한 번만 쓰는 것(준비·놓기·던지기)은 절대 이어 쓰지 않는다
          const L = this.heldIn[i];
          return { ...NOIN, dx: L.dx | 0, dy: L.dy | 0 };
        }
        return NOIN;
      });
      // **빈 자리는 서버가 AI로 채운다.** 사람이 모자라도 판이 열리게 하려는 것.
      // AI 는 반드시 서버에서 돌려야 모두가 같은 움직임을 본다
      if (this.bots) for (const b of this.bots){
        if (b.slot >= this.n || this.s.p[b.slot].hp <= 0) continue;
        // [stated] 축구 봇은 **입력을 그대로** 돌려준다(dx/dy 가 이미 FP).
        // 총·칼 봇은 -1~1 방향을 주므로 여기서 속도를 곱한다 — 섞으면 안 된다
        if (this.s.soccer){
          const a2 = b.ai(this.s, this.s.tick * TICK_MS);
          // [stated] **태클(`tkl`)과 차징(`fch`)을 빠뜨리고 있었다.**
          // 봇 AI 는 내고 있는데 여기서 안 실어 보내서, 봇은 공을 쫓기만 하고 영영 못 뺏었다 —
          // 사람이 공을 들고 가만히 서 있으면 **경기가 그대로 멈췄다**.
          // 봇이 내는 입력은 **하나도 빼지 말고 그대로** 옮긴다
          // **`fch` 는 참/거짓이 아니라 0~100 값**이다 (슛 세기, 기본 100).
          // 참/거짓으로 뭉갰더니 봇이 매 틱 0 또는 1 을 보내 슛이 약해지고 차징 상태가 계속됐다.
          // 봇이 내는 값을 **그대로** 옮긴다
          inp[b.slot] = { ...NOIN, dx: a2.dx | 0, dy: a2.dy | 0,
            fire: a2.fire ? 1 : 0,
            fch: a2.fch == null ? 100 : Math.max(0, Math.min(100, a2.fch | 0)),
            tkl: a2.tkl ? 1 : 0, ready: 1, go: 1 };
          continue;
        }
        const a = b.ai.think(this.s, b.slot, TICK_MS / 1000, this.s.tick * TICK_MS);
        const q = { ...NOIN };
        q.dx = Math.round((a.vx || 0) * TUNE.spd.v / 60 * FP);
        q.dy = Math.round((a.vy || 0) * TUNE.spd.v / 60 * FP);
        if (a.sh) q.sh = 1;
        if (a.thr) q.thr = a.thr;
        // [stated] **봇이 사람보다 먼저 다 깔아버리면 사람은 놓을 기회가 없다.**
        // 아이템은 팀 것이라 봇 하나가 팀 몫을 통째로 채워버렸다.
        // 팀에 사람이 있으면 **그 사람이 준비완료를 누른 뒤에야** 봇이 남은 걸 채운다
        if (a.place && this.botMayPlace(b.slot)) q.place = a.place;
        // ── 2배속·노템전 신청에 답한다 ──────────────────────
        // **답을 안 하면 사람이 계속 기다린다.** 봇은 신청을 받고도 아무 반응이 없었다.
        // 잠깐 생각하는 척 뜸을 들인 뒤 답한다 (즉답하면 사람이 아닌 티가 난다)
        const by = this.s.fastBy || this.s.bareBy;
        const left = this.s.fastBy ? this.s.fastT : this.s.bareT;
        if (by && by !== b.slot + 1 && teamOf(b.slot, this.n) !== teamOf(by - 1, this.n)){
          if (b.ansAt === undefined || b.ansFor !== by){
            b.ansFor = by;
            b.ansAt = left - 30 - Math.floor(Math.random() * 60);   // 0.5~1.5초 뒤
            b.ansYes = Math.random() < 0.65;                        // 대체로 받아준다
          }
          if (left <= b.ansAt){
            if (this.s.fastBy) q.fastAns = b.ansYes ? 1 : 2;
            else q.bareAns = b.ansYes ? 1 : 2;
          }
        } else { b.ansFor = 0; b.ansAt = undefined; }

        // ── 가끔 먼저 신청한다 ────────────────────────────────
        if (!by && this.s.phase === PH_READY && b.reqAt === undefined)
          b.reqAt = 120 + Math.floor(Math.random() * 240);          // 2~6초쯤
        if (!by && this.s.phase === PH_READY && b.reqAt !== undefined && b.reqAt > 0){
          b.reqAt--;
          if (b.reqAt === 0 && Math.random() < 0.35){
            if (!this.s.melee && Math.random() < 0.5) q.fastReq = 1;
            else q.bareReq = 1;
          }
        }

        // **다 놓기 전에 준비를 누르면 빈손으로 시작한다.**
        // 놓을 게 남아 있으면 기다렸다가, 없을 때만 준비 완료.
        // 신청에 답을 기다리는 동안에도 준비는 눌러둔다 (준비 시간은 멈춰 있다)
        // 아직 놓을 게 남았거나(=a.place) 사람을 기다리는 중이면 준비를 누르지 않는다.
        // **기다리는 동안 준비를 눌러두면**, 사람이 준비를 누르는 순간 전원이 준비가 되어
        // 봇이 아무것도 못 깐 채로 판이 시작된다 (조건을 반대로 썼다가 잡혔다)
        if (!a.place && this.botMayPlace(b.slot)){ q.ready = 1; q.go = 1; }
        inp[b.slot] = q;
      }
      this.inbox.delete(t);
      if (this.pendingCfg){ Object.assign(this.s, this.pendingCfg); this.pendingCfg = null; }
      // 지연 보상은 **끈다**. 클라가 상대도 '현재'로 예측해 그리므로 서버가 되감으면
      // 오히려 화면과 어긋난다. (상대를 과거로 그리던 시절엔 필요했다)
      this.s.lag = 0;
      // [stated] **보내는 꼴과 계산하는 꼴을 똑같이** — 숫자로 묶어 보낼 때(wire.js) 되살아나는 값으로
      // 다듬고 나서 계산한다. 다르면 서버와 앱 계산이 갈린다 (2026-10-19 보내는 양 줄이기)
      for (let i = 0; i < inp.length; i++) inp[i] = canonIn(inp[i]);
      step(this.s, inp);
      // [stated] **검사값(ck)은 `ckEvery` 틱마다만** 계산해 싣는다 (2026-11-02) — 방에 새 앱만 있을 때 서버가 늘린다.
      // 옛 앱은 매 틱 검사값을 기다리므로 그때는 1(매 틱)이다. 결정론이라 몇 틱 늦게 잡아도 스냅샷으로 바로잡는다
      const ckNow = !(this.ckEvery > 1) || this.s.tick % this.ckEvery === 0;
      this.net.serverSend({ t:'f', tick: this.s.tick, inp, ck: ckNow ? checksum(this.s) : undefined, d: this.delay, lg: this.s.lag,
                          ms: this.s.maxStep, bv: this.s.bulletV, ct: this.s.coolT });
      if (this.s.tick % SNAP_EVERY === 0){
        this.net.serverSend({ t:'s', tick: this.s.tick, st: cloneState(this.s) });
      }
    }
  }
}

// 상대 위치 추종 속도(1/초). 60Hz에서 프레임당 0.35와 같은 수렴 속도
const FOLLOW_RATE = 26;
export const MAX_PLAYERS = 6;   // 지금 최대 인원 (3대3 / 개인전 6인)
const SMOOTH_RATE = 90;   // 상대 예측 오차를 녹이는 속도 (클수록 빨리 붙는다)
// 내 예측이 틀린 만큼을 녹이는 시간(초) — 몸싸움으로 위치가 바로잡힐 때 (2026-11-23 끌림 수정)
const SELF_TAU = 0.06;
// 내 캐릭터 화면 이동 상한 (걷는 속도의 몇 배까지) — 1배면 벌어진 차이가 달리는 동안 안 줄어든다
const SELF_CAPK = 2;
// [stated] 태클하는 상대는 화면 따라잡기 상한을 이만큼 푼다 — 태클 시작부터 미끄러짐(26틱) + 이 틱만큼
// [stated] **상대 태클과 내 태클이 다르게 보인다** (2026-12-11 영상) — 4배였을 때 상대 태클만 4배로 3~4프레임
// 확 튀었다(내 태클은 1.7배). 상대 태클은 늦게 알아 따라잡아야 하니 1배로는 못 붙는다(넘어지는 순간 9~19px 뒤).
// → **내 캐릭터와 같은 상한(SELF_CAPK)**. 실측(편도 30·60·100ms): 상대 2.0배 · 내 1.6~1.8배,
//   넘어지는 순간 간격 최대 5.1px (4배 때 3.6px). 태클 자체(속도·거리)는 그대로 — 사용자 결정
const TACKLE_CAPK = SELF_CAPK, TACKLE_CATCH = 18;
// 화면 시계가 목표를 따라가는 속도. 뒤처지면 살짝 빨리, 앞서면 살짝 늦게 흐른다.
// **자르지 않는 게 핵심** — 자르면 그 프레임이 통째로 멈춰 끊겨 보인다.
// 최대 ±12%만 조절하므로 눈에는 안 띈다
const tickRate = (err, soft) => 1 + Math.max(-0.12, Math.min(0.12, err / Math.max(0.5, soft) * 0.12));

export const RENDER_BUF = 2;   // 상대를 확정 기록보다 이만큼 뒤에서 그린다 (renderTick과 같은 값)

// ================= CLIENT =================
// [stated] 이 틱 수보다 많이 밀렸으면 **따라잡지 말고 건너뛴다** (약 1초).
// 평소 지연(수십 ms)으로는 절대 안 걸리고, 화면을 나갔다 온 경우에만 걸린다
// [stated] 입력이 늦을 때 직전 입력을 이어 쓰는 한도 (0.2초).
// 더 길게 두면 연결이 끊긴 사람이 계속 달린다
const HOLD_INPUT = 12;
// 가만히 있는 입력을 몇 틱까지는 보내는가 (`Client.sendInputs`)
const IDLE_SEND = 3;
/** 서버가 '안 온 틱' 을 채우는 값(`NOIN`)과 **칸 하나까지 같은** 입력인가 */
export function isIdleIn(e){
  return !e.dx && !e.dy && !e.fire && (e.fch == null || e.fch === 100) && !e.tkl && !e.sh && !e.ready && !e.go
    && !e.place && !e.thr && !e.fastReq && !e.fastAns && !e.bareReq && !e.bareAns;
}
// 예측이 확정보다 앞설 수 있는 최대 틱
const PRED_MAX = 12;
// 확정이 이만큼(1초) 넘게 밀리면 재생하지 않고 최신 스냅샷으로 건너뛴다
const JUMP_TICKS = 60;
// 화면 갱신이 이만큼 멈췄다 돌아오면(백그라운드) 밀린 양과 상관없이 건너뛴다
const PAUSE_MS = 250;
// 화면을 다시 볼 때 스냅샷을 기다리는 최대 시간 — 이 안에 안 오면 그냥 이어 간다
const HOLD_SNAP_MS = 500;
const CATCHUP_SKIP = 60;

export class Client {
  constructor(net, controlled){
    this.net = net;
    this.controlled = controlled;      // 이 클라가 입력을 보내는 pid 목록
    this.s = newState();
    this.frames = new Map();           // tick -> {inp, ck}
    this.nextInputTick = -1;
    this.delay = MIN_DELAY;
    // **매칭 중에 재둔 값을 물려받는다.** 없으면 -1 (그때는 최대 지연으로 시작)
    this.rtt = (net && net.rtt > 0) ? net.rtt : -1;
    // **서버에도 곧바로 알린다.** 안 알리면 서버가 최대 지연(400ms)으로 시작하고,
    // 클라는 `Math.max(서버 값, 내 값)` 이라 그 값을 그대로 따라간다 —
    // 매칭에서 미리 재둔 게 첫 ping 이 끝날 때까지 아무 소용이 없었다
    if (this.rtt > 0){
      try { this.net.clientSend({ t:'rtt', pid: this.controlled[0], rtt: this.rtt }); }
      catch { /* 무시 */ }
    }
    this.pings = new Map(); this.pingId = 1; this.lastPing = -1e9;
    this.svTick = 0; this.svAt = CLOCK.now();
    const blank = () => ({ dx:0, dy:0, fire:0, fch:100, tkl:0, sh:0, ready:0, go:0, place:null, thr:null, fastReq:0, fastAns:0, bareReq:0, bareAns:0 });
    // 슬롯 수가 늘어도(3대3=6인) 자리가 있어야 한다. 4칸 고정이라
    // 칼전 3대3에서 setReady가 undefined에 쓰다 죽고 화면이 검게 남았다
    this.blank = blank;
    this.pend = Array.from({ length: MAX_PLAYERS }, blank);
    this.sent = [];                    // 아직 서버가 확정하지 않은 내 입력
    this.pred = newState();            // 예측 상태 (화면에 그리는 것)
    this.rx = null; this.ry = null; this.rb = null;   // 렌더 위치 (전원 같은 필터, rb=공)
    this.nextPos = null;               // 다음 틱 위치 (내 캐릭터 서브틱 보간용)
    this.hist = [];                    // 확정 위치 기록 [{tick, p:[[x,y],...]}]
    this.mhist = [];                   // 내 예측 위치 기록 (같은 방식으로 펴기 위해)
    this.offX = 0; this.offY = 0;      // 내 캐릭터 화면 오차 (예측이 틀린 만큼, 시간에 따라 녹는다)
    this.mrt = null;
    this.rt = null;                    // 상대를 그릴 시각 (틱, 소수 포함)
    this.lastInp = null;
    this.tickAt = CLOCK.now();
    this.desync = 0; this.pendingSnap = null;
    // 진단 계기판: 무엇을 받았고 무엇을 보냈는지 전부 센다
    this.stats = { f:0, q:0, snap:0, hello:0, peer:0, other:0, sentIn:0, skipIn:0, sendCalls:0, blocked:0 };
    // 자리별로 '아무것도 안 하는 입력' 이 몇 틱째 이어지는가 (`sendInputs` 가 쉬는 기준)
    this.idleRun = [];
    this.awaitSnap = true;             // 스냅샷을 받아야 시작(또는 재개)할 수 있는 상태
    this.ckHist = new Map();
    // **방 상태는 `Client` 가 가로채도 계속 흘러가야 한다** — 안 그러면 방 화면이 죽는다
    net.toClient = m => { net.always?.(m); this.onMsg(m); };
  }
  onMsg(m){
    const st = this.stats;
    if (m.t === 'f') st.f++;
    else if (m.t === 'q') st.q++;
    else if (m.t === 's') st.snap++;
    else if (m.t === 'hello') st.hello++;
    else if (m.t === 'peer') st.peer++;
    else st.other++;
    if (m.t === 'f'){
      this.frames.set(m.tick, m);
      this.svTick = m.tick; this.svAt = CLOCK.now();
      // 서버가 정한 공통 지연과, 내 실측 RTT로 계산한 최소 안전 지연 중 큰 값
      const own = this.rtt < 0 ? MAX_DELAY
                : clampi(Math.ceil((this.rtt/2 + JITTER_MS) / TICK_MS), MIN_DELAY, MAX_DELAY);
      // 묶어 보낼 때는 **바뀔 때만** 지연 값이 온다 (wire.js) — 마지막에 받은 값을 쓴다
      if (typeof m.d === 'number') this.svD = m.d;
      this.delay = Math.max(this.svD ?? MIN_DELAY, own);
      if (this.nextInputTick < 0 && this.rtt >= 0) this.nextInputTick = this.estServerTick(this.svAt) + this.delay;
    } else if (m.t === 'q'){
      const t0 = this.pings.get(m.id);
      if (t0 !== undefined){
        this.pings.delete(m.id);
        this.rtt = CLOCK.now() - t0;
        // 내 자리는 내가 안다 — 응답엔 이제 `pid` 가 안 실려 온다 (2026-11-02 보내는 양 줄이기)
        this.net.clientSend({ t:'rtt', pid: this.controlled[0], rtt:this.rtt });
        // 연결이 재 두는 값(재접속 직후 `resync` 가 쓴다)도 같이 새로 — 판 중엔 연결 쪽 핑을 쉬므로
        if (typeof this.net.rtt === 'number') this.net.rtt = this.net.rtt < 0 ? this.rtt : this.net.rtt * 0.6 + this.rtt * 0.4;
      }
    } else if (m.t === 'host'){
      // [stated] 방장인지 알려준다 — 결과 화면에서 '다시 하기' 를 그릴지 정한다
      this.isHost = !!m.mine;
      this.onHost?.(this.isHost);
    } else if (m.t === 'watch'){
      // [stated] **인원이 줄어 자리에서 밀려났다** — 그 자리에서 관전으로 바뀐다
      SELF.watching = true; SELF.slot = -1;
      this.onMode?.({ melee: !!m.melee, ffa: !!m.ffa, soccer: !!m.soccer, n: m.n | 0 });
    } else if (m.t === 'roomst'){
      // [stated] **로비 화면이 쓰는 방 상태** — 자리·명단·관전자·방장
      this.room = m;
      this.onRoom?.(m);
    } else if (m.t === 'go'){
      // 방장이 시작을 눌렀다 → 모두 게임 화면으로
      this.onGo?.();
    } else if (m.t === 'mode'){
      // [stated] 방장이 종목을 바꿨다 — 화면이 새 종목으로 다시 차려져야 한다
      this.onMode?.({ melee: !!m.melee, ffa: !!m.ffa, soccer: !!m.soccer, n: m.n | 0 });
    } else if (m.t === 'again'){
      // [stated] **방장이 다시 시작했다** — 결과 화면을 닫고 새 판으로 돌아간다
      this.onAgain?.();
    } else if (m.t === 's'){
      // 접속 시점엔 서버가 이미 여러 틱 진행돼 있어 프레임 1번부터 받을 수 없다.
      // 첫 스냅샷을 그대로 채택해서 그 지점부터 따라간다.
      if (this.awaitSnap && m.tick > 0){
        this.s = normalizeState(cloneState(m.st));
        for (const k of [...this.frames.keys()]) if (k <= m.tick) this.frames.delete(k);
        this.rx = null; this.ry = null; this.rb = null; this.hist = []; this.rt = null;
        this.mhist = []; this.mrt = null; this.offX = 0; this.offY = 0;
        this.awaitSnap = false;
      } else {
        this.pendingSnap = m;
      }
    }
  }
  // 재접속 직후 호출. 옛 프레임·입력을 버리고 서버 스냅샷을 다시 기다린다
  resync(){
    this.awaitSnap = true;
    this.frames.clear();
    this.sent.length = 0;
    this.nextInputTick = -1;
    // **매칭 중에 재둔 값은 살린다.** 여기서 지우면 시작하는 순간 RTT 를 몰라
    // 최대 지연(400ms)으로 출발한다 — 미리 잰 게 소용없어진다
    this.rtt = (this.net && this.net.rtt > 0) ? this.net.rtt : -1;
    this.pings.clear(); this.lastPing = -1e9;
    this.pendingSnap = null;
    this.idleRun = [];                 // 새 연결의 서버는 내 마지막 입력을 모른다 — 가만히 있어도 처음 몇 틱은 다시 보낸다
    if (this.rtt > 0){
      try { this.net.clientSend({ t:'rtt', pid: this.controlled[0], rtt: this.rtt }); }
      catch { /* 무시 */ }
    }
  }
  estServerTick(now){
    const ow = Math.ceil((this.rtt < 0 ? 0 : this.rtt / 2) / TICK_MS);
    return this.svTick + Math.round((now - this.svAt) / TICK_MS) + ow;
  }
  ping(now){
    if (now - this.lastPing < PING_MS) return;
    this.lastPing = now;
    const id = this.pingId++;
    this.pings.set(id, now);
    this.net.clientSend({ t:'p', id, pid: this.controlled[0] });
  }
  sendInputs(now){
    this.stats.sendCalls++;
    if (this.nextInputTick < 0){ this.stats.blocked++; return; }
    const target = this.estServerTick(now) + this.delay;
    // **여기서 nextInputTick 을 뒤로 당기면 안 된다.** 이미 보낸 틱 번호를
    // 다시 보내게 되어 서버와 어긋난다 — 5초 전투에 데싱크가 29번 났다.
    // 시작 렉은 매칭 중에 미리 RTT 를 재는 것으로 해결한다(startPing)
    let guard = 0;
    // [stated] **화면을 잠시 나갔다 오면 그동안 밀린 판이 배속으로 재생됐다.**
    // 진짜 병목은 여기다 — 입력 틱이 **한 프레임에 8씩만** 나아가서
    // 20초(1200틱) 밀리면 150프레임(2.5초) 동안 빨리 감기가 보인다.
    // 많이 밀렸으면 **지금 서버 자리로 건너뛴다** (지난 것을 보여주지 않는다)
    if (target - this.nextInputTick > CATCHUP_SKIP){
      this.nextInputTick = target;
      this.sent.length = 0;              // 못 보낸 옛 입력은 버린다
      this.hist = []; this.mhist = [];   // 지난 위치 기록도 (안 버리면 순간이동처럼 튄다)
      this.offX = 0; this.offY = 0;
      this.rx = null; this.ry = null; this.rb = null;
    }
    while (this.nextInputTick <= target && guard++ < 8){
      const t = this.nextInputTick++;
      this.tickAt = now;
      for (const pid of this.controlled){
        const q = this.slotIn(pid);
        // 모아둔 이동량을 통째로 한 틱에 실으면 안 된다.
        //  - 시뮬이 틱당 maxStep으로 자르므로 넘치는 만큼이 **영영 사라진다**
        //    (60fps가 아닌 기기는 이동이 느려진다. 30fps에서 43%, 90fps에서 10% 손실)
        //  - 남은 틱은 0이 되어 움직임이 뚝뚝 끊기고, 그걸 상대가 외삽으로 이어붙여 더 튄다
        // → 틱마다 maxStep까지만 싣고 **나머지는 다음 틱으로 넘긴다**
        // **버프도 곱해야 한다.** 여기서 다시 자르기 때문에, game.js 가 1.5배로
        // 키워 보내도 이 cap 이 1.0배면 도로 깎여 이속 버프가 통째로 사라진다
        // 한 틱에 실을 수 있는 최대치. **시뮬의 상한과 정확히 같아야 한다**:
        //  - 작으면 그만큼이 영영 사라진다 (이속 버프·AI 배율이 이 이유로 안 먹었다)
        //  - 크면 한 틱에 과하게 실려 시뮬이 자를 때 사라진다 (프레임률 손실)
        // **확정 상태(this.s)를 본다.** 예측을 보면 기기마다 버프 시점이 달라
        // 보내는 양이 갈리고, 그 차이가 화면에 남는다 (폰과 PC가 다르게 보이던 원인)
        const sBf = this.s.bf && this.s.bf[pid];
        const bSpd = (sBf && sBf[BUFF.SPD] > 0) ? BUFF_DEF[BUFF.SPD].mul : 1;
        const aiMul = (this.s.spdMul && this.s.spdMul[pid]) || 1;
        const cap = Math.max(1, (this.s.maxStep || this.pred.maxStep || stepCap())
          * (this.s.fast ? FAST_MUL : 1) * aiMul * bSpd);
        let dx = q.dx, dy = q.dy;
        const len = Math.sqrt(dx*dx + dy*dy);
        if (len > cap){ const k = cap / len; dx = Math.round(dx * k); dy = Math.round(dy * k); }
        const e = { t:'in', pid, tick:t, dx, dy, fire:q.fire, fch:q.fch, tkl:q.tkl, sh:q.sh, ready:q.ready, go:q.go, place:q.place, thr:q.thr, fastReq:q.fastReq, fastAns:q.fastAns, bareReq:q.bareReq, bareAns:q.bareAns };
        // [stated] **가만히 있는 입력은 처음 몇 틱만 보내고 쉰다** (2026-11-02 서버 CPU 줄이기 · 새 앱 `w=3` 만).
        // 서버는 안 온 틱을 '직전 입력의 이동만 이어 쓰기 → 그래도 없으면 무입력(NOIN)' 으로 채운다(`update`).
        // 직전에 받은 것이 '아무것도 안 함' 이면 그 둘이 곧 '아무것도 안 함' 이다 → 서버 계산·화면이 보낸 것과 똑같다.
        // 움직이다 멈춘 첫 몇 틱은 꼭 보낸다(서버가 '직전 = 멈춤' 을 알아야 한다. 하나가 늦어 버려져도 다음 것이 맞춘다)
        const idle = isIdleIn(e);
        const run = this.idleRun[pid] = idle ? (this.idleRun[pid] | 0) + 1 : 0;
        if (idle && run > IDLE_SEND && this.net.lean) this.stats.skipIn++;
        else { this.net.clientSend(e); this.stats.sentIn++; }
        this.sent.push({ tick:t, pid, dx, dy, fire:q.fire, fch:q.fch, tkl:q.tkl, sh:q.sh, ready:q.ready, go:q.go, place:q.place, thr:q.thr, fastReq:q.fastReq, fastAns:q.fastAns, bareReq:q.bareReq, bareAns:q.bareAns });
        // 못 실은 이동량만 남긴다. 탭이 오래 멈췄다 돌아왔을 때 몰아서 튀지 않게 상한을 둔다
        const BACKLOG = cap * 3;
        q.dx = clampi(q.dx - dx, -BACKLOG, BACKLOG);
        q.dy = clampi(q.dy - dy, -BACKLOG, BACKLOG);
        q.fire = 0; q.fch = 100; q.tkl = 0; q.sh = 0; q.ready = 0; q.go = 0; q.place = null; q.thr = null; q.fastReq = 0; q.fastAns = 0; q.bareReq = 0; q.bareAns = 0;
      }
    }
  }
  applyFrames(){
    // [stated] **한쪽 화면을 안 보고 있으면(백그라운드·화면 꺼짐) 브라우저가 화면 갱신을 멈춘다.**
    // 다시 보이면 밀린 몇십 초를 한 프레임에 8틱씩 **빨리 감기로 재생**했다 —
    // "상대가 끊기며 빨라 보인다", "20초 차이 난다", "렉이 심해 안 움직인다" 가 전부 이것.
    // → 밀린 게 1초를 넘으면 재생하지 말고 **최신 스냅샷으로 바로 건너뛴다** (스냅샷은 0.5초마다 온다)
    const sn0 = this.pendingSnap;
    // [stated] **1초 미만으로 밀려도 끊겨 보였다.** 짧게 안 보다 돌아오면(알림 확인, 잠깐 다른 창)
    // 밀린 게 1초가 안 돼 위 조건에 안 걸리고 빨리 감기로 재생됐다.
    // → **화면이 멈췄다 돌아온 것**(직전 호출 뒤 0.25초 넘게 지남)을 알아채면 밀린 양과 상관없이 건너뛴다.
    // 평소엔 프레임마다 불려서(16ms) 이 조건에 안 걸린다
    const nowA = CLOCK.now();
    const paused = this.lastApply > 0 && nowA - this.lastApply > PAUSE_MS;
    this.lastApply = nowA;
    // [stated] **스냅샷은 이제 3초마다만 온다**(예전 0.5초 — 보내는 양 줄이기). 화면을 다시 볼 때는
    // 최신 스냅샷을 **달라고 하고, 올 때까지 밀린 걸 재생하지 않고 기다린다**(최대 0.5초) —
    // 기다리는 동안 굴리면 그게 곧 빨리 감기다. 1초 넘게 밀렸을 때도 달라고 한다
    if (paused){ this.askSnap(nowA, true); this.holdTill = nowA + HOLD_SNAP_MS; }
    else if (this.svTick - this.s.tick > JUMP_TICKS && !(sn0 && sn0.tick - this.s.tick > JUMP_TICKS)) this.askSnap(nowA);
    const waiting = this.holdTill > nowA && !(sn0 && sn0.tick > this.s.tick + 2);
    if (sn0 && (sn0.tick - this.s.tick > JUMP_TICKS || ((paused || this.holdTill > nowA) && sn0.tick > this.s.tick + 2))){
      this.holdTill = 0;
      this.s = normalizeState(cloneState(sn0.st));
      this.pendingSnap = null;
      for (const k of [...this.frames.keys()]) if (k <= sn0.tick) this.frames.delete(k);
      while (this.sent.length && this.sent[0].tick <= this.s.tick) this.sent.shift();
      // 화면 보정값도 새로 잡는다 — 안 그러면 옛 위치에서 새 위치로 미끄러져 간다
      this.rx = null; this.ry = null; this.rb = null; this.hist = []; this.rt = null;
      this.mhist = []; this.mrt = null; this.offX = 0; this.offY = 0;
      this.jumps = (this.jumps | 0) + 1;
    }
    if (waiting) return;
    let guard = 0;
    while (guard++ < 8){
      // [stated] **지금 틱의 스냅샷이 와 있으면 그걸로 갈아 끼우고 나서 굴린다** (2026-10-19 판 시작 데싱크).
      // 서버는 판 밖에서 상태를 바꾸면(전원이 화면에 들어옴·색·이름·자리) 그 자리에서 스냅샷을 보낸다.
      // 그 바뀐 값은 다음 틱 프레임에 실리지 않으므로, 이걸 안 쓰고 굴리면 다음 틱부터 갈린다.
      // 예전엔 0.5초마다 오는 스냅샷이 곧 덮어서 티가 덜 났다
      const snNow = this.pendingSnap;
      if (snNow && snNow.tick === this.s.tick){
        this.s = normalizeState(cloneState(snNow.st));
        this.pendingSnap = null;
      }
      const f = this.frames.get(this.s.tick + 1);
      if (!f) break;
      this.frames.delete(this.s.tick + 1);
      // 서버 값을 그대로 사용해야 결정론 유지. **묶어 보낼 때는 바뀔 때만 온다** —
      // 안 왔으면 지금 상태(스냅샷이나 앞 프레임에서 받은 값)가 곧 서버 값이다
      if (typeof f.ms === 'number') this.s.maxStep = f.ms;
      if (typeof f.lg === 'number') this.s.lag = f.lg;   // 지연 보정도 서버 값을 따른다
      if (typeof f.bv === 'number') this.s.bulletV = f.bv;
      if (typeof f.ct === 'number') this.s.coolT = f.ct;
      step(this.s, f.inp);
      this.lastInp = f.inp;
      // 상대를 그릴 재료. 확정된 위치만 모은다
      this.hist.push({ tick: this.s.tick, p: this.s.p.map(q => [q.x, q.y]) });
      if (this.hist.length > 60) this.hist.shift();
      while (this.sent.length && this.sent[0].tick <= this.s.tick) this.sent.shift();
      // [stated] 새 앱 프레임은 **검사값을 몇 틱마다만** 싣는다 (2026-11-02) — 없는 틱은 건너뛴다
      if (f.ck !== undefined && checksum(this.s) !== f.ck){
        this.desync++;
        const sn = this.pendingSnap;
        if (sn && sn.tick >= this.s.tick){ this.s = normalizeState(cloneState(sn.st)); this.pendingSnap = null; }
        else this.askSnap(CLOCK.now());          // 바로잡을 스냅샷이 없으면 달라고 한다
      }
    }
  }
  /** 최신 스냅샷을 서버에 달라고 한다 (0.5초에 한 번까지 · `force` 면 바로) */
  askSnap(now, force = false){
    if (!force && now - (this.snapAt || -1e9) < 500) return;
    this.snapAt = now;
    try { this.net.clientSend({ t:'snap', pid: this.controlled[0] }); } catch { /* 무시 */ }
  }
  alpha(now){
    const a = (now - this.tickAt) / TICK_MS;
    return a < 0 ? 0 : (a > 1 ? 1 : a);
  }
  // 확정 상태에서 내 입력을 다시 적용해 '지금'까지 앞당긴 상태를 만든다.
  // 내 입력은 sent에 그대로 남아 있으므로 내 캐릭터는 서버와 어긋나지 않는다.
  predict(){
    // 스냅샷을 받기 전에는 확정 상태가 아직 2인용 기본값이라 슬롯 2·3이 없다.
    // 그대로 진행하면 p[SELF.slot]이 undefined라 루프가 죽고 화면이 통째로 검게 남는다
    if (!this.s.p || !this.s.p[SELF.slot]){
      this.seedRender(this.pred);      // 렌더 위치는 미리 채워둔다 (draw가 먼저 돌 수 있다)
      return;
    }
    // [stated] **예측이 확정보다 40틱(0.67초)까지 앞서 달리다 되감기며 순간이동한다.**
    // 그 구간의 상대 입력은 추측이거나 0이라, 멀리 갈수록 틀린 위에 쌓인다.
    // 예측의 목적은 **내 입력을 바로 보여주는 것**이지 미래를 멀리 보는 게 아니다 → 거리를 막는다
    let target = Math.min(this.nextInputTick - 1, this.s.tick + PRED_MAX);
    const p = cloneState(this.s);
    const inputsFor = t => {
      const n = p.n || 2;
      const inp = Array.from({ length: n }, () => ({ dx:0, dy:0, fire:0, sh:0, ready:0, go:0, place:null, thr:null, fastReq:0, fastAns:0, bareReq:0, bareAns:0 }));
      if (this.lastInp && t - this.s.tick <= EXTRAP_MAX){   // 남들은 마지막 입력으로 외삽
        for (let k = 0; k < n; k++){
          const li = this.lastInp[k];
          if (li){ inp[k].dx = li.dx; inp[k].dy = li.dy; }
        }
      }
      for (const e of this.sent) if (e.tick === t) inp[e.pid] = { dx:e.dx, dy:e.dy, fire:e.fire, sh:e.sh, ready:e.ready, go:e.go, place:e.place, thr:e.thr, fastReq:e.fastReq, fastAns:e.fastAns, bareReq:e.bareReq, bareAns:e.bareAns };
      return inp;
    };
    // [stated] **화면을 잠시 나갔다 오면 그동안 밀린 판이 배속으로 재생됐다.**
    // 끊겼다 들어온 것이니 **지난 것을 보여주지 말고 지금 상황부터** 보여준다.
    // 서버가 보낸 마지막 상태로 건너뛰고, 남은 몇 틱만 굴려 따라잡는다
    // `p` 는 이미 **서버가 확정한 상태**에서 복제한 것이다. 밀린 만큼 굴리는 게 배속의 정체다
    // → 많이 밀렸으면 **굴리지 않고 그 자리에서 시작**한다. 지난 위치 기록도 버린다
    if (target - p.tick > CATCHUP_SKIP){
      target = p.tick;
      this.hist = []; this.mhist = []; this.offX = 0; this.offY = 0;
      this.rx = null; this.ry = null; this.rb = null;
    }
    let guard = 0;
    // 내 위치가 **다시 계산하니 달라졌는가**(예측이 틀렸음) — 지난번에 그린 틱과 같은 틱끼리 맞대어
    // 틀린 만큼을 화면 오차(selfOff)로 넘긴다. 화면은 그 자리에서 시작해 짧게 녹아 맞춰진다
    const byTick = new Map(this.mhist.map(e => [e.tick, e]));
    let jx = 0, jy = 0, jt = -1;
    const me = SELF.slot;
    while (p.tick < target && guard++ < 40){
      step(p, inputsFor(p.tick + 1));
      const e = byTick.get(p.tick);
      if (e && p.p[me]){
        if (p.tick > jt){ jx = p.p[me].x - e.p[me][0]; jy = p.p[me].y - e.p[me][1]; jt = p.tick; }
        e.p = p.p.map(q => [q.x, q.y]);
      }
    }
    if (jt >= 0 && (jx || jy) && this.rx){
      if (Math.hypot(jx, jy) < GRID_CH * 5 * FP){ this.offX = (this.offX || 0) - jx; this.offY = (this.offY || 0) - jy; }
    }
    this.pred = p;
    // 화면은 '지금'이 두 틱 사이 어디쯤인지(alpha)로 그린다.
    // 그러려면 **다음 틱 상태**가 있어야 한다. 한 틱 더 굴려서 들고 있는다.
    // 이게 없으면 목표가 프레임당 0·1·2틱씩 튀어 덜컹거리고,
    // 그걸 필터로 펴면 이번엔 뒤처짐이 생긴다. 한 틱 앞을 보면 둘 다 없다
    const nx = cloneState(p);
    step(nx, inputsFor(nx.tick + 1));
    this.nextPos = nx.p.map(q => [q.x, q.y]);
    // 내 예측 위치도 기록해 둔다. 목표 틱이 한 프레임에 2틱 뛰면 그대로 그릴 때
    // 내 캐릭터만 덜컹거려서, 상대와 같은 방식으로 시간 보간해 편다
    if (!this.mhist.length || this.mhist[this.mhist.length - 1].tick !== p.tick){
      this.mhist.push({ tick: p.tick, p: p.p.map(q => [q.x, q.y]) });
      if (this.mhist.length > 20) this.mhist.shift();
    }
    this.seedRender(p);
  }
  // 상대를 그릴 시각. 실시간으로 굴리되 확정 기록 범위 안에 잡아둔다.
  // BUF만큼 뒤에서 그려야 다음 확정 프레임이 조금 늦어도 화면이 안 끊긴다
  renderTick(dt){
    // **지연이 크면 버퍼를 늘린다.** 2틱 고정이면 기록이 늦게 도착할 때
    // 그릴 게 없어 멈췄다가, 도착하면 확 따라잡는다.
    // 편도 지연만큼 여유를 두면 도착 전에 끊기지 않는다.
    // (상한 8틱 = 133ms — 더 늘리면 상대가 너무 과거로 보인다)
    const lag = this.rtt > 0 ? Math.min(8, Math.round(this.rtt / 2 / (1000 / 60))) : 0;
    const BUF = RENDER_BUF + lag;
    if (!this.hist.length) return this.rt;
    const newest = this.hist[this.hist.length - 1].tick;
    const oldest = this.hist[0].tick;
    const want = newest - BUF;
    if (this.rt === null){ this.rt = want; return this.rt; }
    // 목표(want)에 맞춰 흐르는 속도를 미세 조절한다. 자르거나 튀지 않는다
    this.rt += dt * 60 * tickRate(want - this.rt, 1.5);
    if (this.rt < want - 12) this.rt = want - 12;          // 너무 벌어지면 당긴다
    if (this.rt < oldest) this.rt = oldest;
    return this.rt;
  }
  // 내 캐릭터를 그릴 시각. 최신 예측 틱에 최대한 붙이되 실시간으로 흐르게 한다
  // (지연은 최대 1틱 = 17ms. 그 대신 덜컹거림이 사라진다)
  myTick(dt){
    if (!this.mhist.length) return this.mrt;
    const newest = this.mhist[this.mhist.length - 1].tick;
    if (this.mrt === null){ this.mrt = newest; return this.mrt; }
    // **잘라내지 않고 속도를 미세하게 조절한다.** `mrt = newest` 로 자르면
    // 서버 틱이 늦게 오는 프레임마다 화면이 통째로 멈춰 뚝뚝 끊긴다 —
    // 지연이 흔들리는 무선에서 특히 심하다(흔들림 10% → 0%대).
    // 목표보다 뒤처지면 조금 빨리, 앞서면 조금 늦게 흐르게 해 **끊김 없이** 맞춘다
    this.mrt += dt * 60 * tickRate(newest - this.mrt, 0.6);
    if (this.mrt > newest) this.mrt = newest;          // 미래는 그릴 수 없다
    if (this.mrt < newest - 6) this.mrt = newest - 6;  // 너무 벌어지면 당긴다
    return this.mrt;
  }
  // 확정 기록에서 그 시각의 위치를 뽑는다 (두 기록 사이는 선형 보간)
  sampleAt(i, rt, h = this.hist){
    if (h.length < 2 || rt === null) return null;
    let k = h.length - 1;
    while (k > 0 && h[k].tick > rt) k--;
    const A = h[k], B = h[Math.min(k + 1, h.length - 1)];
    if (!A.p[i] || !B.p[i]) return null;
    const span = B.tick - A.tick;
    const f = span > 0 ? Math.max(0, Math.min(1, (rt - A.tick) / span)) : 0;
    return [lerp(A.p[i][0], B.p[i][0], f), lerp(A.p[i][1], B.p[i][1], f)];
  }
  // 렌더 위치를 아직 안 만들었으면 지금 상태로 채운다.
  // draw가 첫 predict보다 먼저 돌 수 있어서, null인 채로 두면 렌더가 죽는다
  seedRender(st){
    if (this.rx || !st || !st.p) return;
    this.rx = st.p.map(q => q.x);
    this.ry = st.p.map(q => q.y);
    // 공도 같이 (축구)
    if (st.ball) this.rb = { x: st.ball.x, y: st.ball.y };
  }

  /** 그리기용 공 위치. **캐릭터와 같은 방식으로 부드럽게 따라간다.**
   *  안 하면 서버 보정이 올 때마다 공이 순간이동한다 — 실제로 "뚝뚝 끊기고
   *  순간이동한다"는 신고를 받았다 */
  ballRender(dt){
    // **확정 상태의 공을 쓴다.** 예측으로 그리면, 공은 **모두의 입력**에 따라 움직이는데
    // 클라는 상대 입력을 모르니 매 프레임 어긋나고 서버 보정 때마다 튄다.
    // 확정본은 조금 늦지만 흔들리지 않는다 — 공은 내 조작이 아니라 반응이 늦어도 티가 덜 난다
    const b = (this.s && this.s.ball) || (this.pred && this.pred.ball);
    if (!b) return null;
    if (!this.rb) this.rb = { x: b.x, y: b.y };
    // [stated] **누가 잡고 있는 공은 그려진 주인의 발밑에 붙인다** (2026-12-01, 그리기 전용 — 시뮬·체크섬 무관).
    // 몸은 '현재' 로 그리는데 공은 확정본(과거)이라, 공을 몰고 달리면 공이 몸 쪽으로 처졌다.
    // 실측(상대가 공을 몰고 내 쪽으로 달릴 때): 공 밑이 발보다 뒤(위)라 몸에 가려지는 프레임
    // 편도 0ms 73% · 40ms 67% · 110ms 70%, 처짐 평균 0.6~3.3px · 상위 10% 2.8~7px (발 앞 여유는 1.2px 뿐).
    // 누가 잡았는지는 **확정본**으로 본다(예측은 상대 입력을 몰라 주인이 왔다 갔다 한다).
    // 방향은 **그려지는 몸과 같은 것**(예측본 face). 잡는 순간의 차이는 0.05초에 녹여 툭 붙지 않게
    const o = this.s ? this.s.ballOwner : -1;
    // [stated] **골 뒤 킥오프에서 공이 0.13초 미끄러져 제자리로 갔다** (2026-12-01, 위 붙이기의 뒤탈) — 골대 안 공과
    // 킥오프 자리가 40px 안쪽이라 '바로 붙이기' 에 안 걸렸다. 사람은 골 연출이 끝나는 프레임에 바로 옮기는데
    // (`updateRender`) 공만 미끄러졌다 → 확정본의 골 연출이 끝나는 그 프레임에 공도 바로 놓는다
    const gT = this.s ? (this.s.goalT | 0) : 0;
    const kickoff = (this.bGoalT | 0) > 0 && gT === 0;
    this.bGoalT = gT;
    const op = o >= 0 && this.pred && this.pred.p && this.pred.p[o];
    if (op && this.rx && this.rx[o] !== undefined && this.ry[o] !== undefined){
      const [fx, fy] = faceVec(op.face);
      const tx = this.rx[o] + (PWf >> 1) + fx * FOOT_OFF, ty = this.ry[o] + (PHf >> 1) + fy * FOOT_OFF;
      if (this.heldBy !== o || kickoff){
        this.heldBy = o;
        this.bOff = kickoff ? { x: 0, y: 0 } : { x: this.rb.x - tx, y: this.rb.y - ty };
        // 킥오프처럼 멀리서 붙는 건 바로 붙인다
        if (this.bOff.x * this.bOff.x + this.bOff.y * this.bOff.y > (40 * FP) * (40 * FP)) this.bOff = { x: 0, y: 0 };
      }
      const kk = Math.exp(-Math.min(dt, 0.1) / 0.05);
      this.bOff.x *= kk; this.bOff.y *= kk;
      this.rb.x = tx + this.bOff.x; this.rb.y = ty + this.bOff.y;
      return this.rb;
    }
    // [stated] **놓는 순간(슛·뺏김) 공이 뒤로 한 번 튀었다** (2026-12-01, 위 수정의 뒤탈) — 붙여 그리던 자리(현재 몸)에서
    // 확정본 공(과거, 몸보다 뒤)으로 바로 따라가 2~3px 뒤로 갔다가 날아갔다(편도 70ms, 내가 찬 공).
    // → 놓인 순간의 차이를 들고 **확정본 공 + 차이** 로 그리며 차이만 0.1초에 녹인다. 공은 차는 쪽으로 빨리 가므로 뒤로 안 간다
    if (this.heldBy >= 0){
      this.rOff = { x: this.rb.x - b.x, y: this.rb.y - b.y };
      if (this.rOff.x * this.rOff.x + this.rOff.y * this.rOff.y > (40 * FP) * (40 * FP)) this.rOff = null;
    }
    this.heldBy = -1;
    if (kickoff){ this.rOff = null; this.rb.x = b.x; this.rb.y = b.y; return this.rb; }
    if (this.rOff){
      const kr = Math.exp(-Math.min(dt, 0.1) / 0.1);
      const nx = b.x + this.rOff.x * kr, ny = b.y + this.rOff.y * kr;
      // 확정본은 묶음으로 띄엄띄엄 와서 공이 몇 프레임 제자리일 때가 있다 — 그때 차이만 녹이면 그만큼 뒤로 간다.
      // **공이 날아가는 반대쪽으로는 안 움직인다**: 그 프레임은 제자리에 두고 차이를 다시 잰다
      if ((nx - this.rb.x) * (b.vx || 0) + (ny - this.rb.y) * (b.vy || 0) < 0){
        this.rOff.x = this.rb.x - b.x; this.rOff.y = this.rb.y - b.y;
        return this.rb;
      }
      this.rOff.x *= kr; this.rOff.y *= kr;
      if (Math.abs(this.rOff.x) < 0.02 * FP && Math.abs(this.rOff.y) < 0.02 * FP) this.rOff = null;
      else { this.rb.x = nx; this.rb.y = ny; return this.rb; }
    }
    const k = 1 - Math.exp(-SMOOTH_RATE * Math.min(dt, 0.1));
    this.rb.x += (b.x - this.rb.x) * k;
    this.rb.y += (b.y - this.rb.y) * k;
    // 킥오프처럼 **멀리 옮겨진 경우는 그냥 붙인다** (끌려가듯 미끄러지면 더 어색하다)
    const dx = b.x - this.rb.x, dy = b.y - this.rb.y;
    if (dx * dx + dy * dy > (40 * FP) * (40 * FP)){ this.rb.x = b.x; this.rb.y = b.y; }
    return this.rb;
  }
  // 내 캐릭터는 틱 보간(지연 0), 상대는 따라가기 필터로 부드럽게.
  // 필터 계수를 프레임당 고정값으로 두면 주사율에 따라 수렴 속도가 달라진다
  // (120Hz 폰에서는 60Hz PC의 두 배로 빨리 따라붙어 상대가 확확 튀어 보임).
  // dt 기준 지수 감쇠로 바꿔야 주사율과 무관하게 같은 시간에 같은 만큼 수렴한다.
  updateRender(a, dt = 1 / 60){
    if (!this.rx || !this.pred.p[SELF.slot]) return;
    // [stated] **골 넣고 제자리로 갈 때 캐릭터가 걸어서 간다.** 그 사이에 경기가 이미 시작돼 있다.
    // 시뮬은 킥오프에서 좌표를 바로 넣는데(순간이동), 화면은 그걸 **거리**로만 판단해
    // 문턱보다 짧으면 평범한 보정으로 보고 미끄러뜨린다 — 걸어가는 것처럼 보인 이유다.
    // 거리로 재지 말고 **킥오프인 것을 직접 안다**: 골 연출이 끝나는 그 프레임에 화면을 맞춘다
    const gT = this.pred.goalT | 0;
    if ((this._lastGoalT | 0) > 0 && gT === 0){
      this.offX = 0; this.offY = 0;
      for (let i = 0; i < this.pred.p.length; i++){
        this.rx[i] = this.pred.p[i].x; this.ry[i] = this.pred.p[i].y;
      }
    }
    this._lastGoalT = gT;
    // 보정 속도 상한. 낮추면 매끄럽고 높이면 빨리 따라붙는다 — 정확히 맞바꿈이다.
    // **1.0배 = 상대가 실제 최고 속도를 절대 넘지 않는다.**
    // 보정을 빨리 하려고 이 값을 올리면 그만큼 상대가 순간적으로 빨라 보인다.
    // 칼전만 2배로 뒀다가 "상대만 엄청 빠르게 보인다"는 지적을 받고 되돌렸다.
    // 몸 겹침이 조금 늘어나는 건 감수한다 — 빨라 보이는 쪽이 훨씬 거슬린다
    const capMul = 1.0;
    // **버프를 먹은 사람은 그만큼 빨리 따라가야 한다.**
    // 이 상한이 1.0배 고정이라, 상대가 1.5배로 움직여도 화면은 1.0배까지만 따라가
    // 계속 뒤처진 채로 보였다 — "내 폰에선 빨라지는데 상대가 보기엔 안 빨라 보인다"
    // [stated] **상대가 더 빨라 보인다(칼전).** 이 상한에 **칼전 감속이 빠져 있었다** —
    // 실제 속도는 `maxStep x MELEE_SPD` 인데 따라잡기는 `maxStep` 까지 허용돼
    // **실제보다 2.1배 빠르게 붙었다.** 내 캐릭터는 다른 경로로 그려서 안 걸리니 상대만 빨라 보인다
    const base = capMul * (this.pred.maxStep || stepCap())
               * (this.pred.melee ? MELEE_SPD : 1)
               * (this.pred.fast ? FAST_MUL : 1);
    // [stated] **태클이 닿지도 않았는데 넘어진다** (2026-12-07) — 상대 태클은 달리기보다 빠른데(미끄러짐)
    // 화면 따라잡기가 달리기 속도로 잘려, 넘어지는 순간 내 화면엔 태클한 사람이 몸 하나~둘(9~19px) 뒤에
    // 그려져 있었다(편도 60~100ms 재현). 태클 동안과 그 직후 잠깐은 상한을 풀어 바로 붙게 한다
    const tackling = i => {
      const q = this.pred.soccer && this.pred.p[i];
      return !!q && ((q.tkl | 0) > 0 || (q.tklCool | 0) > TACKLE_COOL - TACKLE_CATCH);
    };
    const capOf = i => base * (tackling(i) ? TACKLE_CAPK : 1)
      * (((this.pred.spdMul && this.pred.spdMul[i]) || 1))
      * ((this.pred.bf && this.pred.bf[i] && this.pred.bf[i][BUFF.SPD] > 0)
          ? BUFF_DEF[BUFF.SPD].mul : 1);
    const rt = this.renderTick(dt);
    const mrt = this.myTick(dt);
    // **모두 같은 시각(현재)으로 그린다.** 한 화면에 두 시각을 섞으면 반드시 어긋난다:
    //  - 상대 몸을 과거로 그리면 칼전에서 몸이 통과해 보이고(프레임의 79%)
    //  - 총알은 세로로만 날아가 x가 쏜 순간 그대로라, 몸만 과거로 밀어도 **총구가 안 맞는다**
    //    (총알 y를 밀어봐야 x는 그대로 → 편도 60ms에서 11.7px 어긋남)
    // 상대 입력을 미리 알 수 없어 예측은 가끔 틀린다. 그 오차는 여러 프레임에 걸쳐 녹인다
    const predictFoe = true;   // 아래 주석 참고 — 두 모드 다 '현재'로 통일
    for (let i = 0; i < this.pred.p.length; i++){        // 2대2는 네 명 다 보정해야 한다
      if (this.rx[i] === undefined){
        this.rx[i] = this.pred.p[i].x; this.ry[i] = this.pred.p[i].y;
      }
      let gx, gy;
      if (i === SELF.slot){
        // 내 캐릭터는 늘 현재. 목표 틱이 한 프레임에 2틱 뛸 때 덜컹거리지 않게
        // 기록을 시간 보간한다 (지연 최대 1틱 = 17ms)
        const at = this.sampleAt(i, mrt, this.mhist);
        const nx = this.nextPos && this.nextPos[i];
        if (at){ gx = at[0]; gy = at[1]; }
        else {
          gx = nx ? lerp(this.pred.p[i].x, nx[0], a) : this.pred.p[i].x;
          gy = nx ? lerp(this.pred.p[i].y, nx[1], a) : this.pred.p[i].y;
        }
        // [stated] **"캐릭터조차 렉 걸려서 움직인다"** (2026-11-23) — **내 캐릭터는 속도 상한으로 자르지 않는다.**
        // 상한으로 자르면 한 번 벌어진 차이(몸싸움 예측 틀림·킥오프)가 내가 최고 속도로 움직이는 동안
        // 영영 안 줄어들었다(끌림 — 지연 10ms 에서도 3px 넘게 뒤처진 화면 10~16%, 24px 가 달리는 내내).
        // 이제 조작은 바로 보이고, 예측이 틀린 만큼(offX/offY)만 **시간 기준**으로 녹인다(SELF_TAU).
        // 툭 튀지 않게 하는 건 아래 **화면 이동 상한(걷는 속도의 2배)** 이 맡는다.
        // 측정(scratchpad/feel/feelsoc2.mjs, 축구 몸싸움·RTT 90): 끌림 >3px 17~28% → 3~5%,
        // 본 위치 오차 >3px 19~31% → 5~8%, 크게 튐(걷는 속도 3배 넘게) 0 그대로
        const kk = Math.exp(-Math.min(dt, 0.1) / SELF_TAU);
        this.offX = (this.offX || 0) * kk; this.offY = (this.offY || 0) * kk;
        if (Math.abs(this.offX) < 1 && Math.abs(this.offY) < 1){ this.offX = 0; this.offY = 0; }
        const snapD = GRID_CH * 5 * FP;                     // 순간이동(차원문·킥오프)은 바로 옮긴다
        const wx = gx + this.offX, wy = gy + this.offY;
        const md = Math.hypot(wx - this.rx[i], wy - this.ry[i]);
        if (md > snapD){ this.offX = 0; this.offY = 0; [this.rx[i], this.ry[i]] = [gx, gy]; continue; }
        // 화면 이동 상한은 **걷는 속도의 2배** — 망이 몰려 예측이 한 프레임에 여러 틱 뛰어도
        // 툭 튀지 않고, 그래도 최고 속도로 달리는 중에 걷는 속도만큼 여유가 있어 차이가 줄어든다
        // (예전엔 1배라 영영 안 줄었다). 나쁜 망 검사(`latenet`)가 프레임당 2px 를 넘는지 본다
        const ml = capOf(i) * Math.max(0.2, dt * 60) * SELF_CAPK;
        if (md > ml){ const r = ml / md; this.rx[i] += (wx - this.rx[i]) * r; this.ry[i] += (wy - this.ry[i]) * r; }
        else { this.rx[i] = wx; this.ry[i] = wy; }
        continue;
      } else if (predictFoe){
        // 현재로 예측하고, 틀린 만큼은 여러 프레임에 걸쳐 녹인다
        const nx = this.nextPos && this.nextPos[i];
        const tx = nx ? lerp(this.pred.p[i].x, nx[0], a) : this.pred.p[i].x;
        const ty = nx ? lerp(this.pred.p[i].y, nx[1], a) : this.pred.p[i].y;
        const k = 1 - Math.exp(-SMOOTH_RATE * Math.min(dt, 0.1));
        gx = this.rx[i] + (tx - this.rx[i]) * k;
        gy = this.ry[i] + (ty - this.ry[i]) * k;
      } else {
        const at = this.sampleAt(i, rt);
        gx = at ? at[0] : this.pred.p[i].x;
        gy = at ? at[1] : this.pred.p[i].y;
      }
      // 보정이 들어와도 순간이동하지 않도록 한 프레임 이동량에 상한을 둔다
      // **프레임 시간에 정확히 비례해야 한다.** `Math.max(1, …)` 은 60fps 미만만
      // 생각한 것이라, 90fps 에서 1.5배 · 120fps 에서 2배로 상한이 부풀려졌다 —
      // 고주사율 폰에서 상대가 두 배로 빨라 보이던 원인.
      // 아주 낮은 프레임률에서 0 이 되지 않게 바닥만 둔다
      const lim = capOf(i) * Math.max(0.2, dt * 60);
      const ddx = gx - this.rx[i], ddy = gy - this.ry[i];
      const dd = Math.sqrt(ddx * ddx + ddy * ddy);
      // **순간이동은 상한을 건너뛴다.** 차원문으로 건너뛴 것을 상한으로 자르면
      // 캐릭터가 화면을 가로질러 미끄러지듯 흘러간다.
      // 문턱은 **아레나 크기 기준**으로 넉넉히 잡는다 — 상한의 배수로 잡으면
      // 평범한 보정까지 순간이동으로 오해해 상대가 튀어 보인다(pace 검사가 잡았다)
      const TELEPORT = GRID_CH * 5 * FP;
      if (dd > TELEPORT){ /* 그대로 둔다 = 즉시 나타난다 */ }
      else if (dd > lim){ gx = this.rx[i] + ddx * lim / dd; gy = this.ry[i] + ddy * lim / dd; }
      this.rx[i] = gx; this.ry[i] = gy;
    }
  }
  setCfg(cfg){ this.net.clientSend({ t:'cfg', cfg }); }
  // 슬롯 자리를 보장한다. 4칸 고정이던 탓에 6인전에서 undefined에 쓰다 죽었다
  slotIn(slot){
    if (!this.pend[slot]) this.pend[slot] = this.blank();
    return this.pend[slot];
  }
  input(pid, dx, dy, fire){
    if (!this.controlled.includes(pid)) return;
    if (dx) this.slotIn(pid).dx += Math.round(dx * FP);
    if (dy) this.slotIn(pid).dy += Math.round(dy * FP);
    if (fire) this.slotIn(pid).fire = 1;
  }
  // 아이템 배치·설치 완료도 같은 입력 경로로 보낸다 (서버가 검증)
  // from을 주면 그 자리의 아이템을 옮긴다
  place(pid, k, c, r, from){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).place = from ? { k, c, r, from } : { k, c, r };
  }
  requestFast(pid){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).fastReq = 1;
  }
  // 노템전: 엄폐물·투척물 없이 기본 공격만
  requestBare(pid){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).bareReq = 1;
  }
  answerBare(pid, ok){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).bareAns = ok ? 1 : 2;
  }
  answerFast(pid, ok){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).fastAns = ok ? 1 : 2;
  }
  // 방패 들기 (칼전)
  raiseShield(pid){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).sh = 1;
  }
  // 축구 슛. **입력의 `fire` 비트**를 세운다 — 다른 조작과 같은 길로 서버에 간다
  kick(pid, ch = 100){
    if (!this.controlled.includes(pid)) return;
    const q = this.slotIn(pid);
    q.fire = 1;
    q.fch = Math.max(0, Math.min(100, ch | 0));   // 차징 세기 0~100
  }
  // 축구 태클. 슛과 **다른 비트**여야 한다 — 같이 쓰면 세기를 구분 못 한다
  tackle(pid){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).tkl = 1;
  }
  // 준비완료(2단계). 설치 완료를 누른 사람만 서버가 받아준다
  setGo(pid){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).go = 1;
  }
  setReady(pid){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).ready = 1;
  }
  // 던지기: ch는 0~100 정수 (누른 시간 비율)
  throwItem(pid, k, ch){
    if (!this.controlled.includes(pid)) return;
    this.slotIn(pid).thr = { k, ch: Math.max(0, Math.min(100, Math.round(ch))) };
  }
}
