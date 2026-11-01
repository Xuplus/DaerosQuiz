// Phase 11: the registry refactor (answers are opaque JSON owned by each type)
// and the two new types, Closest number and Order it — grading, redaction,
// reveal summaries, restart safety, older games and checkpoints, reports,
// awards and the editor-facing schema.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { AWARDS, defaultStyle } from '../../shared/awards';
import type { ClientToServerEvents, HostGameState, PublicGameState, ServerToClientEvents } from '../../shared/protocol';
import {
  acceptAnswer,
  describeAnswer,
  grade,
  imagesOf,
  isBullseye,
  playIssues,
  questionSchema,
  summarizeAnswers,
  toPublicQuestion,
  type NumberQuestion,
  type OrderQuestion,
  type Question,
} from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import { openDb } from './db';
import { quizzesRepo } from './db/quizzes';
import { resultsRepo, saveResults } from './db/results';
import { usersRepo } from './db/users';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { createGame, join, next, start, submitAnswer, type LiveGame, type LivePlayer } from './live/engine';
import { hostView, publicView, selfView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const base = { image: null, timeLimitSec: 10, points: 1000, speedBonus: false, explanation: '' };
const year = (o: Partial<NumberQuestion> = {}): NumberQuestion => ({
  ...base,
  id: 'n1',
  type: 'number',
  prompt: 'Moon landing?',
  answer: 1969,
  tolerance: 1,
  maxDistance: 11,
  decimals: 0,
  unit: '',
  slider: null,
  ...o,
});
const planets = (o: Partial<OrderQuestion> = {}): OrderQuestion => ({
  ...base,
  id: 'o1',
  type: 'order',
  prompt: 'Closest to the Sun first',
  items: ['mercury', 'venus', 'earth', 'mars'].map((id) => ({ id, text: id[0].toUpperCase() + id.slice(1), image: null })),
  scoring: 'partial',
  ...o,
});
const RIGHT = ['mercury', 'venus', 'earth', 'mars'];

function game(questions: Question[], awards = AWARDS.map(defaultStyle)): LiveGame {
  const doc: QuizDoc = { title: 'Types', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 0, leaderboardEvery: 10 }, questions };
  return createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0, awards });
}
function players(g: LiveGame, names: string[]): LivePlayer[] {
  return names.map((name) => {
    const r = join(g, { clientId: `client-${name}`, name, now: 0 });
    assert.ok(r.ok);
    return r.player;
  });
}

test('closest number: full points within the tolerance, then a linear fall-off to the max distance', () => {
  const q = year();
  assert.equal(grade(q, 1969), 1);
  assert.equal(grade(q, 1970), 1, 'within ±1');
  assert.equal(grade(q, 1974), 0.6); // 5 away: (11 − 5) / (11 − 1)
  assert.equal(grade(q, 1958), 0, 'at the max distance');
  assert.equal(grade(q, 1800), 0);
  assert.equal(grade(year({ tolerance: 0, maxDistance: 0 }), 1970), 0, 'all or nothing');
  assert.equal(grade(year({ answer: 0.3, decimals: 1, tolerance: 0, maxDistance: 0 }), 0.1 + 0.2), 1, 'no floating-point surprise');
  assert.equal(grade(q, '1969'), 0, 'wrong shape');

  // Accepting: rounded to the question's decimals; a slider question only takes values on the slider.
  assert.deepEqual(acceptAnswer(q, 1969.4), { answer: 1969 });
  assert.deepEqual(acceptAnswer(year({ decimals: 2 }), 3.14159), { answer: 3.14 });
  assert.equal(acceptAnswer(q, Infinity), null);
  assert.equal(acceptAnswer(q, 1e12), null);
  assert.equal(acceptAnswer(year({ slider: { min: 1900, max: 2000 } }), 2001), null);
  assert.ok(acceptAnswer(year({ slider: { min: 1900, max: 2000 } }), 2000));

  assert.ok(isBullseye(q, 1969) && !isBullseye(q, 1970));
  assert.equal(describeAnswer(year({ unit: 'AD' }), 1970, { trueLabel: 'T', falseLabel: 'F' }), '1970 AD');
});

