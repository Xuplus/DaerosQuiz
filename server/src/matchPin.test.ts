// Phase 12: Match pairs and Pin on image — grading, what players may see,
// reveal summaries (pins for the heat map), restart safety, results, CSV,
// the Eagle eye award, and a game over real sockets.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { AWARDS, defaultStyle } from '../../shared/awards';
import type { ClientToServerEvents, HostGameState, PublicGameState, ServerToClientEvents } from '../../shared/protocol';
import {
  acceptAnswer,
  type AnswerSummary,
  describeAnswer,
  grade,
  imagesOf,
  mapImages,
  pinDistance,
  playIssues,
  questionSchema,
  toPublicQuestion,
  type MatchQuestion,
  type PinQuestion,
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
import { hostView, publicView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const IMG = `${'a'.repeat(32)}.webp`;
const base = { image: null, timeLimitSec: 10, points: 1000, speedBonus: false, explanation: '' };
const LABELS = { trueLabel: 'True', falseLabel: 'False' };

const side = (id: string, text: string) => ({ id, text, image: null });
const capitals = (o: Partial<MatchQuestion> = {}): MatchQuestion => ({
  ...base,
  id: 'm1',
  type: 'match',
  prompt: 'Country → capital',
  pairs: [
    { left: side('fr', 'France'), right: side('c1', 'Paris') },
    { left: side('es', 'Spain'), right: side('c2', 'Madrid') },
    { left: side('it', 'Italy'), right: side('c3', 'Rome') },
    { left: side('pt', 'Portugal'), right: side('c4', 'Lisbon') },
  ],
  scoring: 'partial',
  ...o,
});
type Link = [string, string];
const RIGHT: Link[] = [
  ['fr', 'c1'],
  ['es', 'c2'],
  ['it', 'c3'],
  ['pt', 'c4'],
];
/** Spain and France swapped. */
const HALF: Link[] = [
  ['fr', 'c2'],
  ['es', 'c1'],
  ['it', 'c3'],
  ['pt', 'c4'],
];

/** A 2:1 picture; the target near the left edge, middle height. */
const map = (o: Partial<PinQuestion> = {}): PinQuestion => ({
  ...base,
  id: 'p1',
  type: 'pin',
  prompt: 'Where is Lisbon?',
  image: IMG,
  target: { x: 0.2, y: 0.5 },
  radius: 0.05,
  maxDistance: 0.25,
  aspect: 2,
  ...o,
});

function game(questions: Question[], awards = AWARDS.map(defaultStyle)): LiveGame {
  const doc: QuizDoc = { title: 'Types 2', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 0, leaderboardEvery: 10 }, questions };
  return createGame({ pin: '654321', quizId: 1, hostId: 1, doc, now: 0, awards });
}
function players(g: LiveGame, names: string[]): LivePlayer[] {
  return names.map((name) => {
    const r = join(g, { clientId: `client-${name}`, name, now: 0 });
    assert.ok(r.ok);
    return r.player;
  });
}
const codes = (q: Question) => playIssues(q).map((i) => i.code);

test('match pairs: every left linked to a different right; partial credit per pair or all-or-nothing', () => {
  const q = capitals();
  assert.equal(grade(q, RIGHT), 1);
  assert.equal(grade(q, [...RIGHT].reverse()), 1, 'link order does not matter');
  assert.equal(grade(q, HALF), 0.5);
  assert.equal(grade(capitals({ scoring: 'all_or_nothing' }), HALF), 0);
  assert.equal(acceptAnswer(q, RIGHT.slice(0, 3)), null, 'a pair left out');
  assert.equal(acceptAnswer(q, [...RIGHT.slice(0, 3), ['pt', 'c1']]), null, 'one right used twice');
  assert.equal(acceptAnswer(q, [...RIGHT.slice(0, 3), ['it', 'c4']]), null, 'one left used twice');
  assert.equal(acceptAnswer(q, [...RIGHT.slice(0, 3), ['pt', 'fr']]), null, 'a left id on the right');
  assert.equal(acceptAnswer(q, { fr: 'c1' }), null, 'wrong shape');
  assert.equal(describeAnswer(q, [...HALF].reverse(), LABELS), 'France → Madrid | Spain → Paris | Italy → Rome | Portugal → Lisbon', 'in the author’s order');

  assert.deepEqual(codes(q), []);
  const blank = capitals({ pairs: [...q.pairs.slice(0, 3), { left: side('x', ' '), right: side('y', '') }] });
  assert.deepEqual(playIssues(blank), [
    { code: 'empty_left', option: 3 },
    { code: 'empty_right', option: 3 },
  ]);
  assert.ok(!questionSchema.safeParse(capitals({ pairs: q.pairs.slice(0, 2) })).success, 'at least 3 pairs');
  assert.ok(!questionSchema.safeParse(capitals({ pairs: [...q.pairs, ...q.pairs.slice(0, 2)] })).success, 'at most 5 pairs');
});

test('match pairs: both columns scrambled the same way on every screen; the right one never lines up', () => {
  for (const id of 'abcdefghijklmnop') {
    const q = capitals({ id });
    const pub = toPublicQuestion(q);
    const left = pub.match!.left.map((o) => o.id);
    const right = pub.match!.right.map((o) => o.id);
    assert.deepEqual([...left].sort(), ['es', 'fr', 'it', 'pt']);
    assert.deepEqual([...right].sort(), ['c1', 'c2', 'c3', 'c4']);
    const pairOf = new Map(RIGHT);
    assert.ok(!left.every((l, i) => pairOf.get(l) === right[i]), `question ${id}: rows would give the answer away`);
    assert.deepEqual(toPublicQuestion(q), pub, 'deterministic');
    assert.equal(pub.options, undefined);
  }
});

test('pin on image: distances use the picture’s shape; full points in the circle, falling to 0', () => {
  const q = map();
  // On a 2:1 picture, half the height is a quarter of the (longer) width.
  assert.equal(pinDistance({ x: 0.2, y: 0 }, { x: 0.2, y: 0.5 }, 2), 0.25);
  assert.equal(pinDistance({ x: 0, y: 0.2 }, { x: 0.5, y: 0.2 }, 0.5), 0.25, 'tall picture: half the width');
  assert.equal(grade(q, { x: 0.2, y: 0.5 }), 1);
  assert.equal(grade(q, { x: 0.24, y: 0.5 }), 1, 'inside the circle');
  assert.ok(Math.abs(grade(q, { x: 0.35, y: 0.5 }) - 0.5) < 1e-9, '0.15 away: halfway between 0.05 and 0.25');
  assert.equal(grade(q, { x: 0.2, y: 1 }), 0, '0.25 away vertically: no points');
  assert.equal(grade(q, { x: 0.9, y: 0.5 }), 0);
  assert.equal(grade(map({ target: null }), { x: 0.2, y: 0.5 }), 0);

  assert.deepEqual(acceptAnswer(q, { x: 0.123456, y: 0.5 }), { answer: { x: 0.1235, y: 0.5 } });
  assert.equal(acceptAnswer(q, { x: 1.2, y: 0.5 }), null, 'off the picture');
  assert.equal(acceptAnswer(q, [0.2, 0.5]), null, 'wrong shape');
  assert.equal(describeAnswer(q, { x: 0.35, y: 0.5 }, LABELS), '35%, 50% (15% away)');

  assert.deepEqual(codes(q), []);
  assert.deepEqual(codes(map({ image: null, prompt: 'Where?' })), ['need_image']);
  assert.deepEqual(codes(map({ target: null })), ['need_target']);
  assert.deepEqual(codes(map({ radius: 0.3, maxDistance: 0.2 })), ['bad_distance']);
  assert.ok(questionSchema.safeParse(map({ target: null, image: null })).success, 'a draft still saves');
  assert.deepEqual(toPublicQuestion(q), { type: 'pin', prompt: 'Where is Lisbon?', image: IMG, timeLimitSec: 10, points: 1000, pin: { aspect: 2 } });
});

test('a game with both types: redaction, summaries, restart, results, CSV, Eagle eye', () => {
  // Only Eagle eye, so the six-award cap doesn't hide it.
  const eagleOnly = AWARDS.map(defaultStyle).map((st) => ({ ...st, enabled: st.id === 'eagle_eye' }));
  const g = game([capitals(), map(), map({ id: 'p2', target: { x: 0.8, y: 0.2 } })], eagleOnly);
  const [ana, bob, cy] = players(g, ['Ana', 'Bob', 'Cy']);
  start(g, 0);

  // While the match is open, nothing links a left to its right.
  const open = publicView(g, 10);
  assert.equal(open.question?.match?.left.length, 4);
  assert.ok(!JSON.stringify(open).includes('pairs'));
  assert.deepEqual(hostView(g, 10).solution, { kind: 'match', pairs: RIGHT });
  assert.ok(submitAnswer(g, ana.id, 0, RIGHT, 1000).ok);
  assert.ok(submitAnswer(g, bob.id, 0, HALF, 2000).ok);
  assert.deepEqual(submitAnswer(g, cy.id, 0, RIGHT.slice(1), 2500), { ok: false, error: 'bad_request' });
  assert.ok(submitAnswer(g, cy.id, 0, [['fr', 'c4'], ['es', 'c3'], ['it', 'c2'], ['pt', 'c1']], 3000).ok);
  assert.equal(g.phase, 'reveal');
  assert.deepEqual([ana.score, bob.score, cy.score], [1000, 500, 0]);
  assert.deepEqual(g.reveal?.summary, { kind: 'match', pairs: [1, 1, 2, 2], perfect: 1 });

  next(g, 4000); // → first pin
  const pinOpen = JSON.stringify(publicView(g, 4000));
  for (const secret of ['target', 'radius', 'maxDistance', '0.2,']) assert.ok(!pinOpen.includes(secret), secret);
  assert.ok(submitAnswer(g, ana.id, 1, { x: 0.35, y: 0.5 }, 5000).ok);
  assert.ok(submitAnswer(g, bob.id, 1, { x: 0.21, y: 0.5 }, 6000).ok);

  // A restart mid-question keeps the pins.
  const back = fromSnapshot(toSnapshot(g))!;
  assert.deepEqual(back.players.get(bob.id)!.answers.get(1)?.answer, { x: 0.21, y: 0.5 });

  assert.ok(submitAnswer(g, cy.id, 1, { x: 0.9, y: 0.9 }, 7000).ok);
  assert.deepEqual([ana.score, bob.score, cy.score], [1500, 1500, 0]);
  // (The earlier deepEqual narrowed the type to the match summary.)
  const s = g.reveal!.summary as AnswerSummary;
  assert.equal(s.kind, 'pin');
  if (s.kind === 'pin') {
    assert.deepEqual(s.pins, [
      [0.35, 0.5],
      [0.21, 0.5],
      [0.9, 0.9],
    ]);
    assert.equal(s.inside, 1);
    assert.deepEqual(
      s.closest.map((c) => c.name),
      ['Bob', 'Ana', 'Cy'],
    );
  }
  assert.deepEqual(g.reveal?.solution, { kind: 'pin', target: { x: 0.2, y: 0.5 }, radius: 0.05 });

  next(g, 8000); // → second pin: Bob closest again
  assert.ok(submitAnswer(g, ana.id, 2, { x: 0.5, y: 0.5 }, 9000).ok);
  assert.ok(submitAnswer(g, bob.id, 2, { x: 0.8, y: 0.25 }, 9500).ok);
  next(g, 20_000); // time's up for Cy
  assert.equal(g.phase, 'reveal');
  next(g, 21_000);
  assert.equal(g.phase, 'podium');
  assert.deepEqual(
    g.awards.map((a) => [a.id, a.playerId, a.value]),
    [['eagle_eye', bob.id, 2]],
  );

  // Results: stored as the type's JSON, reported with the type's summary, described in the CSV.
  const db = openDb(':memory:');
  const owner = usersRepo(db).create({ email: 'h@example.com', displayName: 'H', passwordHash: 'x' });
  g.hostId = owner.id;
  g.quizId = quizzesRepo(db).create(owner.id, g.doc);
  const id = saveResults(db, g);
  const rows = db.prepare('SELECT answer_json FROM game_answers WHERE game_id = ? AND player_key = ? ORDER BY question_index').all(id, bob.id) as { answer_json: string }[];
  assert.deepEqual(rows.map((r) => JSON.parse(r.answer_json)), [HALF, { x: 0.21, y: 0.5 }, { x: 0.8, y: 0.25 }]);
  const report = resultsRepo(db).report(id)!;
  assert.deepEqual(report.questions.map((q) => [q.summary.kind, q.correct, q.partial]), [
    ['match', 1, 1],
    ['pin', 1, 1],
    ['pin', 1, 0], // Ana's second pin is past the max distance
  ]);
  assert.equal(report.questions[0].question.match?.right.length, 4);
  const csv = resultsRepo(db).answerRows(id, LABELS).filter((r) => r.name === 'Bob');
  assert.deepEqual(csv.map((r) => r.answer), ['France → Madrid | Spain → Paris | Italy → Rome | Portugal → Lisbon', '21%, 50% (1% away)', '80%, 25% (2.5% away)']);
});

test('eagle eye needs two pins to compare; other types never count', () => {
  const styles = AWARDS.map(defaultStyle).map((s) => ({ ...s, enabled: s.id === 'eagle_eye' }));
  const g = game([map(), capitals()], styles);
  const [ana, bob] = players(g, ['Ana', 'Bob']);
  start(g, 0);
  assert.ok(submitAnswer(g, ana.id, 0, { x: 0.2, y: 0.5 }, 100).ok);
  next(g, 20_000); // Bob never pinned
  next(g, 20_100);
  assert.ok(submitAnswer(g, ana.id, 1, RIGHT, 20_200).ok);
  assert.ok(submitAnswer(g, bob.id, 1, RIGHT, 20_300).ok);
  next(g, 20_400);
  assert.equal(g.phase, 'podium');
  assert.deepEqual(g.awards, []);
});

test('images on both sides of a pair are tracked; a pin question’s picture is its own image', () => {
  const ref = (c: string) => `${c.repeat(32)}.png`;
  const q = capitals();
  q.pairs[0] = { left: { ...q.pairs[0].left, image: ref('b') }, right: { ...q.pairs[0].right, image: ref('c') } };
  assert.deepEqual(imagesOf(q), [ref('b'), ref('c')]);
  const stripped = mapImages(q, (r) => (r === ref('c') ? null : r)) as MatchQuestion;
  assert.deepEqual([stripped.pairs[0].left.image, stripped.pairs[0].right.image], [ref('b'), null]);
  assert.deepEqual(imagesOf(map()), [IMG]);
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

test('over sockets: an unplaced pin cannot be played; then phones match pairs and drop pins', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Pairs and pins' })).body.quiz;
  const settings = { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 };
  // The image ref has no file behind it: saving strips it, so give the pin question a real upload.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const image = (await host.upload('/media', png, 'image/png')).body.ref as string;
  assert.ok(image, 'uploaded');

  const draft = await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, settings, questions: [capitals(), map({ image, target: null })] }, revision: 0 });
  assert.equal(draft.status, 200, 'autosave takes an unplaced pin');
  const h = sock(host.cookie);
  const refused = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.deepEqual(refused.ok ? null : [refused.error, refused.issues], ['quiz_not_ready', [{ question: 1, issues: [{ code: 'need_target' }] }]]);

  const saved = await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, settings, questions: [capitals(), map({ image })] }, revision: draft.body.revision });
  assert.equal(saved.status, 200);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const hs: { last: HostGameState | null } = { last: null };
  h.on('host:state', (s) => (hs.last = s));
  const ps = [sock(), sock()];
  const seen: { last: PublicGameState | null } = { last: null };
  ps[0].on('game:state', (s) => (seen.last = s));
  for (const [i, p] of ps.entries()) assert.ok((await p.timeout(2000).emitWithAck('player:join', { pin: opened.pin, name: `P${i}`, clientId: `client-mp-${i}` })).ok);
  await h.timeout(2000).emitWithAck('host:start');
  await sleep(50);
  assert.equal(seen.last?.question?.type, 'match');
  assert.ok((await ps[0].timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: RIGHT })).ok);
  assert.ok((await ps[1].timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: HALF })).ok);
  await sleep(100);
  assert.deepEqual(seen.last?.reveal?.summary, { kind: 'match', pairs: [1, 1, 2, 2], perfect: 1 });
  await h.timeout(2000).emitWithAck('host:next', {});
  await sleep(50);
  assert.equal(seen.last?.question?.type, 'pin');
  assert.deepEqual(seen.last?.question?.pin, { aspect: 2 });
  assert.ok((await ps[0].timeout(2000).emitWithAck('player:answer', { questionIndex: 1, answer: { x: 0.2, y: 0.5 } })).ok);
  assert.ok((await ps[1].timeout(2000).emitWithAck('player:answer', { questionIndex: 1, answer: { x: 0.6, y: 0.1 } })).ok);
  await sleep(100);
  const sum = hs.last?.reveal?.summary;
  assert.equal(sum?.kind === 'pin' && sum.pins.length, 2);
  await h.timeout(2000).emitWithAck('host:next', {}); // → podium
  await sleep(100);

  const games = await host.call('GET', '/games?scope=all');
  const report = (await host.call('GET', `/games/${games.body.games[0].id}`)).body.report;
  assert.deepEqual(report.players.map((p: { name: string; score: number }) => [p.name, p.score]), [
    ['P0', 2000],
    ['P1', 500],
  ]);
  const csv = await (await fetch(`${url}${BASE}/api/games/${games.body.games[0].id}/csv?kind=answers`, { headers: { Cookie: host.cookie! } })).text();
  assert.match(csv, /France → Paris \| Spain → Madrid/);
  assert.match(csv, /20%, 50% \(0% away\)/);
});
