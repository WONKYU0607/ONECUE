// 순위표 화면. [stated] 상위 **30명** 목록 + 내 등수(총 몇 명 중 몇 등).
//
// 목록은 Firestore 의 `ranks/{kind}` **문서 하나**를 읽는다 — 판이 끝날 때마다
// 서버가 말아 저장해두므로 몇 명을 담든 조회 1회다.
// 내 등수는 게임 서버가 세어 준다(규칙이 `players` 를 자기 문서만 읽게 막아둬서
// 클라가 직접 못 센다).
//
// **못 받아도 화면은 떠야 한다** — 서버가 자고 있거나 아직 기록이 없을 수 있다.
import { useState, useEffect, useCallback, useRef } from 'react';
import { loadRank, cachedRank, shownRank, fmtRank } from '../../state/ranks.js';
import useServerRetry from '../useServerRetry.js';
import { getNick } from '../../state/profile.js';
import { scoreOf } from '../../state/tickets.js';
import { levelNow } from '../../state/levelclient.js';
import { tierOf, tierName } from '../../state/rank.js';
import TierIcon from '../TierIcon.jsx';
import { setInnerBack, releaseInnerBack } from '../../state/back.js';
// 이 화면 안에는 접을 단계가 없다 — 하단 뒤로가기는 App 이 홈으로 보낸다
const NO_INNER = () => false;
import { t } from '../../i18n/index.js';

