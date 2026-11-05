import { z } from 'zod';
import { ECHO_BUTTONS, ECHO_MAX, ECHO_SPEEDS, ECHO_TIME, echoMinMs, echoPress, echoRounds, echoSequence, echoView, type EchoPress, type EchoSpeed } from '../echoGame';
import type { PadDef, PadLook } from './pad';
import { baseFields, publicBase, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Echo: a mini game instead of a question (shared/echoGame.ts). The buttons
// light up in a sequence, players press it back, one step longer each round.
// Full points at `goal` rounds. Played on the phone, or for a controller seat
// on the presenter page; the answer carries every press and the server
// replays it against the sequence (`settle`), keeping only the rounds.
// Answer = { rounds } (+ `presses` when sent).

/** Players named at the reveal. */
export const BEST_ECHOES = 3;
/** Slack for the clocks of phone and server (an answer can't be faster than the sequences take to show). */
const ECHO_SLACK_MS = 1500;
/** Seats send their answer this long before time is up, so it arrives in time. */
const DUE_EARLY_MS = 600;

export const echoSchema = z.object({
  ...baseFields,
  type: z.literal('echo'),
  /** Rounds for full points (fewer earn a share of them). */
  goal: z.number().int().min(1).max(ECHO_MAX),
  speed: z.enum(ECHO_SPEEDS),
});
export type EchoQuestion = z.infer<typeof echoSchema>;

export const echoAnswerSchema = z.object({
  rounds: z.number().int().min(0).max(ECHO_MAX),
  /** Every press, in order (buttons 0–3). */
  presses: z
    .array(z.number().int().min(0).max(ECHO_BUTTONS - 1))
    .max((ECHO_MAX * (ECHO_MAX + 1)) / 2 + 1)
    .optional(),
});
export type EchoAnswer = z.infer<typeof echoAnswerSchema>;

export interface PublicEcho {
  goal: number;
  speed: EchoSpeed;
}

export interface EchoSolution {
  kind: 'echo';
  goal: number;
}

export interface EchoSummary {
  kind: 'echo';
  goal: number;
  /** Players per rounds reached: bar i = i rounds. */
  bars: number[];
  reached: number;
  /** Most rounds first; ties go to whoever finished first. */
  best: { name: string; rounds: number }[];
}

const speedOf = (p: PublicQuestion): EchoSpeed => p.echo?.speed ?? 'normal';
/** A seat's presses, kept as "button@ms" in the pad's picks. */
const decode = (picked: string[]): EchoPress[] =>
  picked.map((s) => {
    const [b, at] = s.split('@').map(Number);
    return { b, at };
  });
const encode = (presses: EchoPress[]) => presses.map((p) => `${p.b}@${p.at}`);
const answerOf = (presses: EchoPress[], rounds: number): EchoAnswer => ({ rounds, presses: presses.map((p) => p.b) });

/** Controller seats: the small buttons are the game's four; the presenter page runs it for each seat. */
const echoPad: PadDef<EchoAnswer> = {
  keys: () => ['0', '1', '2', '3'],
  help: 'pad_help_echo',
  clocked: true,
  press(_keys, picked, button, ctx) {
    if (button === 0 || !ctx.seed) return { picked };
    const seq = echoSequence(ctx.seed);
    const before = decode(picked);
    const after = echoPress(seq, speedOf(ctx.q), before, button - 1, ctx.ms);
    if (after.length === before.length) return { picked };
    const v = echoView(seq, speedOf(ctx.q), after, ctx.ms);
    return v.stage === 'over' || v.stage === 'done' ? { picked: encode(after), answer: answerOf(after, v.rounds) } : { picked: encode(after) };
  },
  look(_keys, picked, ctx, answered): PadLook {
    const off: PadLook = { big: 'seat', small: ['off', 'off', 'off', 'off'] };
    if (!ctx.seed || answered) return off;
    const v = echoView(echoSequence(ctx.seed), speedOf(ctx.q), decode(picked), ctx.ms);
    const small = Array.from({ length: ECHO_BUTTONS }, (_, i): PadLook['small'][number] => {
      if (v.flash === i) return 'white';
      if (v.stage === 'show') return v.lit === i ? 'on' : 'off';
      return v.stage === 'input' ? 'on' : 'off';
    });
    return { big: 'seat', small };
  },
  due(_keys, picked, ctx) {
    if (!ctx.seed || ctx.ms < ctx.q.timeLimitSec * 1000 - DUE_EARLY_MS) return undefined;
    const presses = decode(picked);
    return answerOf(presses, echoView(echoSequence(ctx.seed), speedOf(ctx.q), presses, ctx.ms).rounds);
  },
};

export const echoType = {
  type: 'echo' as const,
  schemaVersion: 1,
  schema: echoSchema,
  answerSchema: echoAnswerSchema,
  /** Not official yet: admins-only until released in Settings → Features. */
  preview: true as const,
  /** Finishing early means a miss: the speed bonus doesn't apply. */
  untimed: true as const,
  playIssues(q: EchoQuestion): PlayIssue[] {
    // The game is the question: no prompt needed.
    return q.timeLimitSec < ECHO_TIME.min || q.timeLimitSec > ECHO_TIME.max ? [{ code: 'bad_echo_time' }] : [];
  },
  /** Replay the presses against this game's sequence; no more rounds than there was time to show. */
  settle(q: EchoQuestion, a: EchoAnswer, ctx: { seed: string; elapsedMs: number }): EchoAnswer | null {
    if (!a.presses) return null;
    let rounds = echoRounds(echoSequence(ctx.seed), a.presses);
    while (rounds > 0 && echoMinMs(q.speed, rounds) > ctx.elapsedMs + ECHO_SLACK_MS) rounds--;
    return { rounds };
  },
  accept: (_q: EchoQuestion, a: EchoAnswer): EchoAnswer | null => ({ rounds: a.rounds }),
  grade: (q: EchoQuestion, a: EchoAnswer): number => Math.min(1, a.rounds / Math.max(1, q.goal)),
  toPublic: (q: EchoQuestion): PublicQuestion => ({ ...publicBase(q), echo: { goal: q.goal, speed: q.speed } }),
  solution: (q: EchoQuestion): EchoSolution => ({ kind: 'echo', goal: q.goal }),
  summarize(q: EchoQuestion, entries: AnswerEntry<EchoAnswer>[]): EchoSummary {
    const top = Math.max(q.goal, ...entries.map((e) => e.answer.rounds));
    const bars = Array.from({ length: top + 1 }, () => 0);
    for (const e of entries) bars[e.answer.rounds]++;
    return {
      kind: 'echo',
      goal: q.goal,
      bars,
      reached: entries.filter((e) => e.answer.rounds >= q.goal).length,
      best: [...entries]
        .sort((a, b) => b.answer.rounds - a.answer.rounds || a.responseMs - b.responseMs)
        .slice(0, BEST_ECHOES)
        .map((e) => ({ name: e.name, rounds: e.answer.rounds })),
    };
  },
  describe: (_q: EchoQuestion, a: EchoAnswer) => `${a.rounds} 🔁`,
  /** The whole sequence (the Bullseye award). */
  bullseye: (_q: EchoQuestion, a: EchoAnswer) => a.rounds >= ECHO_MAX,
  mapImages: (q: EchoQuestion) => q,
  pad: echoPad,
};
