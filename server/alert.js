// [stated] **장애 알림 → 디스코드** (2026-10-19).
// 웹후크 주소는 **Render 환경변수 `DUEL_ALERT_URL` 에만** 둔다 — 코드·파일·로그 어디에도 안 남긴다.
// **값이 없으면 아무것도 안 보내고, 신호 처리도 안 건드린다** (동작이 예전과 똑같다).
//
//   [긴급] 빨강  사람들이 지금 못 하거나 무언가를 잃는다 (서버가 오류로 꺼짐, 점수·광고 보상을 못 적음,
//               로그인 확인 실패, 저장소 연결 실패, 계정 삭제 실패, 메모리 90%, 서버가 1초 넘게 멈춤)
//   [주의] 주황  일부 기능이 안 되거나 곧 문제가 된다 (저장소 읽기·쓰기 실패, 메모리 80%, 서버 느려짐)
//   [정상] 초록  돌아왔다
//   [알림] 파랑  소식 (서버 켜짐, 꺼지는 중)
//
// - **같은 문제는 처음 한 번만 자세히.** 그 뒤 5분 동안 생긴 것은 "같은 문제 N번 더" 한 통으로 묶는다
// - 알림마다 밑줄에 그 순간의 메모리·방 수·게임 중인 사람 수·한국 시각
// - 안 보내는 것: 웹후크 주소, 로그인 증표, 서비스 계정 키, 접속 IP
// - 서버가 **아예 죽으면** 서버가 알림을 못 보낸다 → 바깥 감시(UptimeRobot)가 `/alarm` 을 5분마다 본다

import fs from 'fs';
import crypto from 'crypto';

const GROUP_MS = +process.env.DUEL_ALERT_GROUP_MS || 5 * 60_000;
const GAP_MS = 700;               // 디스코드 웹후크 한도(2초에 5통) 아래로
const QUEUE_MAX = 40;
const TEST = process.env.E2E_DEBUG === '1';

// 디스코드 웹후크 주소만 받는다. 검사에서는 내 컴퓨터의 가짜 디스코드도 받는다
const OK_URL = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+\/?$/;
const TEST_URL = /^http:\/\/127\.0\.0\.1:\d+\/api\/webhooks\/\w+\/[\w-]+$/;
const raw = String(process.env.DUEL_ALERT_URL || '').trim();
const URL_ = OK_URL.test(raw) || (TEST && TEST_URL.test(raw)) ? raw : '';
if (raw && !URL_) console.log('[알림] DUEL_ALERT_URL 이 디스코드 웹후크 주소 꼴이 아니라 끔');

// [stated] **디스코드가 이 서버 IP를 막으면 Vercel 이 대신 보낸다** (2026-12-11 "왜 막히는지 찾아서 고쳐").
// 원인: `HTTP 429 You are being blocked ... global rate limits (code 0)` — 웹후크는 **보내는 IP 단위로** 제한되는데
// Render 는 나가는 IP를 지역마다 여러 서비스가 같이 써서, 남들 때문에 이 IP가 통째로 막혔다(우리는 켜질 때 한 통).
// → 바로 보내다가 **IP 막힘**(전체 429 · 기다릴 시간이 없는 429 · 앞단 HTML · 연결 실패)이면 그 뒤 `BLOCK_MS` 동안
//    바로 보내기를 쉬고(막힌 IP로 계속 두드리면 '잘못된 요청' 수만 늘어난다) **중계(`api/_relay.js`)** 로 보낸다.
//    중계는 웹후크 주소로 서명해 확인한다 — 주소 자체는 안 보낸다
// 주소를 안 주면 onecue 의 Vercel 주소. `DUEL_ALERT_RELAY=off` 로 끈다. 검사(E2E_DEBUG)에서는 준 때만
const RELAY_DEF = 'https://onecue-lac.vercel.app/api/alert';
const rawRelay = String(process.env.DUEL_ALERT_RELAY ?? (TEST ? '' : RELAY_DEF)).trim();
const RELAY = URL_ && (/^https:\/\/[\w.-]+\/api\/alert$/.test(rawRelay) || (TEST && /^http:\/\/127\.0\.0\.1:\d+\/api\/alert$/.test(rawRelay)))
  ? rawRelay : '';
const BLOCK_MS = +process.env.DUEL_ALERT_BLOCK_MS || 10 * 60_000;
/** 서명 열쇠 = 웹후크의 `번호/열쇠` (`api/_relay.js` 와 같은 식이어야 한다 — `alertrelay` 검사가 실제 중계로 확인) */
const hookKey = url => { const m = String(url || '').trim().match(/\/api\/webhooks\/(\d+)\/([\w-]+)\/?$/); return m ? m[1] + '/' + m[2] : ''; };
const KEY = hookKey(URL_);
const signOf = (ts, body) => crypto.createHmac('sha256', KEY).update(String(ts) + '.' + body).digest('hex');

