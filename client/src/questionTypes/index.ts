import { CATCH_TIME } from '../../../shared/catchGame';
import { ECHO_TIME } from '../../../shared/echoGame';
import { DART_TOP, MAX_ITEMS, MAX_PAIRS, MIN_ITEMS, MIN_PAIRS, NUMBER_LIMIT, PRICE_DECIMALS, type MatchPair, type OrderItem, type Option, type Question, type QuestionType } from '../../../shared/questionTypes';

// Client half of the question-type registry: how to create a fresh question
// and how to convert between types when the host switches the type picker.
// Editors live in ./editors.tsx, the live (phone / big screen) parts in ../live/types.tsx.

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

export const blankOption = (correct = false): Option => ({ id: newId(), text: '', image: null, correct });
export const blankItem = (): OrderItem => ({ id: newId(), text: '', image: null });
export const blankPair = (): MatchPair => ({ left: blankItem(), right: blankItem() });

const baseOf = (q?: Question) => ({
  id: q?.id ?? newId(),
  prompt: q?.prompt ?? '',
  image: q?.image ?? null,
  timeLimitSec: q?.timeLimitSec ?? 20,
  points: q?.points ?? 1000,
  speedBonus: q?.speedBonus ?? true,
  speedSteps: q?.speedSteps,
  game: q?.game,
  explanation: q?.explanation ?? '',
  wager: q?.wager ?? false,
  hint: q?.hint ?? '',
  reveal: q?.reveal ?? null,
  cover: q?.cover ?? null,
});

/** A counter maximum with room above the answer: 1, 2 or 5 and zeros, at least 2.5 times it. */
export function priceMax(answer: number): number {
  if (answer <= 0) return 0;
  const ten = 10 ** Math.floor(Math.log10(answer * 2.5));
  return Math.min(NUMBER_LIMIT, ten * ([1, 2, 5, 10].find((k) => k * ten >= answer * 2.5) ?? 10));
}

export function newQuestion(type: QuestionType = 'single'): Question {
  return convertQuestion({ ...baseOf(), type: 'single', options: [blankOption(), blankOption(), blankOption(), blankOption()] }, type, {
    trueLabel: '',
    falseLabel: '',
  });
}

/**
 * The question's answer list as options (order items and the left side of
 * pairs have no "correct" flag), or the stash.
 */
export function listOf(q: Question, stash?: Option[] | null): Option[] | null {
  if ('options' in q) return q.options;
  if ('items' in q) return q.items.map((it) => ({ ...it, correct: false }));
  if ('pairs' in q) return q.pairs.map((p) => ({ ...p.left, correct: false }));
  return stash ?? null;
}

/**
 * Switch a question's type, keeping everything that still makes sense.
 * `stash` = the answer list from before an earlier switch to a type without
 * one (true/false, number, pin), so switching back restores the host's answers.
 */
