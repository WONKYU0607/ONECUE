// [stated] **걸린 뒤에도 태클 자세를 0.2초 보인다** (2026-12-11) — 태클이 걸리면 그 자리에서 멈춰서(`tkl = 0`),
// 붙어서 태클하면 태클 자세가 거의 안 보이고 상대만 넘어졌다. 시뮬은 `tkPose` 를 12틱 세고 그리기가 그동안 태클 자세를 쓴다.
// 가짜 캔버스로 한 프레임 그려 **어느 그림 칸을 어떤 크기로 그렸는지**(drawImage 의 원본 자리·그린 크기)를 견준다 — 슬롯0·슬롯1(뒤집힌 화면) 둘 다
import { assert } from './harness.js';

globalThis.Image = class { constructor(){ this.complete = true; this.naturalWidth = 1024; this.naturalHeight = 1024; } };
globalThis.performance = globalThis.performance || { now: () => 0 };

const { makeFakeCanvas } = await import('./fakecanvas.js');
const { createRenderer } = await import('../src/game/render.js');
const { newState } = await import('../src/game/sim.js');
const CFG = await import('../src/game/config.js');
const { getImage } = await import('../src/game/assets.js');

const stick = { on: false, id: null, nx: 0, ny: 0 };
const noDrag = { on: false, k: -1, x: 0, y: 0, cell: null, from: null };
const FP = CFG.FP;

/** 0번을 `face` 쪽으로 세우고 `set` 을 적용해 `viewer` 화면으로 그린다 → 그린 그림 칸(원본 x,y) */
const frameOf = (face, viewer, set) => {
  const s = newState(2, true, false, true);
  s.phase = CFG.PH_PLAY;
  CFG.SELF.slot = viewer; CFG.SELF.n = 2; CFG.SELF.soccer = true;
  const p = s.p[0];
  p.x = 80 * FP; p.y = 150 * FP; p.face = face; p.moving = 0;
  s.p[1].hp = 0;                                   // 다른 사람은 안 그린다
  s.ballOwner = -1; s.ball.x = 20 * FP; s.ball.y = 250 * FP;
  set(p);
  const fc = makeFakeCanvas();
  const view = createRenderer(fc.canvas);
  view.resize(390, 844);
  fc.reset();
  view.draw(s, '검사', 0.5, { rx: s.p.map(q => q.x), ry: s.p.map(q => q.y) },
    stick, noDrag, null, () => true,
    { ammo: () => 3, charge: { on: false, k: -1, ch: 0, out: false }, juice: null, tuning: false, watching: false });
  const sheets = new Set([getImage('soccer'), getImage('socskin')]);
  const d = fc.calls.filter(c => c.name === 'drawImage' && sheets.has(c.img));
  // 원본 칸·그린 자리·크기 (자세마다 칸과 배율이 다르다)
  if (d.length !== 1) return `그림 ${d.length}개`;
  return d[0].args.slice(1).map(v => Math.round(v)).join(',');
};

console.log('걸린 뒤(tkl 0 · tkPose 남음) = 태클 자세, 다 지나면 서 있는 자세');
for (const viewer of [0, 1]){
  for (const face of [0, 1, 2, 3]){
    const sliding = frameOf(face, viewer, p => { p.tkl = 10; });
    const after = frameOf(face, viewer, p => { p.tkl = 0; p.tkPose = 5; });
    const stand = frameOf(face, viewer, p => { p.tkl = 0; p.tkPose = 0; });
    assert(after === sliding && stand !== sliding, `  화면 ${viewer} · 방향 ${face}: 미끄러질 때 ${sliding} = 걸린 뒤 ${after} ≠ 서 있음 ${stand}`);
  }
}
console.log('tacklepose.test.js 통과');
