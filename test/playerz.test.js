// **사람끼리도 화면 아래쪽(앞)에 선 사람을 나중에 그리는가** (+ 공)
//
// [stated] 2026-12-01 — 슬롯 번호 순으로 그려 **뒤에 선 사람이 앞사람 위에** 그려졌다(칼전·축구 몸싸움).
// 가짜 캔버스로 한 프레임 그려 사람 그림(축구 시트)을 그린 순서가 화면 y(발끝) 순인지 본다.
// 슬롯1·3 은 화면이 뒤집혀 있으므로 같은 장면을 여러 자리에서 본다
import { assert } from './harness.js';

globalThis.Image = class { constructor(){ this.complete = true; this.naturalWidth = 1024; this.naturalHeight = 1024; } };
globalThis.performance = globalThis.performance || { now: () => 0 };

const { makeFakeCanvas } = await import('./fakecanvas.js');
const { createRenderer } = await import('../src/game/render.js');
const { newState } = await import('../src/game/sim.js');
const CFG = await import('../src/game/config.js');
const { getImage } = await import('../src/game/assets.js');
const FP = CFG.FP;
const stick = { on: false, id: null, nx: 0, ny: 0 };
const noDrag = { on: false, k: -1, x: 0, y: 0, cell: null, from: null };

/** 장면 하나 — 사람마다 [x, y] (월드 px). 돌려주는 값: 화면 y 순서로 그렸는가, 그린 순서(슬롯) */
const scene = (pos, viewer, ball = null) => {
  const n = pos.length;
  const s = newState(n, false, false, true);
  s.phase = CFG.PH_PLAY;
  CFG.SELF.slot = viewer; CFG.SELF.n = n;
  pos.forEach(([x, y], i) => { const q = s.p[i]; q.x = x * FP; q.y = y * FP; q.face = i % 2; q.moving = 0; });
  s.ballOwner = -1;
  if (ball){ s.ball.x = ball[0] * FP; s.ball.y = ball[1] * FP; } else { s.ball.x = 20 * FP; s.ball.y = 80 * FP; }
  const fc = makeFakeCanvas();
  const view = createRenderer(fc.canvas);
  view.resize(390, 844);
  view.draw(s, '검사', 0.5, { rx: s.p.map(q => q.x), ry: s.p.map(q => q.y) }, stick, noDrag, null, () => true,
    { ammo: () => 3, charge: { on: false, k: -1, ch: 0, out: false }, juice: null, tuning: false, watching: false });
  assert(fc.problems.length === 0, '  그리기 문제 없음');
  const sheet = getImage('soccer'), ballImg = getImage('ball');
  // 사람 그림: 그린 자리(dx)로 누구인지 가른다 — 사람마다 x 를 다르게 세운다
  const draws = fc.calls.filter(c => c.name === 'drawImage' && (c.img === sheet || c.img === ballImg));
  const seq = draws.map(c => {
    if (c.img === ballImg) return 'B';
    const dx = c.args[4] + c.args[6] / 2;            // 그림 가로 가운데 (캔버스 px)
      return { dx };                                   // 화면 배율을 모르니 x 순위로 누구인지 맞춘다
  });
  const ppl = seq.filter(v => v !== 'B').map(v => v.dx);
  const xs = pos.map(([x], i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const rankOf = dx => [...ppl].sort((a, b) => a - b).indexOf(dx);
  const order = seq.map(v => (v === 'B' ? 'B' : xs[rankOf(v.dx)][1]));
  // 기대: 화면에서 발끝이 위(작은 y)인 것부터. 화면 y = 뒤집힌 쪽이면 월드 y 를 뒤집어서
  // render.js 의 flipped() 와 같은 규칙: 상대 팀(팀1) 자리에서 보면 화면이 위아래로 뒤집힌다
  const flip = CFG.teamOf(viewer, n) === 1;
  const zOf = i => (flip ? -1 : 1) * pos[i][1];
  const want = pos.map((_, i) => i).sort((a, b) => zOf(a) - zOf(b) || a - b);
  const got = order.filter(v => v !== 'B');
  return { ok: JSON.stringify(got) === JSON.stringify(want), got, want, order, flip };
};

console.log('뒤에 선 사람(화면 위쪽)부터 그린다');
{
  // 슬롯0 이 앞(아래), 슬롯1 이 바로 뒤(위)에서 겹친 몸싸움 — 예전엔 슬롯1 이 슬롯0 위에 그려졌다
  const r = scene([[80, 160], [84, 154]], 0);
  assert(r.ok, `  1대1 슬롯0 화면: 그린 순서 ${JSON.stringify(r.got)} / 기대 ${JSON.stringify(r.want)}`);
  const r1 = scene([[80, 160], [84, 154]], 1);
  assert(r1.flip && r1.ok, `  1대1 슬롯1 화면(뒤집힘): ${JSON.stringify(r1.got)} / 기대 ${JSON.stringify(r1.want)}`);
  const r4 = scene([[40, 170], [70, 120], [100, 150], [130, 140]], 0);
  assert(r4.ok, `  2대2 슬롯0 화면: ${JSON.stringify(r4.got)} / 기대 ${JSON.stringify(r4.want)}`);
  const r43 = scene([[40, 170], [70, 120], [100, 150], [130, 140]], 3);
  assert(r43.ok, `  2대2 슬롯3 화면: ${JSON.stringify(r43.got)} / 기대 ${JSON.stringify(r43.want)}`);
}

console.log('공도 같은 줄에 끼어 그린다');
{
  // 공이 두 사람 사이 높이에 있으면 뒤 사람 → 공 → 앞 사람
  const r = scene([[40, 170], [120, 120]], 0, [80, 150]);
  assert(JSON.stringify(r.order) === JSON.stringify([1, 'B', 0]), `  ${JSON.stringify(r.order)}`);
}
console.log('playerz.test.js 통과');
