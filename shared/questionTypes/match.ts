import { z } from 'zod';
import { baseFields, commonIssues, emptyOptionIssues, itemId, mediaRef, publicBase, publicOptions, seededShuffle, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Match pairs: 3–5 pairs, a left and a right side each. Players link every
// left item to a right one. Both columns are scrambled (seeded by the
// question id) and the sides have ids of their own, so nothing on screen
// says which right goes with which left. Answer = [leftId, rightId] links.

export const MIN_PAIRS = 3;
export const MAX_PAIRS = 5;

export const matchSideSchema = z.object({
  id: itemId,
  text: z.string().max(120),
  image: mediaRef.nullable(),
});
export type MatchSide = z.infer<typeof matchSideSchema>;

export const matchPairSchema = z.object({ left: matchSideSchema, right: matchSideSchema });
export type MatchPair = z.infer<typeof matchPairSchema>;

export const matchSchema = z.object({
  ...baseFields,
  type: z.literal('match'),
  pairs: z.array(matchPairSchema).min(MIN_PAIRS).max(MAX_PAIRS),
  /** partial: share of pairs linked right. all_or_nothing: every pair. */
  scoring: z.enum(['all_or_nothing', 'partial']),
});
export type MatchQuestion = z.infer<typeof matchSchema>;

type Link = [string, string];

/** The right links, in the author's pair order. */
export interface MatchSolution {
  kind: 'match';
  pairs: Link[];
}

/** Players who linked each pair right (author order), and who got them all. */
export interface MatchSummary {
  kind: 'match';
  pairs: number[];
  perfect: number;
}

const hits = (q: MatchQuestion, a: Link[]) => {
  const linked = new Map(a);
  return q.pairs.filter((p) => linked.get(p.left.id) === p.right.id).length;
};

/**
 * Both columns as everyone sees them, scrambled the same way on every screen.
 * The right column never lines up with the left one row by row.
 */
function columns(q: MatchQuestion): { left: MatchSide[]; right: MatchSide[] } {
  const left = seededShuffle(q.pairs, `${q.id}:l`);
  const right = seededShuffle(q.pairs, `${q.id}:r`);
  if (right.every((p, i) => p === left[i])) right.push(right.shift()!);
  return { left: left.map((p) => p.left), right: right.map((p) => p.right) };
}

export const matchType = {
  type: 'match' as const,
  schemaVersion: 1,
  schema: matchSchema,
  answerSchema: z.array(z.tuple([itemId, itemId])).max(MAX_PAIRS),
  playIssues(q: MatchQuestion): PlayIssue[] {
    return [...commonIssues(q), ...emptyOptionIssues(q.pairs.map((p) => p.left), 'empty_left'), ...emptyOptionIssues(q.pairs.map((p) => p.right), 'empty_right')];
  },
  /** Every left linked to a different right, all known ids. */
  accept(q: MatchQuestion, a: Link[]): Link[] | null {
    const lefts = new Set(q.pairs.map((p) => p.left.id));
    const rights = new Set(q.pairs.map((p) => p.right.id));
    const ok =
      a.length === q.pairs.length &&
      new Set(a.map(([l]) => l)).size === a.length &&
      new Set(a.map(([, r]) => r)).size === a.length &&
      a.every(([l, r]) => lefts.has(l) && rights.has(r));
    return ok ? a : null;
  },
  grade(q: MatchQuestion, a: Link[]): number {
    const n = hits(q, a);
    if (q.scoring === 'all_or_nothing') return n === q.pairs.length ? 1 : 0;
    return n / q.pairs.length;
  },
  toPublic(q: MatchQuestion): PublicQuestion {
    const { left, right } = columns(q);
    return { ...publicBase(q), match: { left: publicOptions(left), right: publicOptions(right) } };
  },
  solution: (q: MatchQuestion): MatchSolution => ({ kind: 'match', pairs: q.pairs.map((p) => [p.left.id, p.right.id]) }),
  summarize(q: MatchQuestion, entries: AnswerEntry<Link[]>[]): MatchSummary {
    const maps = entries.map((e) => new Map(e.answer));
    return {
      kind: 'match',
      pairs: q.pairs.map((p) => maps.filter((m) => m.get(p.left.id) === p.right.id).length),
      perfect: entries.filter((e) => hits(q, e.answer) === q.pairs.length).length,
    };
  },
  describe(q: MatchQuestion, a: Link[]): string {
    const name = (side: 'left' | 'right', id: string) => {
      const i = q.pairs.findIndex((p) => p[side].id === id);
      return q.pairs[i]?.[side].text || `#${i + 1}`;
    };
    // In the author's order, so rows line up across players in a CSV.
    const linked = new Map(a);
    return q.pairs
      .filter((p) => linked.has(p.left.id))
      .map((p) => `${name('left', p.left.id)} → ${name('right', linked.get(p.left.id)!)}`)
      .join(' | ');
  },
  mapImages: (q: MatchQuestion, f: (ref: string | null) => string | null): MatchQuestion => ({
    ...q,
    pairs: q.pairs.map((p) => ({ left: { ...p.left, image: f(p.left.image) }, right: { ...p.right, image: f(p.right.image) } })),
  }),
};
