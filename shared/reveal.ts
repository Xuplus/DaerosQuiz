import { seededShuffle, type Point, type RevealEffect, type RevealPattern, type RevealSettings } from './questionTypes/common';

// Picture reveal: how far the picture has cleared up, and what each effect
// draws at a given progress (0 = fully hidden, 1 = clear). Pure maths, so the
// big screen, the host screen and the editor's preview all draw the same
// thing, and tests can check it. The drawing itself is client/src/live/Reveal.tsx.

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
/** Geometric interpolation: from `a` to `b` in equal ratios, which reads as steady for zoom and resolution. */
const geo = (a: number, b: number, p: number) => a * (b / a) ** p;

/** The live timing a reveal follows (a subset of the game state). */
export interface RevealClock {
  phase: string;
  openedAt: number | null;
  closesAt: number | null;
  pausedAt: number | null;
}

/** Effects that can stay at their starting level (blocks would stay all black). */
export const HOLDABLE_EFFECTS: readonly RevealEffect[] = ['pixelate', 'zoom', 'blur', 'spotlight', 'tiles'];
/** Whether this reveal stays at its starting level until the answer is shown, instead of clearing up. */
export const revealHolds = (r: Pick<RevealSettings, 'effect' | 'hold'>) => r.hold === true && HOLDABLE_EFFECTS.includes(r.effect);

/**
 * Progress 0–1 at server time `now`: hidden during the intro, clearing up while
 * the question is open (frozen while paused), clear from `until` × the answer time on.
 * With `hold` it stays at 0 while open and only clears at the reveal.
 */
export function revealProgress(g: RevealClock, until: number, now: number, hold = false): number {
  if (g.phase === 'intro' || g.phase === 'wager') return 0;
  if (g.phase !== 'open' || g.openedAt === null || g.closesAt === null) return 1;
  if (hold) return 0;
  const total = g.closesAt - g.openedAt;
  if (total <= 0) return 1;
  const at = g.pausedAt ?? now;
  return clamp((at - g.openedAt) / total / until, 0, 1);
}

/** Pixelate: past this many pixels across the picture is shown as it is. */
export const MAX_PIXELS = 128;
/** Pixels across at progress `p`, or null when the picture is clear. */
export function pixelsAt(r: RevealSettings, p: number): number | null {
  if (p >= 1) return null;
  const n = Math.round(geo(r.pixels, MAX_PIXELS, p));
  return n >= MAX_PIXELS ? null : n;
}

/** Pixelate: rows for `cols` pixels across, so pixels stay square (no cap: they go up to full resolution). */
export const pixelRows = (cols: number, aspect: number) => Math.max(1, Math.round(cols / aspect));

/** Zoom: magnification and the window shown (fractions of the image), centred on the focus where it can be. */
export function zoomAt(r: RevealSettings, p: number): { scale: number; left: number; top: number } {
  const scale = p >= 1 ? 1 : geo(r.zoom, 1, p);
  const w = 1 / scale;
  return { scale, left: clamp(r.focus.x - w / 2, 0, 1 - w), top: clamp(r.focus.y - w / 2, 0, 1 - w) };
}

/** The image spot under a point of a zoomed view (both 0–1), so a tap on the preview picks the right place. */
export function zoomViewToImage(z: { scale: number; left: number; top: number }, view: Point): Point {
  return { x: clamp(z.left + view.x / z.scale, 0, 1), y: clamp(z.top + view.y / z.scale, 0, 1) };
}

/** Blur: radius as a share of the image width. Eases out, so the last stretch isn't a long sharp-ish wait. */
export function blurAt(r: RevealSettings, p: number): number {
  return p >= 1 ? 0 : r.blur * (1 - p) ** 1.5;
}

/** Spotlight: the radius (share of the longer side) that uncovers every corner from the focus. */
export function spotlightFull(focus: Point, aspect: number): number {
  const [sx, sy] = aspect >= 1 ? [1, 1 / aspect] : [aspect, 1];
  const dx = Math.max(focus.x, 1 - focus.x) * sx;
  const dy = Math.max(focus.y, 1 - focus.y) * sy;
  return Math.hypot(dx, dy);
}
/** Spotlight radius at `p`, or null once nothing is covered. */
export function spotlightAt(r: RevealSettings, p: number, aspect: number): number | null {
  if (p >= 1) return null;
  return geo(r.radius, Math.max(r.radius, spotlightFull(r.focus, aspect)), p);
}

/** Rows of a grid (blocks, tiles) with `cols` columns over a picture of this aspect, so cells come out roughly square. */
export const gridRows = (cols: number, aspect: number) => clamp(Math.round(cols / aspect), 1, 24);

/**
 * Cells of a cols × rows grid in the order a pattern takes them. Same inputs →
 * same order on every screen (`seed` is the image, for the random parts).
 */
export function cellOrder(cols: number, rows: number, pattern: RevealPattern, seed: string): number[] {
  const all = Array.from({ length: cols * rows }, (_, i) => i);
  const rc = (i: number) => ({ r: Math.floor(i / cols), c: i % cols });
  // Ties (same distance from the centre…) go in a seeded random order, not in reading order.
  const rank = new Map(seededShuffle(all, seed).map((cell, i) => [cell, i]));
  const by = (key: (i: number) => number) => [...all].sort((a, b) => key(a) - key(b) || rank.get(a)! - rank.get(b)!);
  switch (pattern) {
    case 'random':
      return seededShuffle(all, seed);
    case 'rows':
      return all;
    case 'columns':
      return by((i) => rc(i).c * rows + rc(i).r);
    case 'diagonal':
      return by((i) => rc(i).r + rc(i).c);
    case 'center': {
      const cx = (cols - 1) / 2;
      const cy = (rows - 1) / 2;
      return by((i) => Math.hypot(rc(i).c - cx, rc(i).r - cy));
    }
    case 'spiral':
      return spiral(cols, rows);
  }
}

/** Clockwise from the top-left corner, ring by ring: the middle comes last. */
function spiral(cols: number, rows: number): number[] {
  const out: number[] = [];
  let [top, bottom, left, right] = [0, rows - 1, 0, cols - 1];
  while (top <= bottom && left <= right) {
    for (let c = left; c <= right; c++) out.push(top * cols + c);
    for (let r = top + 1; r <= bottom; r++) out.push(r * cols + right);
    if (top < bottom) for (let c = right - 1; c >= left; c--) out.push(bottom * cols + c);
    if (left < right) for (let r = bottom - 1; r > top; r--) out.push(r * cols + left);
    top++;
    bottom--;
    left++;
    right--;
  }
  return out;
}

/** How many of `total` cells are uncovered (or back in place) at progress `p`. */
export const cellsDone = (total: number, p: number) => (p >= 1 ? total : clamp(Math.floor(p * total), 0, total));

/**
 * Tiles: where each tile sits (tile index → cell index) once the first `done`
 * tiles of `order` are back in place. The others share the remaining cells in a
 * seeded cycle, each one cell along, so none of them is home by chance; putting a
 * tile back moves only it and one neighbour.
 */
export function tileLayout(order: number[], done: number, seed: string): number[] {
  const at = Array.from({ length: order.length }, (_, i) => i);
  const placed = new Set(order.slice(0, done));
  const loose = seededShuffle(at, `${seed}:tiles`).filter((i) => !placed.has(i));
  if (loose.length > 1) loose.forEach((tile, j) => (at[tile] = loose[(j + 1) % loose.length]));
  return at;
}
