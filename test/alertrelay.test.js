// [stated] **디스코드가 Render 서버 IP를 막아 알림이 아예 안 옴** (2026-12-11) — "왜 막히는지 찾아서 고쳐"
// 원인: 웹후크는 보내는 IP 단위로 제한되고 Render 는 나가는 IP를 여러 서비스가 같이 쓴다 → 남들 때문에 막힘
// (`HTTP 429 You are being blocked ... global rate limits (code 0)`).
// 고침: 막히면 Vercel 중계(`api/_relay.js`)로. 여기서는 **진짜 서버 알림 코드 + 진짜 중계 코드**를 이어 붙이고,
// 가짜 디스코드가 '서버 IP' 에서 온 요청만 막는다(중계에서 온 요청은 받음)
import http from 'http';
import { assert } from './harness.js';
import { fileURLToPath } from 'url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── 가짜 디스코드 ──
const DP = 9441, RP = 9442;
const got = [];
let ban = false, direct = 0, viaRelay = 0, mode = '', once429 = 0;
const disc = http.createServer((req, res) => {
  let b = '';
  req.on('data', c => { b += c; });
  req.on('end', () => {
    const fromRelay = req.headers['x-test-from'] === 'vercel';
    if (fromRelay) viaRelay++; else direct++;
    if (req.url !== '/api/webhooks/7/tokXYZ'){ res.writeHead(404); res.end(); return; }
    if (mode === 'gone'){ res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"message":"Unknown Webhook","code":10015}'); return; }
    if (ban && !fromRelay){
      // 실제 Render 로그에 찍힌 것과 같은 모양 (기다릴 시간 없음 · code 0)
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end('{"message":"You are being blocked from accessing our API temporarily due to exceeding global rate limits.","code":0}');
      return;
    }
    if (fromRelay && once429 > 0){ once429--; res.writeHead(429, { 'Content-Type': 'application/json' }); res.end('{"message":"You are being rate limited.","retry_after":0.3,"global":false}'); return; }
    try { got.push(JSON.parse(b)); } catch { got.push({ bad: b }); }
    res.writeHead(204); res.end();
  });
});
await new Promise(r => disc.listen(DP, '127.0.0.1', r));
const HOOK = `http://127.0.0.1:${DP}/api/webhooks/7/tokXYZ`;

// ── 중계 (진짜 api/_relay.js 를 내 컴퓨터의 http 서버에 얹는다. 디스코드로 나갈 때만 '중계에서 옴' 표시) ──
const { makeRelay, sign, hookKey, MAX_BODY } = await import('../api/_relay.js');
let relayOff = false, relayHits = 0;
const relayFetch = (u, o) => fetch(u, { ...o, headers: { ...o.headers, 'x-test-from': 'vercel' } });
const relay = makeRelay({ url: HOOK, fetch: relayFetch, test: true });
const broken = makeRelay({ url: '', fetch: relayFetch, test: true });
const relaySrv = http.createServer(async (req, res) => {
  relayHits++;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const rq = new Request('http://127.0.0.1' + req.url, { method: req.method, headers: req.headers,
    body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
  const out = await (relayOff ? broken : relay)[req.method === 'POST' ? 'POST' : 'GET'](rq);
  res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(await out.text());
});
await new Promise(r => relaySrv.listen(RP, '127.0.0.1', r));

process.env.DUEL_ALERT_URL = HOOK;
process.env.DUEL_ALERT_RELAY = `http://127.0.0.1:${RP}/api/alert`;
process.env.DUEL_ALERT_BLOCK_MS = '4000';
process.env.DUEL_ALERT_GROUP_MS = '300000';
process.env.E2E_DEBUG = '1';
const A = await import('../server/alert.js');

const logs = [], log0 = console.log;
console.log = (...a) => { logs.push(a.join(' ')); log0(...a); };
const waitFor = async (t, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms){ const m = got.find(x => (x.content || '').includes(t)); if (m) return m; await sleep(30); }
  return null;
};
const waitLog = async (re, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms){ const l = logs.find(x => re.test(x)); if (l) return l; await sleep(30); }
  return null;
};

console.log('막히지 않았으면 바로 보낸다 (중계 안 씀)');
{
  A.alert('info', 'a1', '평소');
  const m = await waitFor('평소');
  assert(m && direct === 1 && viaRelay === 0, `  바로 1번 · 중계 0번 (바로 ${direct} · 중계 ${viaRelay})`);
}

console.log('서버 IP가 막히면 Vercel 중계로 보낸다');
{
  ban = true; const d0 = direct;
  A.alert('info', 'boot', '서버 켜짐', '버전 78');
  const m = await waitFor('서버 켜짐', 6000);
  assert(m && m.content === '[알림] 서버 켜짐' && m.embeds[0].description === '버전 78', `  알림이 그대로 도착: ${m && m.content}`);
  assert(direct - d0 === 1 && viaRelay === 1, `  바로 1번(막힘) → 기다리지 않고 중계 1번 (바로 ${direct - d0} · 중계 ${viaRelay})`);
  const l = await waitLog(/서버 IP를 막음/, 1000);
  assert(l && /HTTP 429 You are being blocked/.test(l), `  로그에 이유: ${l}`);
  const st = A.alertStats();
  assert(st.relay === 1 && st.relayOn && st.blocked && st.fail === 0, `  /health 에 중계 수·막힘 (${JSON.stringify(st)})`);
}

console.log('막힌 동안은 바로 보내지 않는다 (막힌 IP 를 계속 두드리지 않게)');
{
  const d0 = direct, r0 = viaRelay;
  A.alert('warn', 'a2', '두 번째');
  const m = await waitFor('두 번째');
  assert(m && direct === d0 && viaRelay === r0 + 1, `  바로 0번 · 중계 1번 (바로 ${direct - d0} · 중계 ${viaRelay - r0})`);
}

