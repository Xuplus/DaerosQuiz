import { z } from 'zod';
import { sequencePad } from './pad';
import { baseFields, commonIssues, emptyOptionIssues, itemId, mediaRef, publicBase, publicOptions, seededShuffle, type AnswerEntry, type PlayIssue, type PublicQuestion } from './common';

// Order it: put 3–6 items in sequence. The author lists them in the right
// order; players get them scrambled. Answer = every item id, in the player's order.

export const MIN_ITEMS = 3;
export const MAX_ITEMS = 6;

export const orderItemSchema = z.object({
  id: itemId,
  text: z.string().max(120),
  image: mediaRef.nullable(),
});
export type OrderItem = z.infer<typeof orderItemSchema>;

export const orderSchema = z.object({
  ...baseFields,
  type: z.literal('order'),
  /** In the correct order. */
  items: z.array(orderItemSchema).min(MIN_ITEMS).max(MAX_ITEMS),
  /** partial: share of items in the right place. all_or_nothing: the whole order. */
  scoring: z.enum(['all_or_nothing', 'partial']),
});
export type OrderQuestion = z.infer<typeof orderSchema>;

/** The right order (item ids). */
export interface OrderSolution {
  kind: 'order';
  order: string[];
}

/** Players who had the right item in each position, and the whole order right. */
export interface OrderSummary {
  kind: 'order';
  positions: number[];
  perfect: number;
}

const hits = (q: OrderQuestion, a: string[]) => q.items.filter((it, i) => a[i] === it.id).length;

/**
 * The items as everyone sees them: scrambled the same way on every screen
 * (seeded by the question id), and never already in the right order.
 */
function scrambled(q: OrderQuestion): OrderItem[] {
  const out = seededShuffle(q.items, q.id);
  if (out.every((it, i) => it.id === q.items[i].id)) out.push(out.shift()!);
  return out;
}

export const orderType = {
  type: 'order' as const,
  schemaVersion: 1,
  schema: orderSchema,
  answerSchema: z.array(itemId).max(MAX_ITEMS),
  playIssues(q: OrderQuestion): PlayIssue[] {
    return [...commonIssues(q), ...emptyOptionIssues(q.items, 'empty_item')];
  },
  /** Every item exactly once. */
  accept(q: OrderQuestion, a: string[]): string[] | null {
    const known = new Set(q.items.map((it) => it.id));
    return a.length === q.items.length && new Set(a).size === a.length && a.every((id) => known.has(id)) ? a : null;
  },
  grade(q: OrderQuestion, a: string[]): number {
    const n = hits(q, a);
    if (q.scoring === 'all_or_nothing') return n === q.items.length ? 1 : 0;
    return n / q.items.length;
  },
  toPublic: (q: OrderQuestion): PublicQuestion => ({ ...publicBase(q), options: publicOptions(scrambled(q)) }),
  /** Controllers: press the items in order (up to 4 items). */
  pad: sequencePad,
  solution: (q: OrderQuestion): OrderSolution => ({ kind: 'order', order: q.items.map((it) => it.id) }),
  summarize(q: OrderQuestion, entries: AnswerEntry<string[]>[]): OrderSummary {
    return {
      kind: 'order',
      positions: q.items.map((it, i) => entries.filter((e) => e.answer[i] === it.id).length),
      perfect: entries.filter((e) => hits(q, e.answer) === q.items.length).length,
    };
  },
  describe: (q: OrderQuestion, a: string[]) =>
    a.map((id) => {
      const i = q.items.findIndex((it) => it.id === id);
      return q.items[i]?.text || `#${i + 1}`;
    }).join(' → '),
  mapImages: (q: OrderQuestion, f: (ref: string | null) => string | null): OrderQuestion => ({ ...q, items: q.items.map((it) => ({ ...it, image: f(it.image) })) }),
};