// 로그에 웹후크 주소(끝에 비밀 열쇠가 붙어 있다)가 절대 안 남게 지운다
const SECRET = URL_ ? URL_.replace(/\/$/, '').split('/').pop() : '';
const hide = s => { s = String(s); if (URL_) s = s.split(URL_).join('(주소)'); if (SECRET) s = s.split(SECRET).join('(열쇠)'); return s; };
/** 못 보낸 응답 하나를 짧게 — `HTTP 429 You are being rate limited. (전체 막힘, 2.5초 뒤)` ·
 *  디스코드가 아닌 앞단(클라우드플레어)이 막은 HTML 이면 그 제목·`error code` 를 */
function failWhy(r, txt){
  let s = 'HTTP ' + r.status;
  try {
    const j = JSON.parse(txt);
    if (j && typeof j === 'object'){
      if (j.message) s += ' ' + j.message;
      if (j.code != null) s += ` (code ${j.code})`;
      if (j.global) s += ' (전체 막힘)';
      if (j.retry_after != null) s += ` (${j.retry_after}초 뒤)`;
      return cut(s, 200);
    }
  } catch { /* JSON 이 아니다 */ }
  const html = String(txt || '');
  const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1];
  const code = (html.match(/error code:?\s*(\d+)/i) || [])[1];
  const rest = title || html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (rest) s += ' ' + rest;
  if (code && !rest.includes(code)) s += ` (error code ${code})`;
  const srv = r.headers && r.headers.get && r.headers.get('server');
  if (srv) s += ` [${srv}]`;
  return cut(s, 200);
}

export const LEVEL = {
  urgent: { tag: '[긴급]', color: 0xE53935 },
  warn:   { tag: '[주의]', color: 0xFB8C00 },
  ok:     { tag: '[정상]', color: 0x43A047 },
  info:   { tag: '[알림]', color: 0x1E88E5 }
};

const stats = { sent: 0, fail: 0, dropped: 0, relay: 0 };
let directOffUntil = 0;           // 이 때까지는 바로 보내지 않고 중계로 (IP 막힘)
export const alertOn = () => !!URL_;
/** `/health` 에 실린다 — relay: 중계로 보낸 수 · blocked: 지금 IP 막힘으로 보고 중계로 보내는 중 */
export const alertStats = () => ({ on: !!URL_, ...stats, relayOn: !!RELAY, blocked: Date.now() < directOffUntil });

// 밑줄에 붙일 서버 상태 — 서버(index.js)가 채워 준다
let statusOf = () => ({});
export function setStatus(fn){ statusOf = fn; }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/** 한국 시각 `10-19 18:20:05` */
export function kst(t = Date.now()){
  const d = new Date(t + 9 * 3600_000);
  const p = v => String(v).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function footer(){
  let s = {};
  try { s = statusOf() || {}; } catch { /* 상태를 못 읽어도 알림은 간다 */ }
  const mem = memInfo();
  const parts = [`메모리 ${mem.mb}/${mem.limitMb}MB(${mem.pct}%)`];
  if (s.rooms != null) parts.push(`방 ${s.rooms}`);
  if (s.playing != null) parts.push(`게임 중 ${s.playing}명`);
  if (s.sockets != null) parts.push(`연결 ${s.sockets}`);
  parts.push(kst() + ' (한국)');
  return parts.join(' · ');
}

// ── 보내기 ─────────────────────────────────────────────────────
const queue = [];
let busy = null;

function enqueue(level, title, detail){
  if (!URL_) return;
  if (queue.length >= QUEUE_MAX){
    // 넘치면 **소식(파랑)부터** 버린다. 그래도 넘치면 가장 오래된 것
    const i = queue.findIndex(m => m.level === 'info');
    queue.splice(i >= 0 ? i : 0, 1);
    stats.dropped++;
  }
  queue.push({ level, title, detail, foot: footer() });
  if (!busy) busy = pump().finally(() => { busy = null; });
}

/** 디스코드로 바로. `blocked` = 이 서버 IP가 막힌 것으로 본다 (기다리라는 시간이 없는 429 · 전체 429 · 앞단 HTML · 연결 실패) */
async function sendDirect(json){
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json, signal: ac.signal });
    if (r.ok) return { ok: true };
    let txt = '';
    try { txt = await r.text(); } catch { /* 본문 없음 */ }
    const why = failWhy(r, txt);
    if (r.status === 429){
      // 디스코드가 "잠깐 기다려" — 알려 준 만큼 쉬고 같은 것을 다시. 기다릴 시간을 안 주면(IP 막힘) 2초
      let j = null;
      try { j = JSON.parse(txt); } catch { /* JSON 아님 = 앞단(클라우드플레어)이 막음 */ }
      const ra = j && j.retry_after != null ? +j.retry_after : null;
      const blocked = !j || !!j.global || ra == null || ra > 30;
      return { why, blocked, wait: ra != null ? Math.ceil(ra * 1000) : 2000 };
    }
    if (r.status >= 400 && r.status < 500) return { why, fatal: true };
    return { why };
  } catch (e) {
    return { why: ac.signal.aborted ? '8초 안에 답 없음'
      : '연결 실패 ' + ((e && e.cause && e.cause.code) || (e && e.code) || (e && e.name) || '?'), blocked: true };
  } finally { clearTimeout(timer); }
}

