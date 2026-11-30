// **축구공이 사람 앞에 있으면 사람 위에 그려지는가.**
//
// [stated] 2026-11-30 — 상대가 내 쪽으로 공을 몰고 오면 공이 캐릭터 **뒤에 가려져** 왔다.
// 공을 늘 사람보다 먼저 그렸기 때문이다. 위에서 비스듬히 내려다보는 화면이라
// **땅에 닿는 자리가 화면 아래쪽일수록 앞**이어야 한다.
//
// 가짜 캔버스로 한 프레임 그려서 **공과 사람을 그린 순서**를 본다.
// 슬롯1 은 화면이 뒤집혀 있으므로 같은 장면을 두 쪽 화면에서 다 본다.
import { assert } from './harness.js';

globalThis.Image = class { constructor(){ this.complete = true; this.naturalWidth = 1024; this.naturalHeight = 1024; } };
globalThis.performance = globalThis.performance || { now: () => 0 };

const { makeFakeCanvas } = await import('./fakecanvas.js');
const { createRenderer } = await import('../src/game/render.js');
const { newState } = await import('../src/game/sim.js');
const CFG = await import('../src/game/config.js');
const { getImage } = await import('../src/game/assets.js');
const { FOOT_OFF } = await import('../src/game/ball.js');

const stick = { on: false, id: null, nx: 0, ny: 0 };
const noDrag = { on: false, k: -1, x: 0, y: 0, cell: null, from: null };
const FP = CFG.FP;

/** 슬롯 `who` 가 `face` 쪽을 보며 공을 잡고 있는 장면을 `viewer` 화면으로 그린다.
 *  돌려주는 값: 그 사람보다 공을 **나중에** 그렸는가 */
const ballAfter = (who, face, viewer) => {
  const s = newState(2, true, false, true);       // 축구 1대1
  s.phase = CFG.PH_PLAY;
  CFG.SELF.slot = viewer; CFG.SELF.n = 2; CFG.SELF.soccer = true;
  const p = s.p[who];
  // 경기장 한가운데에 세운다. 다른 사람은 멀리(겹치지 않게)
  p.x = 80 * FP; p.y = 150 * FP; p.face = face; p.moving = 1;
  // 다른 사람은 안 그려지게 (쓰러진 사람은 그리지 않는다) — 그림이 누구 것인지 헷갈리지 않게
  s.p[1 - who].hp = 0;
  const [fx, fy] = [[0, -1], [0, 1], [-1, 0], [1, 0]][face];
  s.ballOwner = who;
  s.ball.x = p.x + (CFG.PWf >> 1) + fx * FOOT_OFF;
  s.ball.y = p.y + (CFG.PHf >> 1) + fy * FOOT_OFF;
  const fc = makeFakeCanvas();
  const view = createRenderer(fc.canvas);
  view.resize(390, 844);
  fc.reset();
  view.draw(s, '검사', 0.5, { rx: s.p.map(q => q.x), ry: s.p.map(q => q.y) },
    stick, noDrag, null, () => true,
    { ammo: () => 3, charge: { on: false, k: -1, ch: 0, out: false },
      juice: null, tuning: false, watching: false });
  const ballImg = getImage('ball');
  const sheets = new Set([getImage('soccer'), getImage('socskin')]);
  const draws = fc.calls.filter(c => c.name === 'drawImage');
  const bi = draws.findIndex(c => c.img === ballImg);
  const ppl = draws.map((c, i) => ({ c, i })).filter(d => sheets.has(d.c.img));
  return { ok: bi >= 0 && ppl.length === 1 && fc.problems.length === 0,
           after: ppl.length === 1 && bi > ppl[0].i, bi, n: ppl.length };
};

console.log('상대가 내 쪽(화면 아래)으로 공을 몰고 오면 공이 몸 위에 그려진다');
{
  // 슬롯0 화면: 슬롯1 이 아래(face 1)를 본다 = 나에게 다가온다
  const r = ballAfter(1, 1, 0);
  assert(r.ok, `  그렸다 (${JSON.stringify(r)})`);
  assert(r.after, `  슬롯0 화면: 공이 상대보다 나중에 그려진다 (${JSON.stringify(r)})`);
  // 슬롯1 화면(뒤집힘): 슬롯0 이 위(face 0)를 본다 = 슬롯1 에게 다가온다
  const r2 = ballAfter(0, 0, 1);
  assert(r2.ok && r2.after, `  슬롯1 화면: 공이 상대보다 나중에 그려진다 (${JSON.stringify(r2)})`);
}

console.log('반대로 멀어지며 몰고 가면 공은 몸 뒤 (예전 그대로)');
{
  const r = ballAfter(1, 0, 0);                   // 슬롯0 화면에서 슬롯1 이 위로(멀어짐)
  assert(r.ok && !r.after, `  슬롯0 화면: 공이 먼저 그려진다 (${JSON.stringify(r)})`);
  const r2 = ballAfter(0, 1, 1);                  // 슬롯1 화면에서 슬롯0 이 멀어짐
  assert(r2.ok && !r2.after, `  슬롯1 화면: 공이 먼저 그려진다 (${JSON.stringify(r2)})`);
  const r3 = ballAfter(0, 0, 0);                  // 슬롯0 화면에서 내가 위로 몰고 감
  assert(r3.ok && !r3.after, `  내가 위로 몰고 가면 공이 먼저 그려진다 (${JSON.stringify(r3)})`);
}

console.log('옆으로 몰 때는 예전처럼 몸 뒤');
{
  for (const f of [2, 3]){
    const r = ballAfter(1, f, 0);
    assert(r.ok && !r.after, `  face ${f}: 공이 먼저 그려진다 (${JSON.stringify(r)})`);
  }
}

console.log('soccerballz.test.js 통과');
