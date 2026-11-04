import { z } from 'zod';
import { choiceParts } from './choice';
import { pickOnePad } from './pad';
import { baseFields, commonIssues, publicBase, type PlayIssue, type PublicQuestion } from './common';

// True/False: fixed labels, so no options array — just which answer is right.
export const trueFalseSchema = z.object({
  ...baseFields,
  type: z.literal('true_false'),
  answer: z.boolean(),
});
export type TrueFalseQuestion = z.infer<typeof trueFalseSchema>;

export const trueFalse = {
  type: 'true_false' as const,
  schemaVersion: 1,
  schema: trueFalseSchema,
  answerSchema: z.boolean(),
  playIssues(q: TrueFalseQuestion): PlayIssue[] {
    return commonIssues(q);
  },
  grade(q: TrueFalseQuestion, answer: boolean): number {
    return answer === q.answer ? 1 : 0;
  },
  mapImages: (q: TrueFalseQuestion) => q,
  toPublic: (q: TrueFalseQuestion): PublicQuestion => publicBase(q),
  /** Controllers: button 1 (▲) = true, button 2 (◆) = false, like the tiles. */
  pad: pickOnePad((key) => key === 'true', () => ['true', 'false']),
  // Tally keys are 'true' / 'false'.
  ...choiceParts<TrueFalseQuestion, boolean>({
    keys: () => ['true', 'false'],
    correctKeys: (q) => [String(q.answer)],
    toKeys: (a) => [String(a)],
    fromKeys: (keys) => keys[0] === 'true',
    label: (_q, key, l) => (key === 'true' ? l.trueLabel : l.falseLabel),
  }),
};
