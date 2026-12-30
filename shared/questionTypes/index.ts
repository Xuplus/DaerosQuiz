import { z } from 'zod';
import { bombSchema, bombType } from './bomb';
import { buzzSchema, buzzType, type BuzzSolution, type BuzzSummary } from './buzz';
import { cashoutSchema, cashoutType, type CashoutSolution, type CashoutSummary } from './cashout';
import { clockSchema, clockType, type ClockSolution, type ClockSummary } from './clock';
import { dartSchema, dartType } from './dart';
import { echoSchema, echoType, type EchoSolution, type EchoSummary } from './echo';
import { oddSchema, oddType, type OddSolution } from './odd';
import { catchSchema, catchType, type CatchSolution, type CatchSummary } from './catch';
import type { ChoiceSolution, ChoiceSummary } from './choice';
import type { AnswerEntry, AnswerLabels, Cover, PlayIssue, PublicQuestion, RevealSettings } from './common';
import { matchSchema, matchType, type MatchSolution, type MatchSummary } from './match';
import { multi, multiSchema } from './multi';
import { numberSchema, numberType, type NumberSolution, type NumberSummary } from './number';
import { padContext, type PadButton, type PadContext, type PadDef, type PadLook, type PadResult } from './pad';
import { orderSchema, orderType, type OrderSolution, type OrderSummary } from './order';
import { priceSchema, priceType, type PriceSolution, type PriceSummary } from './price';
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
  clock: clockType,
  cashout: cashoutType,
  odd: oddType,
  echo: echoType,
  buzz: buzzType,
  price: priceType,
  bomb: bombType,
  dart: dartType,
} as const;

export type QuestionType = keyof typeof QUESTION_TYPES;
export const QUESTION_TYPE_IDS = Object.keys(QUESTION_TYPES) as QuestionType[];

export const questionSchema = z.discriminatedUnion('type', [
  trueFalseSchema,
  singleSchema,
  multiSchema,
  numberSchema,
  orderSchema,
  matchSchema,
  pinSchema,
  catchSchema,
  clockSchema,
  cashoutSchema,
  oddSchema,
  echoSchema,
  buzzSchema,
  priceSchema,
  bombSchema,
  dartSchema,
]);
export type Question = z.infer<typeof questionSchema>;

/** A player's answer, of whichever type (boolean, option id(s), number, item ids, links, a point). */
export type Answer = { [K in QuestionType]: z.infer<(typeof QUESTION_TYPES)[K]['answerSchema']> }[QuestionType];
/** What's right: shown at the reveal (and to the host if they peek). */
export type Solution = ChoiceSolution | NumberSolution | OrderSolution | MatchSolution | PinSolution | CatchSolution | ClockSolution | CashoutSolution | OddSolution | EchoSolution | BuzzSolution | PriceSolution;
/** How the room answered: the reveal's chart, the report's breakdown. */
export type AnswerSummary = ChoiceSummary | NumberSummary | OrderSummary | MatchSummary | PinSummary | CatchSummary | ClockSummary | CashoutSummary | EchoSummary | BuzzSummary | PriceSummary;

