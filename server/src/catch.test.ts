// Coin catch: the shared simulation, and how the live engine settles a game played on a phone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUCKET_Y, CATCH_START_MS, CatchSim, FIELD_W, TICK_MS, catchDrops, catchTicks, replayCatch, type CatchSettings } from '../../shared/catchGame';
import { adminOnlyFeatures } from '../../shared/features';
import { acceptAnswer, grade, playIssues, summarizeAnswers, type CatchQuestion, type Question } from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { createGame, join, onDeadline, questionSeed, start, submitAnswer, type LiveGame } from './live/engine';
import { publicView, selfView } from './live/views';

const settings: CatchSettings = { timeLimitSec: 20, coins: 30, mines: 10, speed: 'normal' };
const catchQ = (extra: Partial<CatchQuestion> = {}): CatchQuestion => ({
  id: 'c1',
  type: 'catch',
  prompt: '',
  image: null,
  timeLimitSec: 20,
  points: 1000,
  speedBonus: true,
  explanation: '',
  coins: 30,
  mines: 10,
  speed: 'normal',
  goal: 10,
  ...extra,
});

/** Head for the next thing (of the kind wanted) to reach the bucket's line. */
function bot(s: CatchSettings, seed: string, chase: 'coin' | 'mine', ticks = catchTicks(s.timeLimitSec)): number[] {
  const sim = new CatchSim(s, seed);
  const moves: number[] = [];
  while (!sim.over && moves.length < ticks) {
    const next = sim.items.filter((it) => !it.caught && it.mine === (chase === 'mine') && it.y < BUCKET_Y).sort((a, b) => (BUCKET_Y - a.y) / a.v - (BUCKET_Y - b.y) / b.v)[0];
    const m = next ? next.x : FIELD_W / 2;
    sim.step(m);
    moves.push(m);
  }
  return moves;
}

test('the rain is the same for the same seed, and fits the game', () => {
  const a = catchDrops(settings, 'seed-1');
  assert.deepEqual(a, catchDrops(settings, 'seed-1'));
  assert.notDeepEqual(a, catchDrops(settings, 'seed-2'));
  assert.equal(a.filter((d) => !d.mine).length, 30);
  assert.equal(a.filter((d) => d.mine).length, 10);
  const total = catchTicks(20);
  assert.equal(total, Math.floor((20_000 - 2500) / TICK_MS));
  for (const d of a) {
    assert.ok(Number.isInteger(d.x) && Number.isInteger(d.v) && Number.isInteger(d.tick), 'integer maths only');
    assert.ok(d.tick + Math.ceil(BUCKET_Y / d.v) < total, 'everything lands before time is up');
  }
  assert.ok(a.filter((d) => d.mine).every((d) => d.tick > 0), 'no mine right at the start');
});

test('catching coins, and a mine ends the game', () => {
  const coins = replayCatch({ ...settings, mines: 0 }, 's', bot({ ...settings, mines: 0 }, 's', 'coin'));
  assert.ok(coins.coins >= 20, `a good player catches most coins (got ${coins.coins})`);
  assert.equal(coins.mine, false);
  assert.equal(coins.ticks, catchTicks(20));

  const idle = replayCatch(settings, 's', []);
  assert.deepEqual(idle, { coins: 0, mine: false, ticks: 0 }, 'no moves: nothing played');

  const boom = replayCatch(settings, 's', bot(settings, 's', 'mine'));
  assert.equal(boom.mine, true);
  assert.ok(boom.ticks < catchTicks(20));
  // Moves after the mine don't count.
  assert.deepEqual(replayCatch(settings, 's', [...bot(settings, 's', 'mine'), ...Array(500).fill(0)]), boom);
});

