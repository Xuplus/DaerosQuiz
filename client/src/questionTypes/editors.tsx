import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  MAX_DECIMALS,
  MAX_ITEMS,
  MAX_OPTIONS,
  MAX_PAIRS,
  MIN_ITEMS,
  MIN_OPTIONS,
  MIN_PAIRS,
  NUMBER_LIMIT,
  UNIT_MAX,
  POINT_PRESETS,
  QUESTION_TYPE_IDS,
  TIME_LIMITS,
  WAGER_HINT_MAX,
  isAloud,
  isUntimed,
  ownsImage,
  playIssues,
  roundTo,
  BUZZ_ANSWER_MAX,
  BUZZ_LETTER_MAX,
  BUZZ_ANSWER_SECS,
  BUZZ_PENALTIES,
  CLOCK_LIMITS,
  PRICE_DECIMALS,
  PRICE_SHARES,
  priceMs,
  type PriceQuestion,
  bombOf,
  dartOf,
  isSolo,
  type BombQuestion,
  type DartQuestion,
  type BuzzQuestion,
  type CashoutQuestion,
  type CatchQuestion,
  type ClockQuestion,
  type EchoQuestion,
  type OddQuestion,
  type MatchPair,
  type MatchQuestion,
  type MatchSide,
  type MultiQuestion,
  type PinQuestion,
  type NumberQuestion,
  type Option,
  type OrderItem,
  type OrderQuestion,
  type Question,
  type QuestionType,
  type SingleQuestion,
  type TrueFalseQuestion,
} from '../../../shared/questionTypes';
import { typeFeature, type FeatureId } from '../../../shared/features';
import { CATCH_LIMITS, CATCH_SPEEDS, CATCH_START_MS, type CatchSpeed } from '../../../shared/catchGame';
import { ECHO_MAX, ECHO_SPEEDS, type EchoSpeed } from '../../../shared/echoGame';
import { scoreAnswer } from '../../../shared/scoring';
import { CatchField } from '../live/Catch';
import type { FeatureGate } from '../features';
import { ImagePicker } from '../ImagePicker';
import { PinCanvas } from '../live/Pin';
import { CoverEditor } from './CoverEditor';
import { RevealEditor } from './RevealEditor';
import { useT } from '../i18n';
import { OPTION_SHAPES, TYPE_ICON, blankItem, blankOption, blankPair, convertQuestion, listOf, priceMax } from './index';

type Change<Q> = (q: Q) => void;

