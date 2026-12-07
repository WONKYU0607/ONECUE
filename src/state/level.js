// 레벨·경험치·월 출석 규칙 — **클라와 서버가 같이 쓴다** (`quests.js` 와 같은 이유: 두 곳에 적으면 어긋난다).
//
// [stated] 출시 전 마지막 업데이트 (2026-12-06) — "하루이틀 이상 흥미를 못 느껴" 서 넣는다.
// 경험치·받은 레벨은 **서버가 쥔다** (`xp`·`lvGot`·`att` 칸은 보안 규칙의 클라 쓰기 목록에 없다).
// 기기 값은 화면에 보여 주기 위한 사본이다.

// ── 경험치 ────────────────────────────────────────────────────
// [stated] **빠른 매칭 한 판: 이기면 30, 지거나 비기면 15.** 친구방·AI 모드는 없다.
// 중간에 나간 사람도 없다(코인과 같은 규칙 — `noCoin`)
export const XP_WIN = 30;
export const XP_LOSE = 15;
// [stated] **퀘스트 보상을 받을 때마다 +20** (전부완료 보너스도 받는 보상 하나로 센다)
export const XP_QUEST = 20;
export const matchXp = res => (res === 'win' ? XP_WIN : XP_LOSE);

// ── 레벨 ──────────────────────────────────────────────────────
// [stated] **1→2 에 100, 한 레벨마다 20씩 더.** [stated] **상한 없음** (2026-12-06 — 처음엔 50 이었다)
/** `lv` 에서 `lv+1` 로 가는 데 드는 경험치 */
export const xpNeed = lv => 100 + 20 * (lv - 1);
/** `lv` 에 처음 닿는 누적 경험치 (1레벨은 0) */
export function xpAt(lv){
  const n = Math.max(0, (lv | 0) - 1);
  return 100 * n + 10 * n * (n - 1);
}
/** 누적 경험치 → `{ lv, into(이번 레벨에서 모은 것), need(다음까지 필요한 것), pct(0~99) }`.
 *  `xpAt` 의 역함수로 바로 구하고(경험치가 아무리 커도 한 번에) 경계에서 한 칸씩 바로잡는다 */
export function levelOf(xp){
  const x = Math.max(0, Number.isFinite(xp) ? Math.floor(xp) : 0);
  // 100n + 10n(n-1) = x  →  10n² + 90n − x = 0
  let lv = 1 + Math.max(0, Math.floor((-90 + Math.sqrt(8100 + 40 * x)) / 20));
  while (lv > 1 && xpAt(lv) > x) lv--;
  while (xpAt(lv + 1) <= x) lv++;
  const into = x - xpAt(lv), need = xpNeed(lv);
  // 100% 는 다음 레벨이 된 순간이라 내림으로 0~99 만 나온다
  return { lv, into, need, pct: Math.floor(into * 100 / need) };
}
export const lvOf = xp => levelOf(xp).lv;

/** [stated] **봇은 전적으로 레벨을 정한다** — 봇 계정은 경험치 칸이 없고(판마다 쓰지 않는다),
 *  사람과 같은 식으로 쌓였다면 받았을 경험치를 전적에서 계산한다. 판이 늘면 같이 오른다 */
export function recordXp(record){
  let x = 0;
  for (const k of ['gun', 'melee', 'soccer']){
    const r = record && record[k];
    if (r) x += (r.w | 0) * XP_WIN + ((r.l | 0) + (r.d | 0)) * XP_LOSE;
  }
  return x;
}
/** 문서에서 보여 줄 경험치 — 사람은 `xp`, 봇은 전적 */
export const xpOfDoc = v => (!v ? 0 : (v.bot ? recordXp(v.record) : Math.max(0, v.xp | 0)));

// ── 레벨 보상 ─────────────────────────────────────────────────
// [stated] 그 레벨에 **닿을 때마다** — **코인과 티켓만** (2026-12-06, 스킨은 뺐다):
//   매 레벨 코인 300
//   5·15·25·35·45 …  코인 1,000             (끝자리 5)
//   10·20·30·40 …    코인 2,000 + 티켓 3장   (끝자리 0)
// [stated] **티켓은 10레벨마다** (2026-12-07 — 처음엔 끝자리 5 에 줬다)
// [stated] 상한 없음 — 50 이후에도 같은 규칙
export const LV_COIN = 300;
export function levelReward(lv){
  const r = { lv, coin: LV_COIN, tk: 0 };
  if (lv % 10 === 5) r.coin += 1000;
  else if (lv % 10 === 0){ r.coin += 2000; r.tk = 3; }
  return r;
}

// ── 월 출석 ───────────────────────────────────────────────────
// [stated] **출석한 횟수로 칸을 채운다** — 이번 달 n번째 출석이면 n번째 칸. 빠진 날이 있어도 다음 칸부터.
// 1일(한국 아침 9시 = 퀘스트와 같은 때)에 처음부터. **코인만** 준다:
//   보통 칸 200 · 7번째 1,000 · 14번째 1,500 · 21번째 2,000 · 28번째 3,000 · 29~31번째 300
// [stated] 광고를 보면 그날 보상을 한 번 더 (하루 한 번)
// [stated] **칸 수는 그 달 날짜 수** (2026-12-06 — 28·29·30·31). 하루에 한 칸이라 그보다 많이 찰 수 없다
export const ATT_CELLS = 31;
/** 그 달(`'YYYY-MM'`) 날짜 수. 모양이 이상하면 31 */
export function attDays(m){
  const y = +String(m).slice(0, 4), mo = +String(m).slice(5, 7);
  if (!(y > 0 && mo >= 1 && mo <= 12)) return ATT_CELLS;
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}
export function attReward(n){
  if (n === 7) return 1000;
  if (n === 14) return 1500;
  if (n === 21) return 2000;
  if (n === 28) return 3000;
  if (n >= 29) return 300;
  return 200;
}
/** 큰 보상 칸 (달력에서 따로 꾸민다) */
export const attBig = n => n === 7 || n === 14 || n === 21 || n === 28;
