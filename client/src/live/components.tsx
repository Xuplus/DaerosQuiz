import { useEffect, useState, type CSSProperties } from 'react';
import { STREAK_FLAME, type GameInfo, type LeaderboardEntry } from '../../../shared/protocol';
import { hidesClock, type PublicQuestion } from '../../../shared/questionTypes';
import type { PublicGameState } from '../../../shared/protocol';
import { questionClock } from './clock';
import { useT } from '../i18n';
import { mediaUrl } from '../media';
import { OPTION_SHAPES } from '../questionTypes';
import { serverNow } from '../socket';
import type { RevealClock } from '../../../shared/reveal';
import { LiveReveal } from './Reveal';
import { frameLoop } from './frames';

/** One answer tile. `colorIndex` follows the option's position in the quiz, not the (shuffled) display order. */
export interface Choice {
  key: string;
  text: string;
  image: string | null;
  colorIndex: number;
}

/** Answer choices (or items to order) of a question; true/false has fixed labels. */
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

/**
 * Points won: "+200", or with a position bonus the sum it makes, "+200 ×1.2 = 240"
 * (the base first: that's what the question was worth).
 */
export function Won({ base, pct = 100, count }: { base: number; pct?: number; count?: boolean }) {
  const t = useT();
  return (
    <span className="won">
      <span>+{count ? <CountUp from={0} to={base} /> : base}</span>
      {pct !== 100 && (
        <>
          {' '}
          <span className={`won-pct ${pct > 100 ? 'up' : 'down'}`} title={t('won_pct')}>
            ×{pct / 100}
          </span>{' '}
          <span className="won-total">= {Math.round((base * pct) / 100)}</span>
        </>
      )}
    </span>
  );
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
  badge,
}: {
  choice: Choice;
  /** Shown instead of the shape (Order it: the item's position). */
  badge?: string | number;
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
      {badge !== undefined ? (
        <span className="tile-badge">{badge}</span>
      ) : (
        <span className="tile-shape" aria-hidden>
          {OPTION_SHAPES[choice.colorIndex]}
        </span>
      )}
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
/** While paused (`pausedAt` set) it shows the time that was left when the pause began. */
export function Countdown({ endsAt, totalMs, pausedAt }: { endsAt: number; totalMs: number; pausedAt?: number | null }) {
  const [now, setNow] = useState(serverNow());
  const paused = pausedAt != null;
  useEffect(() => {
    if (paused) return;
    const h = setInterval(() => setNow(serverNow()), 100);
    return () => clearInterval(h);
  }, [paused]);
  const left = Math.max(0, endsAt - (pausedAt ?? now));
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

/**
 * The open question's countdown: stopped during a Buzz in turn, and not shown
 * at all when it would give the game away (Stop the clock, Cash out).
 */
export function QuestionCountdown({ g }: { g: PublicGameState }) {
  const c = questionClock(g);
  if (g.phase !== 'open' || !g.question || hidesClock(g.question.type) || c.closesAt === null || c.openedAt === null) return null;
  return <Countdown endsAt={c.closesAt} totalMs={c.closesAt - c.openedAt} pausedAt={c.pausedAt ?? g.pausedAt} />;
}

/**
 * `image={false}` when the answer area shows the picture itself (Pin on image).
 * A picture reveal follows `clock` (the game state; `clear` shows it all, e.g. the
 * host peeking), on phones as on the big screen, so a game needs no big screen.
 */
export function QuestionHeader({
  q,
  index,
  count,
  game,
  image = true,
  clock,
  clear,
}: {
  q: PublicQuestion;
  index: number;
  count: number;
  /** In a quiz split into games: which one, and the question's place in it. */
  game?: GameInfo | null;
  image?: boolean;
  clock?: RevealClock;
  clear?: boolean;
}) {
  const t = useT();
  return (
    <div className="live-question">
      <div className="hint">
        {game?.title && <b>{game.title} · </b>}
        {t('question_x_of_y', game ? { x: game.question + 1, y: game.questions } : { x: index + 1, y: count })}
        {q.points === 0 ? ` · ${t('no_points')}` : q.points === 2000 ? ` · ${t('double_points')}` : ''}
      </div>
      {q.prompt && <h2 className="live-prompt">{q.prompt}</h2>}
      {image && q.image && (q.reveal && clock ? <LiveReveal image={q.image} reveal={q.reveal} clock={clock} clear={clear} /> : <QuestionImage q={q} />)}
    </div>
  );
}

/** A game played letter by letter (Password): every letter, and how it went. */
export function Letters({ game }: { game: GameInfo | null }) {
  const t = useT();
  if (!game?.letters) return null;
  return (
    <ol className="letters" aria-label={game.title || t('letters')}>
      {game.letters.map((l, i) => (
        <li key={i} className={`letter-${l.state}`} aria-current={l.state === 'now' || undefined}>
          {l.letter || '·'}
        </li>
      ))}
    </ol>
  );
}

/** The question's picture: before the reveal a covered one is just the covered copy; at the reveal its cover is wiped off. */
export function QuestionImage({ q }: { q: PublicQuestion }) {
  if (!q.image) return null;
  return q.cover && q.cover !== q.image ? <Uncover image={q.image} cover={q.cover} /> : <img className="live-image" src={mediaUrl(q.image)} alt="" />;
}

/**
 * The picture with its cover laid over it, wiped off once the picture has
 * loaded (phones never had it before the reveal). Reduced motion: just the picture.
 */
function Uncover({ image, cover }: { image: string; cover: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <div className={`uncover${loaded ? ' loaded' : ''}`}>
      <img className="live-image" src={mediaUrl(image)} alt="" ref={(el) => el?.complete && el.naturalWidth > 0 && !loaded && setLoaded(true)} onLoad={() => setLoaded(true)} />
      <img className="uncover-cover" src={mediaUrl(cover)} alt="" />
    </div>
  );
}

/** Animate a number from `from` to `to` (shows `to` straight away for reduced motion). */
export function CountUp({ from, to, ms = 900 }: { from: number; to: number; ms?: number }) {
  const [n, setN] = useState(from);
  useEffect(() => {
    if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) return setN(to);
    // A timer stands behind the frames: where a phone holds frames back
    // (iPhones do), this would stay at "+0" after a right answer.
    const t0 = performance.now();
    const stop = frameLoop(() => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      setN(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
      if (k >= 1) stop();
    }, 50);
    return stop;
  }, [from, to, ms]);
  return <>{n}</>;
}

/** 🔥 for a streak of STREAK_FLAME or more: bigger at 5, a blue (hotter) flame at 7. Shows `text`, or the streak length. */
export function Flame({ streak, text }: { streak: number; text?: string }) {
  const t = useT();
  if (streak < STREAK_FLAME) return null;
  const tier = streak >= 7 ? 3 : streak >= 5 ? 2 : 1;
  return (
    <span className={`flame flame-${tier}`} title={t('live_streak', { n: streak })}>
      <span className="flame-icon" aria-hidden>
        🔥
      </span>
      <b>{text ?? streak}</b>
    </span>
  );
}

/** ▲/▼ places gained or lost on the last question. */
function Movement({ e }: { e: LeaderboardEntry }) {
  const d = e.prevRank === null ? 0 : e.prevRank - e.rank;
  if (!d) return <span className="lb-move" />;
  return <span className={`lb-move ${d > 0 ? 'up' : 'down'}`}>{d > 0 ? `▲${d}` : `▼${-d}`}</span>;
}

/** `animate`: rows slide in one by one, with movement, points gained and a counting score. */
export function Leaderboard({ entries, highlight, animate }: { entries: LeaderboardEntry[]; highlight?: string; animate?: boolean }) {
  const t = useT();
  if (!entries.length) return <p className="muted">{t('no_players_yet')}</p>;
  return (
    <ol className={`leaderboard ${animate ? 'animate' : ''}`}>
      {entries.map((e, i) => (
        <li key={e.playerId} className={e.playerId === highlight ? 'me' : ''} style={{ '--i': i } as CSSProperties}>
          <span className="lb-rank">{e.rank}</span>
          <span className="lb-name">{e.name}</span>
          <Flame streak={e.streak} />
          {animate && <Movement e={e} />}
          {animate && e.gained !== 0 && <span className={`lb-gain ${e.gained < 0 ? 'loss' : ''}`}>{e.gained > 0 ? `+${e.gained}` : `−${-e.gained}`}</span>}
          <span className="lb-score">{animate ? <CountUp from={e.score - e.gained} to={e.score} /> : e.score}</span>
          {e.nextPct !== null && (
            <span className={`lb-next ${e.nextPct > 100 ? 'up' : e.nextPct < 100 ? 'down' : ''}`} title={t('game_next_worth')}>
              ×{e.nextPct / 100}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

/** With `staged`, places rise one at a time: 3rd, 2nd, then the winner at PODIUM_WINNER_MS. */
export const PODIUM_WINNER_MS = 2600;

export function Podium({ entries, staged }: { entries: LeaderboardEntry[]; staged?: boolean }) {
  const top = entries.slice(0, 3);
  // Display order 2nd, 1st, 3rd like a real podium.
  const order = [top[1], top[0], top[2]].filter(Boolean);
  return (
    <div className={`podium ${staged ? 'staged' : ''}`}>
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
