// Live engine state machine with a fake clock.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Question } from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc, type QuizSettings } from '../../shared/schemas/quiz';
import {
  ANSWER_GRACE_MS,
  AUTO_ADVANCE_MS,
  createGame,
  end,
  join,
  next,
  onDeadline,
  rankings,
  removePlayer,
  setConnected,
  setPaused,
  start,
  submitAnswer,
  type LiveGame,
} from './live/engine';
import { hostView, publicView, selfView } from './live/views';

const opt = (id: string, correct: boolean) => ({ id, text: id.toUpperCase(), image: null, correct });
const base = { image: null, timeLimitSec: 10, points: 1000, speedBonus: true, explanation: 'because' };
const Q: Question[] = [
  { ...base, id: 'q1', type: 'single', prompt: 'Capital of Portugal?', options: [opt('a', false), opt('b', true), opt('c', false)] },
  { ...base, id: 'q2', type: 'true_false', prompt: 'The sky is blue', answer: true },
  { ...base, id: 'q3', type: 'multi', prompt: 'Primes', scoring: 'partial', options: [opt('two', true), opt('three', true), opt('four', false)] },
];

function game(settings: Partial<QuizSettings> = {}, questions = Q): LiveGame {
  const doc: QuizDoc = { title: 'Test', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 3, ...settings }, questions };
  return createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0 });
}

function joined(g: LiveGame, name: string, now = 0) {
  const r = join(g, { clientId: `client-${name}`, name, now });
  assert.ok(r.ok);
  return r.player;
}

test('names are cleaned and de-duplicated', () => {
  const g = game();
  assert.equal(joined(g, '  Ana   María ').name, 'Ana María');
  assert.equal(joined(g, 'ana maría').name, 'ana maría 2');
  assert.equal(join(g, { clientId: 'client-x', name: '\u0000\u0007', now: 0 }).ok && g.players.size, 3);
  assert.ok([...g.players.values()].some((p) => p.name === 'Player'), 'empty name falls back');
});

test('rejoin with the same clientId keeps the player', () => {
  const g = game();
  const a = joined(g, 'Ana');
  a.score = 500;
  const again = join(g, { clientId: 'client-Ana', name: 'Someone else', now: 1 });
  assert.ok(again.ok && again.rejoined && again.player === a);
  assert.equal(g.players.size, 1);
});

test('cannot start without players', () => {
  assert.deepEqual(start(game(), 0), { ok: false, error: 'no_players' });
});

