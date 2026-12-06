// 상점 — [stated] **C안(스토어형)** (2026-11-28, 시안 셋 중 사용자가 골랐다 — 디자인 캔버스 "총칼대전 상점 시안").
//   위: 뒤로 · 제목 · 코인
//   가운데: 아래 메뉴에 따라 — 추천(세트 배너 + 종목별 가로 줄) / 스킨 / 아레나 / 재화 / 광고 제거 / 코인
//   아래: 메뉴 여섯 칸
// [stated] 정한 것:
//   - 맨 위 큰 배너는 **세트 상품만** (총격전·칼전·축구·아레나 세트를 넘겨 가며)
//   - **코인으로 사는 것은 아래 메뉴의 [코인] 칸**에 모은다 (예전 맨 위 코인/일반 줄은 없앴다)
//   - 스킨·아레나 칸은 **2열 격자**, 상품을 누르면 **아래에서 올라오는 상세 창**(자세 + 구매/장착)
// [stated] **산 것은 값 대신 [보유]** (2026-11-27 "이미 샀는데 가격은 왜 뜨냐") — 입고 있으면 [장착 중]
//
// [stated] 결제는 **현금 결제**(Google Play)이고 **앱에서만** 산다 (2026-10-19 붙임 — `state/pay.js`).
// 소유는 점수·티켓과 같은 원칙으로 **서버가 쥔다** — 서버가 구글에 확인한 뒤 준다.
// 값은 **구글이 알려 준 그 나라 돈**으로 보인다 (전 세계 출시). 웹은 [앱에서 구매] 로 막는다
// [stated] **팀 이름은 넣지 않는다.** 그림과 값만 보여준다.
import { useState, useEffect, useRef } from 'react';
import { setInnerBack, releaseInnerBack, pushOverlayBack } from '../../state/back.js';
// 추천이 아닌 칸에서 뒤로가기는 추천으로(아래 `toHome`), 추천에서는 App 이 홈으로 보낸다. 상세 창은 위에 뜬 창이라 따로 닫는다
import { DEBUG_TRY_SKIN, tryOf, setTry } from '../../state/tryskin.js';
import { coinSkinsOf, coinArenasOf } from '../../game/skins.js';
import { buySkin, buyTicket, refreshCoin, coinNow, onCoin, noadsNow, onNoads } from '../../state/questclient.js';
import { buyCash, payInit, priceOf, priceNumOf, payState, onPay } from '../../state/pay.js';
import { SKIN_COST, SKIN_FIRST_OFF, TICKET_COST, BUY_TK_MAX, BUY_SOC_MAX, TICKET_HOLD } from '../../state/quests.js';
import { ticketsLeft } from '../../state/tickets.js';
import { SOCCER_SKINS, SOCCER_SET, PREV_IMG, PREV_FW, PREV_FH, PREV_COLS, PREV_ROWS_N,
  PREV_LINES, GUN_SKINS, GUN_SET, GUN_PREV_IMG, GUN_PREV_FW, GUN_PREV_FH, GUN_PREV_COLS,
  GUN_PREV_ROWS_N, GUN_PREV_LINES, MELEE_SKINS, MELEE_SET, MELEE_ARENAS, ARENA_SET, NOADS, TICKET_PACKS, MEL_PREV_IMG, MEL_PREV_FW,
  MEL_PREV_FH, MEL_PREV_COLS, MEL_PREV_ROWS_N, MEL_PREV_LINES } from '../../game/skins.js';
import { t } from '../../i18n/index.js';

// 종목마다 미리보기 시트가 다르다.
//
// [stated] **자르는 범위는 가로·세로 모두 모든 칸의 최대치로 잡는다**
// (가로를 첫 칸 기준으로 뒀다가 총격전 피격 효과가 90px 잘렸다) — 첫 칸(대기)만 보고 잘랐더니
// 피격 자세의 날개·반짝임이 위에서 잘렸다(총격전은 첫 칸 22px 위까지 올라간다).
// [stated] **칸 폭으로 맞추면 안 된다** — 시트마다 칸 안에서 캐릭터가 차지하는 비율이 달라
// 축구 세트가 개별보다 커 보였다(95px vs 84px). **캐릭터 키를 기준**으로 맞춘다.
// `chH`/`chW` 는 시트 안 캐릭터의 실제 크기, `pad` 는 양옆에 남길 여백(시트 px)
const SHEETS = {
  soccer: { img: PREV_IMG, fw: PREV_FW, fh: PREV_FH, cols: PREV_COLS, rows: PREV_ROWS_N,
            lines: PREV_LINES, chH: 150, chW: 103, chY: 26, pad: 14, front: 103 },
  gun:    { img: GUN_PREV_IMG, fw: GUN_PREV_FW, fh: GUN_PREV_FH, cols: GUN_PREV_COLS,
            rows: GUN_PREV_ROWS_N, lines: GUN_PREV_LINES, chH: 162, chW: 229, chY: 22, pad: 6, front: 186 },
  melee:  { img: MEL_PREV_IMG, fw: MEL_PREV_FW, fh: MEL_PREV_FH, cols: MEL_PREV_COLS,
            // [stated] 새 5종은 망토·뿔이 넓어 222 로는 **앞모습이 22px 잘렸다**(황소 투사).
            // 시트 전체가 x33~265 안에 들어가므로 창을 232 로 넓혔다 (창 x31~269)
            rows: MEL_PREV_ROWS_N, lines: MEL_PREV_LINES, chH: 176, chW: 232, chY: 17, pad: 6, front: 234 }
};
// `front` — **앞모습(0번 칸)만 쓸 때의 폭.** 총격전 `chW` 229 는 피격 자세의 불꽃까지 담은 폭이라
// 앞모습만 놓는 칸(격자·세트)에서는 양옆이 비어 캐릭터가 작아 보인다. 시트에서 잰 앞모습 범위(x28~211)

