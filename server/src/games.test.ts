// Games within a quiz (hidden scores, position bonus, starting points), the
// stepped speed bonus and questions the host reads out (Password).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { positionPct, sectionsOf, sharedPositions } from '../../shared/games';
import { bombPick, questionSchema, padContext, padPress, playIssues, priceAt, priceMs, toPublicQuestion, type Question } from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, quizSettingsSchema, type QuizDoc, type QuizSettings } from '../../shared/schemas/quiz';
import { seatLights, seatPad } from '../../shared/controllers';
import { scoreAnswer } from '../../shared/scoring';
import { priceMax } from '../../client/src/questionTypes';
import { addGame, joinGame, moveGame, moveQuestion, questionLike, splitGame } from '../../client/src/games';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { BOMB_PASS_MS, buzzIn, createGame, finishGame, joinSeat, removePlayer, setConnected, judge, next, onDeadline, restoreAfterRestart, setPaused, submitAnswer, submitBet, type LiveGame } from './live/engine';
import { hostView, publicView, selfView } from './live/views';

const base = { image: null, timeLimitSec: 30, points: 100, speedBonus: false, explanation: '' };
const tf = (id: string, game?: string, o: object = {}): Question => ({ ...base, id, type: 'true_false', prompt: `P-${id}`, answer: true, game, ...o }) as Question;
const letter = (id: string, l: string, game = 'pw'): Question =>
  ({ ...base, id, type: 'buzz', prompt: `secret ${id}`, points: 50, game, judged: true, aloud: true, letter: l, answer: `answer ${id}`, answerSec: 5, penalty: 0,
    options: [{ id: 'a', text: '', image: null, correct: false }, { id: 'b', text: '', image: null, correct: false }] }) as Question;
const G = (id: string, readSeconds: number | null = null) => ({ id, title: id.toUpperCase(), readSeconds });

function play(questions: Question[], settings: Partial<QuizSettings>, seats = 6): { g: LiveGame; ids: string[] } {
  const doc: QuizDoc = { title: 'NYE', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 0, ...settings }, questions };
  const g = createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0 });
  const ids = Array.from({ length: seats }, (_, i) => {
    const r = joinSeat(g, { seat: i + 1, name: `T${i + 1}`, now: 0 });
    assert.ok(r.ok);
    return r.ok ? r.player.id : '';
  });
  return { g, ids };
}
const ok = (r: { ok: boolean; error?: string }) => assert.ok(r.ok, r.error);
const score = (g: LiveGame, id: string) => g.players.get(id)!.score;

test('stepped speed bonus: 100 in the first second, 10 less each, never under half', () => {
  const at = (responseMs: number) => scoreAnswer({ points: 100, timeLimitSec: 30, speedBonus: true, speedSteps: true, speedWeight: 1, fraction: 1, responseMs });
  assert.deepEqual([0, 1000, 1001, 2000, 3500, 5000, 5001, 7000, 30_000].map(at), [100, 100, 90, 90, 70, 60, 50, 50, 50]);
});

test('sections, shared positions and the multiplier table', () => {
  const settings = { ...DEFAULT_SETTINGS, games: [G('a'), G('b')] };
  assert.deepEqual(sectionsOf({ settings, questions: [tf('1', 'a'), tf('2', 'a'), tf('3', 'b')] }).map((s) => [s.id, s.from, s.to]), [['a', 0, 1], ['b', 2, 2]]);
  assert.deepEqual(sectionsOf({ settings, questions: [tf('1'), tf('2', 'gone')] }), []);
  assert.deepEqual(sharedPositions([90, 50, 50, 10]), [1, 2, 2, 4]);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(positionPct), [95, 100, 100, 105, 110, 120, 120]);
  const old = quizSettingsSchema.parse({ speedWeight: 0.5, streakBonus: false, readSeconds: 3, autoAdvance: false, shuffleOptions: true, lockLobbyOnStart: false, leaderboardEvery: 1 });
  assert.deepEqual([old.games, old.startPoints, old.positionBonus], [[], 0, false]);
});

test('scores stay hidden until the game ends; then they multiply the next one', () => {
  const { g, ids } = play([tf('1', 'a'), tf('2', 'a'), tf('3', 'b')], { games: [G('a'), G('b')], startPoints: 200, positionBonus: true });
  assert.equal(publicView(g, 0).nextGame, 'A');
  ok(next(g, 0));
  // Team i+1 gets: 1 both right, 2 only the first… 6 none (ties 2–5).
  ids.forEach((id, i) => ok(submitAnswer(g, id, 0, i < 5, 1000)));
  assert.equal(g.phase, 'reveal');
  const pub = publicView(g, 1000);
  assert.ok(pub.scoresHidden && pub.leaderboard === null);
  const host = hostView(g, 1000);
  assert.ok(host.leaderboard === null && host.players.every((p) => p.score === 200), 'nor on the host screens');
  const me = selfView(g, g.players.get(ids[5])!);
  assert.deepEqual([me.score, me.rank, me.ahead], [200, 1, null]);
  ok(next(g, 1000));
  assert.equal(g.phase, 'open', 'no leaderboard inside a game');
  ids.forEach((id, i) => ok(submitAnswer(g, id, 1, i === 0, 2000)));
  ok(next(g, 2000));
  assert.equal(g.phase, 'leaderboard');
  const board = publicView(g, 2000);
  assert.equal(board.nextGame, 'B');
  assert.deepEqual(board.leaderboard!.map((e) => [e.score, e.rank, e.gained, e.nextPct]), [[400, 1, 200, 95], [300, 2, 100, 100], [300, 2, 100, 100], [300, 2, 100, 100], [300, 2, 100, 100], [200, 6, 0, 120]]);
  ok(next(g, 3000));
  ids.forEach((id) => ok(submitAnswer(g, id, 2, true, 4000)));
  assert.deepEqual(ids.map((id) => score(g, id)), [495, 400, 400, 400, 400, 320]);
  ok(next(g, 5000));
  assert.equal(g.phase, 'podium');
  assert.equal(publicView(g, 5000).leaderboard!.length, 6);
});