/** What every type module provides (the optional parts only make sense for some). */
export interface TypeDef<Q, A> {
  schemaVersion: number;
  answerSchema: z.ZodType<A>;
  playIssues(q: Q): PlayIssue[];
  /** The answer if it fits this question (known ids, in range…), normalised; null if not. */
  accept(q: Q, a: A): A | null;
  /** Fraction correct in [0, 1]. */
  grade(q: Q, a: A): number;
  toPublic(q: Q): PublicQuestion;
  solution(q: Q): Solution;
  /** `ctx` only in a live game, when the question closes (what the type keeps secret until then). */
  summarize(q: Q, entries: AnswerEntry<A>[], ctx?: { seed: string }): AnswerSummary;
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
  /**
   * The answer is the moment it came: the engine passes its own time for it
   * (`ms` since the question opened; Buzz in: when the player buzzed) and the
   * type writes it in. Null if the answer can't be taken.
   */
  stamp?(q: Q, a: A, ms: number): A | null;
  /**
   * Answers stop this long after the question opens (ms; Cash out's crash),
   * from the question's seed: a secret until the reveal.
   */
  cutoff?(q: Q, seed: string): number;
  /**
   * When the question closes, with everyone's answers known: each answer as
   * kept, and its fraction (Odd one out scores from the room; Cash out writes its crash in).
   */
  close?(q: Q, answers: A[], ctx: { seed: string }): { answer: A; fraction: number }[];
  /** The countdown would give the game away (Stop the clock, Cash out): screens don't show it. */
  hidesClock?: true;
  /** Screens show that someone answered, never who (The price is right): it would tell the others when to press. */
  quiet?: true;
  /**
   * One player at a time answers, after buzzing (Buzz in): the engine hands
   * out the turns, and the main clock stops during one.
   */
  turns?: {
    /** How long a turn lasts (ms); null when the host judges it (no limit). */
    turnMs(q: Q): number | null;
    /** The turn's answer when the host judges it, or (right = false) when its time runs out. */
    verdict(q: Q, ms: number, right: boolean): A;
  };
  /**
   * Only one player answers: whoever holds the bomb (Pass the bomb). The
   * engine keeps the fuse, which runs across consecutive questions. Screens
   * see most of it burn; its end is inside the bomb, and they're never told
   * how long that is. The question's points are what it costs
   * to be holding it when it goes off.
   */
  bomb?: {
    /** How long a new fuse is seen burning while questions are open (ms). */
    fuseMs: number;
    /** Then how long it burns inside the bomb: random, from … to (ms). */
    hiddenMs: [min: number, max: number];
    /** What a wrong answer takes off it (ms). */
    cutMs: number;
    /** The holder's answer (null: none yet) once the bomb went off on them. */
    exploded(a: A | null): A;
  };
  /**
   * Players bet to send the question to someone else, who answers for the
   * stake (Poisonous dart). The engine runs the steps; what players send in
   * the first two are `{ bet }` and `{ to }`.
   */
  dart?: DartRules;
  /**
   * The host reads the question out (Buzz in): only the host's screen has the
   * prompt before the reveal, and there's no reading time, time limit or speed bonus.
   */
  aloud?(q: Q): boolean;
  /** Share of the question's points a wrong answer costs. */
  penalty?(q: Q): number;
}

export interface DartRules {
  /** The amounts, from low to high; the highest one ends the betting. */
  bets: readonly number[];
  /** How long each step lasts (ms). */
  betMs: number;
  pickMs: number;
  answerMs: number;
  /** Picks this soon after the betting are refused. */
  guardMs: number;
}

/** What a live game knows about a question being played (for `settle` and `stamp`). */
export interface PlayContext {
  /** This question's seed in this game (sent to players when it opens, for mini games). */
  seed: string;
  /** The most game ticks that can have been played by now. */
  maxTicks: number;
  /** The answer's time on the server's clock: ms since the question opened (Buzz in: when the player buzzed). */
  elapsedMs: number;
}

// The modules are typed per question type; these dispatchers narrow once
// here so callers can stay generic.
const def = (type: QuestionType) => QUESTION_TYPES[type] as unknown as TypeDef<Question, unknown>;
// Every module must fit the contract (checked at compile time).
const _check: { [K in QuestionType]: TypeDef<Extract<Question, { type: K }>, z.infer<(typeof QUESTION_TYPES)[K]['answerSchema']>> } = QUESTION_TYPES;
void _check;

export function playIssues(q: Question): PlayIssue[] {
  return [...def(q.type).playIssues(q), ...coverIssues(q)];
}

