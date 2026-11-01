import { z } from 'zod';
import type { PlayIssue } from './common';
import { multi, multiSchema } from './multi';
import { single, singleSchema } from './single';
import { trueFalse, trueFalseSchema } from './trueFalse';

// The question-type registry. To add a type: write a module like ./single.ts
// (schema + answerSchema + playIssues + grade), register it here, then add its
// editor to client/src/questionTypes. Nothing else should switch on `type`.
export const QUESTION_TYPES = {
  true_false: trueFalse,
  single,
  multi,
} as const;

export type QuestionType = keyof typeof QUESTION_TYPES;
export const QUESTION_TYPE_IDS = Object.keys(QUESTION_TYPES) as QuestionType[];

export const questionSchema = z.discriminatedUnion('type', [trueFalseSchema, singleSchema, multiSchema]);
export type Question = z.infer<typeof questionSchema>;

// The registry methods are typed per question type; these dispatchers narrow
// once here so callers can stay generic.
type AnyDef = {
  schemaVersion: number;
  answerSchema: z.ZodType;
  playIssues(q: Question): PlayIssue[];
  grade(q: Question, answer: unknown): number;
};
const def = (type: QuestionType) => QUESTION_TYPES[type] as unknown as AnyDef;

export function playIssues(q: Question): PlayIssue[] {
  return def(q.type).playIssues(q);
}

/** Fraction correct in [0, 1]; 0 for an answer of the wrong shape. */
export function grade(q: Question, answer: unknown): number {
  const parsed = def(q.type).answerSchema.safeParse(answer);
  return parsed.success ? def(q.type).grade(q, parsed.data) : 0;
}

export function schemaVersion(type: QuestionType): number {
  return def(type).schemaVersion;
}

export * from './common';
export type { TrueFalseQuestion } from './trueFalse';
export type { SingleQuestion } from './single';
export type { MultiQuestion } from './multi';
