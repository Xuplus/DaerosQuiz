import { z } from 'zod';
import { choiceParts } from './choice';
import { PAD_BUTTONS, fitOptions, type PadDef, type PadLook } from './pad';
import { baseFields, commonIssues, emptyOptionIssues, itemId, optionsSchema, publicBase, publicOptions, type PlayIssue, type PublicQuestion } from './common';

// Poisonous dart: 2–6 options, one right, in three steps the engine runs
// (`LiveGame.dart`), all with the question on screen:
// 1. bet: an open auction. Only a higher bet takes the lead (so on equal bets
//    the first one stands), and the highest one there is ends it at once;
// 2. pick: whoever bet most sends the question to someone else;
// 3. answer: the options appear and that player answers. Right: they win the
//    stake and the bidder loses it; wrong or no answer: the bidder wins it.
// Anyone can bet, whatever their score (it never goes below 0, and the other
// one still wins the whole stake).
// What a player sends = one of { bet } / { to } / { pick }; only { pick } is kept as an answer.

/** What the buttons bet: ▲ ◆ ● ■, then the big one. */
export const DART_BETS = [20, 50, 100, 150, 200] as const;
export const DART_TOP = 200;
export const DART_BET_MS = 30_000;
export const DART_PICK_MS = 15_000;
export const DART_ANSWER_MS = 15_000;
/** Picks this soon after the auction are refused: a second press on the bet would send the dart by accident. */
export const DART_GUARD_MS = 800;

export type DartStep = 'bet' | 'pick' | 'answer';

export const dartSchema = z.object({
  ...baseFields,
  type: z.literal('dart'),
  options: optionsSchema,
  /** It's worth what's bet on it. */
  points: z.number().transform(() => DART_TOP),
  /** It has its own betting. */
  wager: z.boolean().optional().transform(() => false),
});
export type DartQuestion = z.infer<typeof dartSchema>;

export const dartAnswerSchema = z.object({
  /** Step 3: the option picked. */
  pick: itemId.optional(),
  /** Step 1: an amount. */
  bet: z.number().int().optional(),
  /** Step 2: a player's id. */
  to: z.string().max(64).optional(),
});
export type DartAnswer = z.infer<typeof dartAnswerSchema>;

/** The step being played, on the question itself so pads know what their buttons do. */
export interface PublicDart {
  step: DartStep;
  /** The highest bet so far (0: none). */
  top: number;
  /** Step 2: who can be picked, in button order. */
  targets: string[];
}

const isRight = (q: DartQuestion, a: DartAnswer) => q.options.some((o) => o.id === a.pick && o.correct);
/** Buttons 1–4 are the first four of a list of five, the big one the fifth. */
const slot = (button: number) => (button === 0 ? PAD_BUTTONS : button - 1);

/** Controllers: five bets, then (the bidder) five teams, then (whoever got it) the options. */
const dartPad: PadDef<DartAnswer> = {
  keys(p) {
    if (p.dart?.step === 'bet') return DART_BETS.map(String);
    if (p.dart?.step === 'pick') return p.dart.targets.slice(0, DART_BETS.length);
    return fitOptions(p);
  },
  help: (p) => (p.dart ? `pad_help_dart_${p.dart.step}` : 'pad_help_dart_answer'),
  press(keys, picked, button, ctx) {
    const step = ctx.q.dart?.step ?? 'answer';
    if (step === 'bet') {
      const bet = DART_BETS[slot(button)];
      return bet > ctx.q.dart!.top ? { picked: [String(bet)], answer: { bet } } : { picked };
    }
    if (ctx.turn !== 'mine') return { picked };
    if (step === 'pick') {
      const to = keys[slot(button)];
      return to === undefined || ctx.ms < DART_GUARD_MS ? { picked } : { picked: [to], answer: { to } };
    }
    const pick = button > 0 ? keys[button - 1] : undefined;
    return pick === undefined ? { picked } : { picked: [pick], answer: { pick } };
  },
  look(keys, picked, ctx, answered): PadLook {
    const step = ctx.q.dart?.step ?? 'answer';
    const mine = ctx.turn === 'mine';
    const small = (f: (i: number) => boolean) => Array.from({ length: PAD_BUTTONS }, (_, i): 'on' | 'off' => (f(i) ? 'on' : 'off'));
    // Betting: steady while leading, "press me" while someone else does.
    if (step === 'bet') return { big: mine ? 'seat' : 'go', small: small((i) => DART_BETS[i] > ctx.q.dart!.top) };
    if (!mine) return { big: 'off', small: small(() => false) };
    return { big: answered ? 'seat' : 'turn', small: small((i) => i < keys.length && (!answered || picked.includes(keys[i]))) };
  },
};

export const dartType = {
  type: 'dart' as const,
  schemaVersion: 1,
  schema: dartSchema,
  answerSchema: dartAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  untimed: true as const,
  dart: { bets: DART_BETS as readonly number[], betMs: DART_BET_MS, pickMs: DART_PICK_MS, answerMs: DART_ANSWER_MS, guardMs: DART_GUARD_MS },
  playIssues(q: DartQuestion): PlayIssue[] {
    const issues = [...commonIssues(q), ...emptyOptionIssues(q.options)];
    if (q.options.filter((o) => o.correct).length !== 1) issues.push({ code: 'need_one_correct' });
    return issues;
  },
  /** Only the option counts as the answer. */
  stamp: (_q: DartQuestion, a: DartAnswer): DartAnswer | null => (a.pick ? { pick: a.pick } : null),
  grade: (q: DartQuestion, a: DartAnswer): number => (isRight(q, a) ? 1 : 0),
  mapImages: (q: DartQuestion, f: (ref: string | null) => string | null): DartQuestion => ({ ...q, options: q.options.map((o) => ({ ...o, image: f(o.image) })) }),
  toPublic: (q: DartQuestion): PublicQuestion => ({ ...publicBase(q), options: publicOptions(q.options) }),
  pad: dartPad,
  ...choiceParts<DartQuestion, DartAnswer>({
    keys: (q) => q.options.map((o) => o.id),
    correctKeys: (q) => q.options.filter((o) => o.correct).map((o) => o.id),
    toKeys: (a) => (a.pick ? [a.pick] : []),
    fromKeys: (keys) => (keys[0] ? { pick: keys[0] } : {}),
    label: (q, key) => q.options.find((o) => o.id === key)?.text || key,
  }),
};
