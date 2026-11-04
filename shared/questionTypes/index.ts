import { z } from 'zod';
import { catchSchema, catchType, type CatchSolution, type CatchSummary } from './catch';
import type { ChoiceSolution, ChoiceSummary } from './choice';
import type { AnswerEntry, AnswerLabels, PlayIssue, PublicQuestion, RevealSettings } from './common';
import { matchSchema, matchType, type MatchSolution, type MatchSummary } from './match';
import { multi, multiSchema } from './multi';
import { numberSchema, numberType, type NumberSolution, type NumberSummary } from './number';
import type { PadButton, PadDef } from './pad';
import { orderSchema, orderType, type OrderSolution, type OrderSummary } from './order';
import { pinSchema, pinType, type PinSolution, type PinSummary } from './pin';
import { single, singleSchema } from './single';
import { trueFalse, trueFalseSchema } from './trueFalse';

// The question-type registry. Each type owns its answer shape (the engine
// stores answers as opaque JSON), how it grades, what its reveal shows
// (`solution`) and how it sums up the room's answers (`summarize`). To add a
// type: write a module like ./number.ts, register it here, then add its
// editor to client/src/questionTypes and its live UI to client/src/live/types.
// Nothing else should switch on `type`.
export const QUESTION_TYPES = {
  true_false: trueFalse,
  single,
  multi,
  number: numberType,
  order: orderType,
  match: matchType,
  pin: pinType,
  catch: catchType,
} as const;

export type QuestionType = keyof typeof QUESTION_TYPES;
export const QUESTION_TYPE_IDS = Object.keys(QUESTION_TYPES) as QuestionType[];

export const questionSchema = z.discriminatedUnion('type', [trueFalseSchema, singleSchema, multiSchema, numberSchema, orderSchema, matchSchema, pinSchema, catchSchema]);
export type Question = z.infer<typeof questionSchema>;

/** A player's answer, of whichever type (boolean, option id(s), number, item ids, links, a point). */
export type Answer = { [K in QuestionType]: z.infer<(typeof QUESTION_TYPES)[K]['answerSchema']> }[QuestionType];
/** What's right: shown at the reveal (and to the host if they peek). */
export type Solution = ChoiceSolution | NumberSolution | OrderSolution | MatchSolution | PinSolution | CatchSolution;
/** How the room answered: the reveal's chart, the report's breakdown. */
export type AnswerSummary = ChoiceSummary | NumberSummary | OrderSummary | MatchSummary | PinSummary | CatchSummary;

/** What every type module provides (the optional parts only make sense for some). */
interface TypeDef<Q, A> {
  schemaVersion: number;
  answerSchema: z.ZodType<A>;
  playIssues(q: Q): PlayIssue[];
  /** The answer if it fits this question (known ids, in range…), normalised; null if not. */
  accept(q: Q, a: A): A | null;
  /** Fraction correct in [0, 1]. */
  grade(q: Q, a: A): number;
  toPublic(q: Q): PublicQuestion;
  solution(q: Q): Solution;
  summarize(q: Q, entries: AnswerEntry<A>[]): AnswerSummary;
  /** The answer in words (CSV export). */
  describe(q: Q, a: A, labels: AnswerLabels): string;
  /** Apply `f` to every image ref inside the type's own part (options, items). */
  mapImages(q: Q, f: (ref: string | null) => string | null): Q;
  /** Option keys the answer picks (choice types: the "Herd mentality" award). */
  pickedKeys?(a: A): string[];
  /** A perfect hit (the "Bullseye" award). */
  bullseye?(q: Q, a: A): boolean;
  /** How far the answer is from the target, for types with one place to aim at (the "Eagle eye" award). */
  distance?(q: Q, a: A): number;
  /** An answer from a stored key list (games saved before answers were opaque). */
  fromKeys?(keys: string[]): A;
  /** The question's image is the answer area (Pin on image): headers don't repeat it and it's never hidden. */
  ownsImage?: true;
  /**
   * A type still being tried out: admins-only until an admin releases it in
   * Settings → Features (see shared/features.ts).
   */
  preview?: true;
  /** The score doesn't depend on how fast the answer came (a mini game): the speed bonus doesn't apply. */
  untimed?: true;
  /**
   * A mini game played on the phone: turn what the player sent (their moves)
   * into the outcome, played again from this game's seed. Null if it can't be.
   */
  settle?(q: Q, a: A, ctx: PlayContext): A | null;
  /** How a seat answers with a physical controller's buttons (absent: it can't). */
  pad?: PadDef<A>;
}

