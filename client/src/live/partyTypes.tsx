import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ECHO_BUTTONS, echoPress, echoSequence, echoView, type EchoPress, type EchoSpeed } from '../../../shared/echoGame';
import type { RevealClock } from '../../../shared/reveal';
import { SEAT_COLOURS } from '../../../shared/controllers';
import type { BombInfo, DartInfo, PlayerTag } from '../../../shared/protocol';
import { DART_BETS, bombPick, buzzPick, oddWinners, potShare, priceAt, priceShare, type Answer, type PublicQuestion, type Solution } from '../../../shared/questionTypes';
import { useLang, useT } from '../i18n';
import { OPTION_SHAPES } from '../questionTypes';
import { serverNow } from '../socket';
import { ChoiceTile, Countdown, Won, choicesOf } from './components';
import { ChoiceBoard, ChoiceInput, formatNumber, type LivePlay, type RevealData, type TypeUi } from './types';

// The live UIs of the party types (registered in TYPE_UIS, types.tsx): Stop
// the clock, Cash out, The price is right, Odd one out, Echo, Buzz in, Pass the bomb and Poisonous dart. Their rules are in
// shared/questionTypes/<type>.ts; the server times every press.

const MEDALS = ['🥇', '🥈', '🥉'];
const secs = (ms: number, digits = 2) => (ms / 1000).toFixed(digits);
const obj = (a: Answer | null): Record<string, unknown> | null => (a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, unknown>) : null);
const msOf = (a: Answer | null): number | null => (typeof obj(a)?.ms === 'number' ? (obj(a)!.ms as number) : null);
const noLabels = { trueLabel: '', falseLabel: '' };

/** Ms since the question opened, redrawn every `every` ms while the clock runs. */
function useElapsed(clock: RevealClock | undefined, every = 50): number {
  const running = !!clock && clock.phase === 'open' && clock.openedAt !== null && clock.pausedAt === null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const h = setInterval(() => tick((n) => n + 1), every);
    return () => clearInterval(h);
  }, [running, every]);
  if (!clock || clock.openedAt === null) return 0;
  return Math.max(0, (clock.pausedAt ?? serverNow()) - clock.openedAt);
}

/** A bar chart (the catch chart's look). */
function Bars({ bars, label }: { bars: { n: number; label: string; hot?: boolean }[]; label: string }) {
  const most = Math.max(1, ...bars.map((b) => b.n));
  return (
    <div className="catch-bars" role="img" aria-label={label}>
      {bars.map((b, i) => (
        <div key={i} className={`catch-bar ${b.hot ? 'goal' : ''}`}>
          <span className="catch-bar-count">{b.n || ''}</span>
          <span className="catch-bar-fill" style={{ height: `${(100 * b.n) / most}%` }} />
          <span className="catch-bar-label">{b.label}</span>
        </div>
      ))}
    </div>
  );
}

/** The top players at the reveal. */
function Medals({ rows }: { rows: { name: string; value: string }[] }) {
  if (!rows.length) return null;
  return (
    <ol className="closest">
      {rows.map((r, i) => (
        <li key={i}>
          <span>{MEDALS[i]}</span>
          <span className="closest-name">{r.name || '—'}</span>
          <span>{r.value}</span>
        </li>
      ))}
    </ol>
  );
}

/** A big round button (Stop, Cash out, Buzz). */
function BigPress({ label, onPress, disabled, className = '' }: { label: string; onPress: () => void; disabled?: boolean; className?: string }) {
  return (
    <button type="button" className={`big-press ${className}`} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  );
}

// ---------------------------------------------------------- Stop the clock

/** The clock counting up, until it hides (`shownSec`); then players count in their heads. */
function ClockFace({ q, clock, big }: { q: PublicQuestion; clock?: RevealClock; big?: boolean }) {
  const t = useT();
  const ms = useElapsed(clock);
  const c = q.clock;
  if (!c) return null;
  const shown = ms < c.shownSec * 1000;
  return (
    <div className={`clock-face ${big ? 'big' : ''}`}>
      <p className="hint">🎯 {t('clock_target', { n: c.targetSec })}</p>
      <p className={`clock-time ${shown ? '' : 'hidden'}`} aria-live="off">
        {shown ? secs(ms, 1) : '?.?'}
      </p>
      {!shown && <p className="hint">🙈 {t('clock_count_now')}</p>}
    </div>
  );
}

