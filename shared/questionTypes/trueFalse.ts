import { z } from 'zod';
import { baseFields, commonIssues, type PlayIssue } from './common';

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
};