test('the multiplier applies to a won bet, never to a lost one', () => {
  const { g, ids } = play([tf('1', 'a'), tf('2', 'b', { wager: true })], { games: [G('a'), G('b')], startPoints: 100, positionBonus: true }, 2);
  ok(next(g, 0));
  ok(submitAnswer(g, ids[0], 0, true, 10));
  ok(submitAnswer(g, ids[1], 0, false, 10));
  g.players.get(ids[1])!.score = 100;
  ok(next(g, 20)); ok(next(g, 30));
  assert.equal(g.phase, 'wager');
  assert.equal(selfView(g, g.players.get(ids[0])!).score, 200, 'the real score while betting');
  ids.forEach((id) => ok(submitBet(g, id, 1, 100, 40)));
  ok(submitAnswer(g, ids[0], 1, true, 50));
  ok(submitAnswer(g, ids[1], 1, false, 50));
  // First: 95 % of the 100 points and of the 200 staked. Second: loses the 100 whole.
  assert.deepEqual(ids.map((id) => score(g, id)), [200 + 95 + 190, 0]);
});

test('each game has its own reading time before the answers', () => {
  const { g } = play([tf('1', 'a'), tf('2', 'b')], { games: [G('a', 7), G('b')], readSeconds: 2 }, 1);
  ok(next(g, 0));
  assert.deepEqual([g.phase, g.introEndsAt, publicView(g, 0).readMs], ['intro', 7000, 7000]);
  assert.ok(onDeadline(g, 7000));
  assert.equal(g.openedAt, 7000, 'the clock starts with the answers');
  ok(next(g, 8000)); ok(next(g, 8000)); ok(next(g, 8000));
  assert.equal(publicView(g, 8000).readMs, 2000);
});

test('Password: read out by the host, no time limit, lock-out, letters', () => {
  const { g, ids } = play([letter('1', 'A'), letter('2', 'Ñ'), letter('3', 'Z')], { games: [G('pw')], readSeconds: 5 });
  ok(next(g, 0));
  assert.deepEqual([g.phase, g.deadline, g.closesAt], ['open', null, null], 'open at once, for as long as it takes');
  const secret = (v: unknown) => /secret|answer 1/.test(JSON.stringify(v));
  assert.ok(!secret(publicView(g, 0)) && !secret(selfView(g, g.players.get(ids[0])!)));
  assert.equal(hostView(g, 0).readPrompt, 'secret 1');
  assert.equal(hostView(g, 0).question!.prompt, '', 'the presenter draws the question from here');
  ok(buzzIn(g, ids[1], 0, 600_000));
  assert.equal(buzzIn(g, ids[2], 0, 600_001).ok, false);
  setPaused(g, true, 600_500); setPaused(g, false, 601_000);
  ok(judge(g, 0, false, 602_000));
  assert.deepEqual([g.phase, g.buzz, g.deadline, g.closesAt], ['open', null, null, null]);
  assert.equal(buzzIn(g, ids[1], 0, 603_000).ok, false, 'locked out of this letter');
  ok(buzzIn(g, ids[5], 0, 604_000));
  ok(judge(g, 0, true, 605_000));
  assert.equal(g.phase, 'reveal');
  assert.equal(publicView(g, 605_000).question!.prompt, 'secret 1');
  assert.deepEqual([score(g, ids[5]), score(g, ids[1])], [50, 0]);
  ok(next(g, 606_000));
  ok(next(g, 607_000)); // nobody knows: skipped
  assert.equal(g.phase, 'reveal');
  ok(next(g, 608_000));
  assert.deepEqual(publicView(g, 608_000).game!.letters, [{ letter: 'A', state: 'right' }, { letter: 'Ñ', state: 'missed' }, { letter: 'Z', state: 'now' }]);
  // Everyone wrong: the letter closes by itself.
  for (const id of ids) { ok(buzzIn(g, id, 2, 609_000)); ok(judge(g, 2, false, 609_500)); }
  assert.equal(g.phase, 'reveal');
});

test('a restart keeps the game, its bonus and an open letter', () => {
  const { g, ids } = play([tf('1', 'a'), letter('2', 'B')], { games: [G('a'), G('pw')], startPoints: 10, positionBonus: true }, 2);
  ok(next(g, 0));
  ok(submitAnswer(g, ids[0], 0, true, 1)); ok(submitAnswer(g, ids[1], 0, false, 1));
  ok(next(g, 2)); ok(next(g, 3));
  ok(buzzIn(g, ids[0], 1, 4));
  const back = fromSnapshot(toSnapshot(g))!;
  restoreAfterRestart(back, 5);
  assert.deepEqual([back.phase, back.buzz, back.deadline, back.players.get(ids[0])!.pct, back.players.get(ids[0])!.gameScore], ['open', null, null, 95, 110]);
  joinSeat(back, { seat: 1, name: 'T1', now: 6 });
  ok(buzzIn(back, ids[0], 1, 7));
  // A checkpoint from before games existed still loads.
  const old = JSON.parse(toSnapshot(g));
  for (const k of ['games', 'startPoints', 'positionBonus']) delete old.doc.settings[k];
  for (const p of old.players) { delete p.pct; delete p.gameScore; }
  const loaded = fromSnapshot(JSON.stringify(old))!;
  assert.deepEqual([loaded.doc.settings.games, loaded.players.get(ids[0])!.pct, loaded.players.get(ids[0])!.gameScore], [[], 100, 110]);
  publicView(loaded, 8);
});