const GOODS = {
  soccer: { list: SOCCER_SKINS, set: SOCCER_SET },
  gun:    { list: GUN_SKINS, set: GUN_SET },
  melee:  { list: MELEE_SKINS, set: MELEE_SET }
};
// [stated] 스킨 칸을 열면 **총격전**부터
export const SKIN_SUBS = ['gun', 'melee', 'soccer'];
// 코인 스킨은 총격전·칼전에만 있다 (축구는 아직 없다)
const COIN_SUBS = ['gun', 'melee'];
// 아래 메뉴 여섯 칸
export const NAV = ['home', 'skin', 'arena', 'money', 'noads', 'coin'];

// 상품 뒤 조명 색. 그림에서 잰 대표 색(채도가 높은 픽셀의 평균 색상) — 몇 개(수풀 저격수·숲의 정령·
// 여우 검호·숲·바다 아레나)는 재 보니 엉뚱한 색이 나와 눈으로 고쳤다. 순서는 시트의 줄(`row`)
const GLOW = {
  gun:    ['#60b1ff', '#ff8760', '#b660ff', '#ffc560', '#c0ff60', '#ff9860', '#60b8ff', '#9be060'],
  melee:  ['#ffef60', '#60b1ff', '#ff7560', '#d6ff60', '#8660ff', '#ff8360', '#8fe070', '#7fc4ff', '#ffbe60', '#ff7c60'],
  soccer: ['#ff6760', '#ffc560', '#60b6ff', '#6078ff', '#608aff'],
  arena:  { 1: '#ffb960', 2: '#ffb560', 3: '#60b1ff', 4: '#ff8460', 5: '#ca60ff', 6: '#8fe070', 7: '#60c8ff', 8: '#ffa460' }
};
const SET_GLOW = '#ffc45c';
const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};
const glowBg = (hex, a = 0.3) =>
  `radial-gradient(ellipse 70% 55% at 50% 40%, ${rgba(hex, a)}, rgba(10,16,26,0) 72%), linear-gradient(#152033, #0b111c)`;

// [stated] **배너는 세트만.** 배경은 그 종목 경기장 그림
const BANNERS = [
  { kind: 'gun',    bg: 'assets/arena2.webp' },
  { kind: 'melee',  bg: 'assets/marena-knight.webp' },
  { kind: 'soccer', bg: 'assets/arena4.webp' },
  { kind: 'arena',  bg: 'assets/marena-hell.webp' }
];
const HERO_EVERY = 5000;          // 배너가 저절로 넘어가는 간격
const HERO_HOLD = 8000;           // 손으로 넘기면 그동안은 저절로 안 넘긴다
// 이보다 작으면 할인 표시를 안 한다 — 아레나 세트는 4,950 → 4,900 (1%) 이라 표시가 오히려 어색하다
const OFF_MIN = 5;
// 격자 칸 안 세트 그림의 캐릭터 키 — 칸 폭(좁은 폰 약 140px)에 세 명이 겹쳐 들어가게 종목마다 맞췄다
const SET_H = { gun: 46, melee: 42, soccer: 50 };

// ── 상품 하나를 한 모양으로 ─────────────────────────────────────
// t: 'skin' | 'arena' | 'set'  ·  kind: 'gun' | 'melee' | 'soccer' | 'arena' (보유 목록의 이름과 같다)
const skinIt = (kind, s) => ({ t: 'skin', kind, id: s.id, row: s.row, key: s.key, sku: s.sku,
  price: s.price, coin: !!s.coin, glow: GLOW[kind][s.row] || '#8fd0ff' });
