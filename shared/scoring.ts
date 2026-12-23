// Pure scoring (PLAN.md §4). Used by the live engine and by the editor's
// "what would this answer score?" hints, so both always agree.

export interface ScoreInput {
  /** Question points (0 = unscored). */
  points: number;
  timeLimitSec: number;
  speedBonus: boolean;
  /** The bonus drops in steps (see `stepShare`) instead of by `speedWeight`. */
  speedSteps?: boolean;
  /** Quiz setting in [0, 1]: 0 = speed ignored, 0.5 = last-second answer earns half, 1 = speed is everything. */
  speedWeight: number;
  /** From grade(): 1 correct, 0 wrong, in between for partial multi-select. */
  fraction: number;
  /** Server-measured response time (after latency compensation). */
  responseMs: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Stepped speed bonus: everything within the first second, 10 % less for each one after, never under half. */
export const stepShare = (responseMs: number) => clamp(110 - 10 * Math.ceil(responseMs / 1000), 50, 100) / 100;

/** Wager questions: the shares of their score a player can bet, in %. */
export const WAGER_SHARES = [0, 25, 50, 100] as const;

/**
 * What a bet of `share`% stakes. A player with fewer points than the
 * question is worth may bet that much anyway ("house money").
 */
export function wagerStake(score: number, points: number, share: number): number {
  return Math.round((Math.max(score, points) * share) / 100);
}

export function scoreAnswer(s: ScoreInput): number {
  if (s.points <= 0 || s.fraction <= 0) return 0;
  const used = clamp(s.responseMs / (s.timeLimitSec * 1000), 0, 1);
  const speedMult = !s.speedBonus ? 1 : s.speedSteps ? stepShare(s.responseMs) : 1 - clamp(s.speedWeight, 0, 1) * used;
  return Math.round(s.points * clamp(s.fraction, 0, 1) * speedMult);
}