test('without games nothing changes: leaderboards between questions, no sharing', () => {
  const { g, ids } = play([tf('1'), tf('2')], { positionBonus: true }, 2);
  ok(next(g, 0));
  ids.forEach((id, i) => ok(submitAnswer(g, id, 0, true, 1000 + i)));
  assert.equal(publicView(g, 2000).scoresHidden, false);
  ok(next(g, 2000));
  assert.deepEqual(publicView(g, 2000).leaderboard!.map((e) => [e.rank, e.gained, e.nextPct]), [[1, 100, null], [2, 100, null]]);
});

test('the editor keeps every question in a game', () => {
  const titles = { first: 'One', game: 'New' };
  const shape = (d: QuizDoc) => sectionsOf(d).map((s) => [s.title, s.to - s.from + 1]);
  let d: QuizDoc = { title: '', description: '', language: 'es', settings: DEFAULT_SETTINGS, questions: [tf('1'), tf('2'), tf('3')] };
  d = addGame(d, 'password', titles);
  assert.deepEqual(shape(d), [['One', 3], ['New', 27]], 'with its Ñ');
  d = splitGame(d, 1, { first: 'x', game: 'Two' });
  assert.deepEqual(shape(d), [['One', 1], ['Two', 2], ['New', 27]]);
  // One step over the edge changes games, not places.
  const m = moveQuestion(d, 1, 0);
  assert.deepEqual([m.at, shape(m.doc)], [1, [['One', 2], ['Two', 1], ['New', 27]]]);
  // Moving a game's only question away drops the game.
  assert.deepEqual(shape(moveQuestion(d, 0, 2).doc), [['Two', 3], ['New', 27]]);
  assert.deepEqual(shape(moveGame(d, sectionsOf(d)[2], -1)), [['One', 1], ['New', 27], ['Two', 2]]);
  d = joinGame(d, sectionsOf(d)[1]);
  assert.deepEqual(shape(d), [['One', 3], ['New', 27]]);
  const n = d.questions.find((q) => q.type === 'buzz' && q.letter === 'N')!;
  const after = questionLike(n, 'buzz', 'es');
  assert.ok(after.type === 'buzz' && after.letter === 'Ñ' && after.aloud && after.game === n.game);
  const one = { ...d, questions: d.questions.slice(0, 3) };
  assert.deepEqual(sectionsOf(joinGame(one, sectionsOf(one)[0])), [], 'the last game: no games at all');
});

const price = (o: object = {}): Question => ({ ...base, id: 'pr', type: 'price', prompt: 'How many messages?', answer: 12_400, max: 50_000, decimals: 0, unit: '', ...o }) as Question;

test('The price is right: the counter goes from 0 to its maximum, ten times bigger every so often', () => {
  const p = { max: 99_999, decimals: 0 };
  assert.deepEqual([0, 6000, 12_000, 18_000, 30_000, 31_000].map((ms) => priceAt(p, 30_000, ms)), [0, 9, 99, 999, 99_999, 99_999]);
  let last = -1;
  for (let ms = 0; ms <= 30_000; ms += 7) {
    const v = priceAt(p, 30_000, ms);
    assert.ok(v >= last && v <= p.max);
    last = v;
  }
  const cents = { max: 10, decimals: 2 };
  assert.equal(priceAt(cents, 10_000, priceMs(cents, 10_000, 2.49) + 1), 2.49);
  assert.deepEqual([1, 9, 12_400, 0].map(priceMax), [5, 50, 50_000, 0]);
  assert.deepEqual(playIssues(price()), []);
  assert.deepEqual(playIssues(price({ answer: null })).map((i) => i.code), ['need_number']);
  assert.deepEqual(playIssues(price({ max: 12_400 })).map((i) => i.code), ['bad_price_max']);
  assert.deepEqual(padPress(toPublicQuestion(price()), [], 0)?.answer, { value: 0 }, 'the big button locks in');
  assert.equal(padPress(toPublicQuestion(price()), [], 2)?.answer, undefined);
});