export const clockUi: TypeUi = {
  lockedTitle: 'clock_stopped',
  Input: function Input({ q, disabled, send, live }) {
    const t = useT();
    return (
      <div className="party-input">
        <ClockFace q={q} clock={live.clock} />
        <BigPress label={`⏱ ${t('clock_stop')}`} disabled={disabled} onPress={() => send({ ms: 0 })} />
      </div>
    );
  },
  Locked: function Locked() {
    const t = useT();
    return <p className="hint">⏱ {t('clock_wait_reveal')}</p>;
  },
  Result: function Result({ solution, answer }) {
    const t = useT();
    if (solution.kind !== 'clock') return null;
    const ms = msOf(answer);
    const d = ms === null ? 0 : ms - solution.targetMs;
    return (
      <div className="party-result">
        <p className="big-number">{secs(solution.targetMs, 0)} s</p>
        {ms !== null && (
          <p className="hint">
            {t('clock_you', { s: secs(ms) })} · {Math.abs(d) <= 100 ? t('clock_spot_on') : t(d < 0 ? 'clock_early' : 'clock_late', { s: secs(Math.abs(d)) })}
          </p>
        )}
      </div>
    );
  },
  Board: function Board({ q, reveal, variant, live }) {
    const t = useT();
    const s = reveal?.summary.kind === 'clock' ? reveal.summary : null;
    if (!s) return variant === 'report' ? null : <ClockFace q={q} clock={live?.clock} big={variant === 'present'} />;
    const width = (2 * s.marginMs) / s.bars.length;
    const label = (i: number) => {
      const from = -s.marginMs + i * width;
      return `${from >= 0 ? '+' : ''}${secs(from, 1)}`;
    };
    return (
      <div className="party-board">
        <p className="hint">🎯 {t('clock_target', { n: secs(s.targetMs, 0) })}</p>
        <Bars label={t('clock_chart')} bars={s.bars.map((n, i) => ({ n, label: label(i), hot: Math.abs(-s.marginMs + (i + 0.5) * width) <= width / 2 }))} />
        <p className="hint">
          ⏪ {t('clock_early_n', { n: s.early })} · ⏩ {t('clock_late_n', { n: s.late })}
          {s.exact > 0 && ` · 🎯 ${t('clock_exact_n', { n: s.exact })}`}
        </p>
        <Medals rows={s.closest.map((c) => ({ name: c.name, value: `${secs(c.ms)} s` }))} />
      </div>
    );
  },
};

// ---------------------------------------------------------------- Cash out

/** The pot climbing (it crashes when the question ends: only the server knows when). */
function Pot({ q, clock, big }: { q: PublicQuestion; clock?: RevealClock; big?: boolean }) {
  const ms = useElapsed(clock);
  const share = potShare(q.timeLimitSec * 1000, ms);
  return (
    <div className={`cash-pot ${big ? 'big' : ''}`} style={{ '--pot': share } as CSSProperties}>
      <span className="cash-pot-value">💰 {Math.round(q.points * share)}</span>
    </div>
  );
}

const cashPoints = (q: PublicQuestion, ms: number) => Math.round(q.points * potShare(q.timeLimitSec * 1000, ms));

export const cashoutUi: TypeUi = {
  lockedTitle: 'cash_banked_title',
  noCorrect: true,
  Input: function Input({ q, disabled, send, live }) {
    const t = useT();
    return (
      <div className="party-input">
        <Pot q={q} clock={live.clock} />
        <p className="hint">{t('cash_hint')}</p>
        <BigPress label={`💸 ${t('cash_out')}`} className="cash" disabled={disabled} onPress={() => send({ ms: 0 })} />
      </div>
    );
  },
  Locked: function Locked({ q, answer }) {
    const t = useT();
    const ms = msOf(answer);
    return ms === null ? null : <p className="big-number">{t('cash_banked', { n: cashPoints(q, ms) })}</p>;
  },
  Result: function Result({ q, answer, summary }) {
    const t = useT();
    const ms = msOf(answer);
    const crash = summary?.kind === 'cashout' ? summary.crashMs : null;
    return (
      <div className="party-result">
        {crash !== null && <p className="big-number">💥 {t('cash_crashed_at', { s: secs(crash, 1) })}</p>}
        <p className="hint">{ms === null ? t('cash_too_late') : t('cash_you_banked', { n: cashPoints(q, ms), s: secs(ms, 1) })}</p>
      </div>
    );
  },
  Board: function Board({ q, reveal, variant, live }) {
    const t = useT();
    const s = reveal?.summary.kind === 'cashout' ? reveal.summary : null;
    if (!s) return variant === 'report' ? null : <Pot q={q} clock={live?.clock} big={variant === 'present'} />;
    const slice = s.limitMs / s.bars.length;
    return (
      <div className="party-board">
        {s.crashMs !== null && <p className="big-number">💥 {t('cash_crashed_at', { s: secs(s.crashMs, 1) })}</p>}
        <Bars
          label={t('cash_chart')}
          bars={s.bars.map((n, i) => ({ n, label: `${secs(i * slice, 0)}s`, hot: s.crashMs !== null && s.crashMs >= i * slice && s.crashMs < (i + 1) * slice }))}
        />
        <Medals rows={s.bravest.map((b) => ({ name: b.name, value: `💰 ${cashPoints(q, b.ms)}` }))} />
      </div>
    );
  },
};

