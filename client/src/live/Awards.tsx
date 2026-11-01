import type { AwardUnit, ShownAward } from '../../../shared/awards';
import type { PlayerCard, PlayerSelf } from '../../../shared/protocol';
import { useLang, useT, type Lang, type Translate } from '../i18n';
import { mediaUrl } from '../media';

const secs = (ms: number, lang: Lang) => (ms / 1000).toLocaleString(lang, { maximumFractionDigits: 1 });

/** "1.2 s average", "5 in a row", "+3 places"… */
export function awardValue(t: Translate, lang: Lang, unit: AwardUnit, value: number): string {
  if (unit === 'avg_sec' || unit === 'sec') return t(`award_u_${unit}`, { n: secs(value, lang) });
  return t(`award_u_${unit}`, { n: value.toLocaleString(lang) });
}

function AwardArt({ award }: { award: ShownAward }) {
  return (
    <span className="award-art" aria-hidden>
      {award.image ? <img src={mediaUrl(award.image)} alt="" /> : award.emoji}
    </span>
  );
}

/** One award, full size: the presenter's card and the phone's "now showing". */
export function AwardCard({ award, mine }: { award: ShownAward; mine?: boolean }) {
  const t = useT();
  const { lang } = useLang();
  return (
    <div className={`award-card ${mine ? 'mine' : ''}`}>
      <AwardArt award={award} />
      <h3 className="award-name">{award.name[lang] || award.name.en}</h3>
      <p className="award-desc">{award.description[lang] || award.description.en}</p>
      <p className="award-winner">{award.winner || t('award_anon')}</p>
      <p className="award-value">{awardValue(t, lang, award.unit, award.value)}</p>
      {mine && <p className="award-mine">🎉 {t('award_you')}</p>}
    </div>
  );
}

/** Awards as a compact list (end screens, reports). */
export function AwardList({ awards, highlight }: { awards: ShownAward[]; highlight?: string }) {
  const t = useT();
  const { lang } = useLang();
  return (
    <ul className="award-list">
      {awards.map((a) => (
        <li key={a.id} className={a.playerId === highlight ? 'me' : ''}>
          <AwardArt award={a} />
          <span className="award-list-name">{a.name[lang] || a.name.en}</span>
          <span className="award-list-winner">{a.winner || t('award_anon')}</span>
          <span className="award-list-value">{awardValue(t, lang, a.unit, a.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The player's own end-of-game card: rank, score, accuracy, best streak, fastest answer and their awards. */
export function PersonalCard({ me, card, awards }: { me: PlayerSelf; card: PlayerCard; awards: ShownAward[] }) {
  const t = useT();
  const { lang } = useLang();
  const mine = awards.filter((a) => a.playerId === me.playerId);
  const accuracy = card.questions ? Math.round((100 * card.correct) / card.questions) : 0;
  const stat = (label: string, value: string) => (
    <div className="pc-stat">
      <span className="pc-value">{value}</span>
      <span className="pc-label">{label}</span>
    </div>
  );
  return (
    <div className="personal-card">
      <div className="pc-head">
        <span className="pc-rank">#{me.rank}</span>
        <span className="pc-name">{me.name}</span>
        <span className="pc-score">{t('n_points', { n: me.score })}</span>
      </div>
      <div className="pc-stats">
        {stat(t('pc_accuracy'), `${accuracy}%`)}
        {stat(t('pc_correct'), `${card.correct}/${card.questions}`)}
        {stat(t('pc_best_streak'), card.bestStreak ? `🔥 ${card.bestStreak}` : '—')}
        {stat(t('pc_fastest'), card.fastestMs === null ? '—' : `${secs(card.fastestMs, lang)} s`)}
      </div>
      {mine.length > 0 && (
        <>
          <p className="hint">{t('pc_your_awards')}</p>
          <AwardList awards={mine} />
        </>
      )}
    </div>
  );
}
