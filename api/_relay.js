// [stated] **서버 알림 중계** (2026-12-11) — "왜 막히는지 찾아서 고쳐"
//
// 디스코드가 Render 서버가 나가는 IP를 막았다: `HTTP 429 You are being blocked from accessing our API
// temporarily due to exceeding global rate limits (code 0)`. 웹후크처럼 인증 없이 보내는 요청은 **IP 단위로**
// 제한되는데(디스코드 문서), Render 는 나가는 IP를 **지역마다 여러 서비스가 같이 쓴다**(Render 직원 답).
// 우리 서버는 켜질 때 한 통인데도 남들 때문에 같이 막힌다 — 우리 코드로는 그 IP 를 풀 수 없다.
// → 막혔을 때만 **Vercel(다른 IP)** 이 대신 디스코드로 보낸다. 보내는 쪽은 `server/alert.js`.
//
// - 웹후크 주소는 **Vercel 환경변수 `DUEL_ALERT_URL`** 에만 둔다 (Render 와 같은 값). 요청에는 안 실린다
// - 아무나 못 쓰게 **웹후크 주소로 서명**한다 — 주소를 아는 쪽(우리 서버)만 서명할 수 있다. 따로 비밀값이 필요 없다
// - 5분 넘게 지난 서명은 안 받는다. 본문을 바꾸면 서명이 안 맞는다
// - 보내는 곳은 **이 함수의 환경변수 주소뿐** — 요청이 보낼 곳을 고를 수 없다
// - 파일 이름이 `_` 로 시작하면 Vercel 이 주소로 열지 않는다. 열리는 건 `api/alert.js`

import crypto from 'node:crypto';

export const MAX_BODY = 64 * 1024;
export const SKEW_S = 300;
const OK_URL = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+\/?$/;

/** 서명 열쇠 = 웹후크의 `번호/열쇠` — `discord.com` · `discordapp.com` · 끝의 `/` 가 달라도 같게 */
export function hookKey(url){
  const m = String(url || '').trim().match(/\/api\/webhooks\/(\d+)\/([\w-]+)\/?$/);
  return m ? m[1] + '/' + m[2] : '';
}
export function sign(key, ts, body){
  return crypto.createHmac('sha256', key).update(String(ts) + '.' + body).digest('hex');
}

const json = (status, o) => new Response(JSON.stringify(o), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
});

/**
 * @param {object} o
 * @param {string} o.url     디스코드 웹후크 주소 (환경변수)
 * @param {Function} [o.fetch]
 * @param {Function} [o.now]  ms
 * @param {boolean} [o.test] 검사에서 내 컴퓨터의 가짜 디스코드(http://127.0.0.1)를 받는다
 */
export function makeRelay({ url, fetch: send = globalThis.fetch, now = () => Date.now(), test = false }){
  const raw = String(url || '').trim();
  const ok = OK_URL.test(raw) || (test && /^http:\/\/127\.0\.0\.1:\d+\/api\/webhooks\/\d+\/[\w-]+$/.test(raw));
  const URL_ = ok ? raw : '';
  const KEY = hookKey(URL_);
  const SECRET = KEY ? KEY.split('/')[1] : '';
  const hide = s => (SECRET ? String(s).split(SECRET).join('(열쇠)') : String(s));

  // 브라우저로 열어 켜졌는지만 본다 — 주소는 안 보인다
  async function GET(){
    return json(200, { on: !!URL_ });
  }

  async function POST(request){
    if (!URL_) return json(503, { ok: false, why: 'Vercel 환경변수 DUEL_ALERT_URL 이 없음' });
    const len = +(request.headers.get('content-length') || 0);
    if (len > MAX_BODY) return json(413, { ok: false, why: '너무 김' });
    const ts = request.headers.get('x-duel-ts') || '';
    const sig = String(request.headers.get('x-duel-sig') || '');
    let body = '';
    try { body = await request.text(); } catch { return json(400, { ok: false, why: '본문을 못 읽음' }); }
    if (body.length > MAX_BODY) return json(413, { ok: false, why: '너무 김' });
    const t = Number(ts);
    if (!/^\d{9,12}$/.test(ts) || Math.abs(now() / 1000 - t) > SKEW_S){
      return json(401, { ok: false, why: '서명 시각이 안 맞음' });
    }
    const want = sign(KEY, ts, body);
    if (!/^[0-9a-f]{64}$/.test(sig) || !crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(want, 'hex'))){
      return json(401, { ok: false, why: '서명이 안 맞음 — Render 와 Vercel 의 DUEL_ALERT_URL 이 같은지 확인' });
    }
    try { JSON.parse(body); } catch { return json(400, { ok: false, why: '알림 모양이 아님' }); }
    try {
      const r = await send(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
                                   signal: AbortSignal.timeout(8000) });
      if (r.ok) return json(200, { ok: true });
      let txt = '';
      try { txt = await r.text(); } catch { /* 본문 없음 */ }
      let retry = null;
      try { const j = JSON.parse(txt); if (j && j.retry_after != null) retry = +j.retry_after; } catch { /* JSON 아님 */ }
      return json(502, { ok: false, status: r.status, retry_after: retry, body: hide(txt.slice(0, 300)) });
    } catch (e) {
      const why = (e && e.name === 'TimeoutError') ? '8초 안에 답 없음'
        : '연결 실패 ' + ((e && e.cause && e.cause.code) || (e && e.code) || (e && e.name) || '?');
      return json(502, { ok: false, status: 0, why: 'Vercel → 디스코드 ' + why });
    }
  }

  return { GET, POST };
}
