import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ECHO_BUTTONS, echoPress, echoSequence, echoView, type EchoPress, type EchoSpeed } from '../../../shared/echoGame';
import type { RevealClock } from '../../../shared/reveal';
import { buzzPick, oddWinners, potShare, type Answer, type PublicQuestion, type Solution } from '../../../shared/questionTypes';
import { useT } from '../i18n';
import { OPTION_SHAPES } from '../questionTypes';
import { serverNow } from '../socket';
import { ChoiceTile, Countdown, choicesOf } from './components';
import { ChoiceBoard, ChoiceInput, type LivePlay, type RevealData, type TypeUi } from './types';

// The live UIs of the party types (registered in TYPE_UIS, types.tsx): Stop
// the clock, Cash out, Odd one out, Echo and Buzz in. Their rules are in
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
        {b ? <BuzzBanner q={q} live={live} /> : <p className="buzz-call">🔔 {t('buzz_now')}</p>}
        {b && judged && live?.judge && <JudgeButtons judge={live.judge} />}
        {!judged && <ChoiceBoard q={q} reveal={null} peek={peek} variant={variant} />}
      </div>
    );
  },
};
