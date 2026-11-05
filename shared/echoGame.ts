// Echo, the mini game: the four buttons light up in a sequence and players
// press it back, one step longer each round, until they miss or time runs out.
// Everyone gets the same sequence (from the question's seed) and plays at their
// own pace. Pure and deterministic: the phone, the presenter page (for
// controller seats) and the server (checking an answer) all use these.
import { seededRandom } from './questionTypes/common';

export const ECHO_SPEEDS = ['slow', 'normal', 'fast'] as const;
export type EchoSpeed = (typeof ECHO_SPEEDS)[number];
/** One step of the sequence being shown: lit for ECHO_LIT_SHARE of it, then dark. */
export const ECHO_STEP_MS: Record<EchoSpeed, number> = { slow: 800, normal: 600, fast: 420 };
export const ECHO_LIT_SHARE = 0.7;
/** The first round starts this long after the question opens (time to look up). */
export const ECHO_START_MS = 2000;
/** Between finishing a round and the next one being shown. */
export const ECHO_GAP_MS = 900;
/** The longest sequence. */
export const ECHO_MAX = 30;
export const ECHO_BUTTONS = 4;
/** A press lights its button white this long. */
export const ECHO_FLASH_MS = 200;
/** The time limits that fit the game (seconds). */
export const ECHO_TIME = { min: 20, max: 240 } as const;

/** The buttons (0–3) to press, in order: the same for everyone with this seed. */
export function echoSequence(seed: string): number[] {
  const rand = seededRandom(`echo:${seed}`);
  return Array.from({ length: ECHO_MAX }, () => Math.floor(rand() * ECHO_BUTTONS));
}

/** A press: button 0–3, `at` ms since the question opened. */
export interface EchoPress {
  b: number;
  at: number;
}

export type EchoStage = 'wait' | 'show' | 'input' | 'over' | 'done';

export interface EchoView {
  /** wait = between rounds; show = the sequence is playing; input = the player's turn; over = missed; done = the whole sequence. */
  stage: EchoStage;
  /** The round being played (1 = one step). */
  round: number;
  /** Rounds finished. */
  rounds: number;
  /** The button lit by the sequence right now (show). */
  lit: number | null;
  /** The button just pressed (lit white for a moment). */
  flash: number | null;
  /** Presses so far in this round. */
  entered: number;
}

/** Where a player is at `ms`, given the presses they made (only ones made on their turn count). */
export function echoView(seq: readonly number[], speed: EchoSpeed, presses: readonly EchoPress[], ms: number): EchoView {
  const step = ECHO_STEP_MS[speed];
  const last = presses[presses.length - 1];
  const flash = last && ms - last.at >= 0 && ms - last.at < ECHO_FLASH_MS ? last.b : null;
  let start = ECHO_START_MS;
  let i = 0;
  for (let round = 1; ; round++) {
    let entered = 0;
    while (entered < round && i < presses.length) {
      if (presses[i].b !== seq[entered]) return { stage: 'over', round, rounds: round - 1, lit: null, flash, entered };
      entered++;
      i++;
    }
    if (entered < round) {
      const base = { round, rounds: round - 1, flash, entered };
      if (ms < start) return { ...base, stage: 'wait', lit: null };
      const into = ms - start;
      if (entered === 0 && into < round * step) {
        const k = Math.floor(into / step);
        return { ...base, stage: 'show', lit: into - k * step < step * ECHO_LIT_SHARE ? seq[k] : null };
      }
      return { ...base, stage: 'input', lit: null };
    }
    if (round >= Math.min(ECHO_MAX, seq.length)) return { stage: 'done', round, rounds: round, lit: null, flash, entered };
    start = presses[i - 1].at + ECHO_GAP_MS;
  }
}

/** A press at `ms`: the presses after it (unchanged when it isn't the player's turn). */
export function echoPress(seq: readonly number[], speed: EchoSpeed, presses: readonly EchoPress[], b: number, ms: number): EchoPress[] {
  const v = echoView(seq, speed, presses, ms);
  return v.stage === 'input' ? [...presses, { b, at: ms }] : [...presses];
}

/** Rounds finished by these presses (the server's replay: only the buttons matter). */
export function echoRounds(seq: readonly number[], buttons: readonly number[]): number {
  let i = 0;
  for (let round = 1; round <= Math.min(ECHO_MAX, seq.length); round++) {
    for (let j = 0; j < round; j++, i++) if (i >= buttons.length || buttons[i] !== seq[j]) return round - 1;
  }
  return Math.min(ECHO_MAX, seq.length);
}

/** The least time `rounds` rounds can take (each sequence shown in full, the presses instant). */
export function echoMinMs(speed: EchoSpeed, rounds: number): number {
  if (rounds <= 0) return 0;
  return ECHO_START_MS + (ECHO_STEP_MS[speed] * rounds * (rounds + 1)) / 2 + (rounds - 1) * ECHO_GAP_MS;
}
