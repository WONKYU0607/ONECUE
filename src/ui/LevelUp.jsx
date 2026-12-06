// [stated] **레벨업 창** (2026-12-06) — 레벨이 오르면 보상이 **바로 들어가고** 이 창이 뜬다.
//
// 판이 끝난 결과 화면 위에 뜬다(퀘스트 보상으로 올랐으면 퀘스트 화면 위). 게임 중에는 기다렸다가 판이 끝나면.
// 여러 레벨이 한꺼번에 올랐으면 한 창에 합쳐서 보여 준다 (서버가 한 번에 준다).
// 보상 목록은 `Levels` 화면과 같은 글 조각을 쓴다
import { useState, useEffect } from 'react';
import { onLevelUp, peekLevelUp, popLevelUp } from '../state/levelclient.js';
import { COIN_SKINS, COIN_ARENAS } from '../game/skins.js';
import { sfx } from '../game/audio.js';
import { t } from '../i18n/index.js';
import useOverlayBack from './useOverlayBack.js';

/** 받은 스킨·아레나의 이름 열쇠 */
function skinKey(s){
  if (s.kind === 'arena') return ((COIN_ARENAS.melee || []).find(x => x.id === s.id) || {}).key || '';
  return ((COIN_SKINS[s.kind] || []).find(x => x.id === s.id) || {}).key || '';
}

export default function LevelUp({ hold }){
  const [cur, setCur] = useState(peekLevelUp());
  useEffect(() => onLevelUp(() => setCur(peekLevelUp())), []);
  const show = !!cur && !hold;
  useEffect(() => { if (show) { try { sfx.rankUp?.(); } catch { /* 소리가 안 나도 창은 뜬다 */ } } }, [show, cur]);
  const close = () => { popLevelUp(); setCur(peekLevelUp()); };
  useOverlayBack(show, () => { close(); return true; });
  if (!show) return null;
  const kindName = { gun: t('mode.gun'), melee: t('mode.melee') };
  return (
    <div className="modal-back lvup-back" onClick={e => e.target === e.currentTarget && close()}>
      <div className="modal lvup" role="dialog" aria-label={t('lv.up')}>
        <p className="lvup-t">{t('lv.up')}</p>
        <p className="lvup-lv">{t('lv.short', { n: cur.to })}</p>
        <ul className="lvup-list">
          <li className="lvup-coin"><i className="coin-ico" />{t('lv.coin', { n: cur.coin.toLocaleString() })}</li>
          {cur.tk > 0 && (
            <li className="lvup-tk"><span className="tk-ico" />
              {t('lv.tk', { n: cur.tkGot })}
              {cur.tkGot < cur.tk && <span className="lvup-note">{t('lv.tkCap', { n: 10 })}</span>}
            </li>
          )}
          {cur.skins.map(s => (
            <li key={s.kind + s.id} className="lvup-skin">
              {s.kind === 'arena' ? t('lv.gotArena', { nm: t(skinKey(s)) }) : t('lv.gotSkin', { k: kindName[s.kind] || '', nm: t(skinKey(s)) })}
            </li>
          ))}
        </ul>
        <button className="menu-btn primary lvup-ok" onClick={close}><span className="t">{t('common.ok')}</span></button>
      </div>
    </div>
  );
}