/** What a live game knows about a question being played (for `settle`). */
export interface PlayContext {
  /** This question's seed in this game (sent to players when it opens). */
  seed: string;
  /** The most game ticks that can have been played by now. */
  maxTicks: number;
}

// The modules are typed per question type; these dispatchers narrow once
// here so callers can stay generic.
const def = (type: QuestionType) => QUESTION_TYPES[type] as unknown as TypeDef<Question, unknown>;
// Every module must fit the contract (checked at compile time).
const _check: { [K in QuestionType]: TypeDef<Extract<Question, { type: K }>, z.infer<(typeof QUESTION_TYPES)[K]['answerSchema']>> } = QUESTION_TYPES;
void _check;

export function playIssues(q: Question): PlayIssue[] {
  return def(q.type).playIssues(q);
}

/**
 * Validate a player's answer: the right shape for the type and fitting this
 * question. Returns it normalised (wrapped, since `false` is a valid answer), or null.
 */
export function acceptAnswer(q: Question, answer: unknown, ctx?: PlayContext): { answer: Answer } | null {
  const d = def(q.type);
  const parsed = d.answerSchema.safeParse(answer);
  if (!parsed.success) return null;
  // Answers sent in a live game are settled (mini games); stored ones already were.
  const settled = d.settle && ctx ? d.settle(q, parsed.data, ctx) : parsed.data;
  if (settled === null) return null;
  const ok = d.accept(q, settled);
  return ok === null ? null : { answer: ok as Answer };
}

/** Fraction correct in [0, 1]; 0 for an answer that doesn't fit. */
export function grade(q: Question, answer: unknown): number {
  const a = acceptAnswer(q, answer);
  return a ? def(q.type).grade(q, a.answer) : 0;
}

/**
 * The player-safe view of a question (no correct answers). With a picture
 * reveal it carries the image and the reveal; every screen draws it through LiveReveal.
 */
export function toPublicQuestion(q: Question): PublicQuestion {
  const pub = def(q.type).toPublic(q);
  const reveal = revealOf(q);
  return reveal ? { ...pub, reveal } : pub;
}

/** Whether the type is marked as a preview in its module (admins-only until released). */
export function isPreviewType(type: QuestionType): boolean {
  return def(type).preview === true;
}

/** Whether the speed bonus applies to this type (not to mini games). */
export function isUntimed(type: QuestionType): boolean {
  return def(type).untimed === true;
}

/** Whether the type is played on the phone and settled from a seed (it needs `PublicGameState.playSeed`). */
export function isPlayed(type: string): boolean {
  return type in QUESTION_TYPES && !!def(type as QuestionType).settle;
}

/** Whether the type's image is its answer area (Pin on image). */
export function ownsImage(type: string): boolean {
  return type in QUESTION_TYPES && def(type as QuestionType).ownsImage === true;
}

/** The question's picture reveal, if it has one that applies (an image, and a type that doesn't answer on it). */
export function revealOf(q: Question): RevealSettings | null {
  return q.image && q.reveal && !ownsImage(q.type) ? q.reveal : null;
}

const padOf = (type: string) => (type in QUESTION_TYPES ? def(type as QuestionType).pad : undefined);

/** What controller buttons 1–4 stand for on this question, or null if it can't be played with buttons. */
export function padKeys(p: PublicQuestion): string[] | null {
  return padOf(p.type)?.keys(p) ?? null;
}

