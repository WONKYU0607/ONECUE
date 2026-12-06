// [stated] **코스튬 — 칭호 칸** (2026-12-06). 업적을 깨면 칭호를 얻는다.
// 목록과 **앞으로 얼마나 남았는지**(진행 막대 · 지금/목표 · N 남음)를 보여 주고, 얻은 칭호는 장착/해제.
// 장착한 칭호는 VS 화면에 뜬다. 판정·장착은 서버가 쥔다 — 여기 값은 보여 주기용 사본(`achclient`)
//
// 줄 순서: 장착한 것 → 얻은 것(높은 등급부터) → 못 얻은 것(거의 다 된 것부터). 같으면 목록 순서
import { useState, useEffect } from 'react';
import { ACH, achDone } from '../state/achieve.js';
import { achName, achDesc, rarName } from './achText.js';
import { achNow, onAch, equipTitle } from '../state/achclient.js';
import { fetchQuest } from '../state/questclient.js';
import { t } from '../i18n/index.js';

const fmt = n => (n | 0).toLocaleString();

export default function TitleList(){
  const [, bump] = useState(0);
  useEffect(() => onAch(() => bump(x => x + 1)), []);
  // 칸을 열 때 서버 값으로 맞춘다 (안 닿으면 지난번 값 그대로)
  useEffect(() => { fetchQuest().catch(() => {}); }, []);

  const { s, title } = achNow();
  const order = new Map(ACH.map((a, i) => [a.id, i]));
  const rows = ACH.map(a => {
    const cur = Math.min(a.n, Math.max(0, s[a.st] | 0));
    return { a, cur, done: achDone(s, a), on: title === a.id, pct: Math.floor(cur * 100 / a.n) };
  }).sort((x, y) =>
    (y.on - x.on) || (y.done - x.done)
    || (x.done ? y.a.r - x.a.r : y.pct - x.pct)
    || order.get(x.a.id) - order.get(y.a.id));
  const got = rows.filter(r => r.done).length;
  const curA = ACH.find(a => a.id === title);

  return (
    <div className="ttl">
      <div className="ttl-head">
        <span className="ttl-h">{t('ach.cur')}</span>
        <b className={'ttl-cur' + (curA ? ' rar' + curA.r : ' none')}>{curA ? achName(curA.id) : t('ach.none')}</b>
        <span className="ttl-cnt">{t('ach.count', { a: got, b: ACH.length })}</span>
        <span className="ttl-cbar"><i style={{ width: Math.round(got * 100 / ACH.length) + '%' }} /></span>
      </div>
      <div className="ttl-list">
        {rows.map(({ a, cur, done, on, pct }) => (
          <div key={a.id} data-id={a.id} className={'ttl-row rar' + a.r + (done ? ' got' : '') + (on ? ' on' : '')}>
            <div className="ttl-main">
              <span className="ttl-top">
                <b className={'ttl-name rar' + a.r}>{achName(a.id)}</b>
                <span className={'ttl-rar rar' + a.r}>{rarName(a.r)}</span>
              </span>
              <span className="ttl-desc">{achDesc(a)}</span>
              <span className="ttl-prog">
                <span className="ttl-bar"><i style={{ width: (done ? 100 : pct) + '%' }} /></span>
                <span className="ttl-num">
                  {done ? t('ach.done') : `${fmt(cur)} / ${fmt(a.n)} · ${t('ach.left', { n: fmt(a.n - cur) })}`}
                </span>
              </span>
            </div>
            {/* 얻은 칭호만 장착/해제 — 못 얻은 건 버튼이 없다 */}
            {done && (
              <button className={'cost-eq ttl-eq' + (on ? ' off' : '')} onClick={() => equipTitle(on ? '' : a.id)}>
                {on ? t('cost.off') : t('cost.on')}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
