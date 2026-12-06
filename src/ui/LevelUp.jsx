// [stated] **레벨업 창** (2026-12-06) — 레벨이 오르면 보상이 **바로 들어가고** 이 창이 뜬다.
//
// 판이 끝난 결과 화면 위에 뜬다(퀘스트 보상으로 올랐으면 퀘스트 화면 위). 게임 중·출석 창이 떠 있는 동안은 기다린다.
// 여러 레벨이 한꺼번에 올랐으면 한 창에 합쳐서 보여 준다 (서버가 한 번에 준다).
// [stated] 보상은 **코인과 티켓만** — 스킨은 안 준다
// 생김새: 뒤에서 도는 빛살 · 육각 레벨 문장 · 보상 칸(코인·티켓) · 금색 [확인]. 하나씩 차례로 나타난다
// [stated] **이펙트는 무지개로 화려하게** (2026-12-06) — 빛살·후광·문장 테·창 테두리·'레벨 업!' 글자가 무지개로 흐르고,
// 문장에서 무지개 별가루가 터져 나와 반짝인다
import { useState, useEffect } from 'react';
import { onLevelUp, peekLevelUp, popLevelUp } from '../state/levelclient.js';
import { sfx } from '../game/audio.js';
import { t } from '../i18n/index.js';
import useOverlayBack from './useOverlayBack.js';

// 별가루 자리 — 문장 둘레 타원에 고르게 (그릴 때마다 바뀌지 않게 미리 정해 둔다)
const RAINBOW = ['#ff4d6d', '#ff9f1c', '#ffe14d', '#4dff88', '#3ec8ff', '#7a6bff', '#e15cff'];
const SPARKS = Array.from({ length: 20 }, (_, i) => {   // ok: 별가루 개수 (인원수 아님)
  const ang = (i * 18 + (i % 2 ? 8 : -5)) * Math.PI / 180;
  const rx = [128, 100, 116][i % 3], ry = [60, 48, 54][i % 3];
  return { x: Math.round(Math.cos(ang) * rx), y: Math.round(Math.sin(ang) * ry),
           c: RAINBOW[i % RAINBOW.length], d: (0.12 + (i % 4) * 0.05).toFixed(2), s: 10 + (i % 3) * 3 };
});

export default function LevelUp({ hold }){
  const [cur, setCur] = useState(peekLevelUp());
  useEffect(() => onLevelUp(() => setCur(peekLevelUp())), []);
  const show = !!cur && !hold;
  useEffect(() => { if (show) { try { sfx.rankUp?.(); } catch { /* 소리가 안 나도 창은 뜬다 */ } } }, [show, cur]);
  const close = () => { popLevelUp(); setCur(peekLevelUp()); };
  useOverlayBack(show, () => { close(); return true; });
  if (!show) return null;
  const many = cur.to - cur.from > 1;
  return (
    <div className="gpop-back lvup-back" onClick={e => e.target === e.currentTarget && close()}>
      <div className="gpop lvup" role="dialog" aria-label={t('lv.up')} key={cur.to}>
        <div className="lvup-stage">
          <i className="lvup-rays" aria-hidden="true" />
          <i className="lvup-glow" aria-hidden="true" />
          <span className="lvup-sparks" aria-hidden="true">
            {SPARKS.map((p, i) => (
              <i key={i} style={{ '--x': p.x + 'px', '--y': p.y + 'px', '--c': p.c, '--d': p.d + 's', '--s': p.s + 'px' }} />
            ))}
          </span>
          <div className="lvup-emb">
            <span className="lvup-hex">
              <span className="lvup-hex-in">
                <span className="lvup-lv">Lv</span>
                <b className={'lvup-num' + (String(cur.to).length > 2 ? ' long' : '')}>{cur.to}</b>
              </span>
            </span>
          </div>
        </div>
        <p className="lvup-t">{t('lv.up')}</p>
        <p className="lvup-from">{many ? t('lv.fromTo', { a: cur.from, b: cur.to }) : t('lv.reach', { n: cur.to })}</p>
        <div className="lvup-rw">
          <div className="lvup-card coin">
            <i className="lvup-ic coin-ico" />
            <b>+{cur.coin.toLocaleString()}</b>
            <span>{t('lv.coinLbl')}</span>
          </div>
          {/* 티켓은 실제로 들어간 장수 (들고 있는 최대 10장이라 0장이면 칸을 안 보인다) */}
          {cur.tkGot > 0 && (
            <div className="lvup-card tk">
              <i className="lvup-ic tk-ico" />
              <b>+{cur.tkGot}</b>
              <span>{t('lv.tkLbl')}</span>
            </div>
          )}
        </div>
        <button className="sheet-go lvup-ok" onClick={close}>{t('common.ok')}</button>
      </div>
    </div>
  );
}
