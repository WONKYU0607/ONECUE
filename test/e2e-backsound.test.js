// [stated] 2026-11-23 폰에서 나온 것 둘:
//   1. **첫 화면(로그인)에서 뒤로가기를 눌러도 아무 일도 안 일어나 나갈 방법이 없었다** → 홈과 같은 종료 확인 창
//   2. **뒤로가기가 먹어도 소리가 안 나 눌린 건지 알기 어려웠다** → 무언가 했으면 버튼과 같은 누르는 소리
//
// 실제 앱(개발 서버)을 브라우저로 띄워 사람이 하는 그대로. 하단 뒤로가기는 앱(네이티브)과 웹(popstate)이
// 같은 `fire()` 로 들어간다 — 여기선 popstate 로 누른다.
// 소리는 **실제로 재생된 소리 파일 이름**을 센다 — 소리 파일을 받을 때 이름표를 붙여 두고
// `AudioBufferSourceNode.start` 가 불릴 때 그 이름을 적는다 (앱 코드는 건드리지 않는다)
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { assert } from './harness.js';
import { findChrome } from './chrome.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const skip = why => { console.log('e2e-backsound.test.js 건너뜀 — ' + why); process.exit(0); };
let puppeteer;
try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); } catch { skip('puppeteer-core 없음'); }
const CHROME = findChrome();
if (!CHROME) skip('크롬 없음');
const wait = ms => new Promise(r => setTimeout(r, ms));
const SP = 9641, VP = 5841;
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
// 재생된 소리 이름을 적는 페이지
async function page(qs, settings){
  const p = await (await b.createBrowserContext()).newPage();
  await p.setViewport({ width: 393, height: 851, deviceScaleFactor: 1 });
  p.on('pageerror', e => console.log('ERR', e.message.slice(0, 160)));
  await p.evaluateOnNewDocument(st => {
    try { localStorage.setItem('duel.lang', 'ko'); if (st) localStorage.setItem('duel.settings.v1', JSON.stringify(st)); } catch { /* 무시 */ }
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
  }, settings);
  await p.goto(`http://127.0.0.1:${VP}/${qs}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForSelector('.screen.splash.ready', { timeout: 30000 });
  await p.click('.screen.splash');
  return p;
}
const taps = p => p.evaluate(() => window.__played.filter(n => n === 'tap').length);
const back = async p => { await p.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate'))); await wait(450); };
const asking = p => p.evaluate(() => !!document.querySelector('.modal-back'));

try {
  console.log('첫 화면(로그인)에서 뒤로가기');
  {
    // 개발 서버라도 `?e2e=1` 이 없으면 로그인 화면이 뜬다
    const p = await page('?u=backsound1', { tutoDone: true });
    await p.waitForSelector('.screen.login', { timeout: 20000 });
    await wait(2500);                                  // 소리 파일을 다 받을 때까지
    // 소리가 실제로 날 수 있는 상태인지 먼저 — 버튼을 눌러 본다 (로그인 버튼은 확인 중이라 잠겨 있을 수 있어 손님 버튼 자리로 확인하지 않는다)
    assert(!(await asking(p)), '  처음엔 창이 없다');
    const t0 = await taps(p);
    await back(p);
    assert(await asking(p), '  뒤로가기 → 종료 확인 창이 뜬다');
    assert(await p.evaluate(() => !!document.querySelector('.screen.login')), '  화면은 그대로 로그인');
    const t1 = await taps(p);
    assert(t1 === t0 + 1, `  누르는 소리가 났다 (${t0} → ${t1})`);
    await back(p);
    assert(!(await asking(p)), '  한 번 더 → 창이 닫힌다');
    const t2 = await taps(p);
    assert(t2 === t1 + 1, `  닫을 때도 소리 (${t1} → ${t2})`);
    await p.close();
  }

  console.log('홈과 다른 화면에서 뒤로가기 — 먹을 때마다 소리');
  {
    const p = await page('?e2e=1&u=backsound2', { tutoDone: true });
    await p.waitForSelector('.screen.home', { timeout: 20000 });
    await wait(2500);
    let t = await taps(p);
    // 홈: 종료 확인 창 → 닫기
    await back(p);
    assert(await asking(p), '  홈 → 종료 확인 창');
    let n = await taps(p); assert(n === t + 1, `  소리 (${t} → ${n})`); t = n;
    await back(p);
    assert(!(await asking(p)), '  창이 닫힌다');
    n = await taps(p); assert(n === t + 1, `  소리 (${t} → ${n})`); t = n;
    // 설정 창 열기(버튼 소리 1) → 뒤로가기로 닫기(소리 1)
    // 설정(톱니바퀴) 버튼 — 버튼 소리 1번은 문서 전체 듣기에서 난다
    await p.click('.pcell.pico[aria-label="설정"]');
    await wait(600);
    assert(await asking(p), '  설정 창이 열렸다');
    t = await taps(p);
    await back(p);
    assert(!(await asking(p)), '  뒤로가기 → 설정 창이 닫힌다');
    n = await taps(p); assert(n === t + 1, `  설정 닫을 때 소리 (${t} → ${n})`); t = n;
    // 상점 → 뒤로가기로 홈
    await p.click('.hbox.hb-shop');
    await p.waitForSelector('.screen.shop', { timeout: 8000 }).catch(() => {});
    const inShop = await p.evaluate(() => !!document.querySelector('.screen.shop'));
    assert(inShop, '  상점에 들어갔다');
    await wait(400); t = await taps(p);
    await back(p);
    assert(await p.evaluate(() => !!document.querySelector('.screen.home')), '  뒤로가기 → 홈');
    n = await taps(p); assert(n === t + 1, `  홈으로 갈 때 소리 (${t} → ${n})`);
    await p.close();
  }
  console.log('e2e-backsound.test.js 통과');
} finally {
  await b.close().catch(() => {});
  kill();
}
process.exit(0);