/** A cover with nothing on it, or whose covered copy isn't uploaded yet (or was made for another picture), can't be played. */
function coverIssues(q: Question): PlayIssue[] {
  const cover = coverOf(q);
  if (!cover) return [];
  if (!cover.layers.length) return [{ code: 'cover_empty' }];
  return coverReady(q, cover) ? [] : [{ code: 'cover_unsaved' }];
}

/**
 * Validate a player's answer: the right shape for the type and fitting this
 * question. Returns it normalised (wrapped, since `false` is a valid answer), or null.
 */
export function acceptAnswer(q: Question, answer: unknown, ctx?: PlayContext): { answer: Answer } | null {
  const d = def(q.type);
  const parsed = d.answerSchema.safeParse(answer);
  if (!parsed.success) return null;
  // Answers sent in a live game are settled (mini games) and stamped (timed presses); stored ones already were.
  let settled: unknown = d.settle && ctx ? d.settle(q, parsed.data, ctx) : parsed.data;
  if (settled !== null && d.stamp && ctx) settled = d.stamp(q, settled, ctx.elapsedMs);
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
 * reveal it carries the image and the reveal; every screen draws it through
 * LiveReveal. With a cover, `image` is the covered copy until `revealed`
 * (no picture at all if that copy isn't ready), the picture itself after.
 */
export function toPublicQuestion(q: Question, revealed = false): PublicQuestion {
  let pub = def(q.type).toPublic(q);
  if (!revealed && isAloud(q)) pub = { ...pub, prompt: '' };
  // The anthem's picture is the prize: seeing it early would give the answer away.
  if (!revealed && q.type === 'buzz' && q.anthem) return { ...pub, image: null };
  const cover = coverOf(q);
  if (cover) {
    const copy = coverReady(q, cover) ? cover.image : null;
    if (!revealed) return copy ? { ...pub, image: copy, cover: copy } : { ...pub, image: null };
    return copy ? { ...pub, cover: copy } : pub;
  }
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

/** Whether screens hide the countdown for this type (Stop the clock, Cash out). */
export function hidesClock(type: string): boolean {
  return type in QUESTION_TYPES && def(type as QuestionType).hidesClock === true;
}

/** Whether who has answered stays off the screens until the reveal (The price is right). */
export function isQuiet(type: string): boolean {
  return type in QUESTION_TYPES && def(type as QuestionType).quiet === true;
}

/** Whether players take turns after buzzing (Buzz in). */
export function isBuzzer(type: string): boolean {
  return type in QUESTION_TYPES && !!def(type as QuestionType).turns;
}

/** A buzzer question's turns (see `TypeDef.turns`), or null. */
export function turnsOf(q: Question): { turnMs: number | null; verdict(ms: number, right: boolean): Answer } | null {
  const t = def(q.type).turns;
  return t ? { turnMs: t.turnMs(q), verdict: (ms, right) => t.verdict(q, ms, right) as Answer } : null;
}

type BombRules = { fuseMs: number; hiddenMs: [min: number, max: number]; cutMs: number; exploded(a: Answer | null): Answer };
/** The bomb's rules, on a question only its holder answers (see `TypeDef.bomb`), or null. */
export function bombOf(q: Question): BombRules | null {
  return (def(q.type).bomb as BombRules | undefined) ?? null;
}

/** The dart's rules, on a question played for a bet (see `TypeDef.dart`), or null. */
export function dartOf(q: Question): DartRules | null {
  return def(q.type).dart ?? null;
}

/** Whether only one player gets to answer (the bomb, the dart): it stays out of streaks, awards and "didn't answer" counts. */
export const isSolo = (q: Question): boolean => bombOf(q) !== null || dartOf(q) !== null;

/** Whether the host reads the question out: no screen but theirs shows it, and it has no time limit. */
export function isAloud(q: Question): boolean {
  return def(q.type).aloud?.(q) ?? false;
}

/** When answers stop on this question in a game with this seed (ms after opening), or null for the time limit. */
export function cutoffOf(q: Question, seed: string): number | null {
  return def(q.type).cutoff?.(q, seed) ?? null;
}

/**
 * The answers once the question closes (same order), for types that decide
 * then (Odd one out, Cash out); null for the others, whose answers stand.
 */
export function closeAnswers(q: Question, answers: unknown[], seed: string): { answer: Answer; fraction: number }[] | null {
  const d = def(q.type);
  return d.close ? (d.close(q, answers, { seed }) as { answer: Answer; fraction: number }[]) : null;
}

/** Share of the points a wrong answer costs (0 for most types). */
export function penaltyOf(q: Question): number {
  return def(q.type).penalty?.(q) ?? 0;
}

/** Whether the type's image is its answer area (Pin on image). */
export function ownsImage(type: string): boolean {
  return type in QUESTION_TYPES && def(type as QuestionType).ownsImage === true;
}

/** The question's picture reveal, if it has one that applies (an image, a type that doesn't answer on it, and no cover). */
export function revealOf(q: Question): RevealSettings | null {
  return q.image && q.reveal && !ownsImage(q.type) && !coverOf(q) ? q.reveal : null;
}

/** The question's image cover, if it has one that applies (an image, and a type that doesn't answer on it). */
export function coverOf(q: Question): Cover | null {
  return q.image && q.cover && !ownsImage(q.type) ? q.cover : null;
}

/** Whether the cover's flattened copy is uploaded and was made from the question's current picture. */
export function coverReady(q: Question, cover: Cover): cover is Cover & { image: string } {
  return cover.image !== null && cover.of === q.image && cover.layers.length > 0;
}

const padOf = (type: string) => (type in QUESTION_TYPES ? def(type as QuestionType).pad : undefined);

/** What controller buttons 1–4 stand for on this question, or null if it can't be played with buttons. */
export function padKeys(p: PublicQuestion): string[] | null {
  return padOf(p.type)?.keys(p) ?? null;
}

/** A question's pad, bound to its keys: what the presenter page drives each seat with. Null if it can't be played with buttons. */
export interface BoundPad {
  keys: string[];
  /** How to answer, when one press isn't enough (an i18n key). */
  help: string | null;
  press(picked: string[], button: PadButton, ctx: PadContext): PadResult<unknown>;
  look: ((picked: string[], ctx: PadContext, answered: boolean) => PadLook) | null;
  due: ((picked: string[], ctx: PadContext) => unknown) | null;
  clocked: boolean;
}

export function boundPad(p: PublicQuestion): BoundPad | null {
  const pad = padOf(p.type);
  const keys = pad?.keys(p);
  if (!pad || !keys) return null;
  const look = pad.look;
  const due = pad.due;
  return {
    keys,
    help: typeof pad.help === 'function' ? pad.help(p) : (pad.help ?? null),
    press: (picked, button, ctx) => pad.press(keys, picked, button, ctx),
    look: look ? (picked, ctx, answered) => look(keys, picked, ctx, answered) : null,
    due: due ? (picked, ctx) => due(keys, picked, ctx) : null,
    clocked: pad.clocked === true,
  };
}

/** A controller press on this question: the seat's new picks, and its answer once complete. Null if it can't be played with buttons. */
export function padPress(p: PublicQuestion, picked: string[], button: PadButton, ctx: PadContext = padContext(p)): PadResult<unknown> | null {
  return boundPad(p)?.press(picked, button, ctx) ?? null;
}

/** How to answer this question with the buttons, when one press isn't enough (an i18n key). */
export function padHelp(p: PublicQuestion): string | null {
  return boundPad(p)?.help ?? null;
}

/** Whether the question can be answered with a controller's buttons. */
export function buttonsPlayable(q: Question): boolean {
  return padKeys(toPublicQuestion(q)) !== null;
}

export function solutionOf(q: Question): Solution {
  return def(q.type).solution(q);
}

/**
 * Sum up the answers to a question. Entries whose answer doesn't fit are left
 * out. `ctx` only when a live question closes (Cash out shows its crash then).
 */
export function summarizeAnswers(q: Question, entries: AnswerEntry<unknown>[], ctx?: { seed: string }): AnswerSummary {
  const d = def(q.type);
  return d.summarize(
    q,
    entries.filter((e) => d.answerSchema.safeParse(e.answer).success),
    ctx,
  );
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
  if (q.cover?.image) refs.push(q.cover.image);
  def(q.type).mapImages(q, (ref) => {
    if (ref) refs.push(ref);
    return ref;
  });
  return refs;
}

/** The question with `f` applied to each image ref (null removes it). */
export function mapImages(q: Question, f: (ref: string | null) => string | null): Question {
  const out = { ...q, image: f(q.image) };
  // The cover's copy and the picture it was drawn on: a dropped one makes the cover unplayable (`cover_unsaved`), never shown uncovered.
  if (q.cover) out.cover = { ...q.cover, image: q.cover.image ? f(q.cover.image) : null, of: q.cover.of ? f(q.cover.of) : null };
  return def(q.type).mapImages(out, f);
}

export function schemaVersion(type: QuestionType): number {
  return def(type).schemaVersion;
}

export * from './common';
export { PAD_BUTTONS, padContext, pickOnePad, type PadButton, type PadContext, type PadDef, type PadLook, type PadResult } from './pad';
export type { ChoiceSolution, ChoiceSummary } from './choice';
export type { TrueFalseQuestion } from './trueFalse';
export type { SingleQuestion } from './single';
export type { MultiQuestion } from './multi';
export { MAX_DECIMALS, NUMBER_LIMIT, UNIT_MAX, roundTo, type NumberQuestion, type NumberSolution, type NumberSummary } from './number';
export { MAX_ITEMS, MIN_ITEMS, type OrderItem, type OrderQuestion, type OrderSolution, type OrderSummary } from './order';
export { MAX_PAIRS, MIN_PAIRS, type MatchPair, type MatchQuestion, type MatchSide, type MatchSolution, type MatchSummary } from './match';
export { BEST_CATCHERS, catchAnswerSchema, type CatchAnswer, type CatchQuestion, type CatchSolution, type CatchSummary, type PublicCatch } from './catch';
export { pinDistance, type PinQuestion, type PinSolution, type PinSummary } from './pin';
export { CLOCK_EXACT_MS, CLOCK_LIMITS, type ClockAnswer, type ClockQuestion, type ClockSolution, type ClockSummary, type PublicClock } from './clock';
export { CRASH_FROM, CRASH_TO, potShare, type CashoutAnswer, type CashoutQuestion, type CashoutSolution, type CashoutSummary } from './cashout';
export { PRICE_DECIMALS, PRICE_SHARES, priceAt, priceMs, priceShare, type PriceAnswer, type PriceQuestion, type PriceSolution, type PriceSummary, type PublicPrice } from './price';
export { oddShare, oddWinners, type OddQuestion, type OddSolution } from './odd';
export { type EchoAnswer, type EchoQuestion, type EchoSolution, type EchoSummary, type PublicEcho } from './echo';
export { DART_BETS, DART_TOP, type DartAnswer, type DartQuestion, type DartStep, type PublicDart } from './dart';
export { BOMB_CUT_MS, BOMB_FUSE_MS, BOMB_HIDDEN_MS, bombPick, type BombAnswer, type BombQuestion } from './bomb';
export { BUZZ_ANSWER_MAX, BUZZ_ANSWER_SECS, BUZZ_LETTER_MAX, BUZZ_PENALTIES, buzzPick, type BuzzAnswer, type BuzzQuestion, type BuzzSolution, type BuzzSummary, type PublicBuzz } from './buzz';