/** A controller press on this question: the seat's new picks, and its answer once complete. Null if it can't be played with buttons. */
export function padPress(p: PublicQuestion, picked: string[], button: PadButton): { picked: string[]; answer?: unknown } | null {
  const pad = padOf(p.type);
  const keys = pad?.keys(p);
  return pad && keys ? pad.press(keys, picked, button) : null;
}

/** How to answer this question with the buttons, when one press isn't enough (an i18n key). */
export function padHelp(p: PublicQuestion): string | null {
  return padOf(p.type)?.help ?? null;
}

/** Whether the question can be answered with a controller's buttons. */
export function buttonsPlayable(q: Question): boolean {
  return padKeys(toPublicQuestion(q)) !== null;
}

export function solutionOf(q: Question): Solution {
  return def(q.type).solution(q);
}

/** Sum up the answers to a question. Entries whose answer doesn't fit are left out. */
export function summarizeAnswers(q: Question, entries: AnswerEntry<unknown>[]): AnswerSummary {
  const d = def(q.type);
  return d.summarize(q, entries.filter((e) => d.answerSchema.safeParse(e.answer).success));
}

export function describeAnswer(q: Question, answer: unknown, labels: AnswerLabels): string {
  const d = def(q.type);
  const parsed = d.answerSchema.safeParse(answer);
  return parsed.success ? d.describe(q, parsed.data, labels) : '';
}

/** Option keys an answer picked, or null for types without options to pick. */
export function pickedKeys(q: Question, answer: unknown): string[] | null {
  const d = def(q.type);
  return d.pickedKeys ? d.pickedKeys(answer) : null;
}

export function isBullseye(q: Question, answer: unknown): boolean {
  return def(q.type).bullseye?.(q, answer) ?? false;
}

/** How far an answer is from the target, or null for types without one (Eagle eye). */
export function distanceOf(q: Question, answer: unknown): number | null {
  const d = def(q.type);
  return d.distance && d.answerSchema.safeParse(answer).success ? d.distance(q, answer) : null;
}

/** Upgrade an answer stored as tally keys (before phase 11); unchanged for types that never were. */
export function legacyAnswer(q: Question, keys: string[]): unknown {
  return def(q.type).fromKeys?.(keys) ?? keys;
}

/** Every image ref in a question: its own and its options' / items'. */
export function imagesOf(q: Question): string[] {
  const refs: string[] = q.image ? [q.image] : [];
  def(q.type).mapImages(q, (ref) => {
    if (ref) refs.push(ref);
    return ref;
  });
  return refs;
}

/** The question with `f` applied to each image ref (null removes it). */
export function mapImages(q: Question, f: (ref: string | null) => string | null): Question {
  return def(q.type).mapImages({ ...q, image: f(q.image) }, f);
}

export function schemaVersion(type: QuestionType): number {
  return def(type).schemaVersion;
}

export * from './common';
export { PAD_BUTTONS, pickOnePad, type PadButton, type PadDef } from './pad';
export type { ChoiceSolution, ChoiceSummary } from './choice';
export type { TrueFalseQuestion } from './trueFalse';
export type { SingleQuestion } from './single';
export type { MultiQuestion } from './multi';
export { MAX_DECIMALS, NUMBER_LIMIT, UNIT_MAX, roundTo, type NumberQuestion, type NumberSolution, type NumberSummary } from './number';
export { MAX_ITEMS, MIN_ITEMS, type OrderItem, type OrderQuestion, type OrderSolution, type OrderSummary } from './order';
export { MAX_PAIRS, MIN_PAIRS, type MatchPair, type MatchQuestion, type MatchSide, type MatchSolution, type MatchSummary } from './match';
export { BEST_CATCHERS, catchAnswerSchema, type CatchAnswer, type CatchQuestion, type CatchSolution, type CatchSummary, type PublicCatch } from './catch';
export { pinDistance, type PinQuestion, type PinSolution, type PinSummary } from './pin';