/** 중계(Vercel)로. 중계가 디스코드에 보낸 결과를 그대로 받는다 */
async function sendRelay(json){
  const ts = String(Math.floor(Date.now() / 1000));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12_000);        // Vercel 이 처음 깰 때 몇 초 걸린다
  try {
    const r = await fetch(RELAY, { method: 'POST', signal: ac.signal, body: json,
      headers: { 'Content-Type': 'application/json', 'x-duel-ts': ts, 'x-duel-sig': signOf(ts, json) } });
    if (r.ok) return { ok: true };
    let txt = '', j = null;
    try { txt = await r.text(); j = JSON.parse(txt); } catch { /* JSON 아님 */ }
    if (j && j.status != null){
      // 중계는 닿았고 디스코드가 거절 — 디스코드가 준 말 그대로
      const why = `→ 디스코드 HTTP ${j.status}${j.why ? ' ' + j.why : ''}${j.body ? ' ' + cut(j.body, 160) : ''}`;
      if (j.status === 429 && j.retry_after != null) return { why, wait: Math.ceil(+j.retry_after * 1000) };
      if (j.status >= 400 && j.status < 500 && j.status !== 429) return { why, fatal: true };
      return { why };
    }
    // 중계 자체가 거절 (환경변수 없음 503 · 서명 401 · 주소 404 · Vercel 보호 401)
    const why = `HTTP ${r.status}${j && j.why ? ' ' + j.why : ' ' + cut(txt.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 120)}`;
    return { why, relayBad: r.status !== 429 && r.status < 500 || r.status === 503 };
  } catch (e) {
    return { why: ac.signal.aborted ? '12초 안에 답 없음'
      : '연결 실패 ' + ((e && e.cause && e.cause.code) || (e && e.code) || (e && e.name) || '?') };
  } finally { clearTimeout(timer); }
}

async function pump(){
  while (queue.length){
    const m = queue.shift();
    const lv = LEVEL[m.level] || LEVEL.info;
    let foot = m.foot;
    if (stats.dropped){ foot += ` · 넘쳐서 못 보낸 알림 ${stats.dropped}개`; }
    const body = {
      content: cut(`${lv.tag} ${m.title}`, 300),
      embeds: [{ description: cut(m.detail || '-', 3900), color: lv.color, footer: { text: cut(foot, 2000) } }],
      allowed_mentions: { parse: [] }          // 오류 글에 @everyone 이 섞여도 아무도 안 부른다
    };
    let done = false;
    // [stated] **못 보냈을 때 이유를 남긴다** (2026-12-10) — "못 보냄" 한 줄만 찍혀 429(막힘)인지
    // 연결 실패인지 알 수 없었다. 시도마다 응답 코드·디스코드가 준 말·연결 오류 이름을 모아 같이 찍는다
    const why = [];
    const json = JSON.stringify(body);
    for (let tryN = 0; tryN < 4 && !done; tryN++){
      const viaRelay = !!RELAY && Date.now() < directOffUntil;
      const r = viaRelay ? await sendRelay(json) : await sendDirect(json);
      if (r.ok){ done = true; stats.sent++; if (viaRelay) stats.relay++; if (stats.dropped) stats.dropped = 0; break; }
      why.push((viaRelay ? '중계 ' : '') + r.why);
      if (!viaRelay && r.blocked && RELAY){
        // 이 서버 IP가 막혔다 — 기다리지 않고 바로 중계로
        if (Date.now() >= directOffUntil) console.log(`[알림] 디스코드가 이 서버 IP를 막음 — ${Math.round(BLOCK_MS / 60_000) || 1}분 동안 Vercel 중계로 보냄 (${hide(r.why)})`);
        directOffUntil = Date.now() + BLOCK_MS;
        continue;
      }
      if (viaRelay && r.relayBad){
        // 중계가 고장(환경변수 없음·서명 안 맞음·주소 틀림) — 다음은 다시 바로 보내 본다
        directOffUntil = 0;
        continue;
      }
      if (r.wait != null){ await sleep(Math.min(Math.max(r.wait, 300), 30_000)); continue; }
      if (r.fatal) break;                // 주소가 틀렸거나 지워진 웹후크 — 다시 해도 같다
      await sleep(1500);
    }
    if (!done){ stats.fail++; console.log('[알림] 디스코드로 못 보냄:', m.title, '—', hide(why.join(' / ') || '?')); }
    await sleep(GAP_MS);
  }
}