export function convertQuestion(
  q: Question,
  to: QuestionType,
  labels: { trueLabel: string; falseLabel: string },
  stash?: Option[] | null,
  /** Pairs from an earlier Match version of this question: their right sides come back. */
  pairStash?: MatchPair[] | null,
): Question {
  if (q.type === to) return q;
  const base = baseOf(q);
  if (to === 'true_false') {
    // If the first correct option reads like "false", keep that; default true.
    const firstCorrect = 'options' in q ? q.options.find((o) => o.correct) : undefined;
    const answer = firstCorrect ? firstCorrect.text.trim().toLowerCase() !== labels.falseLabel.toLowerCase() : true;
    return { ...base, type: 'true_false', answer };
  }
  if (to === 'number') {
    return { ...base, type: 'number', answer: null, tolerance: 0, maxDistance: 0, decimals: 0, unit: '', slider: null };
  }
  if (to === 'pin') {
    return { ...base, type: 'pin', target: null, radius: 0.05, maxDistance: 0.25, aspect: 1 };
  }
  if (to === 'catch') {
    // A mini game needs a bit of time: 30 s unless the question already allows one.
    const timeLimitSec = base.timeLimitSec >= CATCH_TIME.min && base.timeLimitSec <= CATCH_TIME.max ? base.timeLimitSec : 30;
    return { ...base, timeLimitSec, type: 'catch', coins: 30, mines: 12, speed: 'normal', goal: 20 };
  }
  if (to === 'clock') {
    // Room to press after the target (10 s ± 3 s).
    return { ...base, timeLimitSec: Math.max(base.timeLimitSec, 20), type: 'clock', targetSec: 10, shownSec: 3, marginSec: 3 };
  }
  if (to === 'cashout') return { ...base, type: 'cashout' };
  if (to === 'price') return { ...base, type: 'price', answer: q.type === 'number' && q.answer !== null && q.answer > 0 ? q.answer : null, max: q.type === 'number' ? priceMax(q.answer ?? 0) : 0, decimals: q.type === 'number' ? Math.min(PRICE_DECIMALS, q.decimals) : 0, unit: q.type === 'number' ? q.unit : '' };
  if (to === 'echo') {
    const timeLimitSec = base.timeLimitSec >= ECHO_TIME.min && base.timeLimitSec <= ECHO_TIME.max ? base.timeLimitSec : 60;
    return { ...base, timeLimitSec, type: 'echo', goal: 6, speed: 'normal' };
  }
  const scoring = 'scoring' in q ? q.scoring : to === 'order' || to === 'match' ? 'partial' : 'all_or_nothing';
  if (to === 'match') {
    // The list becomes the left column.
    const lefts = (listOf(q, stash) ?? []).slice(0, MAX_PAIRS);
    const rightOf = new Map((pairStash ?? []).map((p) => [p.left.id, p.right]));
    const pairs: MatchPair[] = lefts.map(({ id, text, image }) => ({ left: { id, text, image }, right: rightOf.get(id) ?? blankItem() }));
    while (pairs.length < MIN_PAIRS) pairs.push(blankPair());
    return { ...base, type: 'match', pairs, scoring };
  }
  if (to === 'order') {
    const items: OrderItem[] = (listOf(q, stash) ?? []).slice(0, MAX_ITEMS).map(({ id, text, image }) => ({ id, text, image }));
    while (items.length < MIN_ITEMS) items.push(blankItem());
    return { ...base, type: 'order', items, scoring };
  }
  const options =
    listOf(q, stash) ??
    (q.type === 'true_false'
      ? [
          { ...blankOption(q.answer), text: labels.trueLabel },
          { ...blankOption(!q.answer), text: labels.falseLabel },
        ]
      : [blankOption(), blankOption(), blankOption(), blankOption()]);
  if (to === 'single' || to === 'bomb' || to === 'dart') {
    // Exactly one correct answer: keep the first.
    let seen = false;
    const one = options.map((o) => {
      const correct = o.correct && !seen;
      if (o.correct) seen = true;
      return { ...o, correct };
    });
    // The dart is worth what's bet on it.
    if (to === 'dart') return { ...base, type: 'dart', options: one, points: DART_TOP, wager: false };
    // No bets on the bomb: nobody knows who will answer.
    return to === 'bomb' ? { ...base, type: 'bomb', options: one, wager: false } : { ...base, type: 'single', options: one };
  }
  if (to === 'odd') return { ...base, type: 'odd', options };
  if (to === 'buzz') {
    // Judged by the host: the first right option is what they listen for.
    const answer = options.find((o) => o.correct)?.text ?? '';
    return { ...base, type: 'buzz', options, judged: false, answer, answerSec: 5, penalty: 0 };
  }
  return { ...base, type: 'multi', options, scoring };
}

/** Deep-copy a question with fresh ids (for "duplicate question"). */
export function cloneQuestion(q: Question): Question {
  const copy = structuredClone(q);
  copy.id = newId();
  if ('options' in copy) copy.options = copy.options.map((o) => ({ ...o, id: newId() }));
  if ('items' in copy) copy.items = copy.items.map((it) => ({ ...it, id: newId() }));
  if ('pairs' in copy) copy.pairs = copy.pairs.map((p) => ({ left: { ...p.left, id: newId() }, right: { ...p.right, id: newId() } }));
  return copy;
}

export const TYPE_ICON: Record<QuestionType, string> = { true_false: '◐', single: '◉', multi: '☑', number: '#', order: '↕', match: '⇄', pin: '📍', catch: '🪣', clock: '⏱', cashout: '💰', odd: '🦄', echo: '🔁', buzz: '🔔', price: '🏷', bomb: '💣', dart: '🎯' };
/** Tile colour/shape per option position (colour also carries meaning for colour-blind players via the shape). */
export const OPTION_SHAPES = ['▲', '◆', '●', '■', '★', '⬢'];
