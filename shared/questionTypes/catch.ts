import { z } from 'zod';
import { CATCH_LIMITS, CATCH_SPEEDS, CATCH_TIME, FIELD_W, MAX_CATCH_TICKS, catchTicks, replayCatch, type CatchOutcome, type CatchSpeed } from '../catchGame';
import { baseFields, publicBase, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Coin catch: a mini game instead of a question. Coins and mines rain down;
// players drag a bucket to catch coins until a mine lands in it or time runs
// out. Points grow with the coins caught: full points at `goal` coins.
// The game itself runs on each phone (shared/catchGame.ts); the answer is the
// bucket's moves, which the server replays (`settle`) and keeps only the outcome.
// Answer = { coins, mine, ticks } (+ `moves` when sent).

/** Players named at the reveal. */
export const BEST_CATCHERS = 3;
/** Bars in the reveal's "coins caught" chart. */
const MAX_BARS = 10;

export const catchSchema = z.object({
  ...baseFields,
  type: z.literal('catch'),
  /** Coins in the rain. */
  coins: z.number().int().min(CATCH_LIMITS.coins.min).max(CATCH_LIMITS.coins.max),
  mines: z.number().int().min(CATCH_LIMITS.mines.min).max(CATCH_LIMITS.mines.max),
  speed: z.enum(CATCH_SPEEDS),
  /** Coins for full points (fewer earn a share of them). */
  goal: z.number().int().min(1).max(CATCH_LIMITS.coins.max),
});
export type CatchQuestion = z.infer<typeof catchSchema>;

const outcomeShape = {
  coins: z.number().int().min(0).max(CATCH_LIMITS.coins.max),
  mine: z.boolean(),
  ticks: z.number().int().min(0).max(MAX_CATCH_TICKS),
};
/** What players send: their outcome (the server works it out again) and the bucket's target for every tick. */
export const catchAnswerSchema = z.object({
  ...outcomeShape,
  moves: z.array(z.number().int().min(0).max(FIELD_W)).max(MAX_CATCH_TICKS).optional(),
});
export type CatchAnswer = z.infer<typeof catchAnswerSchema>;

/** The game's settings, as players get them (nothing secret: the seed comes with the open question). */
export interface PublicCatch {
  coins: number;
  mines: number;
  speed: CatchSpeed;
  goal: number;
}

export interface CatchSolution {
  kind: 'catch';
  goal: number;
  coins: number;
}

export interface CatchSummary {
  kind: 'catch';
  goal: number;
  coins: number;
  /** Players per range of coins caught: bar i covers [i × width, (i + 1) × width). */
  bars: number[];
  width: number;
  /** Reached the goal. */
  reached: number;
  /** A mine ended their game. */
  exploded: number;
  /** Most coins first; then whoever lasted longer. */
  best: { name: string; coins: number; mine: boolean }[];
}

const outcomeOf = (a: CatchAnswer): CatchOutcome => ({ coins: a.coins, mine: a.mine, ticks: a.ticks });

export const catchType = {
  type: 'catch' as const,
  schemaVersion: 1,
  schema: catchSchema,
  answerSchema: catchAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  /** Finishing early means a mine got you: the speed bonus doesn't apply. */
  untimed: true as const,
  playIssues(q: CatchQuestion): PlayIssue[] {
    // The game is the question: no prompt needed.
    const issues: PlayIssue[] = [];
    if (q.timeLimitSec < CATCH_TIME.min || q.timeLimitSec > CATCH_TIME.max) issues.push({ code: 'bad_game_time' });
    if (q.goal > q.coins) issues.push({ code: 'bad_goal' });
    return issues;
  },
  /** Replay the moves from this game's seed; only the outcome is kept. */
  settle(q: CatchQuestion, a: CatchAnswer, ctx: { seed: string; maxTicks: number }): CatchAnswer | null {
    if (!a.moves) return null;
    return replayCatch(q, ctx.seed, a.moves.slice(0, Math.max(0, ctx.maxTicks)));
  },
  accept(q: CatchQuestion, a: CatchAnswer): CatchAnswer | null {
    if (a.coins > q.coins || a.ticks > catchTicks(q.timeLimitSec)) return null;
    return outcomeOf(a);
  },
  grade: (q: CatchQuestion, a: CatchAnswer): number => Math.min(1, a.coins / Math.max(1, Math.min(q.goal, q.coins))),
  toPublic: (q: CatchQuestion): PublicQuestion => ({ ...publicBase(q), catch: { coins: q.coins, mines: q.mines, speed: q.speed, goal: q.goal } }),
  solution: (q: CatchQuestion): CatchSolution => ({ kind: 'catch', goal: q.goal, coins: q.coins }),
  summarize(q: CatchQuestion, entries: AnswerEntry<CatchAnswer>[]): CatchSummary {
    const width = Math.max(1, Math.ceil((q.coins + 1) / MAX_BARS));
    const bars = Array.from({ length: Math.ceil((q.coins + 1) / width) }, () => 0);
    for (const e of entries) bars[Math.min(bars.length - 1, Math.floor(e.answer.coins / width))]++;
    return {
      kind: 'catch',
      goal: q.goal,
      coins: q.coins,
      bars,
      width,
      reached: entries.filter((e) => e.answer.coins >= q.goal).length,
      exploded: entries.filter((e) => e.answer.mine).length,
      best: [...entries]
        .sort((a, b) => b.answer.coins - a.answer.coins || b.answer.ticks - a.answer.ticks || a.responseMs - b.responseMs)
        .slice(0, BEST_CATCHERS)
        .map((e) => ({ name: e.name, coins: e.answer.coins, mine: e.answer.mine })),
    };
  },
  describe: (_q: CatchQuestion, a: CatchAnswer) => `${a.coins} 🪙${a.mine ? ' 💥' : ''}`,
  /** Every coin in the rain (the Bullseye award). */
  bullseye: (q: CatchQuestion, a: CatchAnswer) => a.coins >= q.coins,
  mapImages: (q: CatchQuestion) => q,
};
