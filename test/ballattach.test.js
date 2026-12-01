// **잡힌 공은 그려진 주인의 발밑에 붙어 그려지는가** (그리기 전용 — `Client.ballRender`)
//
// [stated] 2026-12-01 — 상대가 공을 몰고 내 쪽으로 오면 공이 몸 뒤에 가려졌다. 그리는 순서만 고쳐서는
// 안 됐다: 몸은 '현재' 로 그리는데 공은 확정본(과거)이라, **달리는 동안 공이 몸 쪽으로 처져**
// 발 앞 여유(1.2px)를 넘었다. 내 드리블도 공이 발보다 최대 12px 늦었다(편도 70ms)
import { assert } from './harness.js';
const CFG = await import('../src/game/config.js');
const { Client } = await import('../src/game/net.js');
const { FOOT_OFF } = await import('../src/game/ball.js');
CFG.setArena(2, false, false, true);
const FP = CFG.FP;
const fake = () => ({
  s: { ballOwner: -1, ball: { x: 90 * FP, y: 150 * FP } },
  pred: { p: [{ face: 0 }, { face: 1 }], ball: { x: 90 * FP, y: 150 * FP } },
  rx: [40 * FP, 80 * FP], ry: [200 * FP, 120 * FP]
});
const R = (c, dt = 1 / 60) => Client.prototype.ballRender.call(c, dt);
const want = (c, i) => {
  const f = [[0, -1], [0, 1], [-1, 0], [1, 0]][c.pred.p[i].face];
  return { x: c.rx[i] + (CFG.PWf >> 1) + f[0] * FOOT_OFF, y: c.ry[i] + (CFG.PHf >> 1) + f[1] * FOOT_OFF };
};

console.log('주인이 있으면 그려진 몸의 발밑에 붙는다');
{
  const c = fake();
  R(c);                                              // 굴러가는 공으로 시작
  c.s.ballOwner = 1;
  // 확정본 공은 몸보다 4px 뒤(위)에 처져 있다 — 망 지연
  c.s.ball = { x: want(c, 1).x, y: want(c, 1).y - 4 * FP };
  for (let k = 0; k < 30; k++) R(c);                 // 잡는 순간의 차이를 녹일 시간
  let b = R(c), w = want(c, 1);
  assert(Math.abs(b.x - w.x) < 0.05 * FP && Math.abs(b.y - w.y) < 0.05 * FP,
    `  발밑 (${(b.x / FP).toFixed(2)},${(b.y / FP).toFixed(2)} / 원하는 ${(w.x / FP).toFixed(2)},${(w.y / FP).toFixed(2)})`);
  // 달린다 — 몸이 움직인 **그 프레임에** 공도 같이
  let worst = 0;
  for (let k = 0; k < 60; k++){
    c.ry[1] += 0.5 * FP; c.s.ball.y += 0.5 * FP * (k % 3 === 0 ? 1 : 0);   // 확정본은 띄엄띄엄 늦게 온다
    b = R(c); w = want(c, 1);
    worst = Math.max(worst, Math.abs(b.y - w.y) / FP);
  }
  assert(worst < 0.01, `  달리는 동안 처지지 않는다 (최대 ${worst.toFixed(3)}px)`);
  // 방향을 바꾸면 공도 그쪽 발밑
  c.pred.p[1].face = 3;
  for (let k = 0; k < 30; k++) R(c);
  b = R(c); w = want(c, 1);
  assert(Math.abs(b.x - w.x) < 0.05 * FP && b.x > c.rx[1] + (CFG.PWf >> 1), '  오른쪽을 보면 오른발 앞');
}

console.log('잡는 순간은 툭 붙지 않고 짧게 녹인다');
{
  const c = fake();
  R(c);
  c.s.ballOwner = 0;                                 // 공(90,150)에서 몸(40,200)은 멀다 → 40px 넘으면 바로
  const near = fake(); R(near);
  near.rx[0] = 85 * FP; near.ry[0] = 150 * FP; near.s.ballOwner = 0;
  const b0 = { ...R(near) };
  const w = want(near, 0);
  const d0 = Math.hypot(b0.x - w.x, b0.y - w.y) / FP;
  assert(d0 > 0.5, `  첫 프레임은 아직 붙기 전 (${d0.toFixed(2)}px 남음)`);
  for (let k = 0; k < 30; k++) R(near);
  const b1 = R(near);
  assert(Math.hypot(b1.x - w.x, b1.y - w.y) / FP < 0.05, '  0.5초 안에 다 붙는다');
  const bf = R(c), wf = want(c, 0);
  assert(Math.hypot(bf.x - wf.x, bf.y - wf.y) / FP < 0.05, '  40px 넘게 떨어진 곳(킥오프)은 바로 붙인다');
}