test('the question type: issues, settling, grading, summary', () => {
  assert.deepEqual(playIssues(catchQ() as Question), [], 'no prompt needed');
  assert.deepEqual(playIssues(catchQ({ timeLimitSec: 5, goal: 40 }) as Question).map((i) => i.code), ['bad_game_time', 'bad_goal']);

  const q = catchQ() as Question;
  const moves = bot(settings, 'x', 'coin');
  const real = replayCatch(settings, 'x', moves);
  // What the phone claims is ignored: the server plays the moves again.
  const settled = acceptAnswer(q, { coins: 99, mine: false, ticks: 1, moves }, { seed: 'x', maxTicks: 10_000, elapsedMs: 0 });
  assert.deepEqual(settled?.answer, real);
  assert.equal(acceptAnswer(q, { coins: 3, mine: false, ticks: 10 }, { seed: 'x', maxTicks: 10_000, elapsedMs: 0 }), null, 'no moves, no score');
  assert.deepEqual(acceptAnswer(q, { ...real }), { answer: real }, 'a stored outcome reads back');
  const early = acceptAnswer(q, { ...real, moves }, { seed: 'x', maxTicks: 100, elapsedMs: 0 });
  assert.equal((early?.answer as { ticks: number } | undefined)?.ticks, 100, 'only as far as the clock allows');

  assert.equal(grade(q, { coins: 5, mine: true, ticks: 50 }), 0.5);
  assert.equal(grade(q, { coins: 25, mine: false, ticks: 437 }), 1, 'more than the goal is full points');

  const entries = [
    { name: 'Ana', answer: { coins: 12, mine: false, ticks: 437 }, fraction: 1, responseMs: 19_000 },
    { name: 'Bob', answer: { coins: 3, mine: true, ticks: 80 }, fraction: 0.3, responseMs: 5000 },
    { name: 'Cy', answer: { coins: 12, mine: true, ticks: 300 }, fraction: 1, responseMs: 14_000 },
  ];
  const s = summarizeAnswers(q, entries);
  assert.ok(s.kind === 'catch');
  assert.equal(s.reached, 2);
  assert.equal(s.exploded, 2);
  assert.deepEqual(
    s.best.map((b) => b.name),
    ['Ana', 'Cy', 'Bob'],
    'ties go to whoever lasted longer',
  );
  assert.equal(
    s.bars.reduce((a, b) => a + b, 0),
    3,
  );
});

test('it is a preview: admins-only until released', () => {
  assert.deepEqual(adminOnlyFeatures({}), ['type.catch', 'type.clock', 'type.cashout', 'type.odd', 'type.echo', 'type.buzz', 'type.price', 'type.bomb', 'type.dart']);
  assert.deepEqual(adminOnlyFeatures({ 'type.catch': 'everyone' }), ['type.clock', 'type.cashout', 'type.odd', 'type.echo', 'type.buzz', 'type.price', 'type.bomb', 'type.dart']);
});

function liveGame(): LiveGame {
  const doc: QuizDoc = { title: 'Mini', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 3 }, questions: [catchQ()] };
  return createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0 });
}

test('live: the seed comes with the open question, the moves are replayed, no speed bonus', () => {
  const g = liveGame();
  // A rain the test bot clears past the goal (it hits a mine early on about half of random seeds).
  g.seed = 'test-seed-0';
  const ana = join(g, { clientId: 'a', name: 'Ana', now: 0 });
  const bob = join(g, { clientId: 'b', name: 'Bob', now: 0 });
  assert.ok(ana.ok && bob.ok);
  assert.ok(start(g, 1000).ok);
  assert.equal(g.phase, 'intro');
  assert.equal(publicView(g, 1000).playSeed, null, 'not during the intro');
  assert.ok(onDeadline(g, 4000));
  const seed = publicView(g, 4000).playSeed;
  assert.equal(seed, questionSeed(g));
  assert.ok(seed && seed.length === 16);

  const other = createGame({ pin: '654321', quizId: 1, hostId: 1, doc: g.doc, now: 0 });
  other.questionIndex = 0;
  assert.notEqual(questionSeed(other), seed, 'every game has its own rain');

  const moves = bot(settings, seed!, 'coin');
  const real = replayCatch(settings, seed!, moves);
  // Too soon: only the ticks that can have been played by now count.
  const soon = 4000 + CATCH_START_MS + 2000;
  assert.ok(submitAnswer(g, bob.player.id, 0, { coins: 30, mine: false, ticks: moves.length, moves }, soon).ok);
  const bobs = bob.player.answers.get(0)!.answer as { ticks: number };
  assert.ok(bobs.ticks <= 2000 / TICK_MS + 50 && bobs.ticks < real.ticks);

  const end = 4000 + CATCH_START_MS + moves.length * TICK_MS + 200;
  assert.ok(submitAnswer(g, ana.player.id, 0, { coins: 0, mine: false, ticks: 0, moves }, end).ok);
  assert.equal(g.phase, 'reveal', 'everyone finished: the reveal comes at once');
  assert.deepEqual(selfView(g, ana.player).myAnswer, real);
  // Full points at the goal, whatever the time.
  assert.equal(ana.player.lastResult?.points, 1000);
  assert.ok(g.reveal?.summary.kind === 'catch' && g.reveal.summary.best[0].name === 'Ana');
});