const arenaIt = a => ({ t: 'arena', kind: 'arena', id: a.id, key: a.key, sku: a.sku, price: a.price,
  coin: !!a.coin, img: a.img, glow: GLOW.arena[a.id] || '#8fd0ff' });
const setIt = kind => (kind === 'arena'
  ? { t: 'set', kind, id: 'set', sku: ARENA_SET.sku, price: ARENA_SET.price, grants: ARENA_SET.grants,
      parts: MELEE_ARENAS, glow: SET_GLOW }
  : { t: 'set', kind, id: 'set', sku: GOODS[kind].set.sku, price: GOODS[kind].set.price, grants: GOODS[kind].set.grants,
      lines: GOODS[kind].set.lines, parts: GOODS[kind].list, glow: SET_GLOW });

/** 세트 할인율(%). 구글 값(그 나라 돈)을 다 알면 그걸로, 모르면 원래 값(원)으로 */
function offOf(set){
  const g = [priceNumOf(set.sku), ...set.parts.map(p => priceNumOf(p.sku))];
  const v = g.every(x => typeof x === 'number' && x > 0) ? g : [set.price, ...set.parts.map(p => p.price)];
  const sum = v.slice(1).reduce((a, b) => a + b, 0);
  return sum > 0 ? Math.round((1 - v[0] / sum) * 100) : 0;
}

/** 상점 미리보기 — 전용 고해상도 시트에서 잘라 쓴다.
 *  `h` 는 **화면에 그릴 캐릭터 키**. 칸 안 빈 여백(`fw - chW`)은 잘라내 자리를 아낀다 */
function view(sh, h, front){
  const k = h / sh.chH;                       // 시트 → 화면 배율
  const cw = (front ? sh.front : sh.chW) + sh.pad;   // 잘라 쓸 가로 (시트 px)
  const ch = sh.chH + sh.pad;                 // [stated] **세로도 잘라 쓴다** — 칸마다 캐릭터
  // 위 여백이 달라서(축구 26 / 총격전 38 / 칼전 21) 종목마다 박스 높이가 달라 보였다
  return {
    k, w: Math.round(cw * k), hpx: Math.round(ch * k),
    offX: (sh.fw - cw) / 2,
    offY: sh.chY - sh.pad / 2,                // 캐릭터 위쪽부터 조금 여유를 두고 자른다
    bg: `${Math.round(sh.fw * sh.cols * k)}px ${Math.round(sh.fh * sh.rows * k)}px`
  };
}
function cellStyle(sh, v, row, col){
  return {
    width: v.w, height: v.hpx,
    backgroundImage: `url(${sh.img})`,
    backgroundSize: v.bg,
    backgroundPosition:
      `-${Math.round((col * sh.fw + v.offX) * v.k)}px -${Math.round((row * sh.fh + v.offY) * v.k)}px`
  };
}
/** 모든 자세 (상세 창) — 시트마다 정해 둔 줄 나눔 그대로 */
function SkinPreview({ sh, row, h }){
  const v = view(sh, h);
  return (
    <div className="skin-prev">
      {sh.lines.map((line, li) => (
        <div key={li} className="skin-line" style={{ height: v.hpx }}>
          {line.map(c => <i key={c} style={cellStyle(sh, v, row, c)} />)}
        </div>
      ))}
    </div>
  );
}
/** 앞모습 한 칸 (격자·줄·세트) */
function SkinCell({ sh, row, h }){
  return <i className="skin-cell" style={cellStyle(sh, view(sh, h, true), row, 0)} />;
}
/** 세트 그림 — 스킨은 앞모습을 위 2 · 아래 3 으로 겹쳐 세우고, 아레나는 다섯 장을 부채처럼 */
function SetArt({ it, h }){
  if (it.kind === 'arena')
    return (
      <span className="set-arenas">
        {it.parts.map(a => <i key={a.id} style={{ backgroundImage: `url(${a.img})` }} />)}
      </span>
    );
  // 겹치는 정도는 칸 높이(`--sh`)에 맞춘다 — 퍼센트로 주면 칸 폭 기준이라 앞줄이 뒷줄을 통째로 덮었다
  return (
    <span className="set-art" style={{ '--sh': view(SHEETS[it.kind], h, true).hpx + 'px' }}>
      {it.lines.map((line, li) => (
        <span key={li} className="set-line">
          {line.map(r => <SkinCell key={r} sh={SHEETS[it.kind]} row={r} h={h} />)}
        </span>
      ))}
    </span>
  );
}
/** 상품 그림 (격자·줄 칸) */
function Art({ it, h }){
  if (it.t === 'set') return <SetArt it={it} h={SET_H[it.kind] || 44} />;
  if (it.t === 'arena') return <i className="arena-thumb" style={{ backgroundImage: `url(${it.img})` }} />;
  return <SkinCell sh={SHEETS[it.kind]} row={it.row} h={h} />;
}

