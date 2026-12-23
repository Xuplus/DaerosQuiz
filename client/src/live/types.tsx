import { type CSSProperties, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { CATCH_START_MS } from '../../../shared/catchGame';
import type { RevealClock } from '../../../shared/reveal';
import { ownsImage, type Answer, type CatchAnswer, type AnswerSummary, type NumberSummary, type Point, type PublicOption, type PublicQuestion, type QuestionType, type Solution } from '../../../shared/questionTypes';
import { useLang, useT, type Lang } from '../i18n';
import { mediaUrl } from '../media';
import { ChoiceTile, choicesOf, type Choice } from './components';
import { PinCanvas, type Ring } from './Pin';
import { CatchField, type CatchClock } from './Catch';
import { serverNow } from '../socket';
import type { BombInfo, BuzzInfo, DartInfo } from '../../../shared/protocol';
import { bombUi, buzzUi, cashoutUi, clockUi, dartUi, echoUi, oddUi, priceUi } from './partyTypes';

// The live half of the question-type registry: what each type looks like on
// the player's phone and on the shared screens (presenter, host, report).
// Adding a question type = add an entry to TYPE_UIS. Pages only use the
// dispatchers at the bottom, never `q.type`.

/** A reveal: what was right and how the room answered. */
export interface RevealData {
  solution: Solution;
  summary: AnswerSummary;
  answered: number;
}

/** The live question's clock (`questionClock`) and its mini-game seed (`PublicGameState.playSeed`). */
export interface LivePlay {
  seed: string | null;
  clock: RevealClock;
  /** The game's pause (the question's clock above also stops during a turn). */
  pausedAt?: number | null;
  /** Buzz in: whose turn it is. */
  buzz?: BuzzInfo | null;
  /** Pass the bomb: who holds it, and how the question ended. */
  bomb?: BombInfo | null;
  /** Poisonous dart: the step, the bet and who's in it. */
  dart?: DartInfo | null;
  /** How many have answered, of how many players. */
  locks?: { n: number; total: number };
  /** Phone: the player's own id (is the turn mine?). */
  me?: string | null;
  /** Phone: ask for the turn. */
  buzzIn?: () => void;
  /** Host screens: mark the turn's spoken answer; `answer` (what's right) only on the host's own screen, never the presenter's. */
  judge?: { onJudge: (right: boolean) => void; answer?: string; keys?: true };
}

export interface TypeUi {
  /** Phone, question open: pick / type / order, then `send`. Remounted per question. */
  Input(p: { q: PublicQuestion; order: string[] | null; disabled: boolean; send: (a: Answer) => void; live: LivePlay }): ReactNode;
  /** Phone, once answered. */
  Locked(p: { q: PublicQuestion; answer: Answer; order: string[] | null }): ReactNode;
  /** Phone, reveal: the right answer, and how mine compares (`summary`: how the room answered). */
  Result(p: { q: PublicQuestion; solution: Solution; answer: Answer | null; summary?: AnswerSummary }): ReactNode;
  /**
   * Shared screens: the question's answers while open, the room's answers at
   * the reveal. `peek` is the host's own "show answer" (never on the presenter).
   */
  Board(p: { q: PublicQuestion; reveal: RevealData | null; peek: Solution | null; variant: BoardVariant; live?: LivePlay }): ReactNode;
  /** The phone's heading once answered (an i18n key; default "locked in"). */
  lockedTitle?: string;
  /** No "the right answer was" at the reveal (mini games, Odd one out…). */
  noCorrect?: true;
}
export type BoardVariant = 'present' | 'host' | 'report';

const useLabels = () => {
  const t = useT();
  return { trueLabel: t('true'), falseLabel: t('false') };
};
const pct = (n: number, of: number) => (of ? Math.round((100 * n) / of) : 0);

// ------------------------------------------------------------------ choice

export function ChoiceInput({ q, order, disabled, send, multi, toAnswer }: Parameters<TypeUi['Input']>[0] & { multi: boolean; toAnswer: (keys: string[]) => Answer }) {
  const t = useT();
  const [picked, setPicked] = useState<string[]>([]);
  const choices = choicesOf(q, useLabels(), order);
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  return (
    <>
      {multi && <p className="hint center">{t('multi_hint')}</p>}
      <div className={`tiles ${choices.some((c) => c.image) ? 'has-images' : ''}`}>
        {choices.map((c) => (
          <ChoiceTile key={c.key} choice={c} selected={picked.includes(c.key)} disabled={disabled} onClick={() => (multi ? toggle(c.key) : send(toAnswer([c.key])))} />
        ))}
      </div>
      {multi && (
        <button className="primary big" disabled={!picked.length || disabled} onClick={() => send(toAnswer(picked))}>
          {t('live_submit')}
        </button>
      )}
    </>
  );
}

export function ChoiceBoard({ q, reveal, peek, variant }: Parameters<TypeUi['Board']>[0]) {
  const t = useT();
  const choices = choicesOf(q, useLabels());
  const correct = reveal?.solution.kind === 'choice' ? reveal.solution.correct : null;
  const counts = reveal?.summary.kind === 'choice' ? reveal.summary.counts : null;
  const peeked = peek?.kind === 'choice' ? peek.correct : [];
  if (variant === 'report') {
    const label = (c: Choice) => c.text || (c.image ? '🖼' : '—');
    return (
      <ul className="report-options">
        {choices.map((c) => (
          <li key={c.key} className={correct?.includes(c.key) ? 'correct' : ''}>
            <span className="opt-label">
              {correct?.includes(c.key) ? '✓ ' : ''}
              {label(c)}
            </span>
            <span className="opt-bar">
              <span style={{ width: `${pct(counts?.[c.key] ?? 0, reveal?.answered ?? 0)}%` }} />
            </span>
            <span className="opt-count">{counts?.[c.key] ?? 0}</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className={`tiles ${choices.some((c) => c.image) ? 'has-images' : ''} ${variant === 'present' && choices.length > 4 ? 'many' : ''}`} style={{ '--n': choices.length } as CSSProperties}>
      {choices.map((c) => (
        <ChoiceTile
          key={c.key}
          choice={c}
          // Counts appear only at reveal so a projected screen doesn't sway players.
          correct={correct ? correct.includes(c.key) : peeked.includes(c.key)}
          dim={!!correct && !correct.includes(c.key)}
          count={counts ? (counts[c.key] ?? 0) : undefined}
          total={reveal ? Math.max(1, reveal.answered) : undefined}
        />
      ))}
      {!choices.length && <p className="muted">{t('loading')}</p>}
    </div>
  );
}

function choiceUi(o: { multi?: boolean; toAnswer: (keys: string[]) => Answer; toKeys: (a: Answer) => string[] }): TypeUi {
  return {
    Input: (p) => <ChoiceInput {...p} multi={!!o.multi} toAnswer={o.toAnswer} />,
    Locked: function Locked({ q, answer, order }) {
      const keys = [o.toKeys(answer)].flat();
      return (
        <div className="tiles small">
          {choicesOf(q, useLabels(), order)
            .filter((c) => keys.includes(c.key))
            .map((c) => (
              <ChoiceTile key={c.key} choice={c} selected />
            ))}
        </div>
      );
    },
    Result: function Result({ q, solution }) {
      const correct = solution.kind === 'choice' ? solution.correct : [];
      return (
        <div className="tiles small">
          {choicesOf(q, useLabels())
            .filter((c) => correct.includes(c.key))
            .map((c) => (
              <ChoiceTile key={c.key} choice={c} correct />
            ))}
        </div>
      );
    },
    Board: ChoiceBoard,
  };
}

// ------------------------------------------------------------------ number

const sepOf = (lang: Lang) => (1.5).toLocaleString(lang).charAt(1);

/** Locale digits; grouping only from 5 digits up, so years read "1969", not "1,969". */
export function formatNumber(n: number, decimals: number, lang: Lang): string {
  return n.toLocaleString(lang, { maximumFractionDigits: decimals, useGrouping: Math.abs(n) >= 10_000 });
}

function useNum(q: PublicQuestion) {
  const { lang } = useLang();
  const decimals = q.number?.decimals ?? 0;
  const unit = q.number?.unit ? ` ${q.number.unit}` : '';
  return (n: number) => `${formatNumber(n, decimals, lang)}${unit}`;
}

const MAX_DIGITS = 10;

function NumberInput({ q, disabled, send }: Parameters<TypeUi['Input']>[0]) {
  const t = useT();
  const { lang } = useLang();
  const n = q.number ?? { unit: '', decimals: 0, slider: null };
  const fmt = useNum(q);
  const mid = n.slider ? Math.round((n.slider.min + n.slider.max) / 2 / 10 ** -n.decimals) * 10 ** -n.decimals : 0;
  const [slid, setSlid] = useState(mid);
  const [text, setText] = useState('');
  const sep = sepOf(lang);

  const press = (k: string) =>
    setText((s) => {
      if (k === '⌫') return s.slice(0, -1);
      if (k === '−') return s.startsWith('-') ? s.slice(1) : `-${s}`;
      if (k === '.') return n.decimals === 0 || s.includes('.') ? s : `${s.replace(/^-?$/, (m) => `${m}0`)}.`;
      const [, frac = ''] = s.split('.');
      if (s.replace(/[-.]/g, '').length >= MAX_DIGITS || (s.includes('.') && frac.length >= n.decimals)) return s;
      return s === '0' ? k : s === '-0' ? `-${k}` : s + k;
    });
  const value = /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;

  // A key counts when its finger lifts, not on `click`: phones send no click
  // for a finger that lands while another is still down (typing with two
  // thumbs), and Safari can turn two quick taps into a zoom. A finger that
  // slid off, or started a scroll (the pointer is cancelled), types nothing.
  const held = useRef(new Map<number, string>());
  const tap = (k: string) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (disabled || e.button !== 0) return;
      // Another finger lands: the key still held is typed now, so digits keep the order they were pressed in.
      for (const key of held.current.values()) press(key);
      held.current.clear();
      held.current.set(e.pointerId, k);
    },
    onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      if (!held.current.delete(e.pointerId) || disabled || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
      press(k);
    },
    onPointerCancel: (e: PointerEvent<HTMLButtonElement>) => void held.current.delete(e.pointerId),
    onPointerLeave: (e: PointerEvent<HTMLButtonElement>) => void held.current.delete(e.pointerId),
    // Not from a pointer (Space on a focused key, a screen reader): `detail` counts pointer clicks.
    onClick: (e: MouseEvent<HTMLButtonElement>) => {
      if (e.detail === 0) press(k);
    },
  });

  // A physical keyboard works too (laptops, testing).
  useEffect(() => {
    if (n.slider) return;
    const onKey = (e: KeyboardEvent) => {
      if (disabled || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('⌫');
      else if (e.key === '-') press('−');
      else if (e.key === '.' || e.key === ',') press('.');
      else if (e.key === 'Enter' && value !== null) send(value);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (n.slider) {
    const step = 10 ** -n.decimals;
    return (
      <div className="number-input">
        <p className="hint center">{t('live_slide_number')}</p>
        <output className="number-display">{fmt(slid)}</output>
        <input
          className="number-slider"
          type="range"
          min={n.slider.min}
          max={n.slider.max}
          step={step}
          value={slid}
          disabled={disabled}
          onChange={(e) => setSlid(Number(e.target.value))}
          aria-label={t('live_slide_number')}
        />
        <div className="row-between hint">
          <span>{fmt(n.slider.min)}</span>
          <span>{fmt(n.slider.max)}</span>
        </div>
        <button className="primary big" disabled={disabled} onClick={() => send(slid)}>
          {t('live_submit')}
        </button>
      </div>
    );
  }
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '−', '0', n.decimals > 0 ? '.' : '⌫'];
  return (
    <div className="number-input">
      <p className="hint center">{t('live_type_number')}</p>
      <output className={`number-display ${text ? '' : 'empty'}`} aria-live="polite">
        {text ? text.replace('.', sep) : '0'}
        {n.unit && <span className="number-unit"> {n.unit}</span>}
      </output>
      <div className="keypad">
        {keys.map((k) => (
          <button key={k} type="button" className="key" disabled={disabled} {...tap(k)} aria-label={k === '⌫' ? t('live_backspace') : undefined}>
            {k === '.' ? sep : k}
          </button>
        ))}
        {n.decimals > 0 && (
          <button type="button" className="key wide" disabled={disabled} {...tap('⌫')} aria-label={t('live_backspace')}>
            ⌫
          </button>
        )}
      </div>
      <button className="primary big" disabled={disabled || value === null} onClick={() => value !== null && send(value)}>
        {t('live_submit')}
      </button>
    </div>
  );
}

function Histogram({ s, answer, fmt }: { s: NumberSummary; answer: number; fmt: (n: number) => string }) {
  // Guesses outside the range get a narrow bar of their own at each end (◂ / ▸).
  const bars = [...(s.below ? [{ key: 'below', label: '◂', count: s.below, hit: false }] : [])];
  for (const [i, b] of s.buckets.entries()) {
    const last = i === s.buckets.length - 1;
    bars.push({ key: String(i), label: '', count: b.count, hit: answer >= b.from && (answer < b.to || (last && answer <= b.to)) });
  }
  if (s.above) bars.push({ key: 'above', label: '▸', count: s.above, hit: false });
  const max = Math.max(1, ...bars.map((b) => b.count));
  const lo = s.buckets[0]?.from ?? answer;
  const hi = s.buckets[s.buckets.length - 1]?.to ?? answer;
  // Where the answer sits along the in-range bars (the outlier bars are narrower: 0.6 of a bar).
  const unit = 1 / (s.buckets.length + (s.below ? 0.6 : 0) + (s.above ? 0.6 : 0));
  const at = ((s.below ? 0.6 : 0) + (hi > lo ? ((answer - lo) / (hi - lo)) * s.buckets.length : s.buckets.length / 2)) * unit * 100;
  return (
    <figure className="histo" aria-hidden>
      <div className="histo-bars">
        {bars.map((b) => (
          <div key={b.key} className={`histo-bar ${b.hit ? 'hit' : ''} ${b.label ? 'out' : ''}`}>
            {b.count > 0 && (
              <span className="histo-n">
                {b.label === '◂' && '◂ '}
                {b.count}
                {b.label === '▸' && ' ▸'}
              </span>
            )}
            <span className="histo-fill" style={{ height: `${(b.count / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <figcaption className="histo-axis hint">
        <span>{fmt(lo)}</span>
        <span className="histo-target" style={{ left: `${Math.min(100, Math.max(0, at))}%` }}>
          🎯 {fmt(answer)}
        </span>
        <span>{fmt(hi)}</span>
      </figcaption>
    </figure>
  );
}

function NumberBoard({ q, reveal, peek, variant }: Parameters<TypeUi['Board']>[0]) {
  const t = useT();
  const fmt = useNum(q);
  const sol = (reveal?.solution ?? peek)?.kind === 'number' ? ((reveal?.solution ?? peek) as Extract<Solution, { kind: 'number' }>) : null;
  const s = reveal?.summary.kind === 'number' ? reveal.summary : null;
  if (!reveal || !s || !sol) {
    return (
      <div className={`number-board board-${variant}`}>
        <p className="number-ask">🔢 {t('live_number_board')}</p>
        {q.number?.slider && <p className="hint">{t('live_number_range', { min: fmt(q.number.slider.min), max: fmt(q.number.slider.max) })}</p>}
        {sol && <p className="number-peek">✓ {fmt(sol.value)}</p>}
      </div>
    );
  }
  const medals = ['🥇', '🥈', '🥉'];
  return (
    <div className={`number-board board-${variant}`}>
      <p className="number-answer">
        <span className="hint">{t('live_correct_was')}</span>
        <b>{fmt(sol.value)}</b>
        {sol.tolerance > 0 && <span className="hint">{t('live_within', { n: fmt(sol.tolerance) })}</span>}
      </p>
      {reveal.answered > 0 && <Histogram s={s} answer={sol.value} fmt={fmt} />}
      <div className="number-stats">
        {s.closest.length > 0 && (
          <ol className="closest">
            {s.closest.map((c, i) => (
              <li key={i}>
                <span>{medals[i]}</span>
                <span className="closest-name">{c.name || '—'}</span>
                <b>{fmt(c.value)}</b>
              </li>
            ))}
          </ol>
        )}
        <p className="hint">
          {s.median !== null && t('live_median', { n: fmt(s.median) })}
          {s.exact > 0 && <> · 🏹 {t('live_exact_n', { n: s.exact })}</>}
        </p>
      </div>
    </div>
  );
}

const numberUi: TypeUi = {
  Input: NumberInput,
  Locked: function Locked({ q, answer }) {
    const fmt = useNum(q);
    return typeof answer === 'number' ? <p className="number-display">{fmt(answer)}</p> : null;
  },
  Result: function Result({ q, solution, answer }) {
    const t = useT();
    const fmt = useNum(q);
    if (solution.kind !== 'number') return null;
    const off = typeof answer === 'number' ? Math.abs(answer - solution.value) : null;
    return (
      <div className="number-result">
        <p className="number-display">{fmt(solution.value)}</p>
        {typeof answer === 'number' && (
          <p className="hint">
            {t('live_you_said', { n: fmt(answer) })} · {off! < 1e-9 ? `🏹 ${t('live_spot_on')}` : t('live_off_by', { n: fmt(off!) })}
          </p>
        )}
      </div>
    );
  },
  Board: NumberBoard,
};

// ------------------------------------------------------------------- order

function OrderInput({ q, order, disabled, send }: Parameters<TypeUi['Input']>[0]) {
  const t = useT();
  const [seq, setSeq] = useState<string[]>([]);
  const items = choicesOf(q, useLabels(), order);
  // Tap adds the item next; tapping a numbered one takes it (only it) back out.
  const tap = (k: string) => setSeq((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));
  const done = items.length > 0 && seq.length === items.length;
  return (
    <>
      <p className="hint center">{t('live_order_hint')}</p>
      <div className={`tiles order-tiles ${items.some((c) => c.image) ? 'has-images' : ''}`}>
        {items.map((c) => {
          const at = seq.indexOf(c.key);
          return <ChoiceTile key={c.key} choice={c} badge={at >= 0 ? at + 1 : '·'} selected={at >= 0} disabled={disabled} onClick={() => tap(c.key)} />;
        })}
      </div>
      <div className="row-actions center-row">
        <button type="button" className="ghost" disabled={disabled || !seq.length} onClick={() => setSeq([])}>
          {t('live_clear')}
        </button>
        <button className="primary big" disabled={disabled || !done} onClick={() => send(seq)}>
          {t('live_submit')}
        </button>
      </div>
    </>
  );
}

/** Items in a given order, numbered, with an optional per-row extra (✓/✗, % right). */
function OrderList({ q, ids, extra, className = '' }: { q: PublicQuestion; ids: string[]; extra?: (id: string, i: number) => ReactNode; className?: string }) {
  const byKey = new Map(choicesOf(q, useLabels()).map((c) => [c.key, c]));
  return (
    <ol className={`order-list ${className}`}>
      {ids.map((id, i) => {
        const c = byKey.get(id);
        if (!c) return null;
        return (
          <li key={id} className={`opt-${c.colorIndex}`}>
            <span className="order-pos">{i + 1}</span>
            {c.image && <img className="order-img" src={mediaUrl(c.image)} alt="" />}
            <span className="order-text">{c.text}</span>
            {extra?.(id, i)}
          </li>
        );
      })}
    </ol>
  );
}

function OrderBoard({ q, reveal, peek, variant }: Parameters<TypeUi['Board']>[0]) {
  const t = useT();
  const items = choicesOf(q, useLabels());
  const solution = reveal?.solution.kind === 'order' ? reveal.solution : null;
  const s = reveal?.summary.kind === 'order' ? reveal.summary : null;
  if (!solution || !s || !reveal) {
    // While open: the items as players see them; the host's peek numbers them.
    const right = peek?.kind === 'order' ? peek.order : null;
    return (
      <div className={`order-board board-${variant}`}>
        <p className="hint">↕ {t('live_order_board')}</p>
        <div className={`tiles ${items.some((c) => c.image) ? 'has-images' : ''} ${variant === 'present' && items.length > 4 ? 'many' : ''}`} style={{ '--n': items.length } as CSSProperties}>
          {items.map((c) => (
            <ChoiceTile key={c.key} choice={c} badge={right ? right.indexOf(c.key) + 1 : undefined} />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className={`order-board board-${variant}`}>
      <p className="hint">{t('live_right_order')}</p>
      <OrderList
        q={q}
        ids={solution.order}
        className="with-bars"
        extra={(_, i) => (
          <span className="order-right">
            <span className="opt-bar">
              <span style={{ width: `${pct(s.positions[i] ?? 0, reveal.answered)}%` }} />
            </span>
            <span className="opt-count">{t('live_position_right', { pct: pct(s.positions[i] ?? 0, reveal.answered) })}</span>
          </span>
        )}
      />
      <p className="hint">🏆 {t('live_perfect_n', { n: s.perfect })}</p>
    </div>
  );
}

const asIds = (a: Answer | null): string[] | null => (Array.isArray(a) && a.every((x) => typeof x === 'string') ? (a as string[]) : null);

const orderUi: TypeUi = {
  Input: OrderInput,
  Locked: ({ q, answer }) => {
    const ids = asIds(answer);
    return ids ? <OrderList q={q} ids={ids} /> : null;
  },
  Result: ({ q, solution, answer }) => {
    if (solution.kind !== 'order') return null;
    const mine = asIds(answer);
    return <OrderList q={q} ids={solution.order} extra={(id, i) => mine && <span className={`order-mark ${mine[i] === id ? 'ok' : 'bad'}`}>{mine[i] === id ? '✓' : '✗'}</span>} />;
  },
  Board: OrderBoard,
};

// ------------------------------------------------------------------- match

type Link = [string, string];
const LETTERS = 'ABCDEFGH';
const sideLabel = (o: PublicOption) => o.text || (o.image ? '🖼' : '—');

function MatchSideView({ o }: { o: PublicOption }) {
  return (
    <>
      {o.image && <img className="match-img" src={mediaUrl(o.image)} alt="" />}
      {o.text && <span className="match-text">{o.text}</span>}
    </>
  );
}

/**
 * The two columns. Left items carry a letter and a colour; a right item takes
 * the letter and colour of the left one it's linked to.
 */
function MatchColumns({
  q,
  links,
  selected,
  onTap,
  disabled,
}: {
  q: PublicQuestion;
  links: Map<string, string>;
  selected?: { side: 'l' | 'r'; id: string } | null;
  onTap?: (side: 'l' | 'r', id: string) => void;
  disabled?: boolean;
}) {
  const left = q.match?.left ?? [];
  const right = q.match?.right ?? [];
  const leftIndex = new Map(left.map((o, i) => [o.id, i]));
  const leftOf = new Map([...links].map(([l, r]) => [r, l]));
  const tile = (side: 'l' | 'r', o: PublicOption, i: number | undefined) => {
    const linked = side === 'l' ? links.has(o.id) : leftOf.has(o.id);
    const cls = `tile match-tile opt-${i ?? 'none'} ${linked ? 'linked' : 'unlinked'} ${selected?.side === side && selected.id === o.id ? 'selected' : ''}`;
    const content = (
      <>
        <span className="tile-badge">{i === undefined ? '·' : LETTERS[i]}</span>
        <MatchSideView o={o} />
      </>
    );
    return onTap ? (
      <button key={o.id} type="button" className={cls} disabled={disabled} onClick={() => onTap(side, o.id)} aria-pressed={selected?.id === o.id}>
        {content}
      </button>
    ) : (
      <div key={o.id} className={cls}>
        {content}
      </div>
    );
  };
  return (
    <div className="match-cols">
      <div className="match-col">{left.map((o, i) => tile('l', o, i))}</div>
      <div className="match-col">{right.map((o) => tile('r', o, leftOf.has(o.id) ? leftIndex.get(leftOf.get(o.id)!) : undefined))}</div>
    </div>
  );
}

function MatchInput({ q, disabled, send }: Parameters<TypeUi['Input']>[0]) {
  const t = useT();
  const [links, setLinks] = useState<Map<string, string>>(new Map());
  const [sel, setSel] = useState<{ side: 'l' | 'r'; id: string } | null>(null);
  const n = q.match?.left.length ?? 0;
  const tap = (side: 'l' | 'r', id: string) => {
    const next = new Map(links);
    // Tapping a linked item takes its link back and picks it up again.
    const partner = side === 'l' ? next.get(id) : [...next].find(([, r]) => r === id)?.[0];
    if (partner !== undefined) {
      next.delete(side === 'l' ? id : partner);
      setLinks(next);
      setSel({ side, id });
      return;
    }
    if (!sel || sel.side === side) return setSel(sel?.id === id ? null : { side, id });
    const [l, r] = side === 'l' ? [id, sel.id] : [sel.id, id];
    next.set(l, r);
    setLinks(next);
    setSel(null);
  };
  return (
    <>
      <p className="hint center">{t('live_match_hint')}</p>
      <MatchColumns q={q} links={links} selected={sel} onTap={tap} disabled={disabled} />
      <div className="row-actions center-row">
        <button
          type="button"
          className="ghost"
          disabled={disabled || !links.size}
          onClick={() => {
            setLinks(new Map());
            setSel(null);
          }}
        >
          {t('live_clear')}
        </button>
        <button className="primary big" disabled={disabled || !n || links.size !== n} onClick={() => send([...links] as Link[])}>
          {t('live_submit')}
        </button>
      </div>
    </>
  );
}

/** Pairs as rows: left ⇄ right, with an optional per-row extra (✓/✗, % right). */
function MatchList({ q, links, extra, className = '' }: { q: PublicQuestion; links: Link[]; extra?: (l: string, i: number) => ReactNode; className?: string }) {
  const left = q.match?.left ?? [];
  const right = new Map((q.match?.right ?? []).map((o) => [o.id, o]));
  const leftIndex = new Map(left.map((o, i) => [o.id, i]));
  return (
    <ul className={`match-list ${className}`}>
      {links.map(([l, r], i) => {
        const a = left[leftIndex.get(l) ?? -1];
        const b = right.get(r);
        if (!a || !b) return null;
        return (
          <li key={l} className={`opt-${leftIndex.get(l)}`}>
            <span className="match-pair">
              <span className="match-cell">
                <MatchSideView o={a} />
              </span>
              <span className="match-arrow" aria-hidden>
                ⇄
              </span>
              <span className="match-cell">
                <MatchSideView o={b} />
              </span>
            </span>
            {extra?.(l, i)}
          </li>
        );
      })}
    </ul>
  );
}

const asLinks = (a: Answer | null): Link[] | null => (Array.isArray(a) && a.every((x) => Array.isArray(x)) ? (a as Link[]) : null);

function MatchBoard({ q, reveal, peek, variant }: Parameters<TypeUi['Board']>[0]) {
  const t = useT();
  const solution = reveal?.solution.kind === 'match' ? reveal.solution : null;
  const s = reveal?.summary.kind === 'match' ? reveal.summary : null;
  if (!solution || !s || !reveal) {
    // While open: both columns as players see them; the host's peek links them.
    const right = peek?.kind === 'match' ? new Map(peek.pairs) : new Map<string, string>();
    return (
      <div className={`match-board board-${variant}`}>
        <p className="hint">⇄ {t('live_match_board')}</p>
        <MatchColumns q={q} links={right} />
      </div>
    );
  }
  return (
    <div className={`match-board board-${variant}`}>
      <p className="hint">{t('live_right_pairs')}</p>
      <MatchList
        q={q}
        links={solution.pairs}
        className="with-bars"
        extra={(_, i) => (
          <span className="order-right">
            <span className="opt-bar">
              <span style={{ width: `${pct(s.pairs[i] ?? 0, reveal.answered)}%` }} />
            </span>
            <span className="opt-count">{t('live_position_right', { pct: pct(s.pairs[i] ?? 0, reveal.answered) })}</span>
          </span>
        )}
      />
      <p className="hint">🏆 {t('live_all_pairs_n', { n: s.perfect })}</p>
    </div>
  );
}

const matchUi: TypeUi = {
  Input: MatchInput,
  Locked: ({ q, answer }) => {
    const links = asLinks(answer);
    // In the left column's order, as the player saw it.
    const order = new Map((q.match?.left ?? []).map((o, i) => [o.id, i]));
    return links ? <MatchList q={q} links={[...links].sort((a, b) => (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0))} /> : null;
  },
  Result: ({ q, solution, answer }) => {
    if (solution.kind !== 'match') return null;
    const mine = asLinks(answer);
    const linked = mine ? new Map(mine) : null;
    return (
      <MatchList
        q={q}
        links={solution.pairs}
        extra={(l, i) => linked && <span className={`order-mark ${linked.get(l) === solution.pairs[i][1] ? 'ok' : 'bad'}`}>{linked.get(l) === solution.pairs[i][1] ? '✓' : '✗'}</span>}
      />
    );
  },
  Board: MatchBoard,
};

// --------------------------------------------------------------------- pin

const ZOOMS = [1, 2, 3];
const isPoint = (a: Answer | null): a is Point => !!a && typeof a === 'object' && !Array.isArray(a) && 'x' in a;
const aspectOf = (q: PublicQuestion) => q.pin?.aspect ?? 1;
const ringsOf = (target: Point, radius: number): Ring[] => [{ at: target, r: radius, kind: 'full' }];

function PinInput({ q, disabled, send }: Parameters<TypeUi['Input']>[0]) {
  const t = useT();
  const [pin, setPin] = useState<Point | null>(null);
  const [zoom, setZoom] = useState(1);
  const wrap = useRef<HTMLDivElement>(null);
  // Zooming keeps the pin (or the middle) in view.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const at = pin ?? { x: 0.5, y: 0.5 };
    el.scrollLeft = at.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = at.y * el.scrollHeight - el.clientHeight / 2;
  }, [zoom]);
  if (!q.image) return null;
  return (
    <div className="pin-input">
      <p className="hint center">{t('live_pin_hint')}</p>
      <div className={`pin-zoom ${zoom > 1 ? 'zoomed' : ''}`} ref={wrap}>
        <PinCanvas image={q.image} aspect={aspectOf(q)} mine={pin} zoom={zoom} onPick={disabled ? undefined : setPin} />
      </div>
      <div className="row-actions center-row">
        <span className="zoom-buttons" role="group" aria-label={t('live_zoom')}>
          {ZOOMS.map((z) => (
            <button key={z} type="button" className={`ghost small ${zoom === z ? 'active' : ''}`} aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {z === 1 ? '🔍' : `${z}×`}
            </button>
          ))}
        </span>
        <button className="primary big" disabled={disabled || !pin} onClick={() => pin && send(pin)}>
          📍 {t('live_drop_pin')}
        </button>
      </div>
    </div>
  );
}

function PinBoard({ q, reveal, peek, variant }: Parameters<TypeUi['Board']>[0]) {
  const t = useT();
  const solution = reveal?.solution.kind === 'pin' ? reveal.solution : null;
  const s = reveal?.summary.kind === 'pin' ? reveal.summary : null;
  if (!q.image) return null;
  if (!solution || !s || !reveal) {
    const sol = peek?.kind === 'pin' ? peek : null;
    return (
      <div className={`pin-board board-${variant}`}>
        <p className="hint">📍 {t('live_pin_board')}</p>
        <PinCanvas image={q.image} aspect={aspectOf(q)} target={sol?.target} rings={sol ? ringsOf(sol.target, sol.radius) : []} />
      </div>
    );
  }
  const medals = ['🥇', '🥈', '🥉'];
  return (
    <div className={`pin-board board-${variant}`}>
      <PinCanvas image={q.image} aspect={aspectOf(q)} target={solution.target} rings={ringsOf(solution.target, solution.radius)} pins={s.pins} heat={variant !== 'report' || s.pins.length > 8} />
      <div className="number-stats">
        {s.closest.length > 0 && (
          <ol className="closest">
            {s.closest.map((c, i) => (
              <li key={i}>
                <span>{medals[i]}</span>
                <span className="closest-name">{c.name || '—'}</span>
              </li>
            ))}
          </ol>
        )}
        <p className="hint">🎯 {t('live_pins_inside', { n: s.inside, total: reveal.answered })}</p>
      </div>
    </div>
  );
}

const pinUi: TypeUi = {
  Input: PinInput,
  Locked: ({ q, answer }) => (q.image && isPoint(answer) ? <PinCanvas image={q.image} aspect={aspectOf(q)} mine={answer} /> : null),
  Result: ({ q, solution, answer }) => {
    if (solution.kind !== 'pin' || !q.image) return null;
    return <PinCanvas image={q.image} aspect={aspectOf(q)} target={solution.target} rings={ringsOf(solution.target, solution.radius)} mine={isPoint(answer) ? answer : null} />;
  },
  Board: PinBoard,
};

// ------------------------------------------------------------------- catch

const isCatch = (a: Answer | null): a is CatchAnswer => !!a && typeof a === 'object' && !Array.isArray(a) && 'coins' in a;
const catchSettings = (q: PublicQuestion) => ({ timeLimitSec: q.timeLimitSec, coins: q.catch?.coins ?? 0, mines: q.catch?.mines ?? 0, speed: q.catch?.speed ?? 'normal' });
/** The live game's clock for the mini game: it starts a moment after the question opens. */
const liveCatchClock = ({ clock }: LivePlay): CatchClock => ({
  startAt: clock.phase === 'open' && clock.openedAt !== null ? clock.openedAt + CATCH_START_MS : null,
  pausedAt: clock.pausedAt,
  now: serverNow,
});

function CatchInput({ q, send, live }: Parameters<TypeUi['Input']>[0]) {
  const t = useT();
  if (!q.catch || !live.seed) return <p className="muted center">{t('loading')}</p>;
  return <CatchField settings={catchSettings(q)} goal={q.catch.goal} seed={live.seed} clock={liveCatchClock(live)} play={{ onEnd: send, storageKey: `dq.catch.${live.seed}` }} />;
}

function CatchOutcome({ a, goal }: { a: CatchAnswer; goal: number }) {
  const t = useT();
  return (
    <div className="catch-outcome">
      <p className="catch-outcome-icon" aria-hidden>
        {a.mine ? '💥' : '⏱'}
      </p>
      <p className="big-number">🪙 {a.coins}</p>
      <p className="hint">{t(a.coins >= goal ? 'catch_goal_reached' : 'catch_goal', { n: goal })}</p>
    </div>
  );
}

function CatchBoard({ q, reveal, variant, live }: Parameters<TypeUi['Board']>[0]) {
  const t = useT();
  const s = reveal?.summary.kind === 'catch' ? reveal.summary : null;
  if (!s || !reveal) {
    // While open: the same rain the phones play, without a bucket.
    return (
      <div className={`catch-board board-${variant}`}>
        <p className="hint">🪣 {t('live_catch_board', { n: q.catch?.goal ?? 0 })}</p>
        {live?.seed && q.catch && variant !== 'report' && <CatchField settings={catchSettings(q)} goal={q.catch.goal} seed={live.seed} clock={liveCatchClock(live)} />}
      </div>
    );
  }
  const most = Math.max(1, ...s.bars);
  const medals = ['🥇', '🥈', '🥉'];
  return (
    <div className={`catch-board board-${variant}`}>
      <div className="catch-bars" role="img" aria-label={t('catch_chart')}>
        {s.bars.map((n, i) => {
          const from = i * s.width;
          const to = Math.min(s.coins, from + s.width - 1);
          return (
            <div key={i} className={`catch-bar ${from >= s.goal ? 'goal' : ''}`}>
              <span className="catch-bar-count">{n || ''}</span>
              <span className="catch-bar-fill" style={{ height: `${(100 * n) / most}%` }} />
              <span className="catch-bar-label">{from === to ? from : `${from}–${to}`}</span>
            </div>
          );
        })}
      </div>
      <div className="number-stats">
        {s.best.length > 0 && (
          <ol className="closest">
            {s.best.map((b, i) => (
              <li key={i}>
                <span>{medals[i]}</span>
                <span className="closest-name">{b.name || '—'}</span>
                <span>
                  🪙 {b.coins}
                  {b.mine ? ' 💥' : ''}
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="hint">
          🎯 {t('catch_reached_n', { n: s.reached, total: reveal.answered, goal: s.goal })} · 💥 {t('catch_exploded_n', { n: s.exploded })}
        </p>
      </div>
    </div>
  );
}

const catchUi: TypeUi = {
  noCorrect: true,
  Input: CatchInput,
  Locked: ({ q, answer }) => (isCatch(answer) ? <CatchOutcome a={answer} goal={q.catch?.goal ?? 0} /> : null),
  Result: function Result({ solution, answer }) {
    const t = useT();
    if (solution.kind !== 'catch') return null;
    return isCatch(answer) ? <CatchOutcome a={answer} goal={solution.goal} /> : <p className="hint">{t('catch_goal', { n: solution.goal })}</p>;
  },
  Board: CatchBoard,
};

// ---------------------------------------------------------------- registry

export const TYPE_UIS: Record<QuestionType, TypeUi> = {
  true_false: choiceUi({ toAnswer: (k) => k[0] === 'true', toKeys: (a) => [String(a)] }),
  single: choiceUi({ toAnswer: (k) => k[0], toKeys: (a) => [a as string] }),
  multi: choiceUi({ multi: true, toAnswer: (k) => k, toKeys: (a) => a as string[] }),
  number: numberUi,
  order: orderUi,
  match: matchUi,
  pin: pinUi,
  catch: catchUi,
  clock: clockUi,
  cashout: cashoutUi,
  odd: oddUi,
  echo: echoUi,
  buzz: buzzUi,
  price: priceUi,
  bomb: bombUi,
  dart: dartUi,
};

const ui = (q: PublicQuestion) => TYPE_UIS[q.type as QuestionType] ?? TYPE_UIS.single;

/** Whether a question header should show the question's image (not when the type draws it: `ownsImage` in the shared registry). */
export const headerShowsImage = (q: PublicQuestion) => !ownsImage(q.type);

/** The phone's heading once answered (an i18n key). */
export const lockedTitle = (q: PublicQuestion) => ui(q).lockedTitle ?? 'live_locked_in';
/** Whether the reveal names a right answer for this question. */
export const showsCorrect = (q: PublicQuestion) => !ui(q).noCorrect;

export const AnswerInput = (p: Parameters<TypeUi['Input']>[0]) => {
  const C = ui(p.q).Input;
  return <C {...p} />;
};
export const LockedAnswer = (p: Parameters<TypeUi['Locked']>[0]) => {
  const C = ui(p.q).Locked;
  return <C {...p} />;
};
export const MyResult = (p: Parameters<TypeUi['Result']>[0]) => {
  const C = ui(p.q).Result;
  return <C {...p} />;
};
export const AnswerBoard = (p: Parameters<TypeUi['Board']>[0]) => {
  const C = ui(p.q).Board;
  return <C {...p} />;
};
