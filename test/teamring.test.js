// **발밑 고리** — 칼전·축구(1대1·2대2·3대3)에서, 내 화면에서 우리 편은 파랑·상대는 빨강.
// [stated] 같은 날 1대1 에도 넣기로 함. 총격전(진영이 갈림)·개인전(다 상대)은 안 그린다.
//
// [stated] 2026-12-01 — 팀전에서 다들 자기가 고른 색(또는 산 스킨)으로 나와 누가 우리 편인지 안 보였다.
// 색·스킨은 그대로 두고 땅에 까는 고리로 가른다. 총격전은 진영이 갈려 있어 안 그린다.
// 가짜 캔버스로 한 프레임 그려 **고리(ellipse) 개수와 테두리 색**을 본다
import { assert } from './harness.js';

globalThis.Image = class { constructor(){ this.complete = true; this.naturalWidth = 1024; this.naturalHeight = 1024; } };
globalThis.performance = globalThis.performance || { now: () => 0 };

const { makeFakeCanvas } = await import('./fakecanvas.js');
const { createRenderer } = await import('../src/game/render.js');
const { newState } = await import('../src/game/sim.js');
const CFG = await import('../src/game/config.js');

const ALLY = '79,179,255', FOE = '255,87,87';
const stick = { on: false, id: null, nx: 0, ny: 0 };
const noDrag = { on: false, k: -1, x: 0, y: 0, cell: null, from: null };

/** 고리 색을 그린 순서대로 ('A' 우리 편 / 'F' 상대) */
const rings = (n, kind, viewer, dead = -1, vsAll = false, off = -1) => {
  const melee = kind === 'melee' || kind === 'ffa', soccer = kind === 'soccer', ffa = kind === 'ffa';
  const s = newState(n, melee, ffa, soccer);
  s.phase = CFG.PH_PLAY;
  CFG.SELF.slot = viewer; CFG.SELF.n = n;
  if (dead >= 0) s.p[dead].hp = 0;
  if (vsAll) s.vsAll = true;
  if (off >= 0){ s.off = s.off || new Array(n).fill(0); s.off[off] = 1; }
  const fc = makeFakeCanvas();
  const ctx = fc.canvas.getContext('2d');
  const out = [];
  let pendingEllipse = false;
  const ell = ctx.ellipse.bind(ctx), st = ctx.stroke.bind(ctx);
  ctx.ellipse = (...a) => { pendingEllipse = true; return ell(...a); };
  ctx.stroke = () => {
    if (pendingEllipse){
      const c = String(ctx.strokeStyle);
      out.push((c.includes(ALLY) ? 'A' : (c.includes(FOE) ? 'F' : '?')) + (/,0\.3\d*\)$/.test(c) ? 'g' : ''));
      pendingEllipse = false;
    }
    return st();
  };
  const view = createRenderer(fc.canvas);
  view.resize(390, 844);
  view.draw(s, '검사', 0.5, { rx: s.p.map(q => q.x), ry: s.p.map(q => q.y) }, stick, noDrag, null, () => true,
    { ammo: () => 3, charge: { on: false, k: -1, ch: 0, out: false }, juice: null, tuning: false, watching: false });
  assert(fc.problems.length === 0, `  ${kind} ${n}명: 그리기 문제 없음 ${fc.problems.slice(0, 2).join(' / ')}`);
  return out.join('');
};

console.log('팀전에서만 고리를 그린다');
assert(rings(4, 'soccer', 0) === 'AAFF', `  축구 2대2, 내가 슬롯0: ${rings(4, 'soccer', 0)}`);
assert(rings(4, 'soccer', 3) === 'FFAA', `  축구 2대2, 내가 슬롯3(상대 팀): ${rings(4, 'soccer', 3)}`);
assert(rings(4, 'melee', 1) === 'AAFF', `  칼전 2대2, 내가 슬롯1: ${rings(4, 'melee', 1)}`);
assert(rings(6, 'melee', 4) === 'FFFAAA', `  칼전 3대3, 내가 슬롯4: ${rings(6, 'melee', 4)}`);
assert(rings(6, 'melee', 0, 1) === 'AAFFF', `  쓰러진 사람(슬롯1)은 고리도 없다 — 6명 중 5개: ${rings(6, 'melee', 0, 1)}`);

