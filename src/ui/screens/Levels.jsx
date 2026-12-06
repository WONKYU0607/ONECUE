// [stated] **레벨 보상 목록** (2026-12-06) — 2~50레벨에 닿을 때 받는 것을 한눈에.
//
// 위쪽: 지금 레벨·경험치 막대·경험치를 얻는 법. 아래: 레벨마다 한 줄(받음 / 다음 / 잠김).
// 보상은 **레벨이 오르면 저절로** 들어온다(레벨업 창) — 여기에는 받기 버튼이 없다.
// 열면 지금 레벨 줄이 보이게 굴려 둔다
import { useState, useEffect, useRef } from 'react';
import { levelNow, onLevel } from '../../state/levelclient.js';
import { levelReward, XP_WIN, XP_LOSE, XP_QUEST, LV_SKIN_COIN } from '../../state/level.js';
import { fetchQuest } from '../../state/questclient.js';
import { setInnerBack, releaseInnerBack } from '../../state/back.js';
import { t } from '../../i18n/index.js';
const NO_INNER = () => false;

/** 한 레벨 보상을 글 조각들로 — `LevelUp` 창도 같은 것을 쓴다 */
export function rewardBits(r){
  const out = [t('lv.coin', { n: r.coin.toLocaleString() })];
  if (r.tk) out.push(t('lv.tk', { n: r.tk }));
  if (r.skin) out.push(t('lv.skin'));
  return out;
}

export default function Levels({ onBack }){
  const [lv, setLv] = useState(levelNow());
  setInnerBack(NO_INNER);
  useEffect(() => () => releaseInnerBack(NO_INNER), []);
  useEffect(() => onLevel(() => setLv(levelNow())), []);
  // 서버 값으로 한 번 맞춘다 (못 받아도 지난번 값으로 보인다)
  useEffect(() => { fetchQuest().catch(() => {}); }, []);

  const listRef = useRef(null);
  useEffect(() => {
    const el = listRef.current && listRef.current.querySelector('.lv-row.next');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
  }, []);

  // [stated] 레벨 상한이 없다 (2026-12-06) — 목록은 50 까지, 넘었으면 지금 레벨 + 20 을 10단위로 올린 데까지
  const last = Math.max(50, Math.ceil((lv.lv + 20) / 10) * 10);
  const rows = [];
  for (let L = 2; L <= last; L++){
    const r = levelReward(L);
    const got = L <= lv.lvGot && L <= lv.lv;
    const next = L === lv.lv + 1;
    rows.push(
      <div key={L} className={'lv-row' + (got ? ' got' : '') + (next ? ' next' : '') + (r.tk || r.skin || r.coin > 300 ? ' hi' : '')}
           data-lv={L}>
        <span className="lv-no">{t('lv.short', { n: L })}</span>
        <span className="lv-what">{rewardBits(r).join(' · ')}</span>
        <span className="lv-st">{got ? t('lv.got') : ''}</span>
      </div>
    );
  }

  return (
    <div className="screen list levels">
      <header className="bar-top">
        <button className="icon-btn" onClick={onBack} aria-label={t('common.back')}>‹</button>
        <span className="title">{t('lv.title')}</span>
        <span className="spacer" />
      </header>
      <div className="menu wide-menu lv-wrap">
        <div className="lv-now">
          <span className="lv-big">{t('lv.short', { n: lv.lv })}</span>
          <span className="lv-bar"><i style={{ width: lv.pct + '%' }} /></span>
          <span className="lv-xp">{t('lv.xp', { a: lv.into.toLocaleString(), b: lv.need.toLocaleString() })}</span>
        </div>
        <p className="hint lv-how">{t('lv.how', { w: XP_WIN, l: XP_LOSE, q: XP_QUEST })}</p>
        <div className="lv-list" ref={listRef}>{rows}</div>
        <p className="hint lv-how">{t('lv.skinNote', { n: LV_SKIN_COIN.toLocaleString() })}</p>
      </div>
    </div>
  );
}
