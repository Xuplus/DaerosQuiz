import { z } from 'zod';
import { bigButtonPad } from './pad';
import { baseFields, publicBase, seededRandom, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Cash out: a pot climbs, faster and faster, up to the question's points at
// the time limit; players press to bank what it shows. At a moment nobody
// knows (not even the host) it crashes: whoever hasn't cashed out gets nothing.
// The crash comes from this game's seed for the question, which never leaves
// the server, and answers stop there (`cutoff`). The press is the answer, as
// the server's clock saw it (`stamp`); when the question closes every answer
// gets the crash written in (`close`), so the report can show it.
// Answer = { ms } since the question opened (+ `crash` once closed).

/** The pot can crash between these shares of the time limit (never right at the start, never at the very end). */
export const CRASH_FROM = 0.15;
export const CRASH_TO = 0.95;
/** The pot's curve: share of the time limit → share of the points. Above 1 it grows faster and faster. */
const POT_POWER = 1.5;
/** Bars in the reveal's "when they cashed out" chart. */
const CASH_BARS = 10;
/** Players named at the reveal. */
export const CASH_SHOWN = 3;

export const cashoutSchema = z.object({
  ...baseFields,
  type: z.literal('cashout'),
});
export type CashoutQuestion = z.infer<typeof cashoutSchema>;

export const cashoutAnswerSchema = z.object({
  ms: z.number().int().min(0).max(240_000),
  /** When the pot crashed (written in when the question closes). */
  crash: z.number().int().min(0).max(240_000).optional(),
});
export type CashoutAnswer = z.infer<typeof cashoutAnswerSchema>;

export interface CashoutSolution {
  kind: 'cashout';
}

export interface CashoutSummary {
  kind: 'cashout';
  /** When the pot crashed (null in a report where nobody cashed out). */
  crashMs: number | null;
  limitMs: number;
  /** Cash-outs per equal slice of the time limit. */
  bars: number[];
  /** Latest cash-outs first (the bravest). */
  bravest: { name: string; ms: number }[];
}

/** The pot's share of the points `ms` after opening. */
export function potShare(limitMs: number, ms: number): number {
  const x = Math.min(1, Math.max(0, ms / limitMs));
  return Math.round(1000 * x ** POT_POWER) / 1000;
}

/** When this question crashes in this game (ms after it opened). */
export function crashMs(q: { timeLimitSec: number }, seed: string): number {
  const u = seededRandom(`crash:${seed}`)();
  return Math.floor(q.timeLimitSec * 1000 * (CRASH_FROM + (CRASH_TO - CRASH_FROM) * u));
}

const limitOf = (q: CashoutQuestion) => q.timeLimitSec * 1000;
/** The pot when cashed out; nothing after the crash (the engine doesn't take those anyway). */
const gradeCashout = (q: CashoutQuestion, a: CashoutAnswer): number => (a.crash !== undefined && a.ms >= a.crash ? 0 : potShare(limitOf(q), a.ms));

export const cashoutType = {
  type: 'cashout' as const,
  schemaVersion: 1,
  schema: cashoutSchema,
  answerSchema: cashoutAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  /** Waiting is the whole game: no speed bonus, and no countdown (the pot is the clock). */
  untimed: true as const,
  hidesClock: true as const,
  playIssues: (): PlayIssue[] => [],
  stamp: (_q: CashoutQuestion, _a: CashoutAnswer, ms: number): CashoutAnswer => ({ ms }),
  cutoff: crashMs,
  close: (q: CashoutQuestion, answers: CashoutAnswer[], ctx: { seed: string }) => {
    const crash = crashMs(q, ctx.seed);
    return answers.map((a) => {
      const answer = { ms: a.ms, crash };
      return { answer, fraction: gradeCashout(q, answer) };
    });
  },
  accept: (q: CashoutQuestion, a: CashoutAnswer): CashoutAnswer | null => (a.ms <= limitOf(q) ? a : null),
  grade: gradeCashout,
  toPublic: (q: CashoutQuestion): PublicQuestion => publicBase(q),
  solution: (): CashoutSolution => ({ kind: 'cashout' }),
  summarize(q: CashoutQuestion, entries: AnswerEntry<CashoutAnswer>[], ctx?: { seed: string }): CashoutSummary {
    const limit = limitOf(q);
    const bars = Array.from({ length: CASH_BARS }, () => 0);
    for (const { answer } of entries) bars[Math.min(CASH_BARS - 1, Math.floor((answer.ms / limit) * CASH_BARS))]++;
    return {
      kind: 'cashout',
      crashMs: ctx ? crashMs(q, ctx.seed) : (entries.find((e) => e.answer.crash !== undefined)?.answer.crash ?? null),
      limitMs: limit,
      bars,
      bravest: [...entries]
        .sort((a, b) => b.answer.ms - a.answer.ms)
        .slice(0, CASH_SHOWN)
        .map((e) => ({ name: e.name, ms: e.answer.ms })),
    };
  },
  describe: (q: CashoutQuestion, a: CashoutAnswer) => `${(a.ms / 1000).toFixed(2)} s · ${Math.round(q.points * potShare(limitOf(q), a.ms))}`,
  mapImages: (q: CashoutQuestion) => q,
  /** Controllers: the big button cashes out. */
  pad: bigButtonPad<CashoutAnswer>({ ms: 0 }, 'pad_help_cashout'),
};
