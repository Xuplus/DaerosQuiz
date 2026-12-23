import type { PublicGameState } from '../../../shared/protocol';
import type { RevealClock } from '../../../shared/reveal';
import { serverNow } from '../socket';

/**
 * The open question's clock as screens see it. A Buzz in turn stops it, like a
 * pause: it shows the time left when they buzzed (the server's `closesAt` is
 * null meanwhile), and a picture reveal holds still.
 */
export function questionClock(g: PublicGameState): RevealClock {
  if (!g.buzz) return g;
  return { phase: g.phase, openedAt: g.openedAt, closesAt: g.buzz.left === null ? null : g.buzz.at + g.buzz.left, pausedAt: g.buzz.at };
}

/** Time since the question opened on the server's clock (stopped while paused or during a turn); 0 if it isn't open. */
export function openMs(g: PublicGameState, now = serverNow()): number {
  const c = questionClock(g);
  if (c.phase !== 'open' || c.openedAt === null) return 0;
  return Math.max(0, (c.pausedAt ?? now) - c.openedAt);
}

/** What the open question's type UI needs to know about the game (see `LivePlay`). */
export function livePlay(g: PublicGameState) {
  return { seed: g.playSeed, clock: questionClock(g), pausedAt: g.pausedAt, buzz: g.buzz, bomb: g.bomb, dart: g.dart, locks: { n: g.answeredCount, total: g.playerCount } };
}