test('The price is right: closest without going over, 15 less per place, 0 for 6th, over or no press', () => {
  const { g, ids } = play([price()], { games: [G('p')] });
  ok(next(g, 0));
  const at = (v: number) => Math.ceil(priceMs({ max: 50_000, decimals: 0 }, 30_000, v)) + 1;
  // Teams 1 and 2 on the same moment, 3 and 4 further off, 5 over, 6 never presses.
  ok(submitAnswer(g, ids[3], 0, { value: 12_399 }, at(100)));
  ok(submitAnswer(g, ids[2], 0, { value: 0 }, at(6000)));
  assert.ok((g.players.get(ids[3])!.answers.get(0)!.answer as { value: number }).value < 110, 'the server reads the counter, not the phone');
  const host = hostView(g, at(6000));
  assert.deepEqual([host.answeredCount, host.liveSummary], [2, null], 'how many locked in, not who');
  assert.ok(!JSON.stringify(publicView(g, at(6000))).includes('12400'));
  ok(submitAnswer(g, ids[0], 0, { value: 0 }, at(11_000)));
  ok(submitAnswer(g, ids[1], 0, { value: 0 }, at(11_000)));
  assert.equal(submitAnswer(g, ids[1], 0, { value: 0 }, at(12_000)).ok, false, 'one press each');
  ok(submitAnswer(g, ids[4], 0, { value: 0 }, at(13_000)));
  assert.ok(onDeadline(g, g.deadline!));
  assert.deepEqual(ids.map((id) => score(g, id)), [100, 100, 70, 55, 0, 0]);
  const s = publicView(g, 40_000).reveal!.summary;
  assert.deepEqual(s.kind === 'price' && s.rows.map((r) => [r.name, r.place]), [['T1', 1], ['T2', 1], ['T3', 3], ['T4', 4], ['T5', 0]]);
});

test('The price is right: six different numbers under the answer', () => {
  const { g, ids } = play([price()], { games: [G('p')] });
  ok(next(g, 0));
  ids.forEach((id, i) => ok(submitAnswer(g, id, 0, { value: 0 }, 5000 + i * 1000)));
  assert.equal(g.phase, 'reveal', 'everyone locked in');
  assert.deepEqual(ids.map((id) => score(g, id)), [0, 40, 55, 70, 85, 100]);
});

// ----------------------------------------------------------- Pass the bomb

const bomb = (id: string, game = 'b', o: object = {}): Question =>
  ({ ...base, id, type: 'bomb', prompt: `B-${id}`, game, options: ['a', 'b', 'c', 'd'].map((x) => ({ id: x, text: x, image: null, correct: x === 'a' })), ...o }) as Question;
const bombs = (n: number, game = 'b') => Array.from({ length: n }, (_, i) => bomb(`${game}${i}`, game));
const holder = (g: LiveGame) => g.bomb!.holderId;
/** Starts the bomb's first question, or its next one after a bang, with 60 s of fuse: 50 that show and 10 inside. */
const light = (g: LiveGame, now: number) => {
  ok(next(g, now));
  const extra = g.bomb!.hidden - 10_000;
  g.bomb!.hidden -= extra;
  g.bomb!.left -= extra;
  if (g.deadline !== null && g.phase === 'open') g.deadline -= extra;
};
const RIGHT = bombPick('a');
const WRONG = bombPick('b');

test('the bomb: a right answer passes it on without touching the fuse, a wrong one cuts 10 s', () => {
  const { g, ids } = play(bombs(20), { games: [G('b')], startPoints: 300, positionBonus: true });
  light(g, 0);
  const first = holder(g);
  assert.ok(ids.includes(first));
  assert.equal(g.deadline, 60_000);
  assert.equal(submitAnswer(g, ids.find((x) => x !== first)!, 0, RIGHT, 1000).ok, false, 'only the holder answers');
  ok(submitAnswer(g, first, 0, RIGHT, 5000));
  assert.deepEqual([g.phase, g.bomb!.outcome, g.bomb!.left], ['reveal', 'passed', 55_000]);
  const second = publicView(g, 5000).bomb!.next!.playerId;
  assert.notEqual(second, first);

  // The next question opens by itself; the fuse didn't burn meanwhile, and wasn't reset.
  let t = 5000 + BOMB_PASS_MS;
  assert.ok(onDeadline(g, t));
  assert.deepEqual([g.phase, g.questionIndex, holder(g), g.deadline! - t], ['open', 1, second, 55_000]);
  t += 5000;
  ok(submitAnswer(g, second, 1, WRONG, t));
  assert.deepEqual([g.bomb!.outcome, g.bomb!.left], ['wrong', 40_000]);
  t += BOMB_PASS_MS;
  assert.ok(onDeadline(g, t));
  assert.deepEqual([holder(g), g.deadline! - t], [second, 40_000], 'the same team, a new question');

  // It goes off exactly when the fuse ends, and waits for the host.
  assert.equal(onDeadline(g, t + 39_999), false);
  t += 40_000;
  assert.ok(onDeadline(g, t));
  assert.deepEqual([g.phase, g.bomb!.outcome, g.deadline], ['reveal', 'boom', null]);
  assert.deepEqual(ids.map((id) => score(g, id)), ids.map((id) => (id === second ? 200 : 300)), 'nothing won, 100 lost');
  light(g, t);
  assert.deepEqual([g.phase, g.deadline! - t], ['open', 60_000], 'a new fuse');
});

test('the bomb: a wrong answer near the end sets it off; never below 0', () => {
  const { g } = play(bombs(3), { games: [G('b')], startPoints: 40 });
  light(g, 0);
  const p = holder(g);
  ok(submitAnswer(g, p, 0, WRONG, 51_000));
  assert.equal(g.bomb!.outcome, 'boom');
  assert.equal(score(g, p), 0);
  assert.deepEqual(g.players.get(p)!.answers.get(0)!.answer, { pick: 'b', boom: true });
  assert.equal(submitAnswer(g, p, 0, { pick: 'a', boom: true }, 51_000).ok, false);
});

