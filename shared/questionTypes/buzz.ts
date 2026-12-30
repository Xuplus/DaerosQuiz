import { z } from 'zod';
import { fitOptions, type PadDef, type PadLook } from './pad';
import { baseFields, commonIssues, emptyOptionIssues, itemId, optionsSchema, publicBase, publicOptions, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Buzz in: the first to press the big button gets the turn; everyone else
// waits. Two ways to answer:
// - options (default): the player who buzzed picks one of the options within
//   `answerSec`;
// - `judged`: no options are shown; the player says the answer out loud and the
//   host marks it right or wrong (`answer` is what the host checks against).
// A right answer ends the question; a wrong one (or running out of time) costs
// `penalty` % of the points and the others can buzz again. The engine runs the
// turns (`buzzer`): the main clock stops while someone has one.
// - `aloud` (judged only; the "Password" game): the host reads the question out
//   from their own screen, so no other screen shows it before the reveal, and
//   there's no time limit. `letter` is what the screens show instead.
// Answer = { ms (when they buzzed), pick?, right } — written by the engine, never by a phone.

export const BUZZ_ANSWER_SECS = [3, 5, 10, 15] as const;
export const BUZZ_PENALTIES = [0, 25, 50, 100] as const;
export const BUZZ_ANSWER_MAX = 120;
/** Longest text for the letter shown on screen. */
export const BUZZ_LETTER_MAX = 3;

export const buzzSchema = z.object({
  ...baseFields,
  type: z.literal('buzz'),
  /** Used unless `judged` (kept either way, so switching loses nothing). */
  options: optionsSchema,
  /** No options: the host judges what the player says. */
  judged: z.boolean(),
  /** Judged: the right answer, for the host (and the reveal). */
  answer: z.string().max(BUZZ_ANSWER_MAX),
  /** Options: how long the player who buzzed has to pick. */
  answerSec: z.number().int().min(2).max(30),
  /** % of the question's points lost on a wrong answer. */
  penalty: z.number().int().min(0).max(100),
  /** Judged: only the host's screen shows the question, to read it out; no time limit. */
  aloud: z.boolean().optional(),
  /** Judged: a letter shown big (the answer starts with it, or contains it). */
  letter: z.string().max(BUZZ_LETTER_MAX).optional(),
  /** A right answer plays the Spanish anthem on the big screen; the picture waits for the reveal (`toPublicQuestion`). */
  anthem: z.boolean().optional(),
});
export type BuzzQuestion = z.infer<typeof buzzSchema>;

export const buzzAnswerSchema = z.object({
  /** When they buzzed (response time). */
  ms: z.number().int().min(0).max(240_000),
  /** Options: the one picked (absent when time ran out). */
  pick: itemId.optional(),
  right: z.boolean(),
});
export type BuzzAnswer = z.infer<typeof buzzAnswerSchema>;
/** What a player sends on their turn (options only): the engine stamps `ms` and `right`. */
export const buzzPick = (pick: string): BuzzAnswer => ({ ms: 0, pick, right: false });

export interface PublicBuzz {
  judged: boolean;
  answerSec: number;
  /** The host reads it out: the prompt is empty until the reveal. */
  aloud: boolean;
  /** The letter to show, or empty. */
  letter: string;
}

export interface BuzzSolution {
  kind: 'buzz';
  judged: boolean;
  /** Judged: what the host checks against. */
  answer: string;
  /** Options: the right ones. */
  correct: string[];
  anthem?: true;
}

export interface BuzzSummary {
  kind: 'buzz';
  /** Every turn, in the order they buzzed. */
  turns: { name: string; ms: number; pick: string | null; right: boolean }[];
  /** Options: players per option picked. */
  counts: Record<string, number>;
}

const isCorrect = (q: BuzzQuestion, pick: string | undefined) => !!pick && q.options.some((o) => o.id === pick && o.correct);
const gradeBuzz = (q: BuzzQuestion, a: BuzzAnswer): number => ((q.judged ? a.right : isCorrect(q, a.pick)) ? 1 : 0);

/** Controllers: the big button buzzes; on its turn a seat answers with the small buttons (options) or out loud (judged). */
const buzzPad: PadDef<BuzzAnswer> = {
  keys: (p) => (p.buzz?.judged ? [] : fitOptions(p)),
  help: (p) => (p.buzz?.judged ? 'pad_help_buzz_say' : 'pad_help_buzz'),
  press(keys, picked, button, ctx) {
    if (ctx.turn === null) return button === 0 ? { picked, buzz: true } : { picked };
    const key = ctx.turn === 'mine' && button > 0 ? keys[button - 1] : undefined;
    return key === undefined ? { picked } : { picked: [key], answer: buzzPick(key) };
  },
  look(keys, picked, ctx, answered): PadLook {
    const small = (f: (i: number) => PadLook['small'][number]) => [0, 1, 2, 3].map(f);
    // Out of this round (a wrong answer): dark.
    if (answered) return { big: 'off', small: small((i) => (picked.includes(keys[i]) ? 'on' : 'off')) };
    if (ctx.turn === 'mine') return { big: 'turn', small: small((i) => (i < keys.length ? 'on' : 'off')) };
    if (ctx.turn === 'other') return { big: 'off', small: small(() => 'off') };
    return { big: 'go', small: small(() => 'off') };
  },
};

export const buzzType = {
  type: 'buzz' as const,
  schemaVersion: 1,
  schema: buzzSchema,
  answerSchema: buzzAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  /** Turns: the engine hands them out (see the file comment). */
  turns: {
    turnMs: (q: BuzzQuestion): number | null => (q.judged ? null : q.answerSec * 1000),
    verdict: (_q: BuzzQuestion, ms: number, right: boolean): BuzzAnswer => ({ ms, right }),
  },
  playIssues(q: BuzzQuestion): PlayIssue[] {
    const issues = commonIssues(q);
    if (q.judged) {
      if (!q.answer.trim()) issues.push({ code: 'need_answer_text' });
      return issues;
    }
    issues.push(...emptyOptionIssues(q.options));
    if (!q.options.some((o) => o.correct)) issues.push({ code: 'need_correct' });
    return issues;
  },
  /** A pick on the player's turn: the engine passes when they buzzed as `ms`. Judged answers never come from a player. */
  stamp: (q: BuzzQuestion, a: BuzzAnswer, ms: number): BuzzAnswer | null => (q.judged || !a.pick ? null : { ms, pick: a.pick, right: isCorrect(q, a.pick) }),
  accept: (q: BuzzQuestion, a: BuzzAnswer): BuzzAnswer | null => (a.pick === undefined || q.options.some((o) => o.id === a.pick) ? a : null),
  grade: gradeBuzz,
  aloud: (q: BuzzQuestion): boolean => q.judged && q.aloud === true,
  /** Share of the points lost on a wrong answer. */
  penalty: (q: BuzzQuestion): number => q.penalty / 100,
  toPublic: (q: BuzzQuestion): PublicQuestion => ({
    ...publicBase(q),
    ...(q.judged ? {} : { options: publicOptions(q.options) }),
    buzz: { judged: q.judged, answerSec: q.answerSec, aloud: q.judged && q.aloud === true, letter: q.judged ? (q.letter?.trim() ?? '') : '' },
  }),
  solution: (q: BuzzQuestion): BuzzSolution => ({ kind: 'buzz', judged: q.judged, answer: q.answer, correct: q.options.filter((o) => o.correct).map((o) => o.id), ...(q.anthem ? { anthem: true as const } : {}) }),
  summarize(q: BuzzQuestion, entries: AnswerEntry<BuzzAnswer>[]): BuzzSummary {
    const counts: Record<string, number> = Object.fromEntries(q.options.map((o) => [o.id, 0]));
    for (const e of entries) if (e.answer.pick) counts[e.answer.pick] = (counts[e.answer.pick] ?? 0) + 1;
    const turns = [...entries]
      .sort((a, b) => a.answer.ms - b.answer.ms)
      .map((e) => ({ name: e.name, ms: e.answer.ms, pick: e.answer.pick ?? null, right: gradeBuzz(q, e.answer) === 1 }));
    return { kind: 'buzz', turns, counts };
  },
  describe: (q: BuzzQuestion, a: BuzzAnswer) => {
    const mark = gradeBuzz(q, a) === 1 ? '✓' : '✗';
    return q.judged ? mark : `${q.options.find((o) => o.id === a.pick)?.text ?? '—'} ${mark}`;
  },
  mapImages: (q: BuzzQuestion, f: (ref: string | null) => string | null): BuzzQuestion => ({ ...q, options: q.options.map((o) => ({ ...o, image: f(o.image) })) }),
  pad: buzzPad,
};
