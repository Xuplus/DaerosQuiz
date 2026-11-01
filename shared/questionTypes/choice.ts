import type { AnswerEntry, AnswerLabels } from './common';

// The part shared by the "pick from options" types (true/false, single,
// multi): an answer is a set of tally keys (option ids, or 'true'/'false'),
// the reveal shows which keys were right and how many players picked each.

/** The correct tally keys. */
export interface ChoiceSolution {
  kind: 'choice';
  correct: string[];
}

/** Players who picked each key (multi: every ticked option counts). */
export interface ChoiceSummary {
  kind: 'choice';
  counts: Record<string, number>;
}

export function choiceParts<Q, A>(o: {
  /** Every tally key, in the quiz's order. */
  keys(q: Q): string[];
  correctKeys(q: Q): string[];
  /** The keys an answer picks. */
  toKeys(a: A): string[];
  /** Back from keys (games stored before answers became opaque JSON). */
  fromKeys(keys: string[]): A;
  label(q: Q, key: string, labels: AnswerLabels): string;
}) {
  return {
    /** Only keys this question has, no duplicates. */
    accept(q: Q, a: A): A | null {
      const keys = o.toKeys(a);
      const known = new Set(o.keys(q));
      return new Set(keys).size === keys.length && keys.every((k) => known.has(k)) ? a : null;
    },
    solution: (q: Q): ChoiceSolution => ({ kind: 'choice', correct: o.correctKeys(q) }),
    summarize(q: Q, entries: AnswerEntry<A>[]): ChoiceSummary {
      const counts: Record<string, number> = Object.fromEntries(o.keys(q).map((k) => [k, 0]));
      for (const e of entries) for (const k of o.toKeys(e.answer)) counts[k] = (counts[k] ?? 0) + 1;
      return { kind: 'choice', counts };
    },
    describe: (q: Q, a: A, labels: AnswerLabels) => o.toKeys(a).map((k) => o.label(q, k, labels)).join(' | '),
    pickedKeys: o.toKeys,
    fromKeys: o.fromKeys,
  };
}