console.log('칼전·축구 1대1 에도 그린다');
assert(rings(2, 'soccer', 0) === 'AF', `  축구 1대1, 내가 슬롯0: ${rings(2, 'soccer', 0)}`);
assert(rings(2, 'soccer', 1) === 'FA', `  축구 1대1, 내가 슬롯1: ${rings(2, 'soccer', 1)}`);
assert(rings(2, 'melee', 1) === 'FA', `  칼전 1대1, 내가 슬롯1: ${rings(2, 'melee', 1)}`);

console.log('관전·끊긴 사람');
// 관전자(SELF.slot -1)는 아래쪽 팀(팀0)을 파랑으로 본다
assert(rings(4, 'melee', -1) === 'AAFF', `  칼전 2대2 관전: ${rings(4, 'melee', -1)}`);
// 끊긴 사람(유령)은 고리도 흐리게 (몸이 35% 로 흐린 것과 같이)
assert(rings(4, 'soccer', 0, -1, false, 2) === 'AAFgF', `  축구 2대2, 2번이 끊김: ${rings(4, 'soccer', 0, -1, false, 2)}`);

console.log('AI 모드 2대1(나 혼자 대 AI 둘)은 둘 다 상대');
// [stated] 2026-12-01 — 그리기가 vsAll 을 안 넘겨 1번 AI 가 우리 편(파랑)으로 그려졌다
assert(rings(3, 'melee', 0, -1, true) === 'AFF', `  칼전 2대1: ${rings(3, 'melee', 0, -1, true)}`);
assert(rings(3, 'soccer', 0, -1, true) === 'AFF', `  축구 2대1: ${rings(3, 'soccer', 0, -1, true)}`);

console.log('개인전·총격전은 안 그린다');
for (const [n, k] of [[4, 'ffa'], [6, 'ffa'], [2, 'gun'], [4, 'gun'], [6, 'gun']]){
  const r = rings(n, k, 0);
  assert(r === '', `  ${k} ${n}명: 고리 없음 (${r || '없음'})`);
}

/** 머리 위 체력바 색 세기 — 우리 편 A · 상대 F · 많이 깎임 L */
const hpCols = (n, kind, viewer, low = -1) => {
  const melee = kind === 'melee' || kind === 'ffa', ffa = kind === 'ffa';
  const s = newState(n, melee, ffa, false);
  s.phase = CFG.PH_PLAY;
  CFG.SELF.slot = viewer; CFG.SELF.n = n;
  if (low >= 0) s.p[low].hp = Math.round(s.p[low].hp * 0.2);
  const fc = makeFakeCanvas();
  const ctx = fc.canvas.getContext('2d');
  const cols = { A: 0, F: 0, L: 0 };
  const fr = ctx.fillRect.bind(ctx);
  ctx.fillRect = (...a) => {
    const c = String(ctx.fillStyle);
    if (c === `rgb(${ALLY})`) cols.A++; else if (c === `rgb(${FOE})`) cols.F++; else if (c === '#ffa53a') cols.L++;
    return fr(...a);
  };
  const view = createRenderer(fc.canvas);
  view.resize(390, 844);
  view.draw(s, '검사', 0.5, { rx: s.p.map(q => q.x), ry: s.p.map(q => q.y) }, stick, noDrag, null, () => true,
    { ammo: () => 3, charge: { on: false, k: -1, ch: 0, out: false }, juice: null, tuning: false, watching: false });
  return `A${cols.A} F${cols.F} L${cols.L}`;
};

console.log('고리가 나오는 칼전 판은 머리 위 체력바도 팀 색 (많이 깎이면 주황)');
assert(hpCols(4, 'melee', 0) === 'A2 F2 L0', `  칼전 2대2, 슬롯0: ${hpCols(4, 'melee', 0)}`);
assert(hpCols(4, 'melee', 2) === 'A2 F2 L0', `  칼전 2대2, 슬롯2: ${hpCols(4, 'melee', 2)}`);
assert(hpCols(2, 'melee', 1) === 'A1 F1 L0', `  칼전 1대1, 슬롯1: ${hpCols(2, 'melee', 1)}`);
assert(hpCols(6, 'melee', 0, 4) === 'A3 F2 L1', `  칼전 3대3, 상대 한 명이 20%: ${hpCols(6, 'melee', 0, 4)}`);
console.log('개인전·총격전 체력바는 예전 그대로(캐릭터 색)');
for (const [n, k] of [[4, 'ffa'], [2, 'gun'], [4, 'gun']]){
  const r = hpCols(n, k, 0);
  assert(r === 'A0 F0 L0', `  ${k} ${n}명: 팀 색 없음 (${r})`);
}
console.log('teamring.test.js 통과');