test('the bomb: no screen is ever told when it goes off', () => {
  const { g, ids } = play(bombs(4), { games: [G('b', 5)] });
  light(g, 0);
  assert.equal(g.phase, 'intro', 'a new fuse: time to read and see who has it');
  assert.equal(publicView(g, 0).question!.options, undefined);
  assert.ok(onDeadline(g, 5000));
  const secret = () => {
    const p = g.players.get(ids[0])!;
    for (const v of [publicView(g, 5000), hostView(g, 5000), selfView(g, p)]) {
      const json = JSON.stringify(v);
      for (const s of ['"left"', '"hidden"', '"deadline"', '"remainingMs"', '"fresh"', String(g.deadline ?? g.remainingMs)]) assert.ok(!json.includes(s), s);
    }
    assert.equal(publicView(g, 5000).closesAt, null);
  };
  secret();
  // A pause stops the fuse.
  setPaused(g, true, 10_000);
  assert.equal(publicView(g, 11_000).closesAt, null);
  setPaused(g, false, 60_000);
  assert.equal(g.deadline, 60_000 + 55_000);
  secret();
  assert.ok(!('solution' in publicView(g, 60_000)));
});

test('the bomb: skipping, leaving, going offline and a restart', () => {
  const { g } = play(bombs(8), { games: [G('b')] });
  light(g, 0);
  const a = holder(g);
  ok(next(g, 4000));
  assert.deepEqual([g.bomb!.outcome, g.bomb!.left], ['skipped', 56_000]);
  assert.ok(onDeadline(g, 4000 + BOMB_PASS_MS));
  assert.equal(holder(g), a, 'a skipped question changes nothing');

  // Switching the controller off doesn't get rid of it; being removed does.
  let t = 10_000;
  setConnected(g, a, false, t);
  assert.deepEqual([g.phase, holder(g)], ['open', a]);
  const ends = g.deadline;
  removePlayer(g, a, t, true);
  assert.deepEqual([g.phase, g.deadline], ['open', ends]);
  const b = holder(g);
  assert.ok(b !== a && g.players.has(b));

  // A restart mid-question: the same bomb, the fuse as it was.
  const back = fromSnapshot(toSnapshot(g))!;
  restoreAfterRestart(back, t);
  assert.ok(back.paused);
  for (const p of back.players.values()) p.connected = true;
  setPaused(back, false, 100_000);
  assert.deepEqual([holder(back), back.deadline! - 100_000], [b, ends! - t]);

  // Whoever should get it next went offline in between: someone else does.
  ok(submitAnswer(g, b, 1, RIGHT, t));
  const due = g.bomb!.nextId!;
  setConnected(g, due, false, t);
  t += BOMB_PASS_MS;
  assert.ok(onDeadline(g, t));
  assert.ok(g.players.get(holder(g))!.connected);
  // A snapshot from before the bomb still loads.
  const { bomb: _b, ...old } = JSON.parse(toSnapshot(g));
  assert.equal(fromSnapshot(JSON.stringify(old))!.bomb, null);
});

test('the bomb: each game lights its own, the last question leaves it unexploded, and it stays out of streaks and bets', () => {
  const { g } = play([...bombs(1, 'b'), ...bombs(2, 'c')], { games: [G('b'), G('c')] });
  light(g, 0);
  ok(submitAnswer(g, holder(g), 0, RIGHT, 20_000));
  assert.equal(g.players.get(holder(g))!.correctCount, 1, 'the report counts it');
  assert.deepEqual([g.bomb!.nextId, g.deadline], [null, null], 'nothing left to pass: the host goes on');
  for (const p of g.players.values()) assert.deepEqual([p.streak, p.correctMs, p.idle, p.score], [0, 0, 0, 0]);
  ok(next(g, 20_000));
  assert.equal(g.phase, 'leaderboard');
  assert.equal(publicView(g, 20_000).bomb, null);
  light(g, 20_000);
  assert.equal(g.deadline, 80_000, 'a full fuse');
  assert.equal((questionSchema.parse({ ...bomb('w'), wager: true }) as { wager?: boolean }).wager, false);
});

test('the bomb: the fuse that shows is always as long, and says nothing of the part inside', () => {
  const inside = new Set<number>();
  for (let i = 0; i < 40; i++) {
    const { g } = play(bombs(2), { games: [G('b')] });
    ok(next(g, 0));
    inside.add(g.bomb!.hidden);
    assert.ok(g.bomb!.hidden >= 5000 && g.bomb!.hidden <= 15_000);
    assert.equal(g.deadline, 50_000 + g.bomb!.hidden);
    assert.deepEqual(publicView(g, 0).bomb!.fuse, { endsAt: 50_000, ms: 50_000, cut: 0 }, 'whatever is inside');
  }
  assert.ok(inside.size > 20, 'random');

  const { g } = play(bombs(9), { games: [G('b')] });
  const fuse = (now: number) => publicView(g, now).bomb!.fuse;
  light(g, 0);
  setPaused(g, true, 10_000);
  assert.deepEqual(fuse(10_000), { endsAt: null, ms: 40_000, cut: 0 }, 'paused: it stays as it is');
  setPaused(g, false, 20_000);
  assert.equal(fuse(20_000).endsAt, 60_000);
  let t = 25_000;
  ok(submitAnswer(g, holder(g), 0, WRONG, t));
  assert.deepEqual(fuse(t), { endsAt: null, ms: 25_000, cut: 10_000 });
  assert.ok(onDeadline(g, (t += BOMB_PASS_MS)));
  assert.equal(fuse(t).endsAt, t + 25_000);
  // 4 s of it left outside: the cut takes those and goes on inside.
  t += 21_000;
  ok(submitAnswer(g, holder(g), 1, WRONG, t));
  assert.deepEqual([g.bomb!.left, fuse(t)], [4000, { endsAt: null, ms: 0, cut: 4000 }]);
  assert.ok(onDeadline(g, (t += BOMB_PASS_MS)));
  assert.equal(fuse(t).endsAt, t - 6000, 'it has been inside for 6 s: everyone can work that out');
  assert.ok(onDeadline(g, t + 4000));
  assert.deepEqual([g.bomb!.outcome, fuse(t + 4000).ms], ['boom', 0]);

  // A bomb saved before the fuse showed.
  const old = JSON.parse(toSnapshot(g));
  delete old.bomb.hidden;
  assert.equal(fromSnapshot(JSON.stringify(old))!.bomb!.hidden, 10_000);
});

