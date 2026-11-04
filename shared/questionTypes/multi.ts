import { z } from 'zod';
import { choiceParts } from './choice';
import { togglePad } from './pad';
import { MAX_OPTIONS, baseFields, commonIssues, emptyOptionIssues, itemId, optionsSchema, publicBase, publicOptions, type PlayIssue, type PublicQuestion } from './common';

// Multi select: 2–6 options, at least one correct. Answer = the chosen option ids.
export const multiSchema = z.object({
  ...baseFields,
  type: z.literal('multi'),
  options: optionsSchema,
  /** all_or_nothing: exact set only. partial: (right − wrong picks) / total right, floored at 0. */
  scoring: z.enum(['all_or_nothing', 'partial']),
});
export type MultiQuestion = z.infer<typeof multiSchema>;

export const multi = {
  type: 'multi' as const,
  schemaVersion: 1,
  schema: multiSchema,
  answerSchema: z.array(itemId).max(MAX_OPTIONS),
  playIssues(q: MultiQuestion): PlayIssue[] {
    const issues = [...commonIssues(q), ...emptyOptionIssues(q.options)];
    if (!q.options.some((o) => o.correct)) issues.push({ code: 'need_correct' });
    return issues;
  },
  grade(q: MultiQuestion, answer: string[]): number {
    const picked = new Set(answer);
    const correct = q.options.filter((o) => o.correct);
    if (correct.length === 0) return 0;
    const hits = correct.filter((o) => picked.has(o.id)).length;
    const wrong = q.options.filter((o) => !o.correct && picked.has(o.id)).length;
    if (q.scoring === 'all_or_nothing') return hits === correct.length && wrong === 0 ? 1 : 0;
    return Math.max(0, (hits - wrong) / correct.length);
  },
  mapImages: (q: MultiQuestion, f: (ref: string | null) => string | null): MultiQuestion => ({ ...q, options: q.options.map((o) => ({ ...o, image: f(o.image) })) }),
  toPublic: (q: MultiQuestion): PublicQuestion => ({ ...publicBase(q), options: publicOptions(q.options) }),
  /** Controllers: tick with the small buttons, send with the big one (up to 4 options). */
  pad: togglePad,
  ...choiceParts<MultiQuestion, string[]>({
    keys: (q) => q.options.map((o) => o.id),
    correctKeys: (q) => q.options.filter((o) => o.correct).map((o) => o.id),
    toKeys: (a) => a,
    fromKeys: (keys) => keys,
    label: (q, key) => q.options.find((o) => o.id === key)?.text || key,
  }),
};
