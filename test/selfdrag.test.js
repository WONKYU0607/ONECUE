// 내 캐릭터가 **끌려 그려지지 않는가** (축구 몸싸움).
//
// [stated] "축구 대전 하는데 렉이 좀 많이 걸린다 … 캐릭터조차도 렉이 걸려서 움직이던데" (2026-11-23)
// 원인: 내 화면 위치가 예측 위치를 따라갈 때 **걷는 속도 상한**으로만 움직였다. 몸싸움으로
// 예측이 틀려 한 번 벌어지면, 내가 최고 속도로 달리는 동안 화면도 같은 속도라 **영영 안 줄었다**.
// 고침: 틀린 만큼은 따로(offX/offY) 시간 기준으로 녹이고, 화면 상한은 걷는 속도의 2배.
// 고치기 전: 3px 넘게 끌린 화면 10~25%. 고친 뒤 1~5% (scratchpad/feel/feelsoc2.mjs 실측).
import { assert } from './harness.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));

const { Server, Client, setClock } = await import('../src/game/net.js');
const { SELF, FP, stepCap, setArena, PWf, PHf } = await import('../src/game/config.js');

function mk(seed){ let x = seed >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }

function run(seed){
  const rnd = mk(seed);
  let now = 0; const q = [];
  setClock({ now: () => now, delay: (fn, d) => q.push([now + d, fn]) });
  const lat = () => 45 + rnd() * 10;                         // 와이파이 정도 (왕복 약 100ms)
  let srv = null; const cs = [];
  const netFor = pid => ({ clientSend(m){ q.push([now + lat(), () => srv.onMsg({ ...m, pid })]); },
    serverSend(){}, close(){} });
  srv = new Server({ clientSend(){}, close(){},
    serverSend(m, pid){ for (const i of (pid === undefined ? [0, 1] : [pid]))
      q.push([now + lat(), () => cs[i] && cs[i].onMsg(JSON.parse(JSON.stringify(m)))]); } },
    2, false, false, true);
  for (let i = 0; i < 2; i++) cs.push(new Client(netFor(i), [i]));
  setArena(2, false, false, true);
  const dt = 1 / 60;
  const frame = () => {
    for (let i = 0; i < 2; i++){ SELF.slot = i; SELF.n = 2; cs[i].ping(now); cs[i].sendInputs(now); }
    srv.update(now); now += dt * 1000;
    q.sort((a, b) => a[0] - b[0]);
    while (q.length && q[0][0] <= now) q.shift()[1]();
    for (let i = 0; i < 2; i++){ SELF.slot = i; cs[i].applyFrames(); cs[i].predict(); cs[i].updateRender(1, dt); }
  };
  for (let i = 0; i < 120; i++) frame();
  for (let i = 0; i < 2; i++){ SELF.slot = i; cs[i].setReady(i); cs[i].setGo(i); }
  const sp = stepCap();
  let frames = 0, drag = 0, worst = 0, dirX = 1, dirY = 0, turnAt = 0;
  for (let f = 0; f < 2400; f++){
    // 0번: 최고 속도로 달리며 가끔 방향을 바꾼다. 1번: 0번을 쫓아가 몸으로 민다 (예측이 틀리게)
    if (f >= turnAt){ const a = rnd() * Math.PI * 2; dirX = Math.cos(a); dirY = Math.sin(a); turnAt = f + 40 + (rnd() * 60 | 0); }
    SELF.slot = 0; cs[0].input(0, Math.round(dirX * sp), Math.round(dirY * sp), 0);
    SELF.slot = 1;
    const c1 = cs[1];
    if (c1.rx && c1.rx[0] !== undefined){
      const vx = c1.rx[0] - c1.rx[1], vy = c1.ry[0] - c1.ry[1], L = Math.hypot(vx, vy) || 1;
      c1.input(1, Math.round(vx / L * sp), Math.round(vy / L * sp), 0);
    }
    frame();
    SELF.slot = 0;
    const c = cs[0];
    if (f < 180 || !c.rx || c.mrt == null) continue;
    const at = c.sampleAt(0, c.mrt, c.mhist);
    if (!at) continue;
    const gap = Math.hypot(c.rx[0] - at[0], c.ry[0] - at[1]) / FP;
    frames++;
    if (gap > 3) drag++;
    worst = Math.max(worst, gap);
  }
  return { frames, drag, worst };
}

console.log('축구 몸싸움 중 내 캐릭터가 끌려 그려지지 않는다 (4판)');
const rs = [11, 12, 13, 14].map(run);
const frames = rs.reduce((a, r) => a + r.frames, 0), drag = rs.reduce((a, r) => a + r.drag, 0);
const worst = Math.max(...rs.map(r => r.worst));
assert(frames > 6000, `  잰 화면 수 (${frames})`);
assert(drag / frames < 0.05, `  3px 넘게 끌린 화면 5% 미만 (${(drag / frames * 100).toFixed(1)}%, 최대 ${worst.toFixed(1)}px)`);
console.log('selfdrag.test.js 통과');
