// [stated] **골 판정이 애매하면 골 소리가 났다가 경기가 다시 이어진다** (2026-12-11 축구 영상)
//
// 원인: 골 소리를 **예측 상태**의 점수로 냈다. 예측은 상대 입력을 짐작해 굴리므로, 골대 앞에서 상대가
// 막으면 '골' 로 봤다가 서버 답을 받고 되돌린다 → 소리만 나고 경기는 그대로. 점수판도 예측 점수를 그려
// 숫자가 올랐다 내려갈 수 있었다.
// → 소리·점수판은 **확정본 점수**로 (끝 소리와 같은 기준)
//
// 실제 앱(개발 서버)의 축구 연습을 띄워 사람이 하는 그대로 — 실제로 재생된 소리 파일 이름을 센다
//  1. 예측만 '골' 이고 확정은 아닌 순간을 만들면(서버가 아니라고 하는 골) 골 소리가 안 난다
//  2. 진짜로 차 넣으면 골 소리가 **한 번** 난다
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-goalsound.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9651, VP = 5851;
const ps = [spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(SP), E2E_DEBUG: '1', E2E_FAKE_STORE: '1' }, stdio: 'ignore' }),
            spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VP), '--host', '127.0.0.1', '--strictPort'],
                  { env: { ...process.env, VITE_SERVER_URL: `ws://127.0.0.1:${SP}` }, stdio: 'ignore' })];
const kill = () => ps.forEach(p => { try { p.kill('SIGKILL'); } catch { /* 무시 */ } });
process.on('exit', kill);
let up = false;
for (let i = 0; i < 60 && !up; i++){ try { up = (await fetch(`http://127.0.0.1:${VP}/?e2e=1`)).ok; } catch { /* 아직 */ } if (!up) await wait(500); }
if (!up){ kill(); skip('개발 서버가 안 뜸'); }
for (let i = 0; i < 40; i++){ try { if ((await fetch(`http://127.0.0.1:${VP}/src/main.jsx`)).ok) break; } catch { /* 아직 */ } await wait(500); }

const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const p = await (await b.createBrowserContext()).newPage();
await p.setViewport({ width: 393, height: 851, deviceScaleFactor: 1 });
p.on('pageerror', e => console.log('ERR', e.message.slice(0, 160)));
// 재생된 소리 이름을 적는다 (e2e-backsound 와 같은 방법 — 앱 코드는 건드리지 않는다)
await p.evaluateOnNewDocument(() => {
  try { localStorage.setItem('duel.lang', 'ko'); localStorage.setItem('duel.settings.v1', JSON.stringify({ tutoDone: true })); } catch { /* 무시 */ }
  window.__played = [];
  const names = new WeakMap();
  const of = window.fetch;
  window.fetch = async (u, o) => {
    const r = await of(u, o);
    const m = String(u && u.url || u).match(/assets\/sfx\/([\w-]+)\.mp3/);
    if (!m) return r;
    const ab = await r.arrayBuffer();
    names.set(ab, m[1]);
    return { ok: r.ok, status: r.status, arrayBuffer: async () => ab };
  };
  const dec = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function(ab, ...rest){
    const nm = names.get(ab);
    return dec.call(this, ab, ...rest).then(x => { if (nm) x.__name = nm; return x; });
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function(...a){ window.__played.push(this.buffer && this.buffer.__name); return start.apply(this, a); };
});
const goals = () => p.evaluate(() => window.__played.filter(n => n === 'goal').length);

try {
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=goalsound`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 });
  await p.click('.screen.splash');
  await p.waitForSelector('.screen.home', { timeout: 20000 });
  await wait(2500);                                     // 소리 파일을 다 받을 때까지
  await p.click('.hb-prac');
  await p.waitForSelector('.hb-prac.open .fr-btn', { timeout: 5000 });
  const btns = await p.$$('.hb-prac.open .fr-btn');
  await btns[2].click();                                // 축구 (혼자 하는 연습)
  await p.waitForFunction(() => window.__e2eGame && window.__e2eGame.isSoccer() && window.__e2eGame.client.pred.phase === 2, { timeout: 30000 });
  await wait(800);
  const g0 = await goals();
  assert(await p.evaluate(() => window.__played.length > 0), `  소리가 실제로 난다 (${await p.evaluate(() => window.__played.join(','))})`);

  console.log('예측만 골이고 확정은 아닌 순간 — 골 소리가 안 난다');
  // 예측 상태에만 골을 얹는다 (상대가 막을 걸 모르고 '골' 로 본 예측과 같다). 0.5초 뒤 거둔다 — 서버 답을 받고 되돌린 것
  const r1 = await p.evaluate(async () => {
    const c = window.__e2eGame.client, orig = c.predict.bind(c);
    let fake = true;
    c.predict = (...a) => { const r = orig(...a); if (fake){ c.pred.score = [(c.s.score[0] | 0) + 1, c.s.score[1] | 0]; } return r; };
    await new Promise(r => setTimeout(r, 500));
    fake = false;
    await new Promise(r => setTimeout(r, 400));
    c.predict = orig;
    return { conf: c.s.score.join(':'), pred: c.pred.score.join(':') };
  });
  const g1 = await goals();
  assert(r1.conf === '0:0', `  확정 점수는 그대로 ${r1.conf}`);
  assert(g1 === g0, `  골 소리 안 남 (${g0} → ${g1})`);

  console.log('진짜로 차 넣으면 — 골 소리 한 번');
  // 사람처럼 스틱으로 공을 잡아 위쪽 골대로 몰고 가서 찬다 (앱의 조작 함수 그대로)
  const r2 = await p.evaluate(async () => {
    const G = window.__e2eGame, c = G.client, me = G.mySlot(), FP = 256;
    const t0 = performance.now();
    let kicked = 0;
    while (performance.now() - t0 < 25000 && (c.s.score[0] | 0) === 0){
      const P = c.pred.p[me], B = c.pred.ball, sp = c.pred.maxStep;
      const cx = P.x + 4.5 * FP, cy = P.y + 4.5 * FP;
      if (c.pred.ballOwner === me){
        const gx = (75.3 + 104.3) / 2 * FP, gy = 69 * FP;
        const dx = gx - cx, dy = gy - cy, m = Math.hypot(dx, dy) || 1;
        if (cy < 120 * FP && performance.now() - kicked > 600){ c.kick(me, 100); kicked = performance.now(); }
        else c.input(me, Math.round(dx / m * sp), Math.round(dy / m * sp), 0);
      } else if (B){
        const dx = B.x - cx, dy = B.y - cy, m = Math.hypot(dx, dy) || 1;
        c.input(me, Math.round(dx / m * sp), Math.round(dy / m * sp), 0);
      }
      await new Promise(r => requestAnimationFrame(r));
    }
    await new Promise(r => setTimeout(r, 600));
    return { conf: c.s.score.join(':') };
  });
  const g2 = await goals();
  assert(r2.conf === '1:0', `  골이 들어갔다 (확정 ${r2.conf})`);
  assert(g2 === g1 + 1, `  골 소리 한 번 (${g1} → ${g2})`);
  await wait(1500);
  assert((await goals()) === g2, '  연출 동안 더 안 난다');
} finally {
  await b.close(); kill();
}
console.log('e2e-goalsound.test.js 통과');
