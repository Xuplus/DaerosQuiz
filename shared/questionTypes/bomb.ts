import { z } from 'zod';
import { choiceParts } from './choice';
import { fitOptions, type PadDef, type PadLook } from './pad';
import { baseFields, commonIssues, emptyOptionIssues, itemId, optionsSchema, publicBase, publicOptions, type PlayIssue, type PublicQuestion } from './common';

// Pass the bomb: 2–6 options, one right, and only the player holding the bomb
// answers. One fuse runs across consecutive bomb questions (the engine
// keeps it: `LiveGame.bomb`): a right answer passes the bomb to a random other
// player without touching the fuse, a wrong one shortens it and brings the
// holder another question. Whoever holds it when it goes off loses the
// question's points; nothing is ever won. Then the host lights a new fuse.
// Answer = { pick?, boom? } — `boom` is only ever written by the engine.

/** How long a new fuse is seen burning, while questions are open. Always the same, so timing it says nothing. */
export const BOMB_FUSE_MS = 50_000;
/** Then it burns on inside the bomb, out of sight, for a random time in this range (a secret of the server's). */
export const BOMB_HIDDEN_MS: [min: number, max: number] = [5_000, 15_000];
/** How much a wrong answer takes off it. */
export const BOMB_CUT_MS = 10_000;

export const bombSchema = z.object({
  ...baseFields,
  type: z.literal('bomb'),
  options: optionsSchema,
  /** Nobody can bet on it: only one player answers, and nobody knows who yet. */
  wager: z.boolean().optional().transform(() => false),
});
export type BombQuestion = z.infer<typeof bombSchema>;

export const bombAnswerSchema = z.object({
  /** The option picked (absent: the bomb went off first). */
  pick: itemId.optional(),
  /** The bomb went off on this question. */
  boom: z.literal(true).optional(),
});
export type BombAnswer = z.infer<typeof bombAnswerSchema>;
export const bombPick = (pick: string): BombAnswer => ({ pick });

const isRight = (q: BombQuestion, a: BombAnswer) => q.options.some((o) => o.id === a.pick && o.correct);

/** Controllers: the holder's big button blinks and its small ones answer; the others are dark. */
const bombPad: PadDef<BombAnswer> = {
  keys: fitOptions,
  press(keys, picked, button, ctx) {
    const key = ctx.turn === 'mine' && button > 0 ? keys[button - 1] : undefined;
    return key === undefined ? { picked } : { picked: [key], answer: bombPick(key) };
  },
  look(keys, picked, ctx, answered): PadLook {
    const mine = ctx.turn === 'mine';
    const lit = (i: number) => mine && i < keys.length && (!answered || picked.includes(keys[i]));
    return { big: !mine ? 'off' : answered ? 'seat' : 'turn', small: [0, 1, 2, 3].map((i) => (lit(i) ? 'on' : 'off')) };
  },
};

const parts = choiceParts<BombQuestion, BombAnswer>({
  keys: (q) => q.options.map((o) => o.id),
  correctKeys: (q) => q.options.filter((o) => o.correct).map((o) => o.id),
  toKeys: (a) => (a.pick ? [a.pick] : []),
  fromKeys: (keys) => (keys[0] ? { pick: keys[0] } : {}),
  label: (q, key) => q.options.find((o) => o.id === key)?.text || key,
});

export const bombType = {
  type: 'bomb' as const,
  schemaVersion: 1,
  schema: bombSchema,
  answerSchema: bombAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  untimed: true as const,
  bomb: {
    fuseMs: BOMB_FUSE_MS,
    hiddenMs: BOMB_HIDDEN_MS,
    cutMs: BOMB_CUT_MS,
    exploded: (a: BombAnswer | null): BombAnswer => ({ ...a, boom: true }),
  },
  playIssues(q: BombQuestion): PlayIssue[] {
    const issues = [...commonIssues(q), ...emptyOptionIssues(q.options)];
    if (q.options.filter((o) => o.correct).length !== 1) issues.push({ code: 'need_one_correct' });
    return issues;
  },
  /** What a player sends: only their pick counts. */
  stamp: (_q: BombQuestion, a: BombAnswer): BombAnswer | null => (a.pick ? { pick: a.pick } : null),
  grade: (q: BombQuestion, a: BombAnswer): number => (isRight(q, a) ? 1 : 0),
  mapImages: (q: BombQuestion, f: (ref: string | null) => string | null): BombQuestion => ({ ...q, options: q.options.map((o) => ({ ...o, image: f(o.image) })) }),
  toPublic: (q: BombQuestion): PublicQuestion => ({ ...publicBase(q), options: publicOptions(q.options) }),
  pad: bombPad,
  ...parts,
  describe: (q: BombQuestion, a: BombAnswer) => [q.options.find((o) => o.id === a.pick)?.text, a.boom && '💥'].filter(Boolean).join(' '),
};
