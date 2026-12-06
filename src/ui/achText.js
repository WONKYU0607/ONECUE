// 업적·칭호 문구 — 열쇠를 이어붙여 만든다(`ach.t.<id>` 등). 번역 검사는 따옴표로 쓴 열쇠 글자만 찾으므로
// 이어붙이는 곳은 여기 한 곳에 모으고, 열쇠가 다 있는지는 `test/ach.test.js` 가 본다
import { t } from '../i18n/index.js';
import { RARITY } from '../state/achieve.js';

const K = { name: 'ach.t.', desc: 'ach.d.', desc1: 'ach.d1.', rar: 'ach.r.' };
/** 칭호 이름 */
export const achName = id => t(K.name + id);
/** 업적 설명 — 목표가 1 이면 한 번짜리 말 */
export const achDesc = a => t((a.n === 1 ? K.desc1 : K.desc) + a.st, { n: (a.n | 0).toLocaleString() });
/** 등급 이름 */
export const rarName = r => t(K.rar + RARITY[r]);