test('closest number: what makes it unplayable', () => {
  const codes = (q: Question) => playIssues(q).map((i) => i.code);
  assert.deepEqual(codes(year()), []);
  assert.deepEqual(codes(year({ answer: null })), ['need_number']);
  assert.deepEqual(codes(year({ tolerance: 5, maxDistance: 2 })), ['bad_distance']);
  assert.deepEqual(codes(year({ slider: { min: 10, max: 10 } })), ['bad_slider']);
  assert.deepEqual(codes(year({ slider: { min: 0, max: 100 } })), ['number_out_of_range']);
  // A draft with no answer yet still saves (autosave), it just can't be played.
  assert.ok(questionSchema.safeParse(year({ answer: null })).success);
});

test('order it: every item exactly once; partial credit per position or all-or-nothing', () => {
  const q = planets();
  assert.equal(grade(q, RIGHT), 1);
  assert.equal(grade(q, ['venus', 'mercury', 'earth', 'mars']), 0.5);
  assert.equal(grade(planets({ scoring: 'all_or_nothing' }), ['venus', 'mercury', 'earth', 'mars']), 0);
  assert.equal(acceptAnswer(q, ['mercury', 'venus', 'earth']), null, 'missing an item');
  assert.equal(acceptAnswer(q, ['mercury', 'mercury', 'earth', 'mars']), null, 'duplicate');
  assert.equal(acceptAnswer(q, ['mercury', 'venus', 'earth', 'pluto']), null, 'unknown item');
  assert.equal(describeAnswer(q, ['venus', 'mercury', 'earth', 'mars'], { trueLabel: '', falseLabel: '' }), 'Venus → Mercury → Earth → Mars');
  assert.deepEqual(playIssues(planets({ items: [...planets().items.slice(0, 3), { id: 'x', text: ' ', image: null }] })), [{ code: 'empty_item', option: 3 }]);
  assert.ok(!questionSchema.safeParse(planets({ items: planets().items.slice(0, 2) })).success, 'at least 3 items');
});

test('order it: players see the items scrambled — the same on every screen, never in the right order', () => {
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']) {
    const q = planets({ id });
    const shown = toPublicQuestion(q).options!.map((o) => o.id);
    assert.deepEqual([...shown].sort(), [...RIGHT].sort());
    assert.notDeepEqual(shown, RIGHT, `question ${id}`);
    assert.deepEqual(toPublicQuestion(q).options!.map((o) => o.id), shown, 'deterministic');
  }
});

test('old types: answers are stored as given, and the reveal keeps the same tallies', () => {
  const opt = (id: string, correct: boolean) => ({ id, text: id, image: null, correct });
  const g = game([
    { ...base, id: 'q1', type: 'true_false', prompt: 'tf', answer: false },
    { ...base, id: 'q2', type: 'multi', prompt: 'm', scoring: 'partial', options: [opt('a', true), opt('b', true), opt('c', false)] },
  ]);
  const [ana, bob] = players(g, ['Ana', 'Bob']);
  start(g, 0);
  assert.ok(submitAnswer(g, ana.id, 0, false, 100).ok, 'false is a valid answer');
  assert.ok(submitAnswer(g, bob.id, 0, true, 100).ok);
  assert.deepEqual([ana.answers.get(0)?.answer, selfView(g, ana).myAnswer], [false, false]);
  assert.deepEqual(g.reveal?.summary, { kind: 'choice', counts: { true: 1, false: 1 } });
  next(g, 200);
  assert.deepEqual(submitAnswer(g, ana.id, 1, ['a', 'a'], 300), { ok: false, error: 'bad_request' }, 'no duplicate picks');
  assert.ok(submitAnswer(g, ana.id, 1, ['a', 'c'], 300).ok);
  assert.ok(submitAnswer(g, bob.id, 1, ['a', 'b'], 300).ok);
  assert.deepEqual(g.reveal?.summary, { kind: 'choice', counts: { a: 2, b: 1, c: 1 } });
  assert.deepEqual([ana.answers.get(1)?.fraction, bob.answers.get(1)?.fraction], [0, 1]);
});