/** 보낼 것을 다 보낼 때까지(최대 `ms`) 기다린다 — 꺼지기 직전에 쓴다 */
export async function flush(ms = 4000){
  const end = Date.now() + ms;
  while ((busy || queue.length) && Date.now() < end) await sleep(50);
}

// ── 묶기 ──────────────────────────────────────────────────────
const groups = new Map();   // key -> { n, level, title, timer }

/**
 * 알림 하나. `key` 가 같으면 같은 문제로 보고 5분 동안 묶는다.
 * @param {'urgent'|'warn'|'ok'|'info'} level
 */
export function alert(level, key, title, detail = ''){
  console.log(`[알림] ${(LEVEL[level] || LEVEL.info).tag} ${title}`);
  if (!URL_) return;
  const g = groups.get(key);
  if (g){ g.n++; return; }
  const ng = { n: 0, level, title, timer: null };
  ng.timer = setTimeout(() => {
    groups.delete(key);
    if (ng.n > 0) enqueue(ng.level, `${ng.title} — 같은 문제 ${ng.n}번 더 (${GROUP_MS >= 60_000 ? Math.round(GROUP_MS / 60_000) + '분' : Math.round(GROUP_MS / 1000) + '초'} 동안)`, '처음 것에 자세한 내용이 있습니다.');
  }, GROUP_MS);
  ng.timer.unref?.();
  groups.set(key, ng);
  enqueue(level, title, detail);
}

/** 오류 객체를 알림 본문으로 — 첫 줄과 위치(스택 몇 줄)만. 길면 자른다 */
export function errText(e, lines = 6){
  if (!e) return '';
  if (typeof e !== 'object') return cut(String(e), 600);
  const head = [e.code, e.message].filter(Boolean).join(' ') || String(e);
  const st = String(e.stack || '').split('\n').slice(1, 1 + lines).map(s => s.trim()).join('\n');
  return cut(st ? `${head}\n${st}` : head, 1500);
}

/** `.catch(bug('어디'))` — 처리 못 한 오류(코드 버그)를 알린다. 동작은 예전처럼 삼킨다 */
export const bug = where => e => {
  const first = String((e && e.message) || e).split('\n')[0];
  alert('urgent', 'bug:' + where + ':' + first.slice(0, 80), `처리 못 한 오류 — ${where}`, errText(e));
};

// ── 메모리 ─────────────────────────────────────────────────────
// 한도는 컨테이너가 알려 주는 값(cgroup). 없으면 `DUEL_MEM_MB`, 그것도 없으면 512MB(Render 기본)
function cgroupLimit(){
  for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']){
    try {
      const v = fs.readFileSync(p, 'utf8').trim();
      const n = +v;
      if (Number.isFinite(n) && n > 32 * 2 ** 20 && n < 64 * 2 ** 30) return n;
    } catch { /* 없다 */ }
  }
  return 0;
}
const LIMIT = (+process.env.DUEL_MEM_MB > 0 ? +process.env.DUEL_MEM_MB * 2 ** 20 : 0) || cgroupLimit() || 512 * 2 ** 20;
let memProbe = () => process.memoryUsage().rss;
/** **검사 전용** — 메모리 값을 바꿔 끼운다 */
export function __memProbe(fn){ memProbe = fn; }
export function memInfo(){
  const rss = memProbe();
  return { mb: Math.round(rss / 2 ** 20), limitMb: Math.round(LIMIT / 2 ** 20), pct: Math.round(rss / LIMIT * 100) };
}