console.log('정해진 시간이 지나면 다시 바로 보내 본다');
{
  await sleep(4200); ban = false;
  const d0 = direct, r0 = viaRelay;
  A.alert('ok', 'a3', '풀림');
  const m = await waitFor('풀림');
  assert(m && direct === d0 + 1 && viaRelay === r0, `  바로 1번 (바로 ${direct - d0} · 중계 ${viaRelay - r0})`);
  assert(!A.alertStats().blocked, '  막힘 표시도 풀림');
}

console.log('중계에서 디스코드가 "잠깐 기다려" 하면 기다렸다 다시');
{
  ban = true; once429 = 1; const r0 = viaRelay;
  A.alert('info', 'a4', '기다림');
  const m = await waitFor('기다림', 8000);
  assert(m && viaRelay - r0 === 2 && got.filter(x => (x.content || '').includes('기다림')).length === 1, `  중계 2번째에 들어감·한 통만 (중계 ${viaRelay - r0})`);
}

console.log('지워진 웹후크(404)는 중계로도 안 보낸다');
{
  mode = 'gone'; ban = false;
  await sleep(4200);
  const r0 = viaRelay;
  A.alert('info', 'a5', '지워짐');
  const l = await waitLog(/못 보냄: 지워짐/, 6000);
  mode = '';
  assert(l && /HTTP 404/.test(l) && viaRelay === r0, `  중계 안 씀 (중계 ${viaRelay - r0}): ${l}`);
}

console.log('중계에 Vercel 환경변수가 없으면 이유가 로그에 남는다');
{
  ban = true; relayOff = true;
  A.alert('urgent', 'a6', '중계 고장');
  const l = await waitLog(/못 보냄: \[?.*중계 고장/, 15000);
  relayOff = false; ban = false;
  assert(l && /중계 HTTP 503 Vercel 환경변수 DUEL_ALERT_URL 이 없음/.test(l), `  ${l}`);
  assert(logs.every(x => !x.includes('tokXYZ')), '  로그에 웹후크 열쇠가 없다');
}

console.log('중계가 고장 나면 막힌 시간 안이라도 다시 바로 보내 본다 (그새 풀렸으면 간다)');
{
  await sleep(4200);                     // 앞 검사의 막힘 시간을 비우고 새로 막힌다
  ban = true;
  A.alert('info', 'a7', '중계로 감');
  assert(await waitFor('중계로 감'), '  막힘 → 중계로 도착');
  ban = false; relayOff = true;
  const d0 = direct, h0 = relayHits;
  A.alert('info', 'a8', '중계 고장 뒤');
  const m = await waitFor('중계 고장 뒤', 8000);
  relayOff = false;
  assert(m && direct === d0 + 1 && relayHits === h0 + 1, `  중계 503 한 번 → 곧바로 바로 보내기로 도착 (중계 ${relayHits - h0} · 바로 ${direct - d0})`);
}

console.log('중계는 서명이 맞는 것만 보낸다');
{
  const post = (body, h) => relay.POST(new Request('http://x/api/alert', { method: 'POST', body, headers: h }));
  const now = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ content: '[알림] 서명 검사' });
  const key = hookKey(HOOK);
  const n0 = got.length, r0 = viaRelay;
  const bad = [
    ['서명 없음', await post(body, { 'x-duel-ts': now })],
    ['다른 열쇠로 서명', await post(body, { 'x-duel-ts': now, 'x-duel-sig': sign('7/other', now, body) })],
    ['본문을 바꿈', await post(body.replace('검사', '바꿈'), { 'x-duel-ts': now, 'x-duel-sig': sign(key, now, body) })],
    ['10분 전 서명', await post(body, { 'x-duel-ts': String(+now - 600), 'x-duel-sig': sign(key, String(+now - 600), body) })],
    ['전체 주소로 서명', await post(body, { 'x-duel-ts': now, 'x-duel-sig': sign(HOOK, now, body) })]
  ];
  for (const [what, r] of bad) assert(r.status === 401, `  ${what} → ${r.status}`);
  const big = 'x'.repeat(MAX_BODY + 1);
  const rb = await post(big, { 'x-duel-ts': now, 'x-duel-sig': sign(key, now, big) });
  assert(rb.status === 413, `  너무 긴 본문 → ${rb.status}`);
  assert(got.length === n0 && viaRelay === r0, '  하나도 디스코드로 안 나감');
  const ok = await post(body, { 'x-duel-ts': now, 'x-duel-sig': sign(key, now, body) });
  assert(ok.status === 200 && got.length === n0 + 1, `  맞는 서명 → ${ok.status}, 도착`);
  // 디스코드 주소 끝의 '/' · discordapp.com 이어도 같은 열쇠
  assert(hookKey('https://discord.com/api/webhooks/7/tokXYZ/') === hookKey('https://discordapp.com/api/webhooks/7/tokXYZ') && hookKey(HOOK) === '7/tokXYZ', '  주소 모양이 달라도 같은 열쇠');
  const g = await (await relay.GET()).json(), g2 = await (await broken.GET()).json();
  assert(g.on === true && g2.on === false && !JSON.stringify(g).includes('tok'), `  브라우저로 열면 켜졌는지만 (${JSON.stringify(g)} · ${JSON.stringify(g2)})`);
}

console.log('Vercel 이 여는 파일은 GET·POST 만 내보낸다');
{
  const keys = Object.keys(await import('../api/alert.js')).sort().join(',');
  assert(keys === 'GET,POST', `  ${keys}`);
}

console.log = log0;
disc.close(); relaySrv.close();
console.log('alertrelay.test.js 통과');
process.exit(0);
