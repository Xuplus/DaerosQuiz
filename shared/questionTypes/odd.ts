import { z } from 'zod';
import type { ChoiceSummary } from './choice';
import { pickOnePad } from './pad';
import { baseFields, commonIssues, emptyOptionIssues, itemId, optionsSchema, publicBase, publicOptions, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Odd one out: "pick the answer you think the fewest people will pick". There's
// no right answer: when the question closes, each player scores by how few
// others picked the same (`close`): alone = full points, everyone together = 0.
// The options' `correct` flags are kept (switching types back loses nothing) but unused.
// Answer = the chosen option id.

export const oddSchema = z.object({
  ...baseFields,
  type: z.literal('odd'),
  options: optionsSchema,
});
export type OddQuestion = z.infer<typeof oddSchema>;

export interface OddSolution {
  kind: 'odd';
}

/** Share of the points for a pick that `same` of the `answered` players made (counting the player). */
export function oddShare(same: number, answered: number): number {
  return answered <= 1 ? 1 : Math.round((1000 * (answered - same)) / (answered - 1)) / 1000;
}

/** The least-picked options that someone picked (the reveal's winners). */
export function oddWinners(counts: Record<string, number>): string[] {
  const picked = Object.entries(counts).filter(([, n]) => n > 0);
  const least = Math.min(...picked.map(([, n]) => n));
  return picked.filter(([, n]) => n === least).map(([k]) => k);
}

export const oddType = {
  type: 'odd' as const,
  schemaVersion: 1,
  schema: oddSchema,
  answerSchema: itemId,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  /** A guess about the room, not a race: no speed bonus. */
  untimed: true as const,
  playIssues: (q: OddQuestion): PlayIssue[] => [...commonIssues(q), ...emptyOptionIssues(q.options)],
  accept: (q: OddQuestion, a: string): string | null => (q.options.some((o) => o.id === a) ? a : null),
  /** Unknown until everyone has answered (see `close`). */
  grade: (): number => 0,
  close(_q: OddQuestion, answers: string[]) {
    const counts = new Map<string, number>();
    for (const a of answers) counts.set(a, (counts.get(a) ?? 0) + 1);
    return answers.map((a) => ({ answer: a, fraction: oddShare(counts.get(a)!, answers.length) }));
  },
  toPublic: (q: OddQuestion): PublicQuestion => ({ ...publicBase(q), options: publicOptions(q.options) }),
  solution: (): OddSolution => ({ kind: 'odd' }),
  summarize(q: OddQuestion, entries: AnswerEntry<string>[]): ChoiceSummary {
    const counts: Record<string, number> = Object.fromEntries(q.options.map((o) => [o.id, 0]));
    for (const e of entries) counts[e.answer] = (counts[e.answer] ?? 0) + 1;
    return { kind: 'choice', counts };
  },
  describe: (q: OddQuestion, a: string) => q.options.find((o) => o.id === a)?.text || a,
  mapImages: (q: OddQuestion, f: (ref: string | null) => string | null): OddQuestion => ({ ...q, options: q.options.map((o) => ({ ...o, image: f(o.image) })) }),
  /** Controllers: one press answers (up to 4 options). */
  pad: pickOnePad((key) => key),
};