test('the bomb on controllers: only the holder has lights and a say', () => {
  const p = toPublicQuestion(bomb('1'));
  assert.deepEqual(padPress(p, [], 1, padContext(p, { turn: 'mine' })), { picked: ['a'], answer: { pick: 'a' } });
  assert.deepEqual(padPress(p, [], 1, padContext(p, { turn: 'other' })), { picked: [] });
  const lights = (turn: 'mine' | 'other') => seatLights({ seat: 1, joined: true, phase: 'open', paused: false, pad: seatPad('open', p, { turn }), picked: [], answered: false, fraction: null });
  assert.equal(lights('mine').big.effect, 'blink');
  assert.ok(lights('mine').small.every((l) => l.rgb));
  assert.ok([lights('other').big, ...lights('other').small].every((l) => l.rgb === null));
});

test('finishing a game early leaves its other questions out', () => {
  const { g } = play([...bombs(9), tf('z', 'z')], { games: [G('b'), G('z')] });
  light(g, 0);
  assert.equal(finishGame(g, 0, 1000).ok, false, 'not while a question is open');
  assert.ok(onDeadline(g, 60_000));
  assert.equal(finishGame(g, 3, 60_000).ok, false);
  ok(finishGame(g, 0, 60_000));
  assert.deepEqual([g.phase, g.doc.questions.length, publicView(g, 0).nextGame], ['leaderboard', 2, 'Z']);
  ok(next(g, 61_000));
  assert.deepEqual([g.questionIndex, g.bomb, g.doc.questions[1].id], [1, null, 'z']);
});

test('the editor sets up a Pass the Bomb game', () => {
  const doc = addGame({ title: '', description: '', language: 'en', settings: DEFAULT_SETTINGS, questions: [] }, 'bomb', { first: 'x', game: 'Bomb' });
  assert.ok(doc.questions.length >= 10 && doc.questions.every((q) => q.type === 'bomb' && q.points === 100 && questionSchema.safeParse(q).success));
  assert.equal(questionLike(doc.questions[0], 'bomb', 'en').points, 100);
});

// ---------------------------------------------------------- Poisonous dart

const dart = (id: string, game = 'd', o: object = {}): Question =>
  ({ ...base, id, type: 'dart', prompt: `D-${id}`, game, points: 200, options: ['a', 'b', 'c', 'd'].map((x) => ({ id: x, text: `text-${x}`, image: null, correct: x === 'a' })), ...o }) as Question;
const dartGame = (settings: Partial<QuizSettings> = {}, seats = 6, n = 2) => {
  const r = play(Array.from({ length: n }, (_, i) => dart(`d${i}`)), { games: [G('d', 5)], startPoints: 100, ...settings }, seats);
  ok(next(r.g, 0));
  return r;
};

test('the dart: the first highest bet leads, 200 takes it at once, the stake changes hands', () => {
  const { g, ids } = dartGame();
  assert.deepEqual([g.phase, g.dart!.step, g.closesAt], ['open', 'bet', 10_000], 'betting starts with the question');
  ok(submitAnswer(g, ids[0], 0, { bet: 50 }, 1000));
  assert.equal(submitAnswer(g, ids[1], 0, { bet: 50 }, 1001).ok, false, 'equal: the first one stands');
  assert.equal(submitAnswer(g, ids[1], 0, { bet: 20 }, 1002).ok, false);
  assert.equal(submitAnswer(g, ids[1], 0, { bet: 175 }, 1003).ok, false, 'not one of the amounts');
  ok(submitAnswer(g, ids[1], 0, { bet: 100 }, 1100));
  ok(submitAnswer(g, ids[0], 0, { bet: 200 }, 1200));
  assert.deepEqual([g.dart!.step, g.dart!.bidderId, g.closesAt], ['pick', ids[0], 11_200]);
  assert.deepEqual(g.dart!.targets, ids.slice(1));
  assert.equal(submitAnswer(g, ids[0], 0, { to: ids[5] }, 1300).ok, false, 'a second press on the bet sends nothing');
  assert.equal(submitAnswer(g, ids[1], 0, { to: ids[5] }, 3000).ok, false, 'not the bidder');
  assert.equal(submitAnswer(g, ids[0], 0, { to: ids[0] }, 3000).ok, false, 'not to themselves');
  ok(submitAnswer(g, ids[0], 0, { to: ids[5] }, 3000));
  assert.deepEqual([g.dart!.step, g.closesAt], ['answer', 18_000]);
  assert.equal(submitAnswer(g, ids[0], 0, { pick: 'a' }, 4000).ok, false, 'only the target answers');
  ok(submitAnswer(g, ids[5], 0, { pick: 'a' }, 4000));
  assert.deepEqual([g.phase, g.dart!.outcome], ['reveal', 'right']);
  // The bidder had 100: they lose what they have, the target still wins all 200.
  assert.deepEqual(ids.map((id) => score(g, id)), [0, 100, 100, 100, 100, 300]);
  // On 0 now, and betting again: free. Wrong this time: the bidder wins.
  ok(next(g, 5000));
  assert.deepEqual([g.dart!.step, g.dart!.top], ['bet', 0]);
  ok(submitAnswer(g, ids[0], 1, { bet: 150 }, 6000));
  assert.ok(onDeadline(g, g.deadline!));
  const t = g.openedAt! + 2000;
  ok(submitAnswer(g, ids[0], 1, { to: ids[2] }, t));
  ok(submitAnswer(g, ids[2], 1, { pick: 'b' }, t + 1000));
  assert.equal(g.dart!.outcome, 'wrong');
  assert.deepEqual(ids.map((id) => score(g, id)), [150, 100, 100, 100, 100, 300], 'a wrong answer costs the target nothing');
});