test('a game with both new types: scoring, redaction, reveal summaries, restart, results', () => {
  const g = game([year(), planets()]);
  const [ana, bob, cy] = players(g, ['Ana', 'Bob', 'Cy']);
  start(g, 0);

  // Nothing about the answer reaches players (or the presenter's question) while it's open.
  const open = JSON.stringify(publicView(g, 10));
  for (const secret of ['1969', 'tolerance', 'maxDistance']) assert.ok(!open.includes(secret), secret);
  assert.deepEqual(publicView(g, 10).question?.number, { unit: '', decimals: 0, slider: null });
  assert.deepEqual(hostView(g, 10).solution, { kind: 'number', value: 1969, tolerance: 1, unit: '', decimals: 0 });

  assert.deepEqual(submitAnswer(g, ana.id, 0, 'soon', 100), { ok: false, error: 'bad_request' });
  assert.ok(submitAnswer(g, ana.id, 0, 1969, 1000).ok);
  assert.ok(submitAnswer(g, bob.id, 0, 1974, 2000).ok);
  assert.equal(hostView(g, 2100).liveSummary?.kind, 'number', 'the host has a live tally');
  assert.ok(submitAnswer(g, cy.id, 0, 3000, 3000).ok);
  assert.equal(g.phase, 'reveal');
  assert.deepEqual([ana.score, bob.score, cy.score], [1000, 600, 0]);
  assert.deepEqual([ana.streak, bob.streak], [1, 0], 'only a full-points guess keeps a streak');
  const sum = publicView(g, 3100).reveal!.summary;
  assert.equal(sum.kind, 'number');
  if (sum.kind === 'number') {
    assert.deepEqual(sum.closest, [
      { name: 'Ana', value: 1969 },
      { name: 'Bob', value: 1974 },
      { name: 'Cy', value: 3000 },
    ]);
    assert.deepEqual([sum.exact, sum.median, sum.below, sum.above], [1, 1974, 0, 1]);
    assert.equal(sum.buckets.reduce((n, b) => n + b.count, 0), 2);
    assert.deepEqual([sum.buckets[0].from, sum.buckets.at(-1)!.to], [1958, 1980], 'the scoring window around the answer');
  }

  next(g, 4000); // → order question
  assert.equal(g.phase, 'open');
  const self = selfView(g, ana);
  assert.deepEqual([...self.optionOrder!].sort(), [...RIGHT].sort(), 'per-player item order');
  assert.ok(!JSON.stringify(publicView(g, 4000)).includes('"solution"'));
  assert.ok(submitAnswer(g, ana.id, 1, RIGHT, 5000).ok);
  assert.ok(submitAnswer(g, bob.id, 1, ['venus', 'mercury', 'earth', 'mars'], 5000).ok);
  assert.deepEqual(selfView(g, bob).myAnswer, ['venus', 'mercury', 'earth', 'mars']);

  // A restart mid-question keeps the opaque answers.
  const back = fromSnapshot(toSnapshot(g))!;
  assert.deepEqual(back.players.get(bob.id)!.answers.get(1)?.answer, ['venus', 'mercury', 'earth', 'mars']);

  assert.ok(submitAnswer(g, cy.id, 1, ['mars', 'earth', 'venus', 'mercury'], 6000).ok);
  assert.deepEqual(g.reveal?.solution, { kind: 'order', order: RIGHT });
  assert.deepEqual(g.reveal?.summary, { kind: 'order', positions: [1, 1, 2, 2], perfect: 1 });
  assert.deepEqual([ana.score, bob.score, cy.score], [2000, 1100, 0]);
  next(g, 7000);
  assert.equal(g.phase, 'podium');

  // Awards: Bullseye goes to the spot-on guess.
  assert.ok(g.awards.some((a) => a.id === 'bullseye' && a.playerId === ana.id && a.value === 1));

  // Results: stored as the type's JSON, reported with the type's summary, described in the CSV.
  const db = openDb(':memory:');
  const owner = usersRepo(db).create({ email: 'h@example.com', displayName: 'H', passwordHash: 'x' });
  g.hostId = owner.id;
  g.quizId = quizzesRepo(db).create(owner.id, g.doc);
  const id = saveResults(db, g);
  const rows = db.prepare('SELECT answer_json FROM game_answers WHERE game_id = ? AND player_key = ? ORDER BY question_index').all(id, bob.id) as { answer_json: string }[];
  assert.deepEqual(rows.map((r) => JSON.parse(r.answer_json)), [1974, ['venus', 'mercury', 'earth', 'mars']]);
  const report = resultsRepo(db).report(id)!;
  assert.deepEqual(report.questions.map((q) => [q.summary.kind, q.solution.kind, q.correct, q.partial]), [
    ['number', 'number', 1, 1],
    ['order', 'order', 1, 1],
  ]);
  assert.equal(report.questions[1].question.options!.length, 4);
  const csv = resultsRepo(db).answerRows(id, { trueLabel: 'True', falseLabel: 'False' }).filter((r) => r.name === 'Bob');
  assert.deepEqual(csv.map((r) => r.answer), ['1974', 'Venus → Mercury → Earth → Mars']);
});

