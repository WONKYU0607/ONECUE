// [stated] **축구 태클이 너무 빠르고, 닿지도 않았는데 넘어진다** (2026-12-07)
//
// 원인 둘 (재현해서 잼):
//  1. 미끄러지는 동안 **스틱 이동이 그 위에 더해졌다** — 첫 5틱이 달리기의 2.4배, 몸 사이 30px(몸 폭 9px 의 세 배)
//     밖에서도 걸렸다 → 태클 중에는 미끄러짐만
//  2. 상대 화면의 따라잡기 상한이 **달리기 속도**라, 달리기보다 빠른 태클을 못 따라가
//     넘어지는 순간 피해자 화면엔 태클한 사람이 몸 하나~둘(9~19px) 뒤에 그려져 있었다 → 태클 동안은 상한을 푼다
//
// [stated] 2026-12-11 영상: **내 태클과 상대 태클이 다르게 보인다**
//  - 내 화면에서 **상대 태클은 4배로 3~4프레임 튀었다**(위 2번에서 푼 상한 4배 + 상대 태클을 늦게 앎), 내 태클은 1.7배
//  → 상대 태클 상한 = 내 캐릭터 상한(2배). 태클 자체(속도·거리)는 그대로 — [stated] "태클은 그대로 놔두고 속도 다른 것만"
//    (미끄러짐을 달리기 속도로 낮추는 안은 뒤에서 쫓는 태클이 절대 안 걸려 버림)
//    대신 넘어지는 순간 간격이 최대 5.1px(4배 때 3.6px)
//  + 걸리면 그 자리에서 멈춰 붙어서 태클하면 자세가 거의 안 보였다 → 걸린 뒤 0.2초 자세를 남긴다(그림만)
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
// 상한 2배(2026-12-11): 실측 12px 에서 누름 -3.4/-0.8/4.3/4.8px · 6px 에서 누름 2.1/5.1/3.7/0.5px (편도 30/60/100/150ms).
// 상한 1배(12-07 이전)면 9~19px
for (const [L, m12, m6] of [[30, 1, 3], [60, 1, 6], [100, 5, 4.5], [150, 5.5, 1.5]]){
  const g = victimView(L, 12), h = victimView(L, 6);
  assert(g != null && g <= m12 && h != null && h <= m6, `  편도 ${L}ms — 넘어지는 순간 화면 간격 ${g == null ? '안 걸림' : g.toFixed(1) + 'px'} · 붙어서 ${h == null ? '안 걸림' : h.toFixed(1) + 'px'} (예전 9~19px)`);
}

console.log('내 화면 — 내 태클과 상대 태클이 같은 속도로 보인다 (서버 + 앱 2개)');
function slideOnMyScreen(L, who){
  let now = 0; const q = [];
  setClock({ now: () => now, delay: (fn, d) => q.push([now + d, fn]) });
  const cs = [];
  const srv = new Server({ clientSend(){}, close(){}, serverSend(m, pid){
    for (const i of (pid === undefined ? cs.map((_, k) => k) : [pid])) q.push([now + L, () => cs[i] && cs[i].onMsg(JSON.parse(JSON.stringify(m)))]);
  } }, 2, false, false, true);
  Object.assign(SELF, { n: 2, melee: false, ffa: false, soccer: true });
  for (let i = 0; i < 2; i++) cs.push(new Client({ clientSend(m){ q.push([now + L, () => srv.onMsg({ ...m, pid: i })]); }, serverSend(){}, close(){} }, [i]));
  for (const c of cs) c.onMsg({ t: 's', tick: srv.s.tick, st: cloneState(srv.s) });
  let stage = 0, at = -1; const xs = [];
  for (let f = 0; f < 60 * 30; f++){
    for (let i = 0; i < 2; i++){
      SELF.slot = i; const c = cs[i]; c.ping(now);
      const si = c.slotIn(i); si.ready = 1; si.go = 1;
      if (stage === 2 && i === who){ c.input(i, 3, 0, 0); if (f === at + 70) c.tackle(i); }   // 옆으로 달리다 태클
      c.sendInputs(now);
    }
    srv.update(now);
    if (stage === 0 && srv.s.phase === PH_PLAY && srv.s.tick > 20){
      const s = srv.s; s.ballOwner = -1; s.ball.x = 150 * FP; s.ball.y = 100 * FP; s.ball.vx = 0; s.ball.vy = 0;
      put(s.p[0], 40, 200); s.p[0].face = 3; put(s.p[1], 40, 140); s.p[1].face = 3;
      for (const c of cs) c.onMsg({ t: 's', tick: s.tick, st: cloneState(s) });
      stage = 1; at = f;
    }
    if (stage === 1 && f > at + 40) stage = 2;
    now += 1000 / 60;
    q.sort((x, y) => x[0] - y[0]);
    while (q.length && q[0][0] <= now) q.shift()[1]();
    for (let i = 0; i < 2; i++){ SELF.slot = i; const c = cs[i]; c.applyFrames(); c.predict(); c.updateRender(c.alpha(now), 1 / 60); }
    if (stage === 2 && f >= at + 60 && f < at + 150 && cs[0].rx) xs.push(cs[0].rx[who] / FP);     // 늘 내(0번) 화면
  }
  const st = xs.slice(1).map((v, k) => v - xs[k]);
  const run = st.slice(0, 8).reduce((a, b) => a + b, 0) / 8;
  return Math.max(...st) / run;
}
for (const L of [30, 60, 100]){
  const mine = slideOnMyScreen(L, 0), foe = slideOnMyScreen(L, 1);
  // 상대 태클은 늦게 알아 따라잡아야 해서 내 태클보다 조금 빠를 수밖에 없다 — 2배(내 캐릭터 상한)까지
  assert(mine <= 2.05 && foe <= 2.05 && foe <= mine * 1.3, `  편도 ${L}ms — 최고 속도 내 태클 ${mine.toFixed(2)}배 · 상대 태클 ${foe.toFixed(2)}배 (예전 1.7배 · 4.0배)`);
}

console.log('걸린 뒤에도 태클 자세가 0.2초 남는다 (그림만 — 이동·판정은 그대로)');
{
  const s = field(); put(s.p[1], 88, 150); put(s.p[0], 88, 150 + C.PHf / FP + 1); s.p[0].face = 0;
  let hitAt = -1;
  const pose = [];
  for (let t = 0; t < 30; t++){
    step(s, [{ ...NOIN, tkl: t === 0 ? 1 : 0 }, NOIN]);
    if (hitAt < 0 && s.p[1].stun > 0) hitAt = t;
    if (hitAt >= 0) pose.push(((s.p[0].tkl | 0) > 0 || (s.p[0].tkPose | 0) > 0) ? 1 : 0);
  }
  const n = pose.indexOf(0);
  assert(hitAt >= 0 && s.p[0].tkl === 0, `  붙어서 태클 → ${hitAt}틱에 걸리고 미끄러짐은 그 자리에서 멈춘다`);
  assert(n >= B.TACKLE_POSE && n <= B.TACKLE_POSE + 1, `  걸린 뒤 자세 ${n}틱 (0.2초 = ${B.TACKLE_POSE}틱, 예전 0~1틱)`);
  const k = field(); put(k.p[0], 88, 200); k.p[0].tkPose = 5;
  const y0 = k.p[0].y; step(k, [{ ...NOIN, dy: RUN }, NOIN]);
  assert(k.p[0].y < y0, '  자세가 남은 동안에도 스틱으로 움직인다 (판정·이동은 그대로)');
}

console.log('tackle.test.js 통과');
