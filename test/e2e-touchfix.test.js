// [stated] 2026-11-30 폰에서 나온 것 셋:
//   1. **목록을 끌어 넘기는데 누르는 소리가 났다** — 소리를 누를 때(pointerdown) 냈기 때문. 손가락이 버튼 위에서
//      시작하면 끌기만 해도 났다 → 눌렸을 때(click)만
//   2. **'화면을 터치하세요' 를 누른 손가락이 홈 화면 버튼까지 눌렀다** — 누르는 순간 홈이 떠서, 뗄 때 그 자리
//      버튼이 눌렸다 → 진입창은 뗄 때(click) 넘어간다
//   3. **상점 [광고 제거] 칸에서 왼쪽 위 뒤로를 누르니 추천으로 안 가고 상점이 닫혔다** → 추천이 아닌 칸에서
//      뒤로 = 추천 (왼쪽 위 뒤로·하단 뒤로가기 둘 다). 추천에서 뒤로 = 홈
//
// 폰처럼 **손가락(터치)으로** 누르고 끈다. 소리는 실제로 재생된 소리 파일 이름을 센다 (`e2e-backsound` 와 같은 방법)
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-touchfix.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9643, VP = 5843;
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
// 사용자 폰 크기, 손가락 입력
async function open(u){
  const p = await (await b.createBrowserContext()).newPage();
  await p.setViewport({ width: 411, height: 891, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  p.on('pageerror', e => console.log('ERR', e.message.slice(0, 160)));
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
  await p.goto(`http://127.0.0.1:${VP}/?e2e=1&u=${u}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 });
  return p;
}
const center = (p, sel) => p.evaluate(s => {
  const e = document.querySelector(s); if (!e) return null;
  const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];
}, sel);
const tapSel = async (p, sel) => { const c = await center(p, sel); if (!c) return false; await p.touchscreen.tap(c[0], c[1]); return true; };
const taps = p => p.evaluate(() => window.__played.filter(n => n === 'tap').length);
const back = async p => { await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await wait(500); };
const where = p => p.evaluate(() => ({
  home: !!document.querySelector('.screen.home'), shop: !!document.querySelector('.screen.shop'),
  nav: [...document.querySelectorAll('.shop-nav-btn')].findIndex(x => x.classList.contains('on'))
}));

try {
  console.log("'화면을 터치하세요' 를 누른 손가락이 홈 버튼을 누르지 않는다");
  let shopAt;
  {
    // 홈 화면에서 상점 버튼 자리를 먼저 잰다
    const p = await open('touchfix0');
    await tapSel(p, '.screen.splash');
    await p.waitForSelector('.screen.home', { timeout: 20000 });
    await wait(1500);
    shopAt = await center(p, '.hb-shop');
    assert(!!shopAt, `  홈에 상점 버튼이 있다 (${JSON.stringify(shopAt)})`);
    await p.close();
  }
  {
    // 진입창에서 **그 자리를** 누르고 잠깐 있다 뗀다 (사람 손가락처럼)
    const p = await open('touchfix1');
    await p.touchscreen.touchStart(shopAt[0], shopAt[1]);
    await wait(450);
    await p.touchscreen.touchEnd();
    await p.waitForSelector('.screen.home', { timeout: 20000 }).catch(() => {});
    await wait(1200);
    const w = await where(p);
    assert(w.home && !w.shop, `  홈이 뜨고 상점은 안 열렸다 (${JSON.stringify(w)})`);
    await p.close();
  }

  console.log('목록을 끌어 넘기면 누르는 소리가 안 나고, 누르면 한 번 난다');
  const p = await open('touchfix2');
  await tapSel(p, '.screen.splash');
  await p.waitForSelector('.screen.home', { timeout: 20000 });
  await wait(2500);                                    // 소리 파일을 다 받을 때까지
  {
    let t = await taps(p);
    await tapSel(p, '.hb-shop');
    await p.waitForSelector('.screen.shop', { timeout: 10000 });
    await wait(600);
    let n = await taps(p);
    assert(n === t + 1, `  상점 버튼을 누르면 소리 한 번 (${t} → ${n})`); t = n;
    // 추천 칸(넘길 만큼 길다) — 상품 줄의 **버튼 위에서** 손가락을 대고 위로 끌어 넘긴다 (진짜 터치 끌기)
    const cell = await center(p, '.shop-strip button');
    assert(!!cell, `  상품 칸이 있다 (${JSON.stringify(cell)})`);
    // 손가락을 대고 → 조금씩 옮기고 → 뗀다
    const drag = async (x, y, dx, dy) => {
      await p.touchscreen.touchStart(x, y);
      for (let i = 1; i <= 12; i++){ await p.touchscreen.touchMove(x + dx * i / 12, y + dy * i / 12); await wait(16); }
      await p.touchscreen.touchEnd();
    };
    const top0 = await p.evaluate(() => document.querySelector('.shop-main').scrollTop);
    await drag(cell[0], cell[1], 0, -220);
    await wait(700);
    const top1 = await p.evaluate(() => document.querySelector('.shop-main').scrollTop);
    n = await taps(p);
    assert(top1 > top0, `  목록이 실제로 넘어갔다 (${top0} → ${top1})`);
    assert(n === t, `  위아래로 끌어 넘기는 동안 소리 없음 (${t} → ${n})`);
    // 배너를 옆으로 넘긴다 (배너도 통째로 버튼이다)
    await p.evaluate(() => { document.querySelector('.shop-main').scrollTop = 0; });
    await wait(300);
    const hero = await center(p, '.shop-hero');
    const left0 = await p.evaluate(() => document.querySelector('.shop-hero').scrollLeft);
    await drag(hero[0] + 80, hero[1], -200, 0);
    await wait(900);
    const left1 = await p.evaluate(() => document.querySelector('.shop-hero').scrollLeft);
    n = await taps(p);
    assert(left1 !== left0, `  배너가 실제로 넘어갔다 (${left0} → ${left1})`);
    assert(n === t, `  배너를 옆으로 넘기는 동안 소리 없음 (${t} → ${n})`);
    const w = await where(p);
    assert(w.shop && !(await p.$('.shop-sheet')), `  끌기만 했으니 상세 창도 안 열렸다 (${JSON.stringify(w)})`);
    // 누르면 한 번
    await tapSel(p, '.shop-nav-btn:nth-child(2)'); await wait(600);
    n = await taps(p);
    assert(n === t + 1, `  아래 메뉴를 누르면 소리 한 번 (${t} → ${n})`);
  }

  console.log('상점: 추천이 아닌 칸에서 뒤로 = 추천, 추천에서 뒤로 = 홈');
  {
    // 왼쪽 위 뒤로
    await tapSel(p, '.shop-nav-btn:nth-child(5)'); await wait(500);   // 광고 제거
    let w = await where(p);
    assert(w.shop && w.nav === 4, `  광고 제거 칸 (${JSON.stringify(w)})`);
    let t = await taps(p);
    await tapSel(p, '.shop-head .shop-btn.back'); await wait(600);
    w = await where(p);
    assert(w.shop && w.nav === 0, `  왼쪽 위 뒤로 → 상점 추천 (${JSON.stringify(w)})`);
    let n = await taps(p);
    assert(n === t + 1, `  소리 한 번 (${t} → ${n})`);
    await tapSel(p, '.shop-head .shop-btn.back'); await wait(800);
    w = await where(p);
    assert(w.home && !w.shop, `  추천에서 왼쪽 위 뒤로 → 홈 (${JSON.stringify(w)})`);

    // 하단 뒤로가기 — 모든 칸에서
    await tapSel(p, '.hb-shop'); await p.waitForSelector('.screen.shop', { timeout: 10000 }); await wait(500);
    for (const k of [2, 3, 4, 5, 6]){
      await tapSel(p, `.shop-nav-btn:nth-child(${k})`); await wait(400);
      t = await taps(p);
      await back(p);
      w = await where(p);
      n = await taps(p);
      assert(w.shop && w.nav === 0 && n === t + 1, `  ${k}번째 칸에서 하단 뒤로가기 → 상점 추천 + 소리 (${JSON.stringify(w)}, ${t} → ${n})`);
    }
    await back(p); await wait(400);
    w = await where(p);
    assert(w.home && !w.shop, `  추천에서 하단 뒤로가기 → 홈 (${JSON.stringify(w)})`);
  }
  await p.close();
} finally {
  await b.close();
  kill();
}
console.log('e2e-touchfix.test.js 통과');