test('herd mentality only follows answers with options to pick; numbers and orders never count', () => {
  const styles = AWARDS.map(defaultStyle).map((s) => ({ ...s, enabled: s.id === 'herd_mentality' }));
  const g = game([year({ id: 'a' }), year({ id: 'b' }), year({ id: 'c' })], styles);
  const ps = players(g, ['A', 'B', 'C']);
  start(g, 0);
  for (let i = 0; i < 3; i++) {
    for (const p of ps) assert.ok(submitAnswer(g, p.id, i, 1500, 100).ok); // the same wrong guess, every time
    next(g, 200);
  }
  assert.equal(g.phase, 'podium');
  assert.deepEqual(g.awards, []);
});

test('games and checkpoints saved before the refactor still read', () => {
  // Migration 008 unwraps the old tally-key lists.
  const db = openDb(':memory:');
  const doc = {
    questions: [
      { type: 'true_false' },
      { type: 'single' },
      { type: 'multi' },
    ],
  };
  db.prepare("INSERT INTO games (id, pin, title, quiz_snapshot_json, ended_at, player_count) VALUES (1, '111111', 'old', ?, 0, 1)").run(JSON.stringify(doc));
  const ins = db.prepare('INSERT INTO game_answers (game_id, question_index, player_key, answer_json, fraction, points, response_ms) VALUES (1, ?, ?, ?, 0, 0, 0)');
  ins.run(0, 'p', '["false"]');
  ins.run(1, 'p', '["opt1"]');
  ins.run(2, 'p', '["a","b"]');
  ins.run(0, 'q', 'true'); // already new-style: left alone
  db.exec(readFileSync(path.join(__dirname, 'db/migrations/008_opaque_answers.sql'), 'utf8'));
  const got = db.prepare('SELECT question_index, player_key, answer_json FROM game_answers ORDER BY player_key, question_index').all() as { answer_json: string }[];
  assert.deepEqual(
    got.map((r) => JSON.parse(r.answer_json)),
    [false, 'opt1', ['a', 'b'], true],
  );

  // A checkpoint from before: answers as `keys`, the reveal as { correct, counts }.
  const opt = (id: string, correct: boolean) => ({ id, text: id, image: null, correct });
  const g = game([
    { ...base, id: 'q1', type: 'true_false', prompt: 'tf', answer: true },
    { ...base, id: 'q2', type: 'single', prompt: 's', options: [opt('a', true), opt('b', false)] },
  ]);
  const [ana] = players(g, ['Ana']);
  start(g, 0);
  submitAnswer(g, ana.id, 0, true, 100);
  next(g, 200);
  submitAnswer(g, ana.id, 1, 'a', 300);
  const snap = JSON.parse(toSnapshot(g));
  snap.players[0].answers = [
    [0, { keys: ['true'], fraction: 1, responseMs: 100, points: 1000 }],
    [1, { keys: ['a'], fraction: 1, responseMs: 100, points: 1000 }],
  ];
  snap.reveal = { correct: ['a'], counts: { a: 1, b: 0 }, answered: 1, explanation: '' };
  const back = fromSnapshot(JSON.stringify(snap))!;
  const p = back.players.get(ana.id)!;
  assert.deepEqual([p.answers.get(0)?.answer, p.answers.get(1)?.answer], [true, 'a']);
  assert.deepEqual(back.reveal, { solution: { kind: 'choice', correct: ['a'] }, summary: { kind: 'choice', counts: { a: 1, b: 0 } }, answered: 1, explanation: '' });
});

test('number summary: outliers go below/above; the slider sets the histogram range', () => {
  const entries = [5, 50, 99, -3, 150].map((answer, i) => ({ name: `P${i}`, answer, fraction: 0, responseMs: i }));
  const s = summarizeAnswers(year({ answer: 50, slider: { min: 0, max: 100 } }), entries);
  assert.equal(s.kind, 'number');
  if (s.kind !== 'number') return;
  assert.deepEqual([s.below, s.above, s.buckets.length, s.buckets[0].from, s.buckets[9].to], [1, 1, 10, 0, 100]);
  assert.deepEqual(
    s.buckets.map((b) => b.count),
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 1],
  );
  // Answers that don't fit the type are ignored rather than breaking the summary.
  assert.equal(summarizeAnswers(year(), [{ name: 'x', answer: 'nope', fraction: 0, responseMs: 0 }]).kind, 'number');
});

