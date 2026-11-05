import { z } from 'zod';
import { bigButtonPad } from './pad';
import { baseFields, publicBase, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Stop the clock: a clock counts up on every screen, then disappears; players
// press when they think the target time has passed. Full points within
// CLOCK_EXACT_MS of the target, falling off to 0 at `marginSec` either way.
// The answer is the moment of the press, as the server's clock saw it
// (`stamp`): whatever the phone sends, only the shape counts.
// Answer = { ms } since the question opened.

/** This close to the target counts as spot on. */
export const CLOCK_EXACT_MS = 100;
export const CLOCK_LIMITS = { target: { min: 3, max: 60 }, margin: { min: 1, max: 10 } } as const;
/** Bars in the reveal's chart, between the target − margin and + margin. */
const CLOCK_BARS = 10;
/** Players named at the reveal. */
export const CLOCK_SHOWN = 3;

export const clockSchema = z.object({
  ...baseFields,
  type: z.literal('clock'),
  /** When to press, in seconds after the question opens. */
  targetSec: z.number().int().min(CLOCK_LIMITS.target.min).max(CLOCK_LIMITS.target.max),
  /** The clock is visible for this long, then players count in their heads (0 = never shown). */
  shownSec: z.number().int().min(0).max(CLOCK_LIMITS.target.max),
  /** No points this far off the target (or further). */
  marginSec: z.number().int().min(CLOCK_LIMITS.margin.min).max(CLOCK_LIMITS.margin.max),
});
export type ClockQuestion = z.infer<typeof clockSchema>;

export const clockAnswerSchema = z.object({ ms: z.number().int().min(0).max(240_000) });
export type ClockAnswer = z.infer<typeof clockAnswerSchema>;

export interface PublicClock {
  targetSec: number;
  shownSec: number;
  marginSec: number;
}

export interface ClockSolution {
  kind: 'clock';
  targetMs: number;
  marginMs: number;
}

export interface ClockSummary {
  kind: 'clock';
  targetMs: number;
  marginMs: number;
  /** Presses per equal slice of [target − margin, target + margin]. */
  bars: number[];
  /** Pressed before / after the window. */
  early: number;
  late: number;
  /** Nearest first; ties go to the earlier press. */
  closest: { name: string; ms: number }[];
  exact: number;
}

const offBy = (q: ClockQuestion, a: ClockAnswer) => Math.abs(a.ms - q.targetSec * 1000);

export const clockType = {
  type: 'clock' as const,
  schemaVersion: 1,
  schema: clockSchema,
  answerSchema: clockAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  /** The press is the answer: no speed bonus, and no countdown on screen (it would give the time away). */
  untimed: true as const,
  hidesClock: true as const,
  playIssues(q: ClockQuestion): PlayIssue[] {
    // The clock is the question: no prompt needed.
    const issues: PlayIssue[] = [];
    if (q.shownSec >= q.targetSec) issues.push({ code: 'bad_shown' });
    if (q.timeLimitSec < q.targetSec + q.marginSec) issues.push({ code: 'bad_clock_time' });
    return issues;
  },
  /** The server's own time for the press. */
  stamp: (_q: ClockQuestion, _a: ClockAnswer, ms: number): ClockAnswer => ({ ms }),
  accept: (q: ClockQuestion, a: ClockAnswer): ClockAnswer | null => (a.ms <= q.timeLimitSec * 1000 ? { ms: a.ms } : null),
  grade(q: ClockQuestion, a: ClockAnswer): number {
    const d = offBy(q, a);
    if (d <= CLOCK_EXACT_MS) return 1;
    const zero = q.marginSec * 1000;
    return d >= zero ? 0 : Math.round((1000 * (zero - d)) / (zero - CLOCK_EXACT_MS)) / 1000;
  },
  toPublic: (q: ClockQuestion): PublicQuestion => ({ ...publicBase(q), clock: { targetSec: q.targetSec, shownSec: q.shownSec, marginSec: q.marginSec } }),
  solution: (q: ClockQuestion): ClockSolution => ({ kind: 'clock', targetMs: q.targetSec * 1000, marginMs: q.marginSec * 1000 }),
  summarize(q: ClockQuestion, entries: AnswerEntry<ClockAnswer>[]): ClockSummary {
    const target = q.targetSec * 1000;
    const margin = q.marginSec * 1000;
    const width = (2 * margin) / CLOCK_BARS;
    const bars = Array.from({ length: CLOCK_BARS }, () => 0);
    let early = 0;
    let late = 0;
    for (const { answer } of entries) {
      const d = answer.ms - target;
      if (d < -margin) early++;
      else if (d > margin) late++;
      else bars[Math.min(CLOCK_BARS - 1, Math.floor((d + margin) / width))]++;
    }
    const closest = [...entries]
      .sort((a, b) => offBy(q, a.answer) - offBy(q, b.answer) || a.answer.ms - b.answer.ms)
      .slice(0, CLOCK_SHOWN)
      .map((e) => ({ name: e.name, ms: e.answer.ms }));
    return { kind: 'clock', targetMs: target, marginMs: margin, bars, early, late, closest, exact: entries.filter((e) => offBy(q, e.answer) <= CLOCK_EXACT_MS).length };
  },
  describe: (_q: ClockQuestion, a: ClockAnswer) => `${(a.ms / 1000).toFixed(2)} s`,
  /** Spot on (the Bullseye award). */
  bullseye: (q: ClockQuestion, a: ClockAnswer) => offBy(q, a) <= CLOCK_EXACT_MS,
  /** How far off the target (the Eagle eye award). */
  distance: offBy,
  mapImages: (q: ClockQuestion) => q,
  /** Controllers: the big button stops the clock. */
  pad: bigButtonPad<ClockAnswer>({ ms: 0 }, 'pad_help_clock'),
};
