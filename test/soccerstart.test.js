// [stated] 축구 영상 신고 (2026-12-11)
//  2. **시작할 때 스피드가 갑자기 빨랐다가 줄어든다** — 준비·카운트다운 동안 기본 자리에 서 있다가 시작 틱에
//     킥오프 자리로 22px 순간이동했고, 내 화면은 그걸 0.5초 동안 달리기의 2배로 따라갔다
//     → 처음부터 킥오프 자리에 세운다
//  4. **골 넣은 뒤에 움직인다** — 골 연출 동안 시계·공·태클은 멈췄는데 이동만 안 막혀 걸어 다녔다
//     → 연출 동안은 아무도 못 움직인다
import { assert } from './harness.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const { newState, step, kickoff, NOIN, cloneState } = await import('../src/game/sim.js');
const { Server, Client, setClock } = await import('../src/game/net.js');
const C = await import('../src/game/config.js');
const B = await import('../src/game/ball.js');
const { PH_PLAY, PH_READY, FP, SELF } = C;

console.log('처음부터 킥오프 자리 — 시작 틱에 아무도 안 움직인다');
for (const n of [2, 4, 6]){
  const s = newState(n, false, false, true);
  const k = cloneState(s); kickoff(k, -1);
  const same = s.p.every((p, i) => p.x === k.p[i].x && p.y === k.p[i].y && p.face === k.p[i].face);
  assert(s.phase === PH_READY && same, `  ${n}명 — 준비 단계 자리 = 킥오프 자리`);
  // 준비 → 카운트다운 → 시작까지 가만히 두면 한 칸도 안 움직인다
  const p0 = s.p.map(p => [p.x, p.y]);
  const inp = Array.from({ length: n }, () => ({ ...NOIN, ready: 1, go: 1 }));
  for (let t = 0; t < 60 * 20 && s.phase !== PH_PLAY; t++) step(s, inp);
  assert(s.phase === PH_PLAY && s.p.every((p, i) => p.x === p0[i][0] && p.y === p0[i][1]), `  ${n}명 — 시작하는 틱에 자리가 그대로`);
}

console.log('내 화면 — 시작 직후 달리기보다 빨라지지 않는다 (서버 + 앱 2개, 편도 지연)');
function startView(L){
  let now = 0; const q = [];
  setClock({ now: () => now, delay: (fn, d) => q.push([now + d, fn]) });
  const cs = [];
  const srv = new Server({ clientSend(){}, close(){}, serverSend(m, pid){
    for (const i of (pid === undefined ? cs.map((_, k) => k) : [pid])) q.push([now + L, () => cs[i] && cs[i].onMsg(JSON.parse(JSON.stringify(m)))]);
  } }, 2, false, false, true);
  Object.assign(SELF, { n: 2, melee: false, ffa: false, soccer: true });
  for (let i = 0; i < 2; i++) cs.push(new Client({ clientSend(m){ q.push([now + L, () => srv.onMsg({ ...m, pid: i })]); }, serverSend(){}, close(){} }, [i]));
  for (const c of cs) c.onMsg({ t: 's', tick: srv.s.tick, st: cloneState(srv.s) });
  let playF = -1; const ry = [], ry1 = [];
  for (let f = 0; f < 60 * 25 && (playF < 0 || f - playF < 90); f++){
    for (let i = 0; i < 2; i++){
      SELF.slot = i; const c = cs[i]; c.ping(now);
      const si = c.slotIn(i); si.ready = 1; si.go = 1;
      if (i === 0 && c.pred.phase === PH_PLAY) c.input(0, 0, -3, 0);     // 시작하자마자 앞으로
      c.sendInputs(now);
    }
    srv.update(now);
    now += 1000 / 60;
    q.sort((x, y) => x[0] - y[0]);
    while (q.length && q[0][0] <= now) q.shift()[1]();
    for (let i = 0; i < 2; i++){ SELF.slot = i; const c = cs[i]; c.applyFrames(); c.predict(); c.updateRender(c.alpha(now), 1 / 60); }
    if (playF < 0 && cs[0].pred.phase === PH_PLAY) playF = f;
    if (playF >= 0 && cs[0].ry) ry.push(cs[0].ry[0] / FP);          // 내 화면의 나
    if (playF >= 0 && cs[1].ry) ry1.push(cs[1].ry[0] / FP);         // 상대 화면의 나
  }
  const st = a => a.slice(1).map((v, k) => Math.abs(v - a[k]));
  // 달리기 한 프레임 = 1~1.5초 사이 내 화면 이동의 가운데 값 (그때는 이미 고르게 달린다)
  const steady = st(ry).slice(60, 88).sort((a, b) => a - b), run = steady[steady.length >> 1];
  return { mine: Math.max(...st(ry).slice(0, 60)) / run, theirs: Math.max(...st(ry1).slice(0, 60)) / run, run };
}
for (const L of [30, 60, 100]){
  const r = startView(L);
  assert(r.run > 0.3 && r.mine < 1.25 && r.theirs < 1.6, `  편도 ${L}ms — 처음 1초 최고 속도 내 화면 ${r.mine.toFixed(2)}배 · 상대 화면 ${r.theirs.toFixed(2)}배 (달리기 ${r.run.toFixed(2)}px/프레임, 예전 내 화면 2배)`);
}

console.log('골 연출 동안은 아무도 못 움직인다');
{
  const s = newState(2, false, false, true);
  s.phase = PH_PLAY; s.clock = B.SOCCER_TICKS; kickoff(s, -1);
  // 0번이 위쪽 골대에 바로 차 넣게 한다
  s.ballOwner = -1; s.freeT = 0; s.lastKicker = 0; s.noGoal = 0;
  s.ball.x = Math.round(((B.GOAL.lo + B.GOAL.hi) / 2)); s.ball.y = B.GOAL.top + 3 * FP; s.ball.vx = 0; s.ball.vy = -3 * FP;
  s.p[1].x = 20 * FP; s.p[1].y = 200 * FP;
  let t = 0;
  for (; t < 60 && !(s.goalT > 0); t++) step(s, [NOIN, NOIN]);
  assert(s.goalT > 0 && s.score[0] === 1, `  골 (${s.score.join(':')})`);
  const at = s.p.map(p => [p.x, p.y, p.face]);
  const run = [{ ...NOIN, dx: 3 * FP, dy: -3 * FP, tkl: 0 }, { ...NOIN, dx: -3 * FP, dy: 3 * FP, tkl: 1 }];
  let moved = 0, slid = 0;
  while (s.goalT > 1){
    step(s, run);
    s.p.forEach((p, i) => { if (p.x !== at[i][0] || p.y !== at[i][1] || p.face !== at[i][2]) moved++; if ((p.tkl | 0) > 0) slid++; });
  }
  assert(moved === 0 && slid === 0, `  스틱·태클을 눌러도 그대로 (움직인 틱 ${moved} · 태클 ${slid})`);
  assert(s.p.every(p => (p.moving | 0) === 0), '  뛰는 자세도 풀린다');
  step(s, run);                                                    // 연출 끝 → 킥오프 자리
  const k = newState(2, false, false, true);
  assert(s.goalT === 0 && s.p[1].y === k.p[1].y, '  연출이 끝나면 킥오프 자리로');
  step(s, run);
  assert(s.p[0].x !== k.p[0].x || s.p[0].y !== k.p[0].y, '  킥오프 뒤에는 다시 움직인다');
}

console.log('soccerstart.test.js 통과');
