import { z } from 'zod';
import { baseFields, commonIssues, publicBase, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Pin on image: players tap a spot on the question's image. Full points
// within `radius` of the target, falling off linearly to 0 at `maxDistance`.
// Positions are 0–1 fractions of the image (x from the left, y from the top),
// so screen size doesn't matter; distances are fractions of the image's
// longer side, so a circle stays a circle on a wide or tall picture.
// Answer = { x, y }.

/** Players named at the reveal. */
export const CLOSEST_PINS = 3;
/** Pins sent at the reveal are rounded to this many decimals (0.1% of the image: plenty, and small). */
const PIN_DECIMALS = 3;

const frac = z.number().finite().min(0).max(1);
export const pointSchema = z.object({ x: frac, y: frac });
export type Point = z.infer<typeof pointSchema>;

export const pinSchema = z.object({
  ...baseFields,
  type: z.literal('pin'),
  /** Where the answer is (null until the author places it). */
  target: pointSchema.nullable(),
  /** Full points within this distance (fraction of the image's longer side). */
  radius: z.number().finite().min(0).max(1),
  /** No points this far away, or further. */
  maxDistance: z.number().finite().min(0).max(1.5),
  /** The image's width / height, recorded by the editor (distances depend on it). */
  aspect: z.number().finite().min(0.05).max(20),
});
export type PinQuestion = z.infer<typeof pinSchema>;

/** The target and its full-points circle (reveal, host peek). */
export interface PinSolution {
  kind: 'pin';
  target: Point;
  radius: number;
}

/** Every pin (for the dots / heat map), how many landed inside the circle, and the closest players. */
export interface PinSummary {
  kind: 'pin';
  /** [x, y] pairs: half the size of objects on the wire. */
  pins: [number, number][];
  inside: number;
  /** Nearest first; ties go to the faster player. */
  closest: { name: string; distance: number }[];
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** Distance as a fraction of the image's longer side. */
export function pinDistance(a: Point, b: Point, aspect: number): number {
  const [sx, sy] = aspect >= 1 ? [1, 1 / aspect] : [aspect, 1];
  return Math.hypot((a.x - b.x) * sx, (a.y - b.y) * sy);
}

const away = (q: PinQuestion, a: Point) => (q.target ? pinDistance(a, q.target, q.aspect) : Infinity);
/** Floating-point slack, as for numbers. */
const EPS = 1e-9;

export const pinType = {
  type: 'pin' as const,
  schemaVersion: 1,
  schema: pinSchema,
  answerSchema: pointSchema,
  playIssues(q: PinQuestion): PlayIssue[] {
    const issues = commonIssues(q);
    if (!q.image) issues.push({ code: 'need_image' });
    if (!q.target) issues.push({ code: 'need_target' });
    if (q.maxDistance < q.radius) issues.push({ code: 'bad_distance' });
    return issues;
  },
  accept: (_q: PinQuestion, a: Point): Point => ({ x: round(a.x, 4), y: round(a.y, 4) }),
  grade(q: PinQuestion, a: Point): number {
    if (!q.target) return 0;
    const d = away(q, a);
    if (d <= q.radius + EPS) return 1;
    if (d >= q.maxDistance) return 0;
    return (q.maxDistance - d) / (q.maxDistance - q.radius);
  },
  toPublic: (q: PinQuestion): PublicQuestion => ({ ...publicBase(q), pin: { aspect: q.aspect } }),
  solution: (q: PinQuestion): PinSolution => ({ kind: 'pin', target: q.target ?? { x: 0.5, y: 0.5 }, radius: q.radius }),
  summarize(q: PinQuestion, entries: AnswerEntry<Point>[]): PinSummary {
    return {
      kind: 'pin',
      pins: entries.map((e) => [round(e.answer.x, PIN_DECIMALS), round(e.answer.y, PIN_DECIMALS)]),
      inside: entries.filter((e) => away(q, e.answer) <= q.radius + EPS).length,
      closest: [...entries]
        .sort((a, b) => away(q, a.answer) - away(q, b.answer) || a.responseMs - b.responseMs)
        .slice(0, CLOSEST_PINS)
        .map((e) => ({ name: e.name, distance: round(away(q, e.answer), 4) })),
    };
  },
  describe: (q: PinQuestion, a: Point) => {
    const pct = (n: number) => `${round(n * 100, 1)}%`;
    return `${pct(a.x)}, ${pct(a.y)}${q.target ? ` (${pct(away(q, a))} away)` : ''}`;
  },
  /** How far from the target (the Eagle eye award: the room's closest pin). */
  distance: away,
  mapImages: (q: PinQuestion) => q,
};
