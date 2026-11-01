import { z } from 'zod';
import type { PlayIssue, PublicQuestion } from './common';
import { multi, multiSchema } from './multi';
import { single, singleSchema } from './single';
import { trueFalse, trueFalseSchema } from './trueFalse';

// The question-type registry. To add a type: write a module like ./single.ts
// (schema, answerSchema, playIssues, grade, toPublic, keys/correctKeys/answerKeys),
// register it here, then add its editor to client/src/questionTypes and its
// player UI to client/src/live. Nothing else should switch on `type`.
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
  toPublic(q: Question): PublicQuestion;
  keys(q: Question): string[];
  correctKeys(q: Question): string[];
  answerKeys(answer: unknown): string[];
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

/** The player-safe view of a question (no correct answers). */
export function toPublicQuestion(q: Question): PublicQuestion {
  return def(q.type).toPublic(q);
}

/**
 * Validate a player's answer: right shape for the type, only keys that exist
 * in this question, no duplicates. Returns its tally keys, or null if invalid.
 */
export function answerKeysIfValid(q: Question, answer: unknown): string[] | null {
  const d = def(q.type);
  const parsed = d.answerSchema.safeParse(answer);
  if (!parsed.success) return null;
  const keys = d.answerKeys(parsed.data);
  const known = new Set(d.keys(q));
  if (new Set(keys).size !== keys.length || !keys.every((k) => known.has(k))) return null;
  return keys;
}

/** All tally keys (for zero-filled counts) and the correct ones. */
export function answerKeysOf(q: Question): { all: string[]; correct: string[] } {
  return { all: def(q.type).keys(q), correct: def(q.type).correctKeys(q) };
}

export function schemaVersion(type: QuestionType): number {
  return def(type).schemaVersion;
}

export * from './common';
export type { TrueFalseQuestion } from './trueFalse';
export type { SingleQuestion } from './single';
export type { MultiQuestion } from './multi';
