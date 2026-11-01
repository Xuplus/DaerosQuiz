import { z } from 'zod';
import { baseFields, commonIssues, publicBase, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Closest number: players type (or slide to) a number. Full points within
// ±tolerance of the true value, falling off linearly to 0 at maxDistance.
// Answer = the number.

/** Biggest number anyone can type or set (keeps the keypad to ~10 digits). */
export const NUMBER_LIMIT = 1e9;
export const MAX_DECIMALS = 3;
export const UNIT_MAX = 16;
/** Histogram bars at the reveal (plus "below" and "above" for the outliers). */
export const NUMBER_BUCKETS = 10;
/** Players named at the reveal. */
export const CLOSEST_SHOWN = 3;

const num = z.number().finite().min(-NUMBER_LIMIT).max(NUMBER_LIMIT);

export const numberSchema = z.object({
  ...baseFields,
  type: z.literal('number'),
  /** The true value (null until the author sets it). */
  answer: num.nullable(),
  /** Full points within ± this of the answer. */
  tolerance: z.number().finite().min(0).max(NUMBER_LIMIT),
  /** No points this far from the answer (or further). Equal to the tolerance = all or nothing. */
  maxDistance: z.number().finite().min(0).max(2 * NUMBER_LIMIT),
  /** Decimal places players can type (0 = whole numbers). */
  decimals: z.number().int().min(0).max(MAX_DECIMALS),
  /** Shown after the number ("km", "years"…). */
  unit: z.string().max(UNIT_MAX),
  /** A slider between these instead of the keypad. */
  slider: z.object({ min: num, max: num }).nullable(),
});
export type NumberQuestion = z.infer<typeof numberSchema>;

/** The answer and how close counts (reveal, host peek). */
export interface NumberSolution {
  kind: 'number';
  value: number;
  tolerance: number;
  unit: string;
  decimals: number;
}

/** How the room guessed: a histogram around the answer, the closest players, the room's median. */
export interface NumberSummary {
  kind: 'number';
  /** Equal-width bars from `buckets[0].from` to the last one's `to`. */
  buckets: { from: number; to: number; count: number }[];
  /** Guesses left of the first bar / right of the last one. */
  below: number;
  above: number;
  /** Nearest first; ties go to the faster player. */
  closest: { name: string; value: number }[];
  /** Spot-on guesses. */
  exact: number;
  median: number | null;
}

/** Floating-point slack: 0.1 + 0.2 is still 0.3. */
const EPS = 1e-9;
export const roundTo = (n: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
};
const distance = (q: NumberQuestion, a: number) => Math.abs(a - (q.answer ?? 0));
const spotOn = (q: NumberQuestion, a: number) => q.answer !== null && distance(q, a) <= EPS;

/** "1 234.5 km" without locale surprises: the client formats for display, this is for exports. */
const plain = (q: NumberQuestion, n: number) => `${roundTo(n, q.decimals)}${q.unit ? ` ${q.unit}` : ''}`;

/** The histogram's range: the slider's, or the scoring window around the answer. */
function histogramRange(q: NumberQuestion): [number, number] {
  if (q.slider) return [q.slider.min, q.slider.max];
  const answer = q.answer ?? 0;
  const step = 10 ** -q.decimals;
  // All-or-nothing questions have no scoring window: use 10% of the answer (at least a few steps).
  const w = Math.max(q.maxDistance, q.tolerance) || Math.max(Math.abs(answer) * 0.1, (step * NUMBER_BUCKETS) / 2);
  return [answer - w, answer + w];
}

export const numberType = {
  type: 'number' as const,
  schemaVersion: 1,
  schema: numberSchema,
  answerSchema: num,
  playIssues(q: NumberQuestion): PlayIssue[] {
    const issues = commonIssues(q);
    if (q.answer === null) issues.push({ code: 'need_number' });
    if (q.maxDistance < q.tolerance) issues.push({ code: 'bad_distance' });
    if (q.slider && q.slider.min >= q.slider.max) issues.push({ code: 'bad_slider' });
    else if (q.slider && q.answer !== null && (q.answer < q.slider.min || q.answer > q.slider.max)) issues.push({ code: 'number_out_of_range' });
    return issues;
  },
  /** Rounded to the question's decimals; on a slider question, within the slider. */
  accept(q: NumberQuestion, a: number): number | null {
    const n = roundTo(a, q.decimals);
    if (q.slider && (n < q.slider.min || n > q.slider.max)) return null;
    return n;
  },
  grade(q: NumberQuestion, a: number): number {
    if (q.answer === null) return 0;
    const d = distance(q, a);
    if (d <= q.tolerance + EPS) return 1;
    if (d >= q.maxDistance) return 0;
    return (q.maxDistance - d) / (q.maxDistance - q.tolerance);
  },
  toPublic: (q: NumberQuestion): PublicQuestion => ({
    ...publicBase(q),
    number: { unit: q.unit, decimals: q.decimals, slider: q.slider },
  }),
  solution: (q: NumberQuestion): NumberSolution => ({ kind: 'number', value: q.answer ?? 0, tolerance: q.tolerance, unit: q.unit, decimals: q.decimals }),
  summarize(q: NumberQuestion, entries: AnswerEntry<number>[]): NumberSummary {
    const [lo, hi] = histogramRange(q);
    const width = (hi - lo) / NUMBER_BUCKETS;
    const buckets = Array.from({ length: NUMBER_BUCKETS }, (_, i) => ({ from: lo + i * width, to: lo + (i + 1) * width, count: 0 }));
    let below = 0;
    let above = 0;
    for (const { answer: v } of entries) {
      if (v < lo - EPS) below++;
      else if (v > hi + EPS) above++;
      else buckets[Math.min(NUMBER_BUCKETS - 1, Math.max(0, Math.floor((v - lo) / width)))].count++;
    }
    const closest = [...entries]
      .sort((a, b) => distance(q, a.answer) - distance(q, b.answer) || a.responseMs - b.responseMs)
      .slice(0, CLOSEST_SHOWN)
      .map((e) => ({ name: e.name, value: e.answer }));
    const sorted = entries.map((e) => e.answer).sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = !sorted.length ? null : roundTo(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2, q.decimals);
    return { kind: 'number', buckets, below, above, closest, exact: entries.filter((e) => spotOn(q, e.answer)).length, median };
  },
  describe: (q: NumberQuestion, a: number) => plain(q, a),
  /** Spot on (the Bullseye award). */
  bullseye: spotOn,
  mapImages: (q: NumberQuestion) => q,
};