// ------------------------------------------------------ The price is right

/** An amount as this question shows it ("12,400 €"; always with its cents, so the counter doesn't jump about). */
function useAmount(q: PublicQuestion) {
  const { lang } = useLang();
  const { decimals = 0, unit = '' } = q.price ?? {};
  return (n: number, withUnit = true) => {
    const text = decimals ? n.toLocaleString(lang, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: n >= 10_000 }) : formatNumber(n, 0, lang);
    return `${text}${unit && withUnit ? ` ${unit}` : ''}`;
  };
}

/** Rooms up to this size get a padlock per player; bigger ones just the flash (the count is on screen anyway). */
const LOCKS_SHOWN = 12;

/** The counter climbing, and a flash and a padlock whenever someone locks in (never who). */
function Counter({ q, live, big }: { q: PublicQuestion; live?: LivePlay; big?: boolean }) {
  const t = useT();
  const fmt = useAmount(q);
  const ms = useElapsed(live?.clock);
  if (!q.price) return null;
  const { n, total } = live?.locks ?? { n: 0, total: 0 };
  return (
    <div className={`price ${big ? 'big' : ''}`}>
      <p className="price-value" aria-live="off">
        {/* A new element per lock-in, so the flash plays again. */}
        {n > 0 && <span key={n} className="price-flash" aria-hidden />}
        {fmt(priceAt(q.price, q.timeLimitSec * 1000, ms), false)}
        {q.price.unit && <small>{q.price.unit}</small>}
      </p>
      {total > 0 && total <= LOCKS_SHOWN && (
        <p className="price-locks" role="img" aria-label={t('live_answered_count', { n, total })}>
          {Array.from({ length: total }, (_, i) => (
            <span key={`${i}${i < n}`} className={i < n ? 'on' : ''}>
              {i < n ? '🔒' : '·'}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

const valueOf = (a: Answer | null): number | null => (typeof obj(a)?.value === 'number' ? (obj(a)!.value as number) : null);
const placeText = (place: number) => MEDALS[place - 1] ?? `${place}.`;

export const priceUi: TypeUi = {
  lockedTitle: 'price_locked_title',
  Input: function Input({ q, disabled, send, live }) {
    const t = useT();
    return (
      <div className="party-input">
        <Counter q={q} live={live} />
        <p className="hint">{t('price_hint')}</p>
        <BigPress label={`🔒 ${t('price_lock')}`} disabled={disabled} onPress={() => send({ value: 0 })} />
      </div>
    );
  },
  Locked: function Locked({ q, answer }) {
    const fmt = useAmount(q);
    const v = valueOf(answer);
    return v === null ? null : <p className="big-number">{fmt(v)}</p>;
  },
  Result: function Result({ q, solution, answer }) {
    const t = useT();
    const fmt = useAmount(q);
    if (solution.kind !== 'price') return null;
    const v = valueOf(answer);
    const place = Number(obj(answer)?.place ?? 0);
    return (
      <div className="party-result">
        <p className="big-number">{fmt(solution.value)}</p>
        {v !== null && (
          <p className="hint">
            {t('price_you', { v: fmt(v) })} · {place ? t('price_place', { n: place }) : `💥 ${t('price_over')}`}
          </p>
        )}
      </div>
    );
  },
  Board: function Board({ q, reveal, peek, variant, live }) {
    const t = useT();
    const fmt = useAmount(q);
    const s = reveal?.summary.kind === 'price' ? reveal.summary : null;
    if (!s || reveal?.solution.kind !== 'price') {
      if (variant === 'report') return null;
      return (
        <>
          <Counter q={q} live={live} big={variant === 'present'} />
          {peek?.kind === 'price' && <p className="big-number center">💡 {fmt(peek.value)}</p>}
        </>
      );
    }
    return (
      <div className="party-board">
        <p className="price-answer">{fmt(reveal.solution.value)}</p>
        {s.rows.length ? (
          <ol className="closest price-rows">
            {s.rows.map((r, i) => (
              <li key={i} className={r.place ? '' : 'over'}>
                <span className="price-place">{r.place ? placeText(r.place) : '💥'}</span>
                <span className="closest-name">{r.name || '—'}</span>
                <span>{fmt(r.value)}</span>
                <b className="price-points">{!r.place ? t('price_over') : priceShare(r.place) > 0 ? <Won base={Math.round(q.points * priceShare(r.place))} pct={r.pct} /> : '+0'}</b>
              </li>
            ))}
          </ol>
        ) : (
          <p className="hint">{t('price_nobody')}</p>
        )}
      </div>
    );
  },
};

// ------------------------------------------------------------- Odd one out

/** The reveal as a choice reveal: the least-picked options are the "right" ones. */
function asChoiceReveal(reveal: RevealData | null): RevealData | null {
  if (!reveal || reveal.summary.kind !== 'choice') return reveal;
  return { ...reveal, solution: { kind: 'choice', correct: oddWinners(reveal.summary.counts) } };
}

export const oddUi: TypeUi = {
  noCorrect: true,
  Input: function Input(p) {
    const t = useT();
    return (
      <>
        <p className="hint center">🦄 {t('odd_hint')}</p>
        <ChoiceInput {...p} multi={false} toAnswer={(k) => k[0]} />
      </>
    );
  },
  Locked: function Locked({ q, answer, order }) {
    return (
      <div className="tiles small">
        {choicesOf(q, noLabels, order)
          .filter((c) => c.key === answer)
          .map((c) => (
            <ChoiceTile key={c.key} choice={c} selected />
          ))}
      </div>
    );
  },
  Result: function Result({ q, answer, summary }) {
    const t = useT();
    const counts = summary?.kind === 'choice' ? summary.counts : {};
    const winners = oddWinners(counts);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return (
      <div className="party-result">
        <p className="hint">{t('odd_least')}</p>
        <div className="tiles small">
          {choicesOf(q, noLabels)
            .filter((c) => winners.includes(c.key))
            .map((c) => (
              <ChoiceTile key={c.key} choice={c} correct count={counts[c.key] ?? 0} total={Math.max(1, total)} />
            ))}
        </div>
        {typeof answer === 'string' && <p className="hint">{(counts[answer] ?? 1) > 1 ? t('odd_you', { n: (counts[answer] ?? 1) - 1 }) : t('odd_only_you')}</p>}
      </div>
    );
  },
  Board: (p) => <ChoiceBoard {...p} reveal={asChoiceReveal(p.reveal)} peek={null} />,
};

// --------------------------------------------------------------------- Echo

/** The four buttons, lit by the sequence or a press (phones; the board's are for show). */
function EchoButtons({ lit, flash, onPress, disabled }: { lit: number | null; flash: number | null; onPress?: (b: number) => void; disabled?: boolean }) {
  return (
    <div className="echo-buttons">
      {Array.from({ length: ECHO_BUTTONS }, (_, i) => {
        const cls = `echo-button opt-${i} ${lit === i ? 'lit' : ''} ${flash === i ? 'flash' : ''}`;
        return onPress ? (
          <button key={i} type="button" className={cls} disabled={disabled} onPointerDown={() => onPress(i)} aria-label={OPTION_SHAPES[i]}>
            {OPTION_SHAPES[i]}
          </button>
        ) : (
          <span key={i} className={cls} aria-hidden>
            {OPTION_SHAPES[i]}
          </span>
        );
      })}
    </div>
  );
}

/** Seats send the answer this long before time is up (the same for phones). */
const ECHO_DUE_MS = 600;

function EchoGame({ q, seed, clock, disabled, onEnd }: { q: PublicQuestion; seed: string; clock: RevealClock; disabled: boolean; onEnd: (a: Answer) => void }) {
  const t = useT();
  const speed: EchoSpeed = q.echo?.speed ?? 'normal';
  const seq = useRef(echoSequence(seed)).current;
  const [presses, setPresses] = useState<EchoPress[]>([]);
  const sent = useRef(false);
  const ms = useElapsed(clock, 40);
  const v = echoView(seq, speed, presses, ms);
  const end = (ps: EchoPress[], rounds: number) => {
    if (sent.current) return;
    sent.current = true;
    onEnd({ rounds, presses: ps.map((p) => p.b) });
  };
  // Time's nearly up: send what there is.
  useEffect(() => {
    if (ms >= q.timeLimitSec * 1000 - ECHO_DUE_MS) end(presses, v.rounds);
  });
  const press = (b: number) => {
    const now = clock.openedAt === null ? 0 : Math.max(0, (clock.pausedAt ?? serverNow()) - clock.openedAt);
    const after = echoPress(seq, speed, presses, b, now);
    if (after.length === presses.length) return;
    setPresses(after);
    const w = echoView(seq, speed, after, now);
    if (w.stage === 'over' || w.stage === 'done') end(after, w.rounds);
  };
  const status = v.stage === 'show' ? 'echo_watch' : v.stage === 'input' ? 'echo_your_turn' : v.stage === 'over' ? 'echo_miss' : v.stage === 'done' ? 'echo_all' : v.rounds ? 'echo_nice' : 'echo_ready';
  return (
    <div className="party-input">
      <p className="hint">
        {t('echo_round', { n: v.round })} · {t(status)}
      </p>
      <EchoButtons lit={v.lit} flash={v.flash} disabled={disabled || v.stage !== 'input'} onPress={press} />
      <p className="hint">{t('echo_goal', { n: q.echo?.goal ?? 0 })}</p>
    </div>
  );
}

const roundsOf = (a: Answer | null): number | null => (typeof obj(a)?.rounds === 'number' ? (obj(a)!.rounds as number) : null);

export const echoUi: TypeUi = {
  lockedTitle: 'echo_done_title',
  noCorrect: true,
  Input: function Input({ q, disabled, send, live }) {
    const t = useT();
    if (!live.seed) return <p className="muted center">{t('loading')}</p>;
    return <EchoGame key={live.seed} q={q} seed={live.seed} clock={live.clock} disabled={disabled} onEnd={send} />;
  },
  Locked: function Locked({ answer }) {
    const t = useT();
    const n = roundsOf(answer);
    return n === null ? <p className="hint">🔁</p> : <p className="big-number">🔁 {t('echo_rounds', { n })}</p>;
  },
  Result: function Result({ solution, answer }) {
    const t = useT();
    const n = roundsOf(answer);
    const goal = solution.kind === 'echo' ? solution.goal : 0;
    return (
      <div className="party-result">
        {n !== null && <p className="big-number">🔁 {t('echo_rounds', { n })}</p>}
        <p className="hint">{n !== null && n >= goal ? t('echo_goal_reached', { n: goal }) : t('echo_goal', { n: goal })}</p>
      </div>
    );
  },
  Board: function Board({ q, reveal, variant }) {
    const t = useT();
    const s = reveal?.summary.kind === 'echo' ? reveal.summary : null;
    if (!s || !reveal) {
      if (variant === 'report') return null;
      return (
        <div className="party-board">
          <p className="hint">🔁 {t('live_echo_board', { n: q.echo?.goal ?? 0 })}</p>
          <EchoButtons lit={null} flash={null} />
        </div>
      );
    }
    return (
      <div className="party-board">
        <Bars label={t('echo_chart')} bars={s.bars.map((n, i) => ({ n, label: String(i), hot: i >= s.goal }))} />
        <p className="hint">🎯 {t('echo_reached_n', { n: s.reached, total: reveal.answered, goal: s.goal })}</p>
        <Medals rows={s.best.map((b) => ({ name: b.name, value: `🔁 ${b.rounds}` }))} />
      </div>
    );
  },
};

// ------------------------------------------------------------------ Buzz in

/** What a question read out by the host shows instead of its prompt. */
function AloudCall({ q }: { q: PublicQuestion }) {
  const t = useT();
  return (
    <>
      {q.buzz?.letter && <p className="buzz-letter">{q.buzz.letter}</p>}
      {q.buzz?.aloud && <p className="hint">👂 {t('buzz_listen')}</p>}
    </>
  );
}

/** Who has the turn, and how long they have (none: the host judges). */
function BuzzBanner({ q, live, mine }: { q: PublicQuestion; live?: LivePlay; mine?: boolean }) {
  const t = useT();
  const b = live?.buzz;
  if (!b) return null;
  return (
    <div className={`buzz-banner ${mine ? 'mine' : ''}`} role="status">
      <p className="buzz-who">🔔 {mine ? t('buzz_your_turn') : t('buzz_answering', { name: b.name || '—' })}</p>
      {b.endsAt !== null && <Countdown endsAt={b.endsAt} totalMs={(q.buzz?.answerSec ?? 5) * 1000} pausedAt={live?.pausedAt} />}
      {mine && q.buzz?.judged && <p className="hint">🎤 {t('buzz_say_it')}</p>}
    </div>
  );
}

/** The host's ✓ / ✗ for a spoken answer (keys ↑ / ↓ on the presenter). */
function JudgeButtons({ judge }: { judge: NonNullable<LivePlay['judge']> }) {
  const t = useT();
  return (
    <div className="judge">
      {judge.answer !== undefined && <p className="judge-answer">💡 {judge.answer}</p>}
      {judge.keys && <p className="hint">{t('buzz_judge_keys')}</p>}
      <div className="judge-buttons">
        <button type="button" className="judge-right" onClick={() => judge.onJudge(true)}>
          ✓ {t('buzz_right')}
        </button>
        <button type="button" className="judge-wrong" onClick={() => judge.onJudge(false)}>
          ✗ {t('buzz_wrong')}
        </button>
      </div>
    </div>
  );
}

/** A buzz reveal as a choice reveal (options): the counts and the right options. */
function buzzChoiceReveal(reveal: RevealData | null): RevealData | null {
  if (!reveal || reveal.solution.kind !== 'buzz' || reveal.summary.kind !== 'buzz') return null;
  return { ...reveal, solution: { kind: 'choice', correct: reveal.solution.correct }, summary: { kind: 'choice', counts: reveal.summary.counts } };
}

export const buzzUi: TypeUi = {
  lockedTitle: 'buzz_out_title',
  Input: function Input({ q, order, disabled, send, live }) {
    const t = useT();
    const b = live.buzz;
    if (!b)
      return (
        <div className="party-input">
          <AloudCall q={q} />
          <BigPress label={`🔔 ${t('buzz_press')}`} className="buzz" disabled={disabled || !live.buzzIn} onPress={() => live.buzzIn?.()} />
          <p className="hint">{t(q.buzz?.judged ? 'buzz_hint_say' : 'buzz_hint')}</p>
        </div>
      );
    const mine = b.playerId === live.me;
    return (
      <div className="party-input">
        <BuzzBanner q={q} live={live} mine={mine} />
        {mine && !q.buzz?.judged && (
          <div className="tiles">
            {choicesOf(q, noLabels, order).map((c) => (
              <ChoiceTile key={c.key} choice={c} disabled={disabled} onClick={() => send(buzzPick(c.key))} />
            ))}
          </div>
        )}
      </div>
    );
  },
  Locked: function Locked({ q, answer }) {
    const t = useT();
    const pick = obj(answer)?.pick;
    const text = q.options?.find((o) => o.id === pick)?.text;
    return <p className="hint">❌ {pick === undefined ? (q.buzz?.judged ? t('buzz_judged_wrong') : t('buzz_no_pick')) : text || '—'}</p>;
  },
  Result: function Result({ q, solution }) {
    const t = useT();
    if (solution.kind !== 'buzz') return null;
    if (solution.judged) return <p className="big-number">{solution.answer || '—'}</p>;
    return (
      <div className="tiles small">
        {choicesOf(q, noLabels)
          .filter((c) => solution.correct.includes(c.key))
          .map((c) => (
            <ChoiceTile key={c.key} choice={c} correct />
          ))}
        {!solution.correct.length && <p className="hint">{t('loading')}</p>}
      </div>
    );
  },
  Board: function Board({ q, reveal, peek, variant, live }) {
    const t = useT();
    const judged = !!q.buzz?.judged;
    const s = reveal?.summary.kind === 'buzz' ? reveal.summary : null;
    const sol: Solution | null = reveal?.solution ?? null;
    if (s && sol?.kind === 'buzz') {
      return (
        <div className="party-board">
          {judged ? <p className="big-number">✓ {sol.answer || '—'}</p> : <ChoiceBoard q={q} reveal={buzzChoiceReveal(reveal)} peek={null} variant={variant} />}
          {s.turns.length > 0 ? (
            <ol className="closest buzz-turns">
              {s.turns.map((turn, i) => (
                <li key={i} className={turn.right ? 'right' : 'wrong'}>
                  <span>{turn.right ? '✓' : '✗'}</span>
                  <span className="closest-name">{turn.name || '—'}</span>
                  <span>{secs(turn.ms, 1)} s</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="hint">{t('buzz_nobody')}</p>
          )}
        </div>
      );
    }
    if (variant === 'report') return null;
    const b = live?.buzz;
    return (
      <div className="party-board">
        <AloudCall q={q} />
        {b ? <BuzzBanner q={q} live={live} /> : <p className="buzz-call">🔔 {t('buzz_now')}</p>}
        {b && judged && live?.judge && <JudgeButtons judge={live.judge} />}
        {!judged && <ChoiceBoard q={q} reveal={null} peek={peek} variant={variant} />}
      </div>
    );
  },
};

// ----------------------------------------------------------- Pass the bomb

/** Who holds the bomb; once the question is over, what became of it. */
export function BombBanner({ bomb, points, me }: { bomb: BombInfo; points: number; me?: string | null }) {
  const t = useT();
  const { holder, outcome, next } = bomb;
  // The colour of whoever has it now.
  const who = outcome === 'passed' && next ? next : holder;
  const mine = !!me && me === who.playerId;
  const name = who.name || '—';
  const say = (key: string) => t(mine ? `${key}_me` : key, { name, n: points });
  return (
    <div className={`bomb ${outcome ?? 'lit'} ${mine ? 'mine' : ''}`} style={who.seat ? ({ '--seat': `#${SEAT_COLOURS[who.seat - 1]}` } as CSSProperties) : undefined} role="status">
      <span className="bomb-icon" aria-hidden>
        {outcome === 'boom' ? '💥' : '💣'}
      </span>
      <div>
        <p className="bomb-who">
          {outcome === 'boom' ? say('bomb_boom') : outcome === 'passed' ? (next ? say('bomb_passed') : t('bomb_safe')) : say(outcome === 'wrong' ? 'bomb_wrong' : outcome === 'skipped' ? 'bomb_skipped' : 'bomb_has')}
        </p>
        {outcome === 'boom' && points > 0 && <p className="bomb-note">{t('bomb_lost', { n: points })}</p>}
        {outcome === 'wrong' && <p className="bomb-note">{t('bomb_cut')}</p>}
      </div>
    </div>
  );
}

export const bombUi: TypeUi = {
  Input: function Input(p) {
    const t = useT();
    const { q, live } = p;
    if (!live.bomb) return null;
    const mine = live.bomb.holder.playerId === live.me;
    return (
      <div className="party-input">
        <BombBanner bomb={live.bomb} points={q.points} me={live.me} />
        {mine ? <ChoiceInput {...p} multi={false} toAnswer={(k) => bombPick(k[0])} /> : <p className="hint">{t('bomb_wait')}</p>}
      </div>
    );
  },
  Locked: function Locked({ q, answer, order }) {
    const pick = obj(answer)?.pick;
    return (
      <div className="tiles small">
        {choicesOf(q, noLabels, order)
          .filter((c) => c.key === pick)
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
        {choicesOf(q, noLabels)
          .filter((c) => correct.includes(c.key))
          .map((c) => (
            <ChoiceTile key={c.key} choice={c} correct />
          ))}
      </div>
    );
  },
  Board: function Board({ q, reveal, peek, variant, live }) {
    const sol = reveal?.solution ?? peek;
    const correct = sol?.kind === 'choice' ? sol.correct : [];
    const counts = reveal?.summary.kind === 'choice' ? reveal.summary.counts : {};
    const choices = choicesOf(q, noLabels);
    return (
      <div className="party-board">
        {live?.bomb && <BombBanner bomb={live.bomb} points={q.points} />}
        {/* Only one player answers: their pick is marked, there's nothing to count. */}
        <div className={`tiles ${choices.some((c) => c.image) ? 'has-images' : ''} ${variant === 'present' && choices.length > 4 ? 'many' : ''}`} style={{ '--n': choices.length } as CSSProperties}>
          {choices.map((c) => (
            <ChoiceTile key={c.key} choice={c} correct={correct.includes(c.key)} selected={!!counts[c.key]} dim={!!reveal && !correct.includes(c.key) && !counts[c.key]} />
          ))}
        </div>
      </div>
    );
  },
};

// ---------------------------------------------------------- Poisonous dart

const seatStyle = (p: PlayerTag | null) => (p?.seat ? ({ '--seat': `#${SEAT_COLOURS[p.seat - 1]}` } as CSSProperties) : undefined);
/** A controller's buttons: ▲ ◆ ● ■, then the big one. */
const DART_SHAPES = [...OPTION_SHAPES.slice(0, 4), '⬤'];

/** Where the dart is: the highest bet, who picks, who answers, and how it ended (`sum`: with the winner's multiplied points). */
export function DartBanner({ dart, me, sum = true }: { dart: DartInfo; me?: string | null; sum?: boolean }) {
  const t = useT();
  const { step, top, bidder, target, outcome } = dart;
  const a = bidder?.name || '—';
  const b = target?.name || '—';
  // Whose move (or win) it is.
  const who = outcome === 'wrong' ? bidder : outcome || step === 'answer' ? target : bidder;
  const mine = !!me && who?.playerId === me;
  const say = (key: string) => t(mine ? `${key}_me` : key, { a, b, n: top });
  const [title, note] =
    outcome === 'right' ? [say('dart_right'), t('dart_right_note', { a, n: top })]
    : outcome === 'wrong' ? [say('dart_wrong'), t('dart_wrong_note', { b })]
    : outcome === 'nobody' ? [t('dart_nobody'), '']
    : outcome === 'skipped' ? [t('dart_skipped'), '']
    : step === 'bet' ? (bidder ? [say('dart_leads'), top < DART_BETS[4] ? t('dart_top_it') : ''] : [t('dart_no_bets'), ''])
    : step === 'pick' ? [say('dart_picks'), t('dart_bet_was', { n: top })]
    : [say('dart_answers'), t(dart.random ? 'dart_random_note' : 'dart_answer_note', { a, n: top })];
  return (
    <div className={`dart ${outcome ?? step} ${mine ? 'mine' : ''}`} style={seatStyle(who)} role="status">
      <span className="dart-icon" aria-hidden>
        {outcome === 'right' ? '🛡️' : outcome === 'wrong' ? '☠️' : '🎯'}
      </span>
      <div>
        <p className="dart-who">{title}</p>
        {/* The sum, when the winner's points are multiplied (the title has just the bet). */}
        {sum && (outcome === 'right' || outcome === 'wrong') && who && who.pct !== 100 && (
          <p className="dart-won">
            <Won base={top} pct={who.pct} />
          </p>
        )}
        {note && <p className="dart-note">{note}</p>}
      </div>
    </div>
  );
}

/** The five buttons as big-screen tiles: bets, or teams. */
function DartChips({ chips }: { chips: { key: string; label: string; dim?: boolean; hot?: boolean; who?: PlayerTag }[] }) {
  return (
    <ul className="dart-chips">
      {chips.map((c, i) => (
        <li key={c.key} className={`${c.dim ? 'dim' : ''} ${c.hot ? 'hot' : ''}`} style={c.who ? seatStyle(c.who) : undefined}>
          <span className={`dart-shape s-${i}`} aria-hidden>
            {DART_SHAPES[i] ?? ''}
          </span>
          {c.label}
        </li>
      ))}
    </ul>
  );
}

export const dartUi: TypeUi = {
  Input: function Input(p) {
    const t = useT();
    const { q, disabled, send, live } = p;
    const d = live.dart;
    if (!d) return null;
    const banner = <DartBanner dart={d} me={live.me} />;
    if (d.step === 'bet')
      return (
        <div className="party-input">
          {banner}
          <div className="dart-buttons">
            {DART_BETS.map((bet) => (
              <button key={bet} type="button" disabled={disabled || bet <= d.top} onClick={() => send({ bet })}>
                {bet}
              </button>
            ))}
          </div>
          <p className="hint">{t('dart_bet_hint')}</p>
        </div>
      );
    if (d.step === 'pick')
      return (
        <div className="party-input">
          {banner}
          {d.bidder?.playerId === live.me && (
            <div className="dart-buttons teams">
              {d.targets.map((x) => (
                <button key={x.playerId} type="button" style={seatStyle(x)} disabled={disabled} onClick={() => send({ to: x.playerId })}>
                  {x.name || '—'}
                </button>
              ))}
            </div>
          )}
        </div>
      );
    return (
      <div className="party-input">
        {banner}
        {d.target?.playerId === live.me && <ChoiceInput {...p} q={q} multi={false} toAnswer={(k) => ({ pick: k[0] })} />}
      </div>
    );
  },
  Locked: bombUi.Locked,
  Result: bombUi.Result,
  Board: function Board({ q, reveal, peek, variant, live }) {
    const d = live?.dart;
    const step = reveal ? 'answer' : d?.step;
    return (
      <div className="party-board">
        {d && <DartBanner dart={d} />}
        {d && step === 'bet' && <DartChips chips={DART_BETS.map((bet) => ({ key: String(bet), label: String(bet), dim: bet < d.top, hot: bet === d.top }))} />}
        {d && step === 'pick' && <DartChips chips={d.targets.map((x) => ({ key: x.playerId, label: x.name || '—', who: x }))} />}
        {/* The options come with the last step (before that, only on the host's own screen when peeking). */}
        {(step === 'answer' || !d || peek) && <bombUi.Board q={q} reveal={reveal} peek={peek} variant={variant} />}
      </div>
    );
  },
};