test('full flow: intro → open → answers → reveal → leaderboard/next → podium', () => {
  const g = game();
  const ana = joined(g, 'Ana');
  const bob = joined(g, 'Bob');
  assert.ok(start(g, 1000).ok);
  assert.equal(g.phase, 'intro');
  assert.equal(g.deadline, 4000);

  // Answers during the intro are refused; options are hidden from players.
  assert.deepEqual(submitAnswer(g, ana.id, 0, 'b', 2000), { ok: false, error: 'wrong_phase' });
  assert.equal(publicView(g, 2000).question?.options, undefined);
  assert.equal(hostView(g, 2000).question?.options?.length, 3, 'host sees options during intro');

  assert.ok(onDeadline(g, 4000));
  assert.equal(g.phase, 'open');
  assert.equal(g.closesAt, 14_000);
  const pub = publicView(g, 4000);
  assert.equal(JSON.stringify(pub).includes('"correct"'), false, 'no correctness leaks while open');

  assert.ok(submitAnswer(g, ana.id, 0, 'b', 4000).ok); // instant, correct
  assert.deepEqual(submitAnswer(g, ana.id, 0, 'a', 4500), { ok: false, error: 'already_answered' });
  assert.deepEqual(submitAnswer(g, bob.id, 0, 'zzz', 5000), { ok: false, error: 'bad_request' });
  assert.equal(g.phase, 'open');
  assert.ok(submitAnswer(g, bob.id, 0, 'a', 9000).ok); // wrong
  assert.equal(g.phase, 'reveal', 'closes early once everyone answered');

  assert.equal(ana.score, 1000);
  assert.equal(bob.score, 0);
  assert.deepEqual(g.reveal?.summary, { kind: 'choice', counts: { a: 1, b: 1, c: 0 } });
  assert.deepEqual(g.reveal?.solution, { kind: 'choice', correct: ['b'] });
  assert.equal(selfView(g, ana).lastResult?.points, 1000);
  assert.equal(selfView(g, bob).ahead?.name, 'Ana');

  // leaderboardEvery = 1 → leaderboard between questions.
  assert.ok(next(g, 10_000).ok);
  assert.equal(g.phase, 'leaderboard');
  const lb1 = publicView(g, 10_000).leaderboard!;
  assert.equal(lb1[0].name, 'Ana');
  assert.deepEqual([lb1[0].gained, lb1[0].prevRank], [1000, null], 'no movement after the first question');
  assert.ok(next(g, 11_000).ok);
  assert.equal(g.phase, 'intro');
  assert.equal(g.questionIndex, 1);

  // Q2 true/false: Bob answers half-way, Ana never answers → timeout closes.
  next(g, 12_000); // skip intro
  assert.ok(submitAnswer(g, bob.id, 1, true, 17_000).ok);
  assert.equal(onDeadline(g, 12_000 + 10_000 + ANSWER_GRACE_MS - 1), false, 'not before the grace window ends');
  assert.ok(onDeadline(g, 12_000 + 10_000 + ANSWER_GRACE_MS));
  assert.equal(g.phase, 'reveal');
  assert.equal(bob.score, 750);
  assert.equal(ana.streak, 0, 'no answer breaks the streak');

  next(g, 30_000); // leaderboard
  next(g, 31_000); // intro q3
  next(g, 32_000); // open q3
  submitAnswer(g, ana.id, 2, ['two'], 32_000); // half right (partial)
  submitAnswer(g, bob.id, 2, ['two', 'three'], 32_000);
  assert.equal(g.phase, 'reveal');
  assert.equal(ana.score, 1000 + 500);
  assert.equal(bob.score, 750 + 1000);

  assert.ok(next(g, 40_000).ok);
  assert.equal(g.phase, 'podium', 'last question goes straight to the podium');
  assert.deepEqual(rankings(g).map((p) => p.name), ['Bob', 'Ana']);
  const top = publicView(g, 40_000).leaderboard![0];
  assert.deepEqual([top.name, top.rank, top.prevRank, top.gained], ['Bob', 1, 2, 1000], 'Bob overtook Ana on the last question');
  // Then each award in turn (Next per award), then ended.
  assert.ok(g.awards.length > 0);
  for (let i = 0; i < g.awards.length; i++) {
    assert.ok(next(g, 41_000 + i).ok);
    assert.deepEqual([g.phase, g.awardIndex], ['awards', i]);
  }
  assert.ok(next(g, 50_000).ok);
  assert.equal(g.phase, 'ended');
});

test('answers after the deadline (+grace) are too late', () => {
  const g = game({ readSeconds: 0 });
  const ana = joined(g, 'Ana');
  joined(g, 'Bob');
  start(g, 0);
  assert.equal(g.phase, 'open', 'readSeconds 0 skips the intro');
  assert.deepEqual(submitAnswer(g, ana.id, 0, 'b', 10_000 + ANSWER_GRACE_MS + 1), { ok: false, error: 'too_late' });
  assert.deepEqual(submitAnswer(g, ana.id, 5, 'b', 1000), { ok: false, error: 'too_late' }, 'wrong question index');
});

test('latency compensation is half the median RTT, capped', () => {
  const g = game({ readSeconds: 0 });
  const ana = joined(g, 'Ana');
  const bob = joined(g, 'Bob');
  ana.rtts = [200, 220, 180];
  bob.rtts = [5000, 5000, 5000];
  start(g, 0);
  submitAnswer(g, ana.id, 0, 'b', 1000);
  submitAnswer(g, bob.id, 0, 'b', 1000);
  assert.equal(ana.answers.get(0)?.responseMs, 900);
  assert.equal(bob.answers.get(0)?.responseMs, 750, 'capped at 250 ms');
});

