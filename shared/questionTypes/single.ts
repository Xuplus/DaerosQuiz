import { z } from 'zod';
import { choiceParts } from './choice';
import { pickOnePad } from './pad';
import { baseFields, commonIssues, emptyOptionIssues, itemId, optionsSchema, publicBase, publicOptions, type PlayIssue, type PublicQuestion } from './common';

// Single select: 2–6 options, exactly one correct. Answer = the chosen option id.
export const singleSchema = z.object({
  ...baseFields,
  type: z.literal('single'),
  options: optionsSchema,
});
export type SingleQuestion = z.infer<typeof singleSchema>;

export const single = {
  type: 'single' as const,
  schemaVersion: 1,
  schema: singleSchema,
  answerSchema: itemId,
  playIssues(q: SingleQuestion): PlayIssue[] {
    const issues = [...commonIssues(q), ...emptyOptionIssues(q.options)];
    if (q.options.filter((o) => o.correct).length !== 1) issues.push({ code: 'need_one_correct' });
    return issues;
  },
  grade(q: SingleQuestion, answer: string): number {
    return q.options.some((o) => o.id === answer && o.correct) ? 1 : 0;
  },
  mapImages: (q: SingleQuestion, f: (ref: string | null) => string | null): SingleQuestion => ({ ...q, options: q.options.map((o) => ({ ...o, image: f(o.image) })) }),
  toPublic: (q: SingleQuestion): PublicQuestion => ({ ...publicBase(q), options: publicOptions(q.options) }),
  /** Controllers: one press answers (up to 4 options). */
  pad: pickOnePad((key) => key),
  ...choiceParts<SingleQuestion, string>({
    keys: (q) => q.options.map((o) => o.id),
    correctKeys: (q) => q.options.filter((o) => o.correct).map((o) => o.id),
    toKeys: (a) => [a],
    fromKeys: (keys) => keys[0] ?? '',
    label: (q, key) => q.options.find((o) => o.id === key)?.text || key,
  }),
};