test('images inside order items are tracked like option images', () => {
  const q = planets({ items: planets().items.map((it, i) => ({ ...it, image: i === 1 ? `${'c'.repeat(32)}.png` : null })) });
  assert.deepEqual(imagesOf(q), [`${'c'.repeat(32)}.png`]);
});

// ------------------------------------------------------------- over sockets

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
let url = '';
let close = () => {};
let host: Client;
const sockets: Sock[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sock = (cookie?: string): Sock => {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: cookie ? { Cookie: cookie } : undefined, forceNew: true });
  sockets.push(s);
  return s;
};

before(async () => {
  let db;
  ({ url, db, close } = await startTestServer());
  usersRepo(db).create({ email: 'host@example.com', displayName: 'Host', passwordHash: await hashPassword('password-123'), role: 'admin', status: 'active' });
  host = client(url);
  await host.call('POST', '/auth/login', { email: 'host@example.com', password: 'password-123' });
});

after(() => {
  for (const s of sockets) s.close();
  close();
});

test('over sockets: a draft number question saves but cannot be played; then phones play both types', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'New types' })).body.quiz;
  const settings = { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 };
  const draft = await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, settings, questions: [year({ answer: null }), planets()] }, revision: 0 });
  assert.equal(draft.status, 200, 'autosave takes a half-written question');
  const h = sock(host.cookie);
  const refused = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.deepEqual(refused.ok ? null : [refused.error, refused.issues], ['quiz_not_ready', [{ question: 0, issues: [{ code: 'need_number' }] }]]);

  const saved = await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, settings, questions: [year(), planets()] }, revision: draft.body.revision });
  assert.equal(saved.status, 200);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const hs: { last: HostGameState | null } = { last: null };
  h.on('host:state', (s) => (hs.last = s));
  const ps = [sock(), sock()];
  let seen: PublicGameState | null = null;
  ps[0].on('game:state', (s) => (seen = s));
  for (const [i, p] of ps.entries()) assert.ok((await p.timeout(2000).emitWithAck('player:join', { pin: opened.pin, name: `P${i}`, clientId: `client-types-${i}` })).ok);
  await h.timeout(2000).emitWithAck('host:start');
  await sleep(50);
  assert.equal(seen!.question?.type, 'number');
  assert.equal(seen!.reveal === null, true, 'no reveal while open');
  assert.ok((await ps[0].timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 1970 })).ok);
  assert.ok((await ps[1].timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 1900 })).ok);
  await sleep(100);
  assert.equal(seen!.phase, 'reveal');
  assert.equal(seen!.reveal?.summary.kind, 'number');
  await h.timeout(2000).emitWithAck('host:next', {});
  await sleep(50);
  assert.equal(seen!.question?.type, 'order');
  assert.ok(!seen!.question?.options?.every((o, i) => o.id === RIGHT[i]), 'scrambled');
  assert.ok((await ps[0].timeout(2000).emitWithAck('player:answer', { questionIndex: 1, answer: RIGHT })).ok);
  assert.ok((await ps[1].timeout(2000).emitWithAck('player:answer', { questionIndex: 1, answer: [...RIGHT].reverse() })).ok);
  await sleep(100);
  assert.deepEqual(hs.last?.reveal?.summary, { kind: 'order', positions: [1, 1, 1, 1], perfect: 1 });
  await h.timeout(2000).emitWithAck('host:next', {}); // → podium
  await sleep(100);

  const games = await host.call('GET', '/games?scope=all');
  const report = (await host.call('GET', `/games/${games.body.games[0].id}`)).body.report;
  assert.deepEqual(report.players.map((p: { name: string; score: number }) => [p.name, p.score]), [
    ['P0', 2000],
    ['P1', 0],
  ]);
  const csv = await (await fetch(`${url}${BASE}/api/games/${games.body.games[0].id}/csv?kind=answers`, { headers: { Cookie: host.cookie! } })).text();
  assert.match(csv, /Mercury → Venus → Earth → Mars/);
  assert.match(csv, /,1970,/);
});