test('the dart: time running out in each step', () => {
  const { g, ids } = dartGame({}, 6, 3);
  assert.ok(onDeadline(g, g.deadline!));
  assert.deepEqual([g.phase, g.dart!.outcome], ['reveal', 'nobody'], 'no bet is no bet');
  ok(next(g, 40_000));
  ok(submitAnswer(g, ids[0], 1, { bet: 20 }, 41_000));
  assert.ok(onDeadline(g, g.deadline!));
  assert.ok(onDeadline(g, g.deadline!));
  assert.ok(g.dart!.random && g.dart!.targetId && g.dart!.targetId !== ids[0], 'no pick: drawn');
  assert.ok(onDeadline(g, g.deadline!));
  assert.equal(g.dart!.outcome, 'wrong', 'no answer counts as wrong');
  assert.equal(score(g, ids[0]), 120);
  assert.ok([...g.players.values()].every((p) => p.idle === 0));
});

test('the dart: the multiplier applies to either win, never to the loss', () => {
  for (const right of [true, false]) {
    const { g, ids } = play([tf('1', 'a'), dart('d0')], { games: [G('a'), G('d')], startPoints: 500, positionBonus: true }, 2);
    ok(next(g, 0));
    ok(submitAnswer(g, ids[0], 0, true, 10)); ok(submitAnswer(g, ids[1], 0, false, 10));
    ok(next(g, 20)); ok(next(g, 30));
    const pct = ids.map((id) => g.players.get(id)!.pct);
    assert.notEqual(pct[0], 100);
    ok(submitAnswer(g, ids[0], 1, { bet: 200 }, 100));
    ok(submitAnswer(g, ids[0], 1, { to: ids[1] }, 2000));
    ok(submitAnswer(g, ids[1], 1, { pick: right ? 'a' : 'b' }, 3000));
    assert.deepEqual(ids.map((id) => score(g, id)), right ? [400, 500 + 2 * pct[1]] : [600 + 2 * pct[0], 500]);
    // The screens show the bet, the multiplier and what it makes; nothing when nobody's points change.
    const won = right ? 1 : 0;
    const bonus = (i: number) => g.players.get(ids[i])!.lastResult!.bonus;
    assert.deepEqual(bonus(won), pct[won] === 100 ? undefined : { base: 200, pct: pct[won] });
    assert.equal(bonus(1 - won), undefined);
    assert.equal((right ? publicView(g, 3000).dart!.target : publicView(g, 3000).dart!.bidder)!.pct, pct[won]);
  }
});

test('the dart: the options reach nobody before the last step, nor the answer before the reveal', () => {
  const { g, ids } = dartGame();
  const views = (now: number) => JSON.stringify([publicView(g, now), ...ids.map((id) => selfView(g, g.players.get(id)!))]);
  const hidden = (now: number) => assert.ok(!/text-a|"correct"/.test(views(now)));
  hidden(0);
  ok(submitAnswer(g, ids[0], 0, { bet: 200 }, 100));
  hidden(200);
  assert.deepEqual(publicView(g, 200).dart!.targets.map((x) => x.seat), [2, 3, 4, 5, 6]);
  ok(submitAnswer(g, ids[0], 0, { to: ids[1] }, 2000));
  assert.ok(/text-a/.test(views(2100)) && !/"correct":|"solution":\{/.test(views(2100)));
});

test('the dart: leaving, going offline, the host moving on and a restart', () => {
  let { g, ids } = dartGame();
  ok(submitAnswer(g, ids[0], 0, { bet: 50 }, 100));
  removePlayer(g, ids[0], 200, false);
  assert.deepEqual([g.dart!.top, g.dart!.bidderId], [0, null], 'their bet goes with them');
  ok(submitAnswer(g, ids[1], 0, { bet: 20 }, 300));
  setConnected(g, ids[5], false, 350);
  ok(next(g, 400));
  assert.deepEqual(g.dart!.targets, ids.slice(2, 5), 'only who is there');
  g = fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(g))))!;
  assert.equal(g.dart!.step, 'pick');
  ok(next(g, 500));
  assert.ok(g.dart!.random);
  ok(next(g, 600));
  assert.equal(g.dart!.outcome, 'skipped');
  assert.ok(ids.slice(1).every((id) => score(g, id) === 100));
  ({ g, ids } = dartGame());
  ok(submitAnswer(g, ids[0], 0, { bet: 200 }, 100));
  removePlayer(g, ids[0], 200, false);
  assert.deepEqual([g.phase, g.dart!.outcome], ['reveal', 'skipped']);
  ({ g, ids } = dartGame({}, 1));
  ok(submitAnswer(g, ids[0], 0, { bet: 200 }, 100));
  assert.equal(g.dart!.outcome, 'skipped', 'nobody to send it to');
});

