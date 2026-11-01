import { useEffect, useState } from 'react';
import type { LeaderboardEntry } from '../../../shared/protocol';
import type { PublicQuestion } from '../../../shared/questionTypes';
import { useT } from '../i18n';
import { mediaUrl } from '../media';
import { OPTION_SHAPES } from '../questionTypes';
import { serverNow } from '../socket';

/** One answer tile. `colorIndex` follows the option's position in the quiz, not the (shuffled) display order. */
export interface Choice {
  key: string;
  text: string;
  image: string | null;
  colorIndex: number;
}

/** Answer choices for any question type (true/false has fixed labels). */
export function choicesOf(q: PublicQuestion, labels: { trueLabel: string; falseLabel: string }, order?: string[] | null): Choice[] {
  const list: Choice[] = q.options
    ? q.options.map((o, i) => ({ key: o.id, text: o.text, image: o.image, colorIndex: i }))
    : q.type === 'true_false'
      ? [
          { key: 'true', text: labels.trueLabel, image: null, colorIndex: 0 },
          { key: 'false', text: labels.falseLabel, image: null, colorIndex: 1 },
        ]
      : [];
  if (!order) return list;
  const byKey = new Map(list.map((c) => [c.key, c]));
  return order.map((k) => byKey.get(k)).filter((c): c is Choice => !!c);
}

/** Turn selected tally keys into the answer payload the server expects for this type. */
export function answerPayload(q: PublicQuestion, keys: string[]): unknown {
  if (q.type === 'true_false') return keys[0] === 'true';
  if (q.type === 'multi') return keys;
  return keys[0];
}

export function ChoiceTile({
  choice,
  selected,
  dim,
  correct,
  count,
  total,
  onClick,
  disabled,
}: {
  choice: Choice;
  selected?: boolean;
  dim?: boolean;
  correct?: boolean;
  count?: number;
  total?: number;
  onClick?: () => void;
  disabled?: boolean;
}) {
  const pct = count !== undefined && total ? Math.round((count / total) * 100) : 0;
  const content = (
    <>
      <span className="tile-shape" aria-hidden>
        {OPTION_SHAPES[choice.colorIndex]}
      </span>
      {choice.image && <img className="tile-img" src={mediaUrl(choice.image)} alt="" />}
      {choice.text && <span className="tile-text">{choice.text}</span>}
      {count !== undefined && (
        <>
          <b className="tile-num">{count}</b>
          <span className="tile-count">
            <span className="tile-bar" style={{ width: `${pct}%` }} />
          </span>
        </>
      )}
      {correct && <span className="tile-correct">✓</span>}
    </>
  );
  const cls = `tile opt-${choice.colorIndex} ${selected ? 'selected' : ''} ${dim ? 'dim' : ''} ${correct ? 'is-correct' : ''}`;
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} disabled={disabled} aria-pressed={selected}>
      {content}
    </button>
  ) : (
    <div className={cls}>{content}</div>
  );
}

/** Seconds left until a server-time deadline, with a shrinking bar. */
export function Countdown({ endsAt, totalMs, paused }: { endsAt: number; totalMs: number; paused?: boolean }) {
  const [now, setNow] = useState(serverNow());
  useEffect(() => {
    if (paused) return;
    const h = setInterval(() => setNow(serverNow()), 100);
    return () => clearInterval(h);
  }, [paused]);
  const left = Math.max(0, endsAt - now);
  const pct = totalMs > 0 ? (left / totalMs) * 100 : 0;
  return (
    // Turn red for the last 5 s (or last third of a short timer, e.g. the reading intro).
    <div className={`countdown ${left < Math.min(5000, totalMs / 3) ? 'low' : ''}`} role="timer" aria-live="off">
      <span className="countdown-num">{Math.ceil(left / 1000)}</span>
      <span className="countdown-track">
        <span className="countdown-bar" style={{ width: `${pct}%` }} />
      </span>
    </div>
  );
}

export function QuestionHeader({ q, index, count }: { q: PublicQuestion; index: number; count: number }) {
  const t = useT();
  return (
    <div className="live-question">
      <div className="hint">
        {t('question_x_of_y', { x: index + 1, y: count })}
        {q.points === 0 ? ` · ${t('no_points')}` : q.points === 2000 ? ` · ${t('double_points')}` : ''}
      </div>
      {q.prompt && <h2 className="live-prompt">{q.prompt}</h2>}
      {q.image && <img className="live-image" src={mediaUrl(q.image)} alt="" />}
    </div>
  );
}

export function Leaderboard({ entries, highlight }: { entries: LeaderboardEntry[]; highlight?: string }) {
  const t = useT();
  if (!entries.length) return <p className="muted">{t('no_players_yet')}</p>;
  return (
    <ol className="leaderboard">
      {entries.map((e) => (
        <li key={e.playerId} className={e.playerId === highlight ? 'me' : ''}>
          <span className="lb-rank">{e.rank}</span>
          <span className="lb-name">{e.name}</span>
          <span className="lb-score">{e.score}</span>
        </li>
      ))}
    </ol>
  );
}

export function Podium({ entries }: { entries: LeaderboardEntry[] }) {
  const top = entries.slice(0, 3);
  // Display order 2nd, 1st, 3rd like a real podium.
  const order = [top[1], top[0], top[2]].filter(Boolean);
  return (
    <div className="podium">
      {order.map((e) => (
        <div key={e.playerId} className={`podium-step place-${e.rank}`}>
          <span className="podium-medal">{['🥇', '🥈', '🥉'][e.rank - 1]}</span>
          <span className="podium-name">{e.name}</span>
          <span className="podium-score">{e.score}</span>
          <span className="podium-block">{e.rank}</span>
        </div>
      ))}
    </div>
  );
}