console.log('골 뒤 킥오프: 40px 안쪽이어도 미끄러지지 않고 바로 놓인다');
{
  // [stated] 2026-12-01 — 골대 안 공(25px 떨어짐)이 킥오프 자리로 0.13초 미끄러져 갔다
  const c = fake();
  c.s.goalT = 30; c.s.ballOwner = -1;
  c.s.ball = { x: 90 * FP, y: 250 * FP, vx: 0, vy: 0 };
  for (let k = 0; k < 10; k++) R(c);                  // 골 연출 중 — 공은 골대 안
  // 킥오프: 연출 끝, 먹힌 쪽(0번)이 자기 골대 앞에서 공을 잡고 시작
  c.s.goalT = 0; c.s.ballOwner = 0;
  c.rx[0] = 86 * FP; c.ry[0] = 222 * FP; c.pred.p[0].face = 0;
  const w = want(c, 0);
  const d0 = Math.hypot(90 * FP - w.x, 250 * FP - w.y) / FP;
  const b = R(c);
  assert(d0 < 40 && Math.hypot(b.x - w.x, b.y - w.y) / FP < 0.01, `  첫 프레임에 바로 발밑 (떨어져 있던 거리 ${d0.toFixed(1)}px)`);
  // 골 연출이 아닐 때 주인이 바뀌면(태클로 뺏음) 예전처럼 짧게 녹인다
  c.s.ballOwner = 1; c.rx[1] = c.rx[0] + 6 * FP; c.ry[1] = c.ry[0] - 4 * FP;
  const b1 = R(c), w1 = want(c, 1);
  assert(Math.hypot(b1.x - w1.x, b1.y - w1.y) / FP > 0.5, '  태클로 뺏으면 첫 프레임은 아직 녹이는 중 (툭 안 붙음)');
}

console.log('놓는 순간(슛) 공이 뒤로 안 튄다');
{
  // [stated] 2026-12-01 — 붙여 그리던 자리(현재 몸)에서 확정본 공(과거, 몸보다 3px 뒤)으로 바로 따라가 뒤로 튀었다
  const c = fake();
  R(c);
  c.s.ballOwner = 1;
  c.s.ball = { ...want(c, 1) };
  for (let k = 0; k < 30; k++) R(c);
  const at = { ...R(c) };
  // 슛 확정: 주인 없음, 확정본 공은 그려진 발밑보다 3px 뒤(위)에서 아래로 날아간다
  c.s.ballOwner = -1;
  c.s.ball = { x: at.x, y: at.y - 3 * FP, vx: 0, vy: Math.round(3.45 * FP) };
  let prev = at.y, worst = 0;
  // 확정본은 묶음으로 띄엄띄엄 온다(3틱씩) — 처음 두 프레임은 공이 놓인 자리에 그대로 있다
  for (let k = 0; k < 20; k++){
    if (k % 3 === 2) c.s.ball.y += 3 * 3.45 * FP;     // 슛 속도 3틱치가 한꺼번에
    const b = R(c);
    worst = Math.min(worst, (b.y - prev) / FP);
    prev = b.y;
  }
  assert(worst >= 0, `  날아가는 쪽으로만 간다 (가장 뒤로 간 한 프레임 ${worst.toFixed(2)}px)`);
  c.s.ball.vy = 0;                                    // 공이 섰다
  for (let k = 0; k < 40; k++) R(c);
  const b = R(c);
  assert(Math.abs(b.y - c.s.ball.y) < 0.05 * FP, '  공이 서면 0.5초 안에 확정본 자리로 돌아온다');
}

console.log('주인이 없으면 예전처럼 확정본 공을 따라간다');
{
  const c = fake();
  R(c);
  c.s.ball = { x: 100 * FP, y: 160 * FP };
  for (let k = 0; k < 30; k++) R(c);
  const b = R(c);
  assert(Math.abs(b.x - 100 * FP) < 0.05 * FP && Math.abs(b.y - 160 * FP) < 0.05 * FP, '  확정본 자리로');
}
console.log('ballattach.test.js 통과');