test('the dart: a pause stops the step it is in', () => {
  const { g, ids } = dartGame();
  ok(submitAnswer(g, ids[0], 0, { bet: 200 }, 1000));
  setPaused(g, true, 6000);
  assert.equal(submitAnswer(g, ids[0], 0, { to: ids[1] }, 7000).ok, false);
  setPaused(g, false, 106_000);
  assert.equal(g.closesAt, 111_000);
  ok(submitAnswer(g, ids[0], 0, { to: ids[1] }, 107_000));
});

test('the dart on controllers: five bets, five teams, four answers', () => {
  const { g, ids } = dartGame();
  const at = (turn: 'mine' | 'other', ms = 2000) => padContext(publicView(g, 0).question!, { ms, seed: '', turn });
  const press = (button: 0 | 1 | 2 | 3 | 4, turn: 'mine' | 'other', ms?: number) => padPress(publicView(g, 0).question!, [], button, at(turn, ms))!.answer;
  assert.deepEqual(([1, 2, 3, 4, 0] as const).map((b) => press(b, 'other')), [20, 50, 100, 150, 200].map((bet) => ({ bet })));
  ok(submitAnswer(g, ids[2], 0, { bet: 100 }, 100));
  assert.equal(press(3, 'other'), undefined, 'no longer enough');
  ok(submitAnswer(g, ids[2], 0, { bet: 200 }, 200));
  assert.deepEqual(([1, 2, 3, 4, 0] as const).map((b) => press(b, 'mine')), [0, 1, 3, 4, 5].map((i) => ({ to: ids[i] })));
  assert.equal(press(1, 'other'), undefined);
  assert.equal(press(1, 'mine', 100), undefined);
  ok(submitAnswer(g, ids[2], 0, { to: ids[0] }, 2000));
  assert.deepEqual([press(1, 'mine'), press(0, 'mine'), press(1, 'other')], [{ pick: 'a' }, undefined, undefined]);
});

test('the editor sets up a Poisonous Dart game', () => {
  const doc: QuizDoc = { title: 'NYE', description: '', language: 'en', settings: DEFAULT_SETTINGS, questions: [] };
  const d = addGame(doc, 'dart', { game: 'Dart', first: 'First' });
  assert.ok(d.questions.length > 0 && d.questions.every((q) => q.type === 'dart' && q.points === 200));
  assert.ok(d.questions.every((q) => questionSchema.safeParse(q).success));
});

test('points won are sent with their multiplier: base first', () => {
  const { g, ids } = play([tf('1', 'a'), tf('2', 'b'), price({ game: 'c' })], { games: [G('a'), G('b'), G('c')], positionBonus: true });
  ok(next(g, 0));
  ids.forEach((id, i) => ok(submitAnswer(g, id, 0, i === 0, 10)));
  assert.ok(ids.every((id) => !g.players.get(id)!.lastResult!.bonus), 'the first game has none');
  ok(next(g, 20)); ok(next(g, 30));
  ids.forEach((id, i) => ok(submitAnswer(g, id, 1, i < 2, 40)));
  const [a, b, c] = ids.map((id) => g.players.get(id)!);
  assert.deepEqual([a.pct, a.lastResult!.points, a.lastResult!.bonus], [95, 95, { base: 100, pct: 95 }]);
  assert.deepEqual([b.lastResult!.points, b.lastResult!.bonus, c.lastResult!.bonus], [b.pct, b.pct === 100 ? undefined : { base: 100, pct: b.pct }, undefined]);
  ok(next(g, 50)); ok(next(g, 60));
  ok(submitAnswer(g, ids[0], 2, { value: 0 }, 3000));
  ok(next(g, 4000));
  const rows = (g.reveal!.summary as { rows: { pct?: number }[] }).rows;
  assert.equal(rows[0].pct, a.pct);
});

test('the anthem: its picture and prize only reach screens at the reveal', () => {
  const image = `${'a'.repeat(32)}.png`;
  const { g, ids } = play([{ ...letter('1', 'Ñ'), image, anthem: true } as Question, letter('2', 'O')], { games: [G('pw')] });
  ok(next(g, 0));
  const leaks = (v: unknown) => JSON.stringify(v).includes(image) || JSON.stringify(v).includes('anthem');
  assert.ok(!leaks(publicView(g, 0)) && !leaks(selfView(g, g.players.get(ids[0])!)));
  assert.equal(hostView(g, 0).question!.image, null);
  ok(buzzIn(g, ids[0], 0, 1000));
  assert.ok(!leaks(publicView(g, 1000)));
  ok(judge(g, 0, true, 2000));
  const pub = publicView(g, 2000);
  assert.equal(g.phase, 'reveal');
  assert.equal(pub.question!.image, image);
  assert.ok(pub.reveal!.solution.kind === 'buzz' && pub.reveal!.solution.anthem);
  assert.ok(!('anthem' in toPublicQuestion(letter('2', 'O'), true)));
});
