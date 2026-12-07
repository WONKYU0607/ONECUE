// [stated] **축구 태클이 너무 빠르고, 닿지도 않았는데 넘어진다** (2026-12-07)
//
// 원인 둘 (재현해서 잼):
//  1. 미끄러지는 동안 **스틱 이동이 그 위에 더해졌다** — 첫 5틱이 달리기의 2.4배, 몸 사이 30px(몸 폭 9px 의 세 배)
//     밖에서도 걸렸다 → 태클 중에는 미끄러짐만
//  2. 상대 화면의 따라잡기 상한이 **달리기 속도**라, 달리기보다 빠른 태클을 못 따라가
//     넘어지는 순간 피해자 화면엔 태클한 사람이 몸 하나~둘(9~19px) 뒤에 그려져 있었다 → 태클 동안은 상한을 푼다
import { assert } from './harness.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const { newState, step, kickoff, NOIN, cloneState } = await import('../src/game/sim.js');
const { Server, Client, setClock } = await import('../src/game/net.js');
const C = await import('../src/game/config.js');
const B = await import('../src/game/ball.js');
const { PH_PLAY, FP, SELF } = C;

function field(){
  const s = newState(2, false, false, true);
  s.phase = PH_PLAY; s.clock = B.SOCCER_TICKS; kickoff(s, -1);
  s.ballOwner = -1; s.freeT = 0; s.ball.x = 30 * FP; s.ball.y = 240 * FP; s.ball.vx = 0; s.ball.vy = 0;
  return s;
}
const put = (p, x, y) => { p.x = Math.round(x * FP); p.y = Math.round(y * FP); };
const RUN = -3 * FP;     // 스틱을 끝까지 민 위쪽 (시뮬이 최고 속도로 자른다)

console.log('태클 중에는 스틱으로 안 움직인다 — 미끄러짐만');
{
  const slide = hold => {
    const s = field(); put(s.p[0], 88, 200); put(s.p[1], 20, 80); s.p[0].face = 0;
    const y0 = s.p[0].y, d = [];
    for (let t = 0; t < B.TACKLE_TICKS; t++){ step(s, [{ ...NOIN, tkl: t === 0 ? 1 : 0, dy: hold ? RUN : 0 }, NOIN]); d.push((y0 - s.p[0].y) / FP); }
    return d;
  };
  const a = slide(false), b = slide(true);
  // 누른 틱은 이미 그 틱의 이동이 끝난 뒤라 한 틱만 더 간다
  assert(b[B.TACKLE_TICKS - 1] - a[B.TACKLE_TICKS - 1] < 1.0, `  스틱을 밀어도 거의 같다 (${a[25].toFixed(1)} → ${b[25].toFixed(1)}px)`);
  assert(b[4] < 6.5, `  첫 5틱 ${b[4].toFixed(1)}px (예전 8.7px — 달리기의 2.4배)`);
}

console.log('걸리는 거리 — 스틱을 밀어도 몸 사이 13px 안쪽');
{
  const reach = hold => {
    let max = -1;
    for (let g = 0; g <= 40; g += 0.5){
      const s = field(); put(s.p[1], 88, 150); put(s.p[0], 88, 150 + C.PHf / FP + g); s.p[0].face = 0;
      let hit = false;
      for (let t = 0; t < 30 && !hit; t++){ step(s, [{ ...NOIN, tkl: t === 0 ? 1 : 0, dy: hold ? RUN : 0 }, NOIN]); hit = s.p[1].stun > 0; }
      if (hit) max = g;
    }
    return max;
  };
  const a = reach(false), b = reach(true);
  assert(a > 5 && b <= 13, `  스틱 안 밂 ${a}px · 민 채 ${b}px (예전 민 채 30px)`);
}

console.log('피해자 화면 — 넘어지는 순간 태클한 사람이 붙어 있다 (서버 + 앱 2개, 편도 지연)');
function victimView(L, press){
  let now = 0; const q = [];
  setClock({ now: () => now, delay: (fn, d) => q.push([now + d, fn]) });
  const cs = [];
  const srv = new Server({ clientSend(){}, close(){}, serverSend(m, pid){
    for (const i of (pid === undefined ? cs.map((_, k) => k) : [pid])) q.push([now + L, () => cs[i] && cs[i].onMsg(JSON.parse(JSON.stringify(m)))]);
  } }, 2, false, false, true);
  Object.assign(SELF, { n: 2, melee: false, ffa: false, soccer: true });
  for (let i = 0; i < 2; i++) cs.push(new Client({ clientSend(m){ q.push([now + L, () => srv.onMsg({ ...m, pid: i })]); }, serverSend(){}, close(){} }, [i]));
  for (const c of cs) c.onMsg({ t: 's', tick: srv.s.tick, st: cloneState(srv.s) });
  const gap = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx) - C.PWf, Math.abs(ay - by) - C.PHf) / FP;
  let stage = 0, at = -1, pressed = false, seen = null;
  for (let f = 0; f < 60 * 30 && !seen; f++){
    for (let i = 0; i < 2; i++){
      SELF.slot = i; const c = cs[i]; c.ping(now);
      const si = c.slotIn(i); si.ready = 1; si.go = 1;
      if (stage === 2 && i === 0){
        c.input(0, 0, -3, 0);                        // 상대 쪽으로 달리며
        const p = c.pred.p;
        if (!pressed && gap(p[0].x, p[0].y, p[1].x, p[1].y) <= press){ c.tackle(0); pressed = true; }
      }
      c.sendInputs(now);
    }
    srv.update(now);
    if (stage === 0 && srv.s.phase === PH_PLAY && srv.s.tick > 20){
      const s = srv.s; s.ballOwner = -1; s.ball.x = 20 * FP; s.ball.y = 240 * FP; s.ball.vx = 0; s.ball.vy = 0;
      put(s.p[1], 84, 120); s.p[1].face = 1; put(s.p[0], 84, 174); s.p[0].face = 0;
      for (const c of cs) c.onMsg({ t: 's', tick: s.tick, st: cloneState(s) });
      stage = 1; at = f;
    }
    if (stage === 1 && f > at + 40) stage = 2;
    now += 1000 / 60;
    q.sort((x, y) => x[0] - y[0]);
    while (q.length && q[0][0] <= now) q.shift()[1]();
    for (let i = 0; i < 2; i++){ SELF.slot = i; const c = cs[i]; c.applyFrames(); c.predict(); c.updateRender(c.alpha(now), 1 / 60); }
    const v = cs[1];
    if (stage === 2 && v.rx && (v.pred.p[1].stun | 0) > 0) seen = gap(v.rx[0], v.ry[0], v.rx[1], v.ry[1]);
  }
  return seen;
}
// 편도 150ms(먼 서버)는 태클 모션이 끝난 뒤에야 넘어짐이 보여, 직후 잠깐 상한을 더 풀어 둔 것이 붙게 한다
for (const [L, max] of [[60, 2], [100, 2], [150, 4]]){
  const g = victimView(L, 12);
  assert(g != null && g <= max, `  편도 ${L}ms — 넘어지는 순간 화면 간격 ${g == null ? '안 걸림' : g.toFixed(1) + 'px'} (예전 9~19px)`);
}

console.log('tackle.test.js 통과');