// ── 지켜보기 (10초마다) ─────────────────────────────────────────
// 메모리: 80% 주의 · 90% 긴급 · 70% 아래로 내려오면 정상
// 틱 루프: 10초 동안 가장 늦은 틱이 100ms 넘게 밀리기를 **세 번 연달아**(30초) → 주의.
//          한 번이라도 1초 넘게 멈췄으면 → 긴급. 30ms 아래가 세 번 연달아면 정상.
//          (멀쩡할 때 최대 16ms. 100ms 면 화면에 끊김이 보인다)
let memLv = 0, slowN = 0, fastN = 0, slow = false;
let tickProbe = () => null;          // { worst, rooms, since } — index.js 가 준다
export function setTickProbe(fn){ tickProbe = fn; }

export function checkNow(){
  const m = memInfo();
  const lv = m.pct >= 90 ? 2 : (m.pct >= 80 ? 1 : (m.pct < 70 ? 0 : memLv));
  if (lv > memLv){
    if (lv === 2) alert('urgent', 'mem90', '메모리 90% 넘음 — 곧 서버가 꺼질 수 있음', `${m.mb}MB / ${m.limitMb}MB`);
    else alert('warn', 'mem80', '메모리 80% 넘음', `${m.mb}MB / ${m.limitMb}MB`);
  } else if (lv === 0 && memLv > 0){
    alert('ok', 'memok', '메모리 정상', `${m.mb}MB / ${m.limitMb}MB`);
  }
  memLv = lv;

  let t = null;
  try { t = tickProbe(); } catch { /* 무시 */ }
  if (t && t.rooms > 0){
    if (t.worst >= 1000) alert('urgent', 'stall', `서버가 ${(t.worst / 1000).toFixed(1)}초 동안 멈췄음 — 그동안 게임이 멈춰 보였음`, `방 ${t.rooms}개`);
    if (t.worst >= 100){ slowN++; fastN = 0; }
    else if (t.worst < 30){ fastN++; slowN = 0; }
    else { slowN = 0; fastN = 0; }
    if (!slow && slowN >= 3){
      slow = true;
      alert('warn', 'slow', '서버가 느림 — 게임이 끊겨 보일 수 있음',
        `30초 동안 틱이 계속 ${Math.round(t.worst)}ms 까지 밀림 (멀쩡하면 16ms 안).\nCPU 가 모자라거나 방이 너무 많을 때 생긴다.`);
    }
    if (slow && fastN >= 3){ slow = false; alert('ok', 'fast', '서버 속도 정상', ''); }
  }
  return { mem: m, memLv, slow };
}

/** `/alarm` 이 볼 상태 — 문제가 있으면 까닭 한 줄, 없으면 빈 문자열 */
export function alarmWhy(extra = ''){
  if (extra) return extra;
  const m = memInfo();
  if (m.pct >= 90) return `memory ${m.pct}%`;
  return '';
}

let watching = null;
export function startWatch(){
  if (watching) return;
  watching = setInterval(checkNow, 10_000);
  watching.unref?.();
}

// ── 프로세스: 꺼짐·처리 못 한 오류 ──────────────────────────────────
// **알림이 꺼져 있으면 아무것도 걸지 않는다** — 꺼지는 방식이 예전과 똑같아야 한다.
// 처리 못 한 오류는 **예전처럼 서버를 끈다**(그 뒤를 믿고 계속 돌리면 더 이상해진다) —
// 다만 끄기 전에 알림을 보낸다. Render 가 곧 다시 켠다
let dying = false;
export function hookProcess(){
  if (!URL_) return;
  const die = (what, e) => {
    if (dying){ console.error(e); return; }
    dying = true;
    console.error(e);
    let s = {};
    try { s = statusOf() || {}; } catch { /* 무시 */ }
    alert('urgent', 'crash', `서버가 오류로 꺼짐 (${what}) — 게임 중이던 ${s.playing | 0}명이 끊김`,
      errText(e, 10) + '\n\nRender 가 곧 다시 켭니다. 같은 오류가 반복되면 고쳐야 합니다.');
    flush(4000).finally(() => process.exit(1));
  };
  process.on('uncaughtException', e => die('처리 못 한 오류', e));
  process.on('unhandledRejection', e => die('처리 못 한 약속 실패', e));
  const term = sig => {
    if (dying) return;
    dying = true;
    let s = {};
    try { s = statusOf() || {}; } catch { /* 무시 */ }
    alert('info', 'term', `서버 꺼지는 중 (${sig} — 배포·재시작)`,
      `방 ${s.rooms | 0}개 · 게임 중 ${s.playing | 0}명이 끊깁니다.`);
    flush(3000).finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => term('SIGTERM'));
  process.on('SIGINT', () => term('SIGINT'));
}