export default function RankBoard({ kind: kind0 = 'gun', onBack }){
  // [stated] **축구로 들어와도 총격전 탭이 열렸다** — 여기서 `soccer` 를 안 받았다
  const [kind, setKind] = useState(
    kind0 === 'melee' ? 'melee' : (kind0 === 'soccer' ? 'soccer' : 'gun'));
  // 지난번 목록은 내 등수가 없어도 바로 그린다(`shownRank`). 내 칸은 내 등수를 받아 둔 게 없으면 '불러오는 중'
  const [data, setData] = useState(() => shownRank(kind));
  const [busy, setBusy] = useState(!cachedRank(kind));

  // 뒤로가기는 화면을 그냥 나간다 (안에 펼쳐지는 단계가 없다)
  setInnerBack(NO_INNER);
  // **내가 건 것일 때만** 푼다 — 그냥 null 로 지우면 먼저 그려진 홈의 것까지 지워진다 (`back.js`)
  useEffect(() => () => releaseInnerBack(NO_INNER), []);

  useEffect(() => {
    let live = true;
    const hit = cachedRank(kind);
    setData(hit || shownRank(kind)); setBusy(!hit);
    // [stated] **목록이 뒤처져 내 점수가 위 칸과 달랐다.** 캐시가 있으면 먼저 보여주되
    // 항상 새로 받아 덮는다 (판을 여러 번 하면 1분 캐시로는 못 따라간다)
    loadRank(kind, true)
      .then(v => { if (live){ setData(v); setBusy(false); } })
      .catch(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [kind]);

  const me = fmtRank(data && data.my);
  // 서버가 준 내 점수가 있으면 그것이 옳다 (기기 값은 못 따라올 수 있다)
  const svScore = data && data.my && Number.isInteger(data.my.score) ? data.my.score : null;
  const myScore = svScore === null ? scoreOf(kind) : svScore;
  const myNick = getNick();

  // 친구 순위표: 친구 목록 + 나를 점수순으로 세운다
  const [onlyFriends, setOnlyFriends] = useState(false);
  const [fr, setFr] = useState(null);
  // [stated] **서버가 자고 있으면 지난번 친구 목록으로** (2026-12-03) — 예전엔 나 혼자만 보였다(친구가 사라진 것처럼)
  const [frStale, setFrStale] = useState(false);
  const getFriends = useCallback(async () => {
    const m = await import('../../state/friends.js');
    const r = await m.listFriends();
    if (r && r.ok) return { list: r.friends || [], stale: false };
    const c = r && r.net ? await m.cachedFriends() : null;
    return { list: (c && c.friends) || [], stale: !!(r && r.net) };
  }, []);
  // 친구 탭을 처음 누를 때 한 번 받는다. **지난번 목록이 있으면 그걸 먼저** 그린다(서버 답을 8초까지 기다리지 않게)
  const frAsked = useRef(false);
  useEffect(() => {
    if (!onlyFriends || frAsked.current) return;
    frAsked.current = true;
    import('../../state/friends.js').then(m => m.cachedFriends())
      .then(c => { if (c) setFr(f => f || c.friends); }).catch(() => {});
    getFriends()
      .then(v => { setFr(v.list); setFrStale(v.stale); })
      .catch(() => setFr(f => f || []));
  }, [onlyFriends, getFriends]);

  // [stated] **서버가 자고 있어 못 받았으면, 깨는 순간 다시 받는다** (2026-12-03) — 내 등수, 친구 탭이면 친구 목록도.
  // 상위 30명 목록은 Firestore 라 서버가 자도 온다
  const rankStale = !!(data && (data.err || data.stale));
  // 지금 무엇이 덜 받아졌는지 — 다시 받는 함수가 바뀌지 않게(바뀌면 기다리는 시계가 처음부터 다시 돈다) 여기 담아 둔다
  const stale = useRef({ rank: false, fr: false });
  stale.current = { rank: rankStale, fr: onlyFriends && frStale };
  const reload = useCallback(async () => {
    const jobs = [];
    if (stale.current.rank) jobs.push(loadRank(kind, true).then(v => { if (v && !v.err && !v.stale) setData(v); }));
    if (stale.current.fr) jobs.push(getFriends().then(v => { if (!v.stale){ setFr(v.list); setFrStale(false); } }));
    await Promise.all(jobs).catch(() => {});
  }, [kind, getFriends]);
  const gaveUp = useServerRetry(rankStale || (onlyFriends && frStale), reload);

  const friendRows = () => {
    const mine = { nick: myNick, score: { [kind]: scoreOf(kind) }, lv: levelNow().known ? levelNow().lv : 0 };
    return [...(fr || []), mine]
      .map(p => ({ nick: p.nick, score: ((p.score || {})[kind]) | 0, lv: p.lv | 0 }))
      .sort((a, b) => b.score - a.score)
      .map((p, i) => ({ ...p, rank: i + 1 }));
  };
  const list = onlyFriends ? friendRows() : ((data && data.list) || []);

  return (
    <div className="screen list">
      <header className="bar-top">
        <button className="icon-btn" onClick={onBack} aria-label={t('common.back')}>‹</button>
        <span className="title">{t('rank.title')}</span>
        <span className="spacer" />
      </header>

      {/* [stated] **폰에서 밑 부분이 하단바에 가려 잘렸다** (2026-10-21) → 남은 높이만큼만 쓰고 목록만 굴린다 */}
      <div className="menu wide-menu rb-wrap">
        {/* [stated] **한 줄에 셋** — 총격전 · 칼전 · 친구.
            앞의 둘은 전체 순위표, `친구` 는 친구끼리만 보는 순위표로 넘어간다 */}
        <div className="pick-row rb-tabs">
          {[['gun', t('mode.gun')], ['melee', t('mode.melee')], ['soccer', t('mode.soccer')]]
            .map(([k, nm]) => (
            <button key={k}
                    className={'menu-btn pick' + (!onlyFriends && kind === k ? ' primary' : '')}
                    onClick={() => { setOnlyFriends(false); setKind(k); }}>
              <span className="t">{nm}</span>
            </button>
          ))}
          <button className={'menu-btn pick' + (onlyFriends ? ' primary' : '')}
                  onClick={() => setOnlyFriends(true)}>
            <span className="t">{t('fr.rank')}</span>
          </button>
        </div>

        {/* [stated] 친구 순위표에서도 종목이 갈린다 → **그때만** 아래에 종목 줄이 뜬다.
            **서버에 새로 물어볼 게 없다** — 친구 목록에 이미 점수가 들어 있어서
            나를 끼워 넣고 정렬하면 끝이다 */}
        {onlyFriends && (
          <div className="pick-row rb-tabs">
            {[['gun', t('mode.gun')], ['melee', t('mode.melee')]].map(([k, nm]) => (
              <button key={k} className={'menu-btn pick' + (kind === k ? ' primary' : '')}
                      onClick={() => setKind(k)}>
                <span className="t">{nm}</span>
              </button>
            ))}
          </div>
        )}

        {/* 내 자리. **목록보다 위에 둔다** — 30위 밖이면 목록에 없어서
            아래에 두면 스크롤을 끝까지 내려야 자기 등수를 본다 */}
        {/* 친구 순위표에서는 목록에 내가 이미 들어 있어 이 줄을 안 그린다 */}
        {/* [stated] 내 칸 옆에도 등수를 매긴다 */}
        {!onlyFriends && <div className="rb-me">
          <span className="rb-no">{(data && data.my && data.my.rank) || '-'}</span>
          {/* [stated] 축구는 **티어를 안 나눈다** — 점수만 센다 */}
          {kind !== 'soccer' && <TierIcon score={myScore} />}
          <span className="rb-nick">{myNick}</span>
          <span className="rb-tier">{tierName(tierOf(myScore))}</span>
          <span className="rb-rank">
            {busy ? t('rank.loading') : (me ? t('rank.mine', { r: me.rank, n: me.total })
              : t(data && data.err ? (gaveUp ? 'err.offline' : 'err.waking') : 'rank.none'))}
          </span>
          {/* [stated] **위 칸과 목록의 점수가 달랐다** — 위 칸은 기기에 쌓인 값,
              목록은 서버가 만든 값이라 따로 자랐다. **서버 값이 있으면 그것을 쓴다** */}
          <span className="rb-score">{myScore.toLocaleString()}</span>
        </div>}

        <div className="rb-list">
          {list.length === 0 && (
            <p className="hint">{(onlyFriends ? fr === null : busy) ? t('rank.loading')
              : t(!onlyFriends && data && data.err ? (gaveUp ? 'err.offline' : 'err.waking') : 'rank.none')}</p>
          )}
          {list.map(row => (
            <div key={row.rank + '-' + (row.nick || '')}
                 className={'rb-row' + (row.nick && row.nick === myNick ? ' me' : '')}>
              <span className="rb-no">{row.rank}</span>
              {kind !== 'soccer' && <TierIcon score={row.score | 0} />}
              <span className="rb-nick">{row.nick || '-'}</span>
              {/* [stated] 레벨 (2026-12-06) — 옛 저장본·옛 서버 줄에는 없다(그때는 안 그린다) */}
              {row.lv > 0 && <span className="rb-lv">{t('lv.short', { n: row.lv })}</span>}
              {/* [stated] **내 점수가 위 칸과 목록에서 달랐다** — 목록은 판이 끝날 때 다시 만들고
                  클라가 1분 캐시라 여러 판을 하면 뒤처진다. **내 줄만은 지금 값**을 쓴다 */}
              <span className="rb-score">
                {((row.nick && row.nick === myNick ? myScore : (row.score | 0))).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
