import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  MAX_DECIMALS,
  MAX_ITEMS,
  MAX_OPTIONS,
  MIN_ITEMS,
  MIN_OPTIONS,
  NUMBER_LIMIT,
  UNIT_MAX,
  POINT_PRESETS,
  QUESTION_TYPE_IDS,
  TIME_LIMITS,
  WAGER_HINT_MAX,
  playIssues,
  roundTo,
  type MultiQuestion,
  type NumberQuestion,
  type Option,
  type OrderItem,
  type OrderQuestion,
  type Question,
  type QuestionType,
  type SingleQuestion,
  type TrueFalseQuestion,
} from '../../../shared/questionTypes';
import { scoreAnswer } from '../../../shared/scoring';
import { ImagePicker } from '../ImagePicker';
import { useT } from '../i18n';
import { OPTION_SHAPES, TYPE_ICON, blankItem, blankOption, convertQuestion } from './index';

type Change<Q> = (q: Q) => void;

/** The full editor for one question: shared fields + the type-specific part. */
export function QuestionEditor({
  q,
  index,
  speedWeight,
  onChange,
}: {
  q: Question;
  index: number;
  speedWeight: number;
  onChange: Change<Question>;
}) {
  const t = useT();
  const issues = playIssues(q);
  const set = <K extends keyof Question>(k: K, v: Question[K]) => onChange({ ...q, [k]: v } as Question);
  const labels = { trueLabel: t('true'), falseLabel: t('false') };
  // Switching to True/False or a number drops the answer list; keep it so switching
  // back restores the host's answers (and their images) instead of losing them.
  const stash = useRef<Option[] | null>(null);
  const switchType = (type: QuestionType) => {
    if ('options' in q) stash.current = q.options;
    onChange(convertQuestion(q, type, labels, stash.current));
  };
  const score = (responseMs: number) =>
    scoreAnswer({ points: q.points, timeLimitSec: q.timeLimitSec, speedBonus: q.speedBonus, speedWeight, fraction: 1, responseMs });

  return (
    <div className="question-editor">
      <div className="row-between">
        <h3>{t('question_n', { n: index + 1 })}</h3>
        <div className="type-picker" role="radiogroup" aria-label={t('type')}>
          {QUESTION_TYPE_IDS.map((type) => (
            <button
              key={type}
              type="button"
              role="radio"
              aria-checked={q.type === type}
              className={q.type === type ? 'active' : ''}
              onClick={() => switchType(type)}
            >
              {TYPE_ICON[type]} {t(`type_${type}`)}
            </button>
          ))}
        </div>
      </div>

      <textarea
        className="prompt"
        rows={2}
        maxLength={300}
        placeholder={t('prompt_ph')}
        value={q.prompt}
        onChange={(e) => set('prompt', e.target.value)}
      />
      <ImagePicker value={q.image} onChange={(ref) => set('image', ref)} />

      <TypeEditor q={q} onChange={onChange} />

      <div className="field-row">
        <label>
          {t('time_limit')}
          <select value={q.timeLimitSec} onChange={(e) => set('timeLimitSec', Number(e.target.value))}>
            {TIME_LIMITS.map((s) => (
              <option key={s} value={s}>
                {t('seconds', { n: s })}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('points')}
          <select value={q.points} onChange={(e) => set('points', Number(e.target.value))}>
            {/* Imported quizzes may carry a non-preset value; keep it selectable. */}
            {[...new Set<number>([...POINT_PRESETS, q.points])].sort((a, b) => a - b).map((p) => (
              <option key={p} value={p}>
                {(POINT_PRESETS as readonly number[]).includes(p) ? t(`points_${p}`) : p}
              </option>
            ))}
          </select>
        </label>
      </div>
      {q.points > 0 && (
        <>
          <label className="check">
            <input type="checkbox" checked={q.speedBonus} onChange={(e) => set('speedBonus', e.target.checked)} />
            {t('speed_bonus')}
          </label>
          <p className="hint">{t('score_hint', { fast: score(0), slow: score(q.timeLimitSec * 1000) })}</p>
          <label className="check">
            <input type="checkbox" checked={!!q.wager} onChange={(e) => set('wager', e.target.checked)} />
            🎲 {t('wager_question')}
          </label>
          {q.wager && (
            <label>
              {t('wager_hint_label')}
              <input maxLength={WAGER_HINT_MAX} placeholder={t('wager_hint_ph')} value={q.hint ?? ''} onChange={(e) => set('hint', e.target.value)} />
            </label>
          )}
        </>
      )}

      <label>
        {t('explanation')}
        <input maxLength={300} placeholder={t('explanation_ph')} value={q.explanation} onChange={(e) => set('explanation', e.target.value)} />
      </label>

      {issues.length > 0 && (
        <ul className="issues" role="status">
          {issues.map((i) => (
            <li key={i.code + (i.option ?? '')}>⚠ {t(`issue_${i.code}`, { n: (i.option ?? 0) + 1 })}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Registry of type-specific editors. Adding a question type = add an entry here. */
const TYPE_EDITORS: { [T in QuestionType]: (p: { q: Extract<Question, { type: T }>; onChange: Change<Question> }) => ReactNode } = {
  true_false: TrueFalseEditor,
  single: (p) => <OptionsEditor {...p} />,
  multi: (p) => <OptionsEditor {...p} />,
  number: NumberEditor,
  order: OrderEditor,
};

function TypeEditor({ q, onChange }: { q: Question; onChange: Change<Question> }) {
  const Editor = TYPE_EDITORS[q.type] as (p: { q: Question; onChange: Change<Question> }) => ReactNode;
  return <Editor q={q} onChange={onChange} />;
}

function TrueFalseEditor({ q, onChange }: { q: TrueFalseQuestion; onChange: Change<Question> }) {
  const t = useT();
  return (
    <fieldset className="answers">
      <legend>{t('correct_answer')}</legend>
      <div className="tf-row">
        {[true, false].map((v, i) => (
          <button
            key={String(v)}
            type="button"
            className={`tf-btn opt-${i} ${q.answer === v ? 'selected' : ''}`}
            aria-pressed={q.answer === v}
            onClick={() => onChange({ ...q, answer: v })}
          >
            {OPTION_SHAPES[i]} {t(v ? 'true' : 'false')} {q.answer === v && '✓'}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function OptionsEditor({ q, onChange }: { q: SingleQuestion | MultiQuestion; onChange: Change<Question> }) {
  const t = useT();
  const isSingle = q.type === 'single';
  const setOptions = (options: Option[]) => onChange({ ...q, options });
  const update = (i: number, patch: Partial<Option>) => setOptions(q.options.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  const toggleCorrect = (i: number) =>
    setOptions(
      q.options.map((o, j) =>
        // Single choice: picking one clears the others.
        isSingle ? { ...o, correct: j === i } : j === i ? { ...o, correct: !o.correct } : o,
      ),
    );

  return (
    <fieldset className="answers">
      <legend>
        {t('answers')} <span className="hint">{t(isSingle ? 'single_hint' : 'multi_hint')}</span>
      </legend>
      {q.options.map((o, i) => (
        <div key={o.id} className={`option-row opt-${i} ${o.correct ? 'correct' : ''}`}>
          <span className="shape" aria-hidden>
            {OPTION_SHAPES[i]}
          </span>
          <input
            maxLength={120}
            placeholder={t('option_ph', { n: i + 1 })}
            value={o.text}
            onChange={(e) => update(i, { text: e.target.value })}
          />
          <ImagePicker compact value={o.image} onChange={(ref) => update(i, { image: ref })} />
          <button
            type="button"
            className={`correct-toggle ${o.correct ? 'on' : ''}`}
            role={isSingle ? 'radio' : 'checkbox'}
            aria-checked={o.correct}
            title={t('mark_correct')}
            onClick={() => toggleCorrect(i)}
          >
            ✓
          </button>
          <button
            type="button"
            className="ghost icon"
            title={t('remove_option')}
            aria-label={t('remove_option')}
            disabled={q.options.length <= MIN_OPTIONS}
            onClick={() => setOptions(q.options.filter((_, j) => j !== i))}
          >
            🗑
          </button>
        </div>
      ))}
      {q.options.length < MAX_OPTIONS && (
        <button type="button" className="ghost" onClick={() => setOptions([...q.options, blankOption()])}>
          {t('add_option')}
        </button>
      )}
      {q.type === 'multi' && (
        <label>
          {t('multi_scoring')}
          <select value={q.scoring} onChange={(e) => onChange({ ...q, scoring: e.target.value as MultiQuestion['scoring'] })}>
            <option value="all_or_nothing">{t('scoring_all_or_nothing')}</option>
            <option value="partial">{t('scoring_partial')}</option>
          </select>
        </label>
      )}
    </fieldset>
  );
}

/**
 * A number input that keeps what the host is typing ("-", "1.") and reports
 * a number once it parses (null when empty).
 */
function NumField({ value, onChange, min, max, step, placeholder }: { value: number | null; onChange: (n: number | null) => void; min?: number; max?: number; step?: number; placeholder?: string }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  // Follow outside changes (another field set this one), not our own echo.
  useEffect(() => {
    if (value !== (text.trim() === '' ? null : Number(text))) setText(value === null ? '' : String(value));
  }, [value]);
  return (
    <input
      type="number"
      inputMode="decimal"
      step={step ?? 'any'}
      min={min}
      max={max}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const raw = e.target.value.trim();
        if (raw === '') return onChange(null);
        const n = Number(raw);
        if (Number.isFinite(n)) onChange(Math.min(max ?? NUMBER_LIMIT, Math.max(min ?? -NUMBER_LIMIT, n)));
      }}
    />
  );
}

function NumberEditor({ q, onChange }: { q: NumberQuestion; onChange: Change<Question> }) {
  const t = useT();
  const set = (patch: Partial<NumberQuestion>) => onChange({ ...q, ...patch });
  const step = 10 ** -q.decimals;
  const unit = q.unit ? ` ${q.unit}` : '';
  const setAnswer = (answer: number | null) => {
    // First time an answer is set: suggest a scoring window of ±25% instead of "exact only".
    if (q.answer === null && answer !== null && q.tolerance === 0 && q.maxDistance === 0) {
      return set({ answer, maxDistance: Math.max(step, roundTo(Math.abs(answer) * 0.25, q.decimals)) });
    }
    set({ answer });
  };
  return (
    <fieldset className="answers number-editor">
      <legend>
        {t('number_answer')} <span className="hint">{t('number_editor_hint')}</span>
      </legend>
      <div className="field-row">
        <label>
          {t('number_answer')}
          <NumField value={q.answer} onChange={setAnswer} step={step} placeholder="1969" />
        </label>
        <label>
          {t('number_unit')}
          <input maxLength={UNIT_MAX} placeholder={t('number_unit_ph')} value={q.unit} onChange={(e) => set({ unit: e.target.value })} />
        </label>
      </div>
      <div className="field-row">
        <label>
          {t('number_tolerance')}
          <NumField value={q.tolerance} onChange={(n) => set({ tolerance: Math.max(0, n ?? 0) })} min={0} step={step} />
        </label>
        <label>
          {t('number_max_distance')}
          <NumField value={q.maxDistance} onChange={(n) => set({ maxDistance: Math.max(0, n ?? 0) })} min={0} step={step} />
        </label>
      </div>
      <p className="hint">
        {q.maxDistance > q.tolerance
          ? t('number_scoring_hint', { full: `±${q.tolerance}${unit}`, none: `±${q.maxDistance}${unit}` })
          : t('number_exact_hint', { full: `±${q.tolerance}${unit}` })}
      </p>
      <div className="field-row">
        <label>
          {t('number_decimals')}
          <select value={q.decimals} onChange={(e) => set({ decimals: Number(e.target.value) })}>
            {Array.from({ length: MAX_DECIMALS + 1 }, (_, d) => (
              <option key={d} value={d}>
                {d === 0 ? t('number_whole') : (0).toFixed(d).replace(/0$/, '1')}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={q.slider !== null}
            onChange={(e) =>
              set({
                slider: e.target.checked ? { min: Math.min(0, q.answer ?? 0), max: Math.max(100, Math.ceil((q.answer ?? 0) * 2)) } : null,
              })
            }
          />
          {t('number_slider')}
        </label>
      </div>
      {q.slider && (
        <div className="field-row">
          <label>
            {t('number_slider_min')}
            <NumField value={q.slider.min} onChange={(n) => set({ slider: { ...q.slider!, min: n ?? 0 } })} step={step} />
          </label>
          <label>
            {t('number_slider_max')}
            <NumField value={q.slider.max} onChange={(n) => set({ slider: { ...q.slider!, max: n ?? 0 } })} step={step} />
          </label>
        </div>
      )}
    </fieldset>
  );
}

function OrderEditor({ q, onChange }: { q: OrderQuestion; onChange: Change<Question> }) {
  const t = useT();
  const setItems = (items: OrderItem[]) => onChange({ ...q, items });
  const update = (i: number, patch: Partial<OrderItem>) => setItems(q.items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const move = (i: number, by: number) => {
    const items = [...q.items];
    [items[i], items[i + by]] = [items[i + by], items[i]];
    setItems(items);
  };
  return (
    <fieldset className="answers">
      <legend>
        {t('order_items')} <span className="hint">{t('order_editor_hint')}</span>
      </legend>
      {q.items.map((it, i) => (
        <div key={it.id} className={`option-row opt-${i}`}>
          <span className="order-pos">{i + 1}</span>
          <input maxLength={120} placeholder={t('order_item_ph', { n: i + 1 })} value={it.text} onChange={(e) => update(i, { text: e.target.value })} />
          <ImagePicker compact value={it.image} onChange={(ref) => update(i, { image: ref })} />
          <button type="button" className="ghost icon" title={t('move_up')} aria-label={t('move_up')} disabled={i === 0} onClick={() => move(i, -1)}>
            ↑
          </button>
          <button type="button" className="ghost icon" title={t('move_down')} aria-label={t('move_down')} disabled={i === q.items.length - 1} onClick={() => move(i, 1)}>
            ↓
          </button>
          <button
            type="button"
            className="ghost icon"
            title={t('remove_item')}
            aria-label={t('remove_item')}
            disabled={q.items.length <= MIN_ITEMS}
            onClick={() => setItems(q.items.filter((_, j) => j !== i))}
          >
            🗑
          </button>
        </div>
      ))}
      {q.items.length < MAX_ITEMS && (
        <button type="button" className="ghost" onClick={() => setItems([...q.items, blankItem()])}>
          {t('add_item')}
        </button>
      )}
      <label>
        {t('multi_scoring')}
        <select value={q.scoring} onChange={(e) => onChange({ ...q, scoring: e.target.value as OrderQuestion['scoring'] })}>
          <option value="partial">{t('order_scoring_partial')}</option>
          <option value="all_or_nothing">{t('order_scoring_all')}</option>
        </select>
      </label>
    </fieldset>
  );
}
