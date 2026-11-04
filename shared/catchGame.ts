// Coin catch: the mini game's rules, shared by the phone (which plays it) and
// the server (which replays the player's moves to score them).
//
// The game runs on each phone, in fixed ticks that follow the server clock, so
// the network carries nothing while it's played: the phone sends one answer at
// the end with the bucket's target position for every tick, and the server runs
// the same simulation from the same seed. Everything is integer maths, so both
// sides always agree.
//
// The field is FIELD_W × FIELD_H units (2:3, portrait). Coins and mines fall
// from the top; the bucket slides along the bottom towards the player's finger.
// A coin that drops into the bucket counts; a mine that does ends the game.

export const FIELD_W = 1000;
export const FIELD_H = 1500;
export const TICK_MS = 40;
/** "Ready… go!" after the question opens, and a margin at the end so the last answers arrive in time. */
export const CATCH_START_MS = 1500;
export const CATCH_END_MS = 1000;
/** Shortest and longest question for a mini game. */
export const CATCH_TIME = { min: 10, max: 120 } as const;
export const CATCH_LIMITS = { coins: { min: 5, max: 100 }, mines: { min: 0, max: 60 } } as const;

export const BUCKET_HALF = 90;
/** Where items drop into the bucket (its rim). */
export const BUCKET_Y = 1340;
export const BUCKET_H = 110;
/** How far the bucket moves per tick at most (it takes 0.4 s to cross the field). */
export const BUCKET_STEP = 100;
export const ITEM_R = 40;
/** How close (centre to centre) an item must land to drop in: coins are forgiving, mines a little less. */
const COIN_REACH = BUCKET_HALF + Math.round(ITEM_R * 0.6);
const MINE_REACH = BUCKET_HALF + Math.round(ITEM_R * 0.25);
/** No mines in the first part of the rain. */
const MINE_GRACE = 0.15;

export const CATCH_SPEEDS = ['slow', 'normal', 'fast'] as const;
export type CatchSpeed = (typeof CATCH_SPEEDS)[number];
/** Fall speed in units per second at the start and the end (the rain speeds up). */
const SPEED: Record<CatchSpeed, [number, number]> = { slow: [1000, 1500], normal: [1300, 2000], fast: [1700, 2700] };

export interface CatchSettings {
  timeLimitSec: number;
  coins: number;
  mines: number;
  speed: CatchSpeed;
}

export interface CatchOutcome {
  coins: number;
  /** A mine ended the game. */
  mine: boolean;
  /** Ticks played. */
  ticks: number;
}

/** How many ticks the game lasts for a question of this length. */
export function catchTicks(timeLimitSec: number): number {
  return Math.max(0, Math.floor((timeLimitSec * 1000 - CATCH_START_MS - CATCH_END_MS) / TICK_MS));
}
/** The most ticks any mini game can have (answer size limit). */
export const MAX_CATCH_TICKS = catchTicks(CATCH_TIME.max);

/** The tick a game is at, `at` ms after the question opened (0 during "ready…"). */
export const tickAt = (sinceOpenMs: number, total: number) => Math.min(total, Math.max(0, Math.floor((sinceOpenMs - CATCH_START_MS) / TICK_MS)));

export interface Drop {
  tick: number;
  x: number;
  mine: boolean;
  /** Units per tick. */
  v: number;
}

/** A small seeded generator (mulberry32 on an FNV hash of the seed): unsigned 32-bit ints. */
function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return (n: number) => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const perTick = (unitsPerSec: number) => Math.round((unitsPerSec * TICK_MS) / 1000);

/** The whole rain, in the order things fall. The same seed always gives the same rain. */
export function catchDrops(s: CatchSettings, seed: string): Drop[] {
  const total = catchTicks(s.timeLimitSec);
  const [from, to] = SPEED[s.speed].map(perTick);
  // Everything spawned must reach the bucket before time is up (the rain only speeds up).
  const window = Math.max(1, total - Math.ceil((BUCKET_Y + ITEM_R) / from) - 2);
  const grace = Math.floor(window * MINE_GRACE);
  const rand = rng(seed);
  const spread = (i: number, n: number, start: number, len: number) => start + Math.floor(((i * 1000 + rand(1000)) * len) / (n * 1000));
  const drop = (tick: number, mine: boolean): Drop => ({
    tick,
    mine,
    x: ITEM_R + rand(FIELD_W - 2 * ITEM_R + 1),
    v: from + Math.floor(((to - from) * tick) / Math.max(1, total)) + rand(Math.max(1, Math.round(from / 6))),
  });
  const out: Drop[] = [];
  for (let i = 0; i < s.coins; i++) out.push(drop(spread(i, s.coins, 0, window), false));
  for (let i = 0; i < s.mines; i++) out.push(drop(spread(i, s.mines, grace, window - grace), true));
  // Stable order: by tick, coins before mines, then left to right.
  return out.sort((a, b) => a.tick - b.tick || Number(a.mine) - Number(b.mine) || a.x - b.x);
}

export interface FallingItem {
  x: number;
  y: number;
  /** Where it was a tick ago (for smooth drawing between ticks). */
  py: number;
  mine: boolean;
  v: number;
  /** Dropped into the bucket on this tick (coin) or blew up (mine). */
  caught: boolean;
}

/** One game in progress. `step` advances one tick with the bucket heading for `target`. */
export class CatchSim {
  readonly total: number;
  readonly drops: Drop[];
  tick = 0;
  coins = 0;
  mine = false;
  bucket = FIELD_W / 2;
  items: FallingItem[] = [];
  private next = 0;

  /** `watch`: no bucket, just the rain (the big screen). */
  constructor(
    s: CatchSettings,
    seed: string,
    readonly watch = false,
  ) {
    this.total = catchTicks(s.timeLimitSec);
    this.drops = catchDrops(s, seed);
  }

  get over(): boolean {
    return this.mine || this.tick >= this.total;
  }

  outcome(): CatchOutcome {
    return { coins: this.coins, mine: this.mine, ticks: this.tick };
  }

  step(target: number): void {
    if (this.over) return;
    const t = Math.min(FIELD_W - BUCKET_HALF, Math.max(BUCKET_HALF, Math.round(target)));
    this.bucket += Math.max(-BUCKET_STEP, Math.min(BUCKET_STEP, t - this.bucket));
    while (this.next < this.drops.length && this.drops[this.next].tick <= this.tick) {
      const d = this.drops[this.next++];
      this.items.push({ x: d.x, y: -ITEM_R, py: -ITEM_R, mine: d.mine, v: d.v, caught: false });
    }
    const kept: FallingItem[] = [];
    for (const it of this.items) {
      if (it.caught) continue; // shown for one tick, then gone
      it.py = it.y;
      it.y += it.v;
      if (!this.watch && it.py < BUCKET_Y && it.y >= BUCKET_Y && Math.abs(it.x - this.bucket) <= (it.mine ? MINE_REACH : COIN_REACH)) {
        it.caught = true;
        if (it.mine) this.mine = true;
        else this.coins++;
      }
      if (it.y - ITEM_R < FIELD_H) kept.push(it);
    }
    this.items = kept;
    this.tick++;
  }
}

/** Play a whole game from the bucket targets, one per tick (the server's check). */
export function replayCatch(s: CatchSettings, seed: string, moves: readonly number[]): CatchOutcome {
  const sim = new CatchSim(s, seed);
  for (const m of moves) {
    if (sim.over) break;
    sim.step(m);
  }
  return sim.outcome();
}