/** The full editor for one question: shared fields + the type-specific part. */
export function QuestionEditor({
  q,
  index,
  speedWeight,
  gate,
  onChange,
}: {
  q: Question;
  index: number;
  speedWeight: number;
  /** Which features this user can use in this quiz (admins-only ones are held back). */
  gate: FeatureGate;
  onChange: Change<Question>;
}) {
  const t = useT();
  // A setting the question already has stays editable (so it can be removed).
  const usable = (id: FeatureId, inUse: boolean) => inUse || gate.state(id) !== 'off';
  /** An admin in a public quiz: say why a preview feature isn't offered. */
  const offNote = (id: FeatureId, label: string, inUse: boolean) =>
    !inUse && gate.state(id) === 'off' && gate.visible(id) ? <p className="hint">🧪 {t('feature_off_public', { feature: label })}</p> : null;
  const issues = playIssues(q);
  const set = <K extends keyof Question>(k: K, v: Question[K]) => onChange({ ...q, [k]: v } as Question);
  const labels = { trueLabel: t('true'), falseLabel: t('false') };
  // Switching to True/False, a number or a pin drops the answer list; keep it so switching
  // back restores the host's answers (and their images) instead of losing them.
  const stash = useRef<Option[] | null>(null);
  const pairStash = useRef<MatchPair[] | null>(null);
  const switchType = (type: QuestionType) => {
    const list = 'options' in q || 'items' in q || 'pairs' in q ? listOf(q) : null;
    if (list) {
      // Items and pairs have no "correct" flag: keep the ones the options had.
      const was = new Map((stash.current ?? []).map((o) => [o.id, o.correct]));
      stash.current = 'options' in q ? list : list.map((o) => ({ ...o, correct: was.get(o.id) ?? false }));
    }
    if ('pairs' in q) pairStash.current = q.pairs;
    onChange(convertQuestion(q, type, labels, stash.current, pairStash.current));
  };
  // Mini games score what was caught, not how fast.
  const aloud = isAloud(q);
  // The bomb's fuse is the clock, and its points are only ever lost.
  const bomb = bombOf(q) !== null;
  // One player answers: no time limit or bets of its own (the dart's stakes are its points).
  const solo = isSolo(q);
  const dart = dartOf(q) !== null;
  const timed = !isUntimed(q.type) && !aloud;
  const score = (responseMs: number) =>
    scoreAnswer({ points: q.points, timeLimitSec: q.timeLimitSec, speedBonus: q.speedBonus && timed, speedSteps: q.speedSteps, speedWeight, fraction: 1, responseMs });

  return (
    <div className="question-editor">
      <div className="row-between">
        <h3>{t('question_n', { n: index + 1 })}</h3>
        <div className="type-picker" role="radiogroup" aria-label={t('type')}>
          {QUESTION_TYPE_IDS.filter((type) => q.type === type || gate.visible(typeFeature(type))).map((type) => {
            const state = gate.state(typeFeature(type));
            const off = state === 'off' && q.type !== type;
            return (
              <button
                key={type}
                type="button"
                role="radio"
                aria-checked={q.type === type}
                className={q.type === type ? 'active' : ''}
                disabled={off}
                title={state !== 'on' ? t(off ? 'feature_off_public' : 'feature_preview_hint', { feature: t(`type_${type}`) }) : undefined}
                onClick={() => switchType(type)}
              >
                {TYPE_ICON[type]} {t(`type_${type}`)}
                {state !== 'on' && ' 🧪'}
              </button>
            );
          })}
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
      {/* Picture reveal and cover: one or the other (turning one on turns the other off; each remembers its settings). */}
      {q.image && !ownsImage(q.type) && !solo && usable('reveal', !!q.reveal) && (
        <RevealEditor
          image={q.image}
          reveal={q.reveal}
          timeLimitSec={q.timeLimitSec}
          preview={gate.state('reveal') !== 'on'}
          onChange={(r) => onChange({ ...q, reveal: r, ...(r && q.cover ? { cover: null } : {}) })}
        />
      )}
      {q.image && !ownsImage(q.type) && offNote('reveal', t('feature_reveal'), !!q.reveal)}
      {q.image && !ownsImage(q.type) && usable('cover', !!q.cover) && (
        <CoverEditor
          image={q.image}
          cover={q.cover}
          preview={gate.state('cover') !== 'on'}
          onChange={(c) => onChange({ ...q, cover: c, ...(c && q.reveal ? { reveal: null } : {}) })}
        />
      )}
      {q.image && !ownsImage(q.type) && offNote('cover', t('feature_cover'), !!q.cover)}

      <TypeEditor q={q} onChange={onChange} />

      <div className="field-row">
        {!aloud && !solo && <label>
          {t('time_limit')}
          <select value={q.timeLimitSec} onChange={(e) => set('timeLimitSec', Number(e.target.value))}>
            {/* Imported (or older) questions may carry a non-preset value; keep it selectable. */}
            {[...new Set<number>([...TIME_LIMITS, q.timeLimitSec])].sort((a, b) => a - b).map((s) => (
              <option key={s} value={s}>
                {t('seconds', { n: s })}
              </option>
            ))}
          </select>
        </label>}
        {!dart && <label>
          {t(bomb ? 'bomb_points' : 'points')}
          <select value={q.points} onChange={(e) => set('points', Number(e.target.value))}>
            {/* Imported quizzes may carry a non-preset value; keep it selectable. */}
            {[...new Set<number>([...POINT_PRESETS, q.points])].sort((a, b) => a - b).map((p) => (
              <option key={p} value={p}>
                {(POINT_PRESETS as readonly number[]).includes(p) ? t(`points_${p}`) : p}
              </option>
            ))}
          </select>
        </label>}
      </div>
      {q.points > 0 && (
        <>
          {timed && (
            <>
              <label className="check">
                <input type="checkbox" checked={q.speedBonus} onChange={(e) => set('speedBonus', e.target.checked)} />
                {t('speed_bonus')}
              </label>
              {q.speedBonus && (
                <label className="check">
                  <input type="checkbox" checked={!!q.speedSteps} onChange={(e) => set('speedSteps', e.target.checked)} />
                  {t('speed_steps')}
                </label>
              )}
              <p className="hint">{t('score_hint', { fast: score(0), slow: score(q.timeLimitSec * 1000) })}</p>
            </>
          )}
          {!solo && usable('wager', !!q.wager) && (
            <label className="check">
              <input type="checkbox" checked={!!q.wager} onChange={(e) => set('wager', e.target.checked)} />
              🎲 {t('wager_question')}
              {gate.state('wager') !== 'on' && ' 🧪'}
            </label>
          )}
          {!solo && offNote('wager', t('feature_wager'), !!q.wager)}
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
  match: MatchEditor,
  pin: PinEditor,
  catch: CatchEditor,
  clock: ClockEditor,
  cashout: CashoutEditor,
  odd: (p) => <OptionsEditor {...p} />,
  echo: EchoEditor,
  buzz: BuzzEditor,
  price: PriceEditor,
  bomb: (p) => <OptionsEditor {...p} />,
  dart: (p) => <OptionsEditor {...p} />,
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

function OptionsEditor({ q, onChange }: { q: SingleQuestion | MultiQuestion | OddQuestion | BuzzQuestion | BombQuestion | DartQuestion; onChange: Change<Question> }) {
  const t = useT();
  const isSingle = q.type === 'single' || q.type === 'buzz' || q.type === 'bomb' || q.type === 'dart';
  // Odd one out has no right answer: no ✓ to tick.
  const marks = q.type !== 'odd';
  const hint = q.type === 'odd' ? 'odd_editor_hint' : q.type === 'buzz' ? 'buzz_options_hint' : isSingle ? 'single_hint' : 'multi_hint';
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
    <fieldset className="answers options">
      <legend>
        {t('answers')} <span className="hint">{t(hint)}</span>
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
          {marks && (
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
          )}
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
      {q.type === 'dart' && <p className="hint">🎯 {t('dart_editor_hint')}</p>}
      {q.type === 'bomb' && <p className="hint">💣 {t('bomb_editor_hint')}</p>}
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

function MatchEditor({ q, onChange }: { q: MatchQuestion; onChange: Change<Question> }) {
  const t = useT();
  const setPairs = (pairs: MatchPair[]) => onChange({ ...q, pairs });
  const update = (i: number, side: 'left' | 'right', patch: Partial<MatchSide>) =>
    setPairs(q.pairs.map((p, j) => (j === i ? { ...p, [side]: { ...p[side], ...patch } } : p)));
  return (
    <fieldset className="answers">
      <legend>
        {t('match_pairs')} <span className="hint">{t('match_editor_hint')}</span>
      </legend>
      {q.pairs.map((p, i) => (
        <div key={p.left.id} className={`option-row match-row opt-${i}`}>
          <span className="order-pos">{i + 1}</span>
          <div className="match-side">
            <input maxLength={120} placeholder={t('match_left_ph', { n: i + 1 })} value={p.left.text} onChange={(e) => update(i, 'left', { text: e.target.value })} />
            <ImagePicker compact value={p.left.image} onChange={(ref) => update(i, 'left', { image: ref })} />
          </div>
          <span className="match-arrow" aria-hidden>
            ⇄
          </span>
          <div className="match-side">
            <input maxLength={120} placeholder={t('match_right_ph', { n: i + 1 })} value={p.right.text} onChange={(e) => update(i, 'right', { text: e.target.value })} />
            <ImagePicker compact value={p.right.image} onChange={(ref) => update(i, 'right', { image: ref })} />
          </div>
          <button
            type="button"
            className="ghost icon"
            title={t('remove_pair')}
            aria-label={t('remove_pair')}
            disabled={q.pairs.length <= MIN_PAIRS}
            onClick={() => setPairs(q.pairs.filter((_, j) => j !== i))}
          >
            🗑
          </button>
        </div>
      ))}
      {q.pairs.length < MAX_PAIRS && (
        <button type="button" className="ghost" onClick={() => setPairs([...q.pairs, blankPair()])}>
          {t('add_pair')}
        </button>
      )}
      <label>
        {t('multi_scoring')}
        <select value={q.scoring} onChange={(e) => onChange({ ...q, scoring: e.target.value as MatchQuestion['scoring'] })}>
          <option value="partial">{t('match_scoring_partial')}</option>
          <option value="all_or_nothing">{t('match_scoring_all')}</option>
        </select>
      </label>
    </fieldset>
  );
}

/** Percent of the image's longer side, for the circle sliders. */
const PIN_RADII = { min: 1, max: 50 };

function PinEditor({ q, onChange }: { q: PinQuestion; onChange: Change<Question> }) {
  const t = useT();
  const set = (patch: Partial<PinQuestion>) => onChange({ ...q, ...patch });
  const pct = (n: number) => Math.round(n * 100);
  return (
    <fieldset className="answers pin-editor">
      <legend>
        {t('pin_target')} <span className="hint">{t(q.image ? 'pin_editor_hint' : 'pin_need_image')}</span>
      </legend>
      {q.image && (
        <div className="pin-editor-image">
          <PinCanvas
            image={q.image}
            aspect={q.aspect}
            target={q.target}
            rings={
              q.target
                ? [
                    { at: q.target, r: q.maxDistance, kind: 'none' },
                    { at: q.target, r: q.radius, kind: 'full' },
                  ]
                : []
            }
            onPick={(target) => set({ target })}
            // Distances depend on the picture's shape: record it as soon as it loads.
            onAspect={(aspect) => Math.abs(aspect - q.aspect) > 0.001 && set({ aspect })}
          />
        </div>
      )}
      <div className="field-row">
        <label>
          {t('pin_radius', { n: pct(q.radius) })}
          <input
            type="range"
            min={PIN_RADII.min}
            max={PIN_RADII.max}
            value={pct(q.radius)}
            onChange={(e) => {
              const radius = Number(e.target.value) / 100;
              set({ radius, maxDistance: Math.max(q.maxDistance, radius) });
            }}
          />
        </label>
        <label>
          {t('pin_max_distance', { n: pct(q.maxDistance) })}
          <input
            type="range"
            min={PIN_RADII.min}
            max={PIN_RADII.max * 2}
            value={pct(q.maxDistance)}
            onChange={(e) => {
              const maxDistance = Number(e.target.value) / 100;
              set({ maxDistance, radius: Math.min(q.radius, maxDistance) });
            }}
          />
        </label>
      </div>
      <p className="hint">{t('pin_scoring_hint')}</p>
    </fieldset>
  );
}

function CatchEditor({ q, onChange }: { q: CatchQuestion; onChange: Change<Question> }) {
  const t = useT();
  const set = (patch: Partial<CatchQuestion>) => onChange({ ...q, ...patch });
  // "Try it": the real game with a fresh rain each time, on this device's clock.
  const [trial, setTrial] = useState<{ seed: string; startAt: number } | null>(null);
  const [result, setResult] = useState<{ coins: number; mine: boolean } | null>(null);
  const start = () => {
    setResult(null);
    setTrial({ seed: crypto.randomUUID(), startAt: Date.now() + CATCH_START_MS });
  };
  return (
    <fieldset className="answers catch-editor">
      <legend>
        🪣 {t('catch_settings')} <span className="hint">{t('catch_editor_hint')}</span>
      </legend>
      <div className="field-row">
        <label>
          {t('catch_coins', { n: q.coins })}
          <input
            type="range"
            min={CATCH_LIMITS.coins.min}
            max={CATCH_LIMITS.coins.max}
            value={q.coins}
            onChange={(e) => {
              const coins = Number(e.target.value);
              set({ coins, goal: Math.min(q.goal, coins) });
            }}
          />
        </label>
        <label>
          {t('catch_mines', { n: q.mines })}
          <input type="range" min={CATCH_LIMITS.mines.min} max={CATCH_LIMITS.mines.max} value={q.mines} onChange={(e) => set({ mines: Number(e.target.value) })} />
        </label>
      </div>
      <div className="field-row">
        <label>
          {t('catch_goal_label', { n: q.goal })}
          <input type="range" min={1} max={q.coins} value={Math.min(q.goal, q.coins)} onChange={(e) => set({ goal: Number(e.target.value) })} />
        </label>
        <label>
          {t('catch_speed')}
          <select value={q.speed} onChange={(e) => set({ speed: e.target.value as CatchSpeed })}>
            {CATCH_SPEEDS.map((s) => (
              <option key={s} value={s}>
                {t(`catch_speed_${s}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="hint">{t('catch_scoring_hint', { n: q.goal })}</p>
      <div className="row-actions">
        <button type="button" className="ghost" onClick={start}>
          ▶ {t(trial ? 'catch_try_again' : 'catch_try')}
        </button>
        {trial && (
          <button type="button" className="ghost" onClick={() => setTrial(null)}>
            {t('close')}
          </button>
        )}
        {result && (
          <span className="hint">
            {result.mine ? '💥' : '⏱'} 🪙 {result.coins} / {q.goal}
          </span>
        )}
      </div>
      {trial && (
        <div className="catch-trial">
          <CatchField
            key={trial.seed}
            settings={q}
            goal={q.goal}
            seed={trial.seed}
            clock={{ startAt: trial.startAt, pausedAt: null, now: Date.now }}
            play={{ onEnd: (a) => setResult({ coins: a.coins, mine: a.mine }) }}
          />
        </div>
      )}
    </fieldset>
  );
}

function ClockEditor({ q, onChange }: { q: ClockQuestion; onChange: Change<Question> }) {
  const t = useT();
  const set = (patch: Partial<ClockQuestion>) => onChange({ ...q, ...patch });
  return (
    <fieldset className="answers">
      <legend>
        ⏱ {t('clock_settings')} <span className="hint">{t('clock_editor_hint')}</span>
      </legend>
      <div className="field-row">
        <label>
          {t('clock_target_label', { n: q.targetSec })}
          <input
            type="range"
            min={CLOCK_LIMITS.target.min}
            max={CLOCK_LIMITS.target.max}
            value={q.targetSec}
            onChange={(e) => {
              const targetSec = Number(e.target.value);
              // Keep the clock hidden before the target, and time to press after it.
              set({ targetSec, shownSec: Math.min(q.shownSec, targetSec - 1), timeLimitSec: Math.max(q.timeLimitSec, TIME_LIMITS.find((n) => n >= targetSec + q.marginSec + 2) ?? 240) });
            }}
          />
        </label>
        <label>
          {t('clock_shown_label', { n: q.shownSec })}
          <input type="range" min={0} max={q.targetSec - 1} value={Math.min(q.shownSec, q.targetSec - 1)} onChange={(e) => set({ shownSec: Number(e.target.value) })} />
        </label>
        <label>
          {t('clock_margin_label', { n: q.marginSec })}
          <input
            type="range"
            min={CLOCK_LIMITS.margin.min}
            max={CLOCK_LIMITS.margin.max}
            value={q.marginSec}
            onChange={(e) => {
              const marginSec = Number(e.target.value);
              set({ marginSec, timeLimitSec: Math.max(q.timeLimitSec, TIME_LIMITS.find((n) => n >= q.targetSec + marginSec + 2) ?? 240) });
            }}
          />
        </label>
      </div>
      <p className="hint">{t('clock_scoring_hint', { n: q.marginSec })}</p>
    </fieldset>
  );
}

function CashoutEditor(_p: { q: CashoutQuestion; onChange: Change<Question> }) {
  const t = useT();
  return (
    <fieldset className="answers">
      <legend>💰 {t('type_cashout')}</legend>
      <p className="hint">{t('cash_editor_hint')}</p>
    </fieldset>
  );
}

function PriceEditor({ q, onChange }: { q: PriceQuestion; onChange: Change<Question> }) {
  const t = useT();
  const set = (patch: Partial<PriceQuestion>) => onChange({ ...q, ...patch });
  const step = 10 ** -q.decimals;
  return (
    <fieldset className="answers">
      <legend>
        🏷 {t('type_price')} <span className="hint">{t('price_editor_hint')}</span>
      </legend>
      <div className="field-row">
        <label>
          {t('number_answer')}
          {/* The maximum follows when the answer outgrows it. */}
          <NumField value={q.answer} min={0} step={step} placeholder="12400" onChange={(answer) => set({ answer, ...(answer !== null && answer >= q.max ? { max: priceMax(answer) } : {}) })} />
        </label>
        <label>
          {t('number_unit')}
          <input maxLength={UNIT_MAX} placeholder={t('price_unit_ph')} value={q.unit} onChange={(e) => set({ unit: e.target.value })} />
        </label>
      </div>
      <div className="field-row">
        <label>
          {t('price_max')}
          <NumField value={q.max} min={0} step={step} onChange={(n) => set({ max: n ?? 0 })} />
        </label>
        <label>
          {t('number_decimals')}
          <select value={q.decimals} onChange={(e) => set({ decimals: Number(e.target.value) })}>
            {Array.from({ length: PRICE_DECIMALS + 1 }, (_, d) => (
              <option key={d} value={d}>
                {d === 0 ? t('number_whole') : (0).toFixed(d).replace(/0$/, '1')}
              </option>
            ))}
          </select>
        </label>
      </div>
      {q.answer !== null && q.max > q.answer && (
        <p className="hint">⏱ {t('price_reaches', { s: (priceMs(q, q.timeLimitSec * 1000, q.answer) / 1000).toFixed(1), total: q.timeLimitSec })}</p>
      )}
      <p className="hint">{t('price_scoring_hint', { list: PRICE_SHARES.map((s) => Math.round(q.points * s)).join(' · ') })}</p>
    </fieldset>
  );
}

function EchoEditor({ q, onChange }: { q: EchoQuestion; onChange: Change<Question> }) {
  const t = useT();
  const set = (patch: Partial<EchoQuestion>) => onChange({ ...q, ...patch });
  return (
    <fieldset className="answers">
      <legend>
        🔁 {t('catch_settings')} <span className="hint">{t('echo_editor_hint')}</span>
      </legend>
      <div className="field-row">
        <label>
          {t('echo_goal_label', { n: q.goal })}
          <input type="range" min={1} max={ECHO_MAX} value={q.goal} onChange={(e) => set({ goal: Number(e.target.value) })} />
        </label>
        <label>
          {t('catch_speed')}
          <select value={q.speed} onChange={(e) => set({ speed: e.target.value as EchoSpeed })}>
            {ECHO_SPEEDS.map((s) => (
              <option key={s} value={s}>
                {t(`catch_speed_${s}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="hint">{t('echo_scoring_hint', { n: q.goal })}</p>
    </fieldset>
  );
}

function BuzzEditor({ q, onChange }: { q: BuzzQuestion; onChange: Change<Question> }) {
  const t = useT();
  const set = (patch: Partial<BuzzQuestion>) => onChange({ ...q, ...patch });
  return (
    <>
      <fieldset className="answers">
        <legend>
          🔔 {t('type_buzz')} <span className="hint">{t('buzz_editor_hint')}</span>
        </legend>
        <label className="check">
          <input type="checkbox" checked={q.judged} onChange={(e) => set({ judged: e.target.checked })} />
          {t('buzz_judged_label')}
        </label>
        <p className="hint">{t(q.judged ? 'buzz_judged_hint' : 'buzz_options_mode_hint')}</p>
        {q.judged && (
          <label>
            {t('buzz_answer_label')}
            <input maxLength={BUZZ_ANSWER_MAX} placeholder={t('buzz_answer_ph')} value={q.answer} onChange={(e) => set({ answer: e.target.value })} />
          </label>
        )}
        {q.judged && (
          <>
            <label className="check">
              <input type="checkbox" checked={!!q.aloud} onChange={(e) => set({ aloud: e.target.checked })} />
              📖 {t('buzz_aloud_label')}
            </label>
            {q.aloud && <p className="hint">{t('buzz_aloud_hint')}</p>}
            <label>
              {t('buzz_letter_label')}
              <input className="letter-input" maxLength={BUZZ_LETTER_MAX} placeholder="A" value={q.letter ?? ''} onChange={(e) => set({ letter: e.target.value.toUpperCase() })} />
            </label>
          </>
        )}
        <label className="check">
          <input type="checkbox" checked={!!q.anthem} onChange={(e) => set({ anthem: e.target.checked })} />
          🇪🇸 {t('buzz_anthem_label')}
        </label>
        {q.anthem && <p className="hint">{t('buzz_anthem_hint')}</p>}
        <div className="field-row">
          {!q.judged && (
            <label>
              {t('buzz_answer_sec')}
              <select value={q.answerSec} onChange={(e) => set({ answerSec: Number(e.target.value) })}>
                {BUZZ_ANSWER_SECS.map((n) => (
                  <option key={n} value={n}>
                    {n} s
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {t('buzz_penalty')}
            <select value={q.penalty} onChange={(e) => set({ penalty: Number(e.target.value) })}>
              {BUZZ_PENALTIES.map((n) => (
                <option key={n} value={n}>
                  {n ? `−${n} %` : t('buzz_penalty_none')}
                </option>
              ))}
            </select>
          </label>
        </div>
      </fieldset>
      {!q.judged && <OptionsEditor q={q} onChange={onChange} />}
    </>
  );
}
