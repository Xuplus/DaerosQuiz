import type { Option, Question, QuestionType } from '../../../shared/questionTypes';

// Client half of the question-type registry: how to create a fresh question
// and how to convert between types when the host switches the type picker.
// Editors live in ./editors.tsx.

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

export const blankOption = (correct = false): Option => ({ id: newId(), text: '', image: null, correct });

const baseOf = (q?: Question) => ({
  id: q?.id ?? newId(),
  prompt: q?.prompt ?? '',
  image: q?.image ?? null,
  timeLimitSec: q?.timeLimitSec ?? 20,
  points: q?.points ?? 1000,
  speedBonus: q?.speedBonus ?? true,
  explanation: q?.explanation ?? '',
  wager: q?.wager ?? false,
  hint: q?.hint ?? '',
});

export function newQuestion(type: QuestionType = 'single'): Question {
  return convertQuestion({ ...baseOf(), type: 'single', options: [blankOption(), blankOption(), blankOption(), blankOption()] }, type, {
    trueLabel: '',
    falseLabel: '',
  });
}

/** Switch a question's type, keeping everything that still makes sense. */
export function convertQuestion(q: Question, to: QuestionType, labels: { trueLabel: string; falseLabel: string }): Question {
  if (q.type === to) return q;
  const base = baseOf(q);
  if (to === 'true_false') {
    // If the first correct option reads like "false", keep that; default true.
    const firstCorrect = 'options' in q ? q.options.find((o) => o.correct) : undefined;
    const answer = firstCorrect ? firstCorrect.text.trim().toLowerCase() !== labels.falseLabel.toLowerCase() : true;
    return { ...base, type: 'true_false', answer };
  }
  const options =
    'options' in q
      ? q.options
      : [
          { ...blankOption(q.answer), text: labels.trueLabel },
          { ...blankOption(!q.answer), text: labels.falseLabel },
        ];
  if (to === 'single') {
    // Single-select allows exactly one correct answer: keep the first.
    let seen = false;
    return {
      ...base,
      type: 'single',
      options: options.map((o) => {
        const correct = o.correct && !seen;
        if (o.correct) seen = true;
        return { ...o, correct };
      }),
    };
  }
  return { ...base, type: 'multi', options, scoring: 'scoring' in q ? q.scoring : 'all_or_nothing' };
}

/** Deep-copy a question with fresh ids (for "duplicate question"). */
export function cloneQuestion(q: Question): Question {
  const copy = structuredClone(q);
  copy.id = newId();
  if ('options' in copy) copy.options = copy.options.map((o) => ({ ...o, id: newId() }));
  return copy;
}

export const TYPE_ICON: Record<QuestionType, string> = { true_false: '◐', single: '◉', multi: '☑' };
/** Tile colour/shape per option position (colour also carries meaning for colour-blind players via the shape). */
export const OPTION_SHAPES = ['▲', '◆', '●', '■', '★', '⬢'];