// ── 아래 메뉴 아이콘 (선 그림) ─────────────────────────────────
const ICON = {
  home:  <path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z" />,
  skin:  <path d="M9 3l-5 3 2 5 2-1v11h8V10l2 1 2-5-5-3c-.6 1.6-1.6 2.5-3 2.5S9.6 4.6 9 3z" />,
  arena: <><path d="M3 21V9h3V5h2v4h3V5h2v4h3V5h2v4h3v12z" /><path d="M10 21v-4a2 2 0 0 1 4 0v4" /></>,
  money: <><path d="M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4z" /><path d="M14 7v10" strokeDasharray="2 2" /></>,
  noads: <><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></>,
  coin:  <><circle cx="12" cy="12" r="9" /><path d="M9 9.5c0-1.4 1.3-2.2 3-2.2s3 .8 3 2.2-1.3 1.9-3 2.4-3 1-3 2.4 1.3 2.4 3 2.4 3-.9 3-2.3M12 5.5v13" /></>
};
const Icon = ({ k }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
       strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[k]}</svg>
);
const Chevron = ({ left }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"
       strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={left ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'} /></svg>
);

export default function Shop({ onBack }){
  // [stated] **처음 열면 추천** (C안)
  const [nav, setNav] = useState('home');
  const [sub, setSub] = useState('gun');           // 스킨 칸의 종목
  const [csub, setCsub] = useState('gun');         // 코인 칸의 종목
  const [detail, setDetail] = useState(null);      // 상세 창에 띄운 상품
  // [stated] **코인으로 사기** — 잔액은 서버가 쥔다. 사고 나면 다시 받아 와 맞춘다
  const [coin, setCoinUi] = useState(coinNow());
  const [busy, setBusy] = useState(false);
  const [bought, setBought] = useState(0);
  const [note, setNote] = useState('');
  // [stated] **'샀는가' 는 서버가 답한다.** 기기 쪽 `ownsSkin` 은 입어보기만 해도
  // 보유로 쳐서(디버그), 입어보는 순간 사기 버튼이 사라졌다
  const [own, setOwn] = useState(null);
  // [stated] 티켓은 **하루에 몇 장까지만** 살 수 있다. 서버가 오늘 몇 장 샀는지 알려 준다
  const [buy, setBuy] = useState(null);
  const apply = r => { if (r && r.ok){ setBought(r.bought | 0); setOwn(r.own || {}); setBuy(r.buy || {}); } };
  useEffect(() => {
    const off = onCoin(c => setCoinUi(c));
    refreshCoin().then(apply).catch(() => {});
    return off;
  }, []);
  // [stated] **현금 결제** — 가격(그 나라 돈)을 받고, 마무리 안 된 구매가 있으면 먼저 받는다
  const [payS, setPayS] = useState(payState());
  const [noads, setNoadsUi] = useState(noadsNow());
  useEffect(() => {
    const off = onPay(st => setPayS(st));
    const off2 = onNoads(v => setNoadsUi(v));
    payInit().then(() => refreshCoin()).then(apply).catch(() => {});
    return () => { off(); off2(); };
  }, []);
  // [stated] 디버그: 실제 필드에서 입어볼 수 있게. 출시 전 `DEBUG_TRY_SKIN` 을 false 로
  const [worn, setWorn] = useState(0);
  void worn;   // 눌렀을 때 다시 그리려고 둔다

  // [stated] **추천이 아닌 칸에서 뒤로 = 추천으로** (2026-11-30) — 광고 제거 칸에서 왼쪽 위 뒤로를 누르니
  // 추천으로 안 가고 상점이 통째로 닫혔다. 왼쪽 위 뒤로와 하단 뒤로가기가 같게 간다. 추천에서 뒤로 = 홈
  const main = useRef(null);
  const navNow = useRef(nav);
  navNow.current = nav;
  const toHome = useRef(null);
  if (!toHome.current) toHome.current = () => {
    if (navNow.current === 'home') return false;
    setNav('home'); setNote('');
    if (main.current) main.current.scrollTop = 0;
    return true;
  };
  setInnerBack(toHome.current);
  // **내가 건 것일 때만** 푼다 — 그냥 null 로 지우면 먼저 그려진 홈의 것까지 지워진다 (`back.js`)
  useEffect(() => () => releaseInnerBack(toHome.current), []);
  const headBack = () => { if (!toHome.current()) onBack(); };
  // 상세 창은 **위에 뜬 창** — 하단 뒤로가기는 창부터 닫는다 (프로필 창과 같은 방식)
  useEffect(() => {
    if (!detail) return undefined;
    return pushOverlayBack(() => { setDetail(null); return true; });
  }, [!!detail]);

  // 메뉴를 옮기면 맨 위부터
  const go = (k, s) => {
    setNav(k); setNote('');
    if (s) setSub(s);
    if (main.current) main.current.scrollTop = 0;
  };

  /** 구글 가격. 웹은 원래 값(원)을, 앱에서 아직 모르면 '…' */
  const cashPrice = it => priceOf(it.sku)
    || (payS === 'web' ? t('shop.price', { p: it.price.toLocaleString() }) : (payS === 'idle' ? '…' : '—'));
  const takeCash = async sku => {
    if (busy) return;
    setBusy(true); setNote('');
    const r = await buyCash(sku);
    const why = r && r.ok ? 'ok' : (r && r.why) || 'fail';
    // 창을 닫은 것(cancel)은 아무 말도 안 한다
    setNote(why === 'cancel' ? '' : t({ ok: 'shop.bought', pending: 'shop.payPending', none: 'shop.payNo',
      auth: 'shop.payFail', web: 'shop.appOnly', fail: 'shop.payFail',
      guest: 'shop.payGuest', checking: 'shop.payChecking' }[why] || 'shop.payFail'));
    apply(await refreshCoin());
    setBusy(false);
  };
  /** 현금 [구매] (재화·광고 제거 줄) — 웹이면 [앱에서 구매] 로 막는다 */
  const cashBtn = sku => (
    <button className="shop-btn buy" disabled={busy || payS === 'web'} onClick={() => takeCash(sku)}>
      {payS === 'web' ? t('shop.appOnly') : t('shop.coinBuy')}
    </button>
  );
  const ownedBtn = () => <button className="shop-btn" disabled>{t('shop.owned')}</button>;
  /** 오늘 더 살 수 있는 장수 */
  const tkLeft = soc => Math.max(0,
    (soc ? BUY_SOC_MAX : BUY_TK_MAX) - ((buy && (soc ? buy.soc : buy.tk)) | 0));
  // [stated] 일반 티켓은 **들고 있는 최대 10장** (2026-12-06). [stated] "티켓은 10장까지" 같은 **문구는 안 띄운다** —
  // 10장이면 [구매] 를 끈다(기기 값, 또는 서버가 '꽉 참'·산 뒤 장수로 알려 준 것)
  const [tkFull, setTkFull] = useState(false);
  const takeTicket = async soc => {
    if (busy) return;
    setBusy(true); setNote('');
    const r = await buyTicket(soc);
    // 그 밖에 막는 것은 하루 상한(`capped`)과 코인 부족(`poor`)
    if (!soc && r && (r.why === 'full' || (r.ok && r.tk >= TICKET_HOLD))) setTkFull(true);
    setNote(r && r.why === 'full' ? '' : t(r && r.ok ? 'shop.bought'
      : (r && r.why === 'poor' ? 'shop.poor'
      : (r && r.why === 'capped' ? 'shop.capped' : 'q.fail'))));
    apply(await refreshCoin());
    setBusy(false);
  };
  /** 서버 기준 보유 여부 */
  const hasIt = (kind, id) =>
    !!(own && Array.isArray(own[kind]) && own[kind].includes(id | 0));
  const ownedIt = it => (it.t === 'set' ? it.grants.every(id => hasIt(it.kind, id)) : hasIt(it.kind, it.id));
  const wornIt = it => it.t !== 'set' && tryOf(it.kind) === it.id;
  // [stated] **첫 구매만 50% 할인**
  const costNow = () => (bought === 0 ? Math.round(SKIN_COST * (100 - SKIN_FIRST_OFF) / 100) : SKIN_COST);
  const coinPrice = () => t('shop.coinPrice', { p: costNow().toLocaleString() });
  const take = async (kind, id) => {
    if (busy) return;
    setBusy(true); setNote('');
    const r = await buySkin(kind, id);
    setNote(t(r && r.ok ? 'shop.bought' : (r && r.why === 'poor' ? 'shop.poor' : 'q.fail')));
    apply(await refreshCoin());
    setBusy(false);
  };

  // **번역은 그릴 때 부른다** — 최상단에서 부르면 언어가 정해지기 전에 굳는다
  const navLabel = {
    home: t('shop.tab.home'), skin: t('shop.tab.skin'), arena: t('shop.tab.arena'),
    money: t('shop.tab.money'), noads: t('shop.tab.noads'), coin: t('shop.tab.coin')
  };
  const subLabel = { gun: t('shop.sub.gun'), melee: t('shop.sub.melee'), soccer: t('shop.sub.soccer') };
  const rowLabel = {
    gun: t('shop.row.gun'), melee: t('shop.row.melee'), soccer: t('shop.row.soccer'), arena: t('shop.row.arena')
  };
  const setName = {
    gun: t('shop.setGun'), melee: t('shop.setMelee'), soccer: t('shop.setSoccer'), arena: t('shop.setArena')
  };
  // [stated] 종목마다 이름이 다르다 — 총격전·칼전은 **제 이름**, 축구는 번호.
  // **문구 열쇠를 이어붙이지 말 것** — 변수를 더해 만들면 번역 검사가 못 찾는다
  const skinName = {
    'skin.no1': t('skin.no1'), 'skin.no2': t('skin.no2'), 'skin.no3': t('skin.no3'),
    'skin.no4': t('skin.no4'), 'skin.no5': t('skin.no5'),
    'skin.gun1': t('skin.gun1'), 'skin.gun2': t('skin.gun2'), 'skin.gun3': t('skin.gun3'),
    'skin.gun4': t('skin.gun4'), 'skin.gun5': t('skin.gun5'), 'skin.gun6': t('skin.gun6'),
    'skin.gun7': t('skin.gun7'), 'skin.gun8': t('skin.gun8'),
    'skin.mel1': t('skin.mel1'), 'skin.mel2': t('skin.mel2'), 'skin.mel3': t('skin.mel3'),
    'skin.mel4': t('skin.mel4'), 'skin.mel5': t('skin.mel5'), 'skin.mel6': t('skin.mel6'),
    'skin.mel7': t('skin.mel7'), 'skin.mel8': t('skin.mel8'), 'skin.mel9': t('skin.mel9'),
    'skin.mel10': t('skin.mel10')
  };
  const nameOf = it => (it.t === 'set' ? setName[it.kind] : it.t === 'arena' ? t(it.key) : skinName[it.key]);

  /** 칸 아래 한 줄: 값 · [보유] · [장착 중] */
  const statusOf = it => {
    if (ownedIt(it)){
      const on = wornIt(it);
      return <span className={'shop-badge' + (on ? ' on' : '')}>{t(on ? 'shop.equipped' : 'shop.owned')}</span>;
    }
    return it.coin ? <span className="pr coin">{coinPrice()}</span> : <span className="pr">{cashPrice(it)}</span>;
  };
  /** 격자·줄의 상품 칸. 누르면 상세 창.
   *  **컴포넌트가 아니라 함수로 부른다** — 그리는 함수 안에서 컴포넌트를 만들면 그릴 때마다 새 종류라
   *  칸이 통째로 다시 붙는다(그림이 깜빡이고 눌림이 씹힌다) */
  const item = (it, mini) => {
    const off = it.t === 'set' && !ownedIt(it) ? offOf(it) : 0;
    return (
      <button key={it.t + it.id} className={'shop-item ' + it.t + (mini ? ' mini' : '') + (ownedIt(it) ? ' own' : '')}
              style={{ background: glowBg(it.glow, it.t === 'set' ? 0.24 : 0.3) }}
              onClick={() => { setNote(''); setDetail(it); }}>
        {off >= OFF_MIN && <span className="shop-off">{off}%</span>}
        <span className="art"><Art it={it} h={mini ? 62 : 80} /></span>
        <span className="nm">{nameOf(it)}</span>
        {statusOf(it)}
      </button>
    );
  };

  // ── 상세 창 ────────────────────────────────────────────────
  const sheet = it => {
    const owned = ownedIt(it);
    const on = wornIt(it);
    const setOf = it.t === 'skin' && !it.coin && GOODS[it.kind] ? setIt(it.kind) : null;
    const setOff = setOf && !ownedIt(setOf) ? offOf(setOf) : 0;
    const pr = priceOf(it.sku);
    let act;
    if (owned && it.t === 'set') act = <button className="sheet-go" disabled>{t('shop.owned')}</button>;
    else if (owned)
      act = (
        <button className={'sheet-go equip' + (on ? ' on' : '')} onClick={() => setWorn(setTry(it.kind, it.id))}>
          {t(on ? 'shop.equipped' : 'shop.equip')}
        </button>
      );
    else if (it.coin)
      act = (
        <button className="sheet-go" disabled={busy} onClick={() => take(it.kind, it.id)}>
          {t('shop.buyFor', { p: coinPrice() })}
        </button>
      );
    else
      act = (
        <button className="sheet-go" disabled={busy || payS === 'web'} onClick={() => takeCash(it.sku)}>
          {payS === 'web' ? t('shop.appOnly') : pr ? t('shop.buyFor', { p: pr }) : t('shop.coinBuy')}
        </button>
      );
    return (
      <div className="shop-dim" onClick={() => setDetail(null)}>
        <div className="shop-sheet" role="dialog" aria-label={nameOf(it)} onClick={e => e.stopPropagation()}>
          <i className="grip" />
          <div className="sheet-head">
            <div className="sheet-title">
              <span className="sheet-tag">{it.t === 'set' ? t('shop.setTag') : rowLabel[it.kind]}</span>
              <h2>{nameOf(it)}</h2>
            </div>
            <button className="sheet-x" aria-label={t('shop.close')} onClick={() => setDetail(null)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"
                   strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <div className={'sheet-art ' + it.t} style={{ background: glowBg(it.glow, 0.26) }}>
            {it.t === 'skin' ? <SkinPreview sh={SHEETS[it.kind]} row={it.row} h={it.kind === 'soccer' ? 62 : 84} />
              : it.t === 'arena' ? <i className="arena-big" style={{ backgroundImage: `url(${it.img})` }} />
              : <SetArt it={it} h={58} />}
          </div>
          {/* 낱개를 보고 있으면 그 종목 세트를 권한다 (할인이 있을 때만) */}
          {setOf && setOff >= OFF_MIN && !owned && (
            <button className="sheet-up" onClick={() => { setNote(''); setDetail(setOf); }}>
              <span className="shop-off">{setOff}%</span>
              <span className="up-t">{t('shop.setFor', { p: cashPrice(setOf) })}</span>
              <Chevron />
            </button>
          )}
          {note && <div className="shop-first">{note}</div>}
          {/* 디버그: 안 산 것도 입어 보기 */}
          {DEBUG_TRY_SKIN && !owned && it.t !== 'set' && (
            <button className={'sheet-go try' + (on ? ' on' : '')} onClick={() => setWorn(setTry(it.kind, it.id))}>
              {t(on ? 'shop.wearing' : 'shop.wear')}
            </button>
          )}
          {act}
        </div>
      </div>
    );
  };

  // ── 추천: 세트 배너 ───────────────────────────────────────
  const hero = useRef(null);
  const [heroAt, setHeroAt] = useState(0);
  const heroHold = useRef(0);
  useEffect(() => {
    if (nav !== 'home') return undefined;
    const id = setInterval(() => {
      const el = hero.current;
      if (!el || detail || Date.now() < heroHold.current) return;
      const n = (Math.round(el.scrollLeft / (el.clientWidth || 1)) + 1) % BANNERS.length;
      el.scrollTo({ left: n * el.clientWidth, behavior: 'smooth' });
    }, HERO_EVERY);
    return () => clearInterval(id);
  }, [nav, !!detail]);
  const heroGo = i => {
    const el = hero.current;
    if (!el) return;
    heroHold.current = Date.now() + HERO_HOLD;
    el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  };

  const home = () => (
    <>
      <div className="shop-hero" ref={hero}
           onTouchStart={() => { heroHold.current = Date.now() + HERO_HOLD; }}
           onScroll={e => setHeroAt(Math.round(e.currentTarget.scrollLeft / (e.currentTarget.clientWidth || 1)))}>
        {BANNERS.map(bn => {
          const it = setIt(bn.kind);
          const owned = ownedIt(it);
          const off = owned ? 0 : offOf(it);
          return (
            <div key={bn.kind} className={'hero-slide ' + bn.kind}
                 style={{ backgroundImage: `linear-gradient(90deg, rgba(6,12,24,.96) 0%, rgba(6,12,24,.78) 46%, rgba(6,12,24,.1) 80%), url(${bn.bg})` }}>
              <div className="hero-txt">
                <span className="hero-tags">
                  <span className="hero-tag">{t('shop.setTag')}</span>
                  {off >= OFF_MIN && <span className="shop-off">{t('shop.off', { p: off })}</span>}
                </span>
                <span className="hero-nm">{setName[bn.kind]}</span>
                {owned ? <span className="shop-badge">{t('shop.owned')}</span> : <span className="pr">{cashPrice(it)}</span>}
                <button className="hero-go" onClick={() => { setNote(''); setDetail(it); }}>{t('shop.see')}</button>
              </div>
              <span className="hero-art"><SetArt it={it} h={bn.kind === 'soccer' ? 64 : 62} /></span>
            </div>
          );
        })}
      </div>
      <div className="hero-dots">
        {BANNERS.map((bn, i) => (
          <button key={bn.kind} className={i === heroAt ? 'on' : ''} aria-label={setName[bn.kind]} onClick={() => heroGo(i)} />
        ))}
      </div>
      {['gun', 'melee', 'soccer', 'arena'].map(k => (
        <section key={k} className="shop-row">
          <div className="shop-row-head">
            <h3>{rowLabel[k]}</h3>
            <button className="shop-all" onClick={() => (k === 'arena' ? go('arena') : go('skin', k))}>{t('shop.all')}</button>
          </div>
          <div className="shop-strip">
            {(k === 'arena' ? MELEE_ARENAS.map(arenaIt) : GOODS[k].list.map(s => skinIt(k, s)))
              .map(it => item(it, true))}
          </div>
        </section>
      ))}
    </>
  );

  // ── 스킨·아레나: 2열 격자. 맨 끝 칸은 세트 ───────────────────
  const chips = (list, cur, pick) => (
    <div className="shop-chips">
      {list.map(k => (
        <button key={k} className={'shop-chip' + (cur === k ? ' on' : '')} onClick={() => pick(k)}>{subLabel[k]}</button>
      ))}
    </div>
  );
  const grid = items => (
    <div className="shop-grid">{items.map(it => item(it, false))}</div>
  );
  const skins = () => (
    <>
      {chips(SKIN_SUBS, sub, k => { setSub(k); setNote(''); })}
      {grid([...GOODS[sub].list.map(s => skinIt(sub, s)), setIt(sub)])}
    </>
  );
  const arenas = () => grid([...MELEE_ARENAS.map(arenaIt), setIt('arena')]);

  // ── 코인 칸: 코인으로 사는 스킨·아레나·티켓 ──────────────────
  const coins = () => (
    <>
      {chips(COIN_SUBS, csub, k => { setCsub(k); setNote(''); })}
      {grid([...coinSkinsOf(csub).map(s => skinIt(csub, s)), ...coinArenasOf(csub).map(arenaIt)])}
      <h3 className="shop-sec">{t('shop.secTicket')}</h3>
      {/* [stated] **재화 — 코인으로 티켓 사기.** 일반·축구 각 한 장씩, 하루 상한이 있다 */}
      <div className="shop-list money">
        {[[false, 'shop.tkName', ''], [true, 'shop.tkSoc', ' soc']].map(([soc, key, cls]) => (
          <div key={key} className="money-row">
            <i className={'tk-ico' + cls} />
            <span className="money-nm">
              <span className="nm">{t(key)}</span>
              <span className="pr">{t('shop.coinPrice', { p: TICKET_COST.toLocaleString() })}</span>
            </span>
            <button className="shop-btn buy" disabled={busy || tkLeft(soc) <= 0 || (!soc && (tkFull || ticketsLeft() >= TICKET_HOLD))}
                    onClick={() => takeTicket(soc)}>{t('shop.coinBuy')}</button>
          </div>
        ))}
      </div>
    </>
  );
  // [stated] **재화 — 결제로 티켓 묶음 사기.** 3장에 300원. 기본 장수 위에 얹는다
  const money = () => (
    <div className="shop-list money">
      {TICKET_PACKS.map(p2 => (
        <div key={p2.id} className="money-row">
          <i className={'tk-ico' + (p2.soccer ? ' soc' : '')} />
          <span className="money-nm">
            <span className="nm">{t(p2.key)}</span>
            <span className="pr">{cashPrice(p2)}</span>
          </span>
          {cashBtn(p2.sku)}
        </div>
      ))}
    </div>
  );
  // [stated] **광고 제거 4,900원** — 사면 **광고 없이 바로 티켓을 받는다** (하루 횟수는 그대로)
  const noadsView = () => (
    <div className="shop-noads" style={{ background: glowBg('#ff7a6a', 0.22) }}>
      <i className="noads-icon" style={{ backgroundImage: `url(${NOADS.img})` }} />
      <span className="nm">{t(NOADS.key)}</span>
      {noads ? <span className="shop-badge">{t('shop.owned')}</span> : <span className="pr">{cashPrice(NOADS)}</span>}
      {noads ? ownedBtn() : cashBtn(NOADS.sku)}
    </div>
  );

  const body = { home, skin: skins, arena: arenas, money, noads: noadsView, coin: coins }[nav];

  return (
    <div className="screen list shop">
      {/* [stated] **뒤로는 좌상단, 코인은 우상단** — 퀘스트·우편함 화면과 같은 자리 */}
      <div className="shop-head">
        <button className="shop-btn back" aria-label={t('common.back')} onClick={headBack}><Chevron left /></button>
        <h1 className="shop-title">{t('shop.title')}</h1>
        <span className="coin-tag">{coin.toLocaleString()}</span>
      </div>
      {/* [stated] 첫 구매 50% 할인 문구는 **코인 바로 밑, 오른쪽 정렬**, 한 번 사면 사라진다 —
          `bought` 는 서버가 세는 구매 횟수라 화면을 껐다 켜도 안 되살아난다. 코인 칸에서만.
          구매 결과(`note`)도 같은 자리에 뜬다 (상세 창이 열려 있으면 창 안에) */}
      {!detail && (note || (nav === 'coin' && bought === 0)) && (
        <div className="shop-first">{note || t('shop.first50')}</div>
      )}

      <div className="shop-main" ref={main}>{body()}</div>

      <nav className="shop-nav" aria-label={t('shop.title')}>
        {NAV.map(k => (
          <button key={k} className={'shop-nav-btn' + (nav === k ? ' on' : '')} onClick={() => go(k)}>
            <Icon k={k} /><span>{navLabel[k]}</span>
          </button>
        ))}
      </nav>

      {detail && sheet(detail)}
    </div>
  );
}