test('streak bonus adds 10% per consecutive correct answer after the first', () => {
  const qs: Question[] = [0, 1, 2].map((i) => ({ ...base, id: `t${i}`, type: 'true_false', prompt: 'x', answer: true, speedBonus: false }));
  const g = game({ readSeconds: 0, streakBonus: true, leaderboardEvery: 10 }, qs);
  const ana = joined(g, 'Ana');
  start(g, 0);
  for (let i = 0; i < 3; i++) {
    assert.ok(submitAnswer(g, ana.id, i, true, i * 10 + 1).ok);
    assert.equal(g.phase, 'reveal');
    next(g, i * 10 + 2);
  }
  assert.equal(ana.score, 1000 + 1100 + 1200);
  assert.equal(ana.streak, 3);
});

test('pause freezes the clock and shifts deadlines on resume', () => {
  const g = game({ readSeconds: 0 });
  const ana = joined(g, 'Ana');
  joined(g, 'Bob');
  start(g, 0); // open, closes at 10 000
  setPaused(g, true, 4000);
  assert.equal(g.deadline, null);
  assert.deepEqual(submitAnswer(g, ana.id, 0, 'b', 5000), { ok: false, error: 'paused' });
  assert.deepEqual(next(g, 5000), { ok: false, error: 'paused' });
  setPaused(g, false, 64_000); // paused for 60 s
  assert.equal(g.closesAt, 70_000);
  assert.equal(g.deadline, 70_000 + ANSWER_GRACE_MS);
  submitAnswer(g, ana.id, 0, 'b', 66_000);
  assert.equal(ana.answers.get(0)?.responseMs, 6000, 'pause time not counted');
});

test('disconnected players do not block the early close; kicked players are banned', () => {
  const g = game({ readSeconds: 0 });
  const ana = joined(g, 'Ana');
  const bob = joined(g, 'Bob');
  const cy = joined(g, 'Cy');
  start(g, 0);
  setConnected(g, bob.id, false, 100);
  submitAnswer(g, ana.id, 0, 'b', 200);
  assert.equal(g.phase, 'open');
  removePlayer(g, cy.id, 300, true);
  assert.equal(g.phase, 'reveal', 'kicking the last non-answerer closes the question');
  assert.deepEqual(join(g, { clientId: 'client-Cy', name: 'Cy', now: 400 }), { ok: false, error: 'kicked' });
});

test('locked games refuse new players but allow rejoin', () => {
  const g = game({ lockLobbyOnStart: true });
  joined(g, 'Ana');
  start(g, 0);
  assert.equal(g.locked, true);
  assert.deepEqual(join(g, { clientId: 'client-new', name: 'New', now: 1 }), { ok: false, error: 'game_locked' });
  assert.ok(join(g, { clientId: 'client-Ana', name: 'Ana', now: 1 }).ok);
});

test('late joiners can join an unlocked game in progress', () => {
  const g = game();
  joined(g, 'Ana');
  start(g, 0);
  assert.ok(join(g, { clientId: 'client-late', name: 'Late', now: 1 }).ok);
});

test('auto-advance moves on from reveal and leaderboard by itself', () => {
  const g = game({ readSeconds: 0, autoAdvance: true });
  const ana = joined(g, 'Ana');
  start(g, 0);
  submitAnswer(g, ana.id, 0, 'b', 100);
  assert.equal(g.deadline, 100 + AUTO_ADVANCE_MS);
  assert.ok(onDeadline(g, 100 + AUTO_ADVANCE_MS));
  assert.equal(g.phase, 'leaderboard');
  assert.ok(onDeadline(g, 100 + 2 * AUTO_ADVANCE_MS));
  assert.equal(g.phase, 'open');
});

test('per-player option shuffle is stable and only reorders', () => {
  const g = game({ readSeconds: 0 });
  const ana = joined(g, 'Ana');
  start(g, 0);
  const a1 = selfView(g, ana).optionOrder!;
  const a2 = selfView(g, ana).optionOrder!;
  assert.deepEqual(a1, a2);
  assert.deepEqual([...a1].sort(), ['a', 'b', 'c']);
});

test('ending early keeps scores', () => {
  const g = game({ readSeconds: 0 });
  const ana = joined(g, 'Ana');
  start(g, 0);
  submitAnswer(g, ana.id, 0, 'b', 0);
  end(g, 5000);
  assert.equal(g.phase, 'ended');
  assert.equal(ana.score, 1000);
});
