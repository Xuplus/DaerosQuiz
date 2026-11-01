// Pure question-type logic: grading, playability checks, scoring formula.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { grade, playIssues, questionSchema, type Question } from '../../shared/questionTypes';
import { scoreAnswer } from '../../shared/scoring';

const base = { prompt: 'Q?', image: null, timeLimitSec: 20, points: 1000, speedBonus: true, explanation: '' };
const opt = (id: string, correct: boolean, text = id) => ({ id, text, image: null, correct });

const tf: Question = { ...base, id: 'q1', type: 'true_false', answer: true };
const single: Question = { ...base, id: 'q2', type: 'single', options: [opt('a', false), opt('b', true), opt('c', false)] };
const multi = (scoring: 'all_or_nothing' | 'partial'): Question => ({
  ...base,
  id: 'q3',
  type: 'multi',
  scoring,
  options: [opt('a', true), opt('b', true), opt('c', false), opt('d', false)],
});

test('true/false grading', () => {
  assert.equal(grade(tf, true), 1);
  assert.equal(grade(tf, false), 0);
  assert.equal(grade(tf, 'true'), 0, 'wrong answer shape scores 0');
});

test('single-select grading', () => {
  assert.equal(grade(single, 'b'), 1);
  assert.equal(grade(single, 'a'), 0);
  assert.equal(grade(single, 'zzz'), 0);
});

test('multi-select all-or-nothing', () => {
  const q = multi('all_or_nothing');
  assert.equal(grade(q, ['a', 'b']), 1);
  assert.equal(grade(q, ['b', 'a']), 1);
  assert.equal(grade(q, ['a']), 0);
  assert.equal(grade(q, ['a', 'b', 'c']), 0);
});

test('multi-select partial credit = (right − wrong) / total right, floored at 0', () => {
  const q = multi('partial');
  assert.equal(grade(q, ['a', 'b']), 1);
  assert.equal(grade(q, ['a']), 0.5);
  assert.equal(grade(q, ['a', 'c']), 0);
  assert.equal(grade(q, ['c', 'd']), 0);
  assert.equal(grade(q, []), 0);
});

test('playIssues flags what blocks a question from being played', () => {
  assert.deepEqual(playIssues(single), []);
  assert.deepEqual(playIssues({ ...tf, prompt: '  ' }), [{ code: 'no_prompt' }]);
  assert.deepEqual(playIssues({ ...tf, prompt: '', image: `${'a'.repeat(32)}.png` }), [], 'image alone is a prompt');
  const bad = { ...single, options: [opt('a', true), opt('b', true, ''), opt('c', false)] } as Question;
  assert.deepEqual(playIssues(bad), [{ code: 'empty_option', option: 1 }, { code: 'need_one_correct' }]);
  const noneRight = { ...multi('partial'), options: [opt('a', false), opt('b', false)] } as Question;
  assert.deepEqual(playIssues(noneRight), [{ code: 'need_correct' }]);
});

test('an option may be image-only', () => {
  const q = { ...single, options: [opt('a', true, ''), opt('b', false)] } as Question;
  if (q.type !== 'single') throw new Error();
  q.options[0].image = `${'b'.repeat(32)}.webp`;
  assert.deepEqual(playIssues(q), []);
});

test('schema rejects bad shapes', () => {
  assert.equal(questionSchema.safeParse(single).success, true);
  assert.equal(questionSchema.safeParse({ ...single, options: [opt('a', true)] }).success, false, 'min 2 options');
  assert.equal(questionSchema.safeParse({ ...single, image: '../../etc/passwd' }).success, false);
  assert.equal(questionSchema.safeParse({ ...single, image: `${'a'.repeat(32)}.svg` }).success, false, 'no svg');
  assert.equal(questionSchema.safeParse({ ...single, type: 'nope' }).success, false);
});

test('scoring: speed bonus scales from 100% down to (1 − weight)', () => {
  const s = { points: 1000, timeLimitSec: 20, speedBonus: true, speedWeight: 0.5, fraction: 1 };
  assert.equal(scoreAnswer({ ...s, responseMs: 0 }), 1000);
  assert.equal(scoreAnswer({ ...s, responseMs: 10_000 }), 750);
  assert.equal(scoreAnswer({ ...s, responseMs: 20_000 }), 500);
  assert.equal(scoreAnswer({ ...s, responseMs: 99_000 }), 500, 'clamped at the limit');
  assert.equal(scoreAnswer({ ...s, responseMs: 10_000, speedBonus: false }), 1000);
  assert.equal(scoreAnswer({ ...s, responseMs: 10_000, speedWeight: 0 }), 1000);
  assert.equal(scoreAnswer({ ...s, responseMs: 20_000, speedWeight: 1 }), 0);
  assert.equal(scoreAnswer({ ...s, responseMs: 0, fraction: 0.5 }), 500);
  assert.equal(scoreAnswer({ ...s, responseMs: 0, fraction: 0 }), 0);
  assert.equal(scoreAnswer({ ...s, responseMs: 0, points: 0 }), 0);
});
