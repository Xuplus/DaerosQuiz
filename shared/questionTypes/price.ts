import { z } from 'zod';
import { sharedPositions } from '../games';
import { NUMBER_LIMIT, UNIT_MAX, roundTo } from './number';
import { bigButtonPad } from './pad';
import { baseFields, commonIssues, publicBase, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// The price is right: a counter climbs from 0, ten times bigger every so often
// (0, 10, 100, 1 000…), up to a maximum at the time limit. A press locks in
// what it shows, as the server's clock saw it (`stamp`). When the question
// closes (`close`), the closest without going over gets all the points and
// each place after it a bit less; going over, or not pressing, gets nothing.
// Screens say that someone locked in, never who (`quiet`).
// Answer = { value } (+ `place` once closed, 0 = went over).

/** Share of the points by place; nothing from 6th on. */
export const PRICE_SHARES = [1, 0.85, 0.7, 0.55, 0.4] as const;
export const PRICE_DECIMALS = 2;
/** Players listed at the reveal. */
export const PRICE_SHOWN = 8;

const amount = z.number().finite().min(0).max(NUMBER_LIMIT);

export const priceSchema = z.object({
  ...baseFields,
  type: z.literal('price'),
  /** The true value (null until the author sets it). */
  answer: amount.nullable(),
  /** What the counter reaches at the time limit. */
  max: amount,
  decimals: z.number().int().min(0).max(PRICE_DECIMALS),
  /** Shown after the number ("€", "messages"…). */
  unit: z.string().max(UNIT_MAX),
});
export type PriceQuestion = z.infer<typeof priceSchema>;

export const priceAnswerSchema = z.object({ value: amount, place: z.number().int().min(0).optional() });
export type PriceAnswer = z.infer<typeof priceAnswerSchema>;

/** What screens need to run the counter. */
export interface PublicPrice {
  max: number;
  decimals: number;
  unit: string;
}

export interface PriceSolution {
  kind: 'price';
  value: number;
}

export interface PriceSummary {
  kind: 'price';
  /** Best first, then those who went over (`place` 0), nearest first. */
  rows: { name: string; value: number; place: number; pct?: number }[];
}

/** The counter's steps from 0 to the maximum. */
const stepsOf = (p: { max: number; decimals: number }) => Math.round(p.max * 10 ** p.decimals);

/** What the counter shows `ms` after opening. */
export function priceAt(p: { max: number; decimals: number }, limitMs: number, ms: number): number {
  const x = ms / limitMs;
  if (x >= 1) return p.max;
  if (x <= 0) return 0;
  // The sliver: 10 ** 3 can come out as 999.9999….
  return roundTo(Math.floor((stepsOf(p) + 1) ** x - 1 + 1e-6) / 10 ** p.decimals, p.decimals);
}

/** When the counter gets to `value` (ms after opening). */
export function priceMs(p: { max: number; decimals: number }, limitMs: number, value: number): number {
  const steps = stepsOf(p);
  return steps > 0 ? (limitMs * Math.log(value * 10 ** p.decimals + 1)) / Math.log(steps + 1) : 0;
}

/** Share of the points for a place (0 = went over). */
export const priceShare = (place: number): number => PRICE_SHARES[place - 1] ?? 0;

export const priceType = {
  type: 'price' as const,
  schemaVersion: 1,
  schema: priceSchema,
  answerSchema: priceAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  /** Closeness scores, not speed; and the counter is the clock. */
  untimed: true as const,
  hidesClock: true as const,
  quiet: true as const,
  playIssues(q: PriceQuestion): PlayIssue[] {
    const issues = commonIssues(q);
    if (q.answer === null) issues.push({ code: 'need_number' });
    else if (q.max <= q.answer) issues.push({ code: 'bad_price_max' });
    return issues;
  },
  stamp: (q: PriceQuestion, _a: PriceAnswer, ms: number): PriceAnswer => ({ value: priceAt(q, q.timeLimitSec * 1000, ms) }),
  accept: (q: PriceQuestion, a: PriceAnswer): PriceAnswer | null => (a.value <= q.max ? a : null),
  /** Known once everyone's answers are (see `close`). */
  grade: (_q: PriceQuestion, a: PriceAnswer): number => priceShare(a.place ?? 0),
  close(q: PriceQuestion, answers: PriceAnswer[]) {
    // Best first; the same number shares a place.
    const under = answers.map((a) => a.value).filter((v) => q.answer !== null && v <= q.answer).sort((a, b) => b - a);
    const places = sharedPositions(under);
    return answers.map(({ value }) => {
      const at = under.indexOf(value);
      const place = at < 0 ? 0 : places[at];
      return { answer: { value, place }, fraction: priceShare(place) };
    });
  },
  toPublic: (q: PriceQuestion): PublicQuestion => ({ ...publicBase(q), price: { max: q.max, decimals: q.decimals, unit: q.unit } }),
  solution: (q: PriceQuestion): PriceSolution => ({ kind: 'price', value: q.answer ?? 0 }),
  summarize: (_q: PriceQuestion, entries: AnswerEntry<PriceAnswer>[]): PriceSummary => ({
    kind: 'price',
    rows: entries
      .map((e) => ({ name: e.name, value: e.answer.value, place: e.answer.place ?? 0, ...(e.pct === undefined ? {} : { pct: e.pct }) }))
      .sort((a, b) => (a.place || NUMBER_LIMIT) - (b.place || NUMBER_LIMIT) || a.value - b.value)
      .slice(0, PRICE_SHOWN),
  }),
  describe: (q: PriceQuestion, a: PriceAnswer) => `${a.value}${q.unit ? ` ${q.unit}` : ''}`,
  /** Spot on (the Bullseye award). */
  bullseye: (q: PriceQuestion, a: PriceAnswer) => a.value === q.answer,
  mapImages: (q: PriceQuestion) => q,
  /** Controllers: the big button locks the counter in. */
  pad: bigButtonPad<PriceAnswer>({ value: 0 }, 'pad_help_price'),
};
