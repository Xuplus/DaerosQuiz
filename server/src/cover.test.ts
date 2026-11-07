// Image cover: the host paints over part of a question's picture; the browser
// flattens that into its own image, and players only ever get that copy until
// the reveal (the picture itself never leaves the server early). The setting,
// play checks, redaction in every phase, image refs, restart safety, and a game
// over real sockets.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { featuresOf } from '../../shared/features';
import type { ClientToServerEvents, HostGameState, PublicGameState, ServerToClientEvents } from '../../shared/protocol';
import {
  COVER_LIMITS,
  coverOf,
  defaultReveal,
  imagesOf,
  mapImages,
  playIssues,
  questionSchema,
  revealOf,
  toPublicQuestion,
  type Cover,
  type CoverLayer,
  type PinQuestion,
  type Question,
  type SingleQuestion,
} from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import { usersRepo } from './db/users';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { createGame, join, next, start, submitAnswer, type LiveGame } from './live/engine';
import { hostView, publicView, selfView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const IMG = `${'c'.repeat(32)}.webp`;
const COPY = `${'d'.repeat(32)}.webp`;
const box: CoverLayer = { kind: 'box', shape: 'ellipse', x: 0.3, y: 0.1, w: 0.4, h: 0.4, color: '#000000' };
const cover = (o: Partial<Cover> = {}): Cover => ({ image: COPY, of: IMG, layers: [box], ...o });
const who = (o: Partial<SingleQuestion> = {}): SingleQuestion => ({
  id: 'q1',
  type: 'single',
  prompt: 'Who is this?',
  image: IMG,
  timeLimitSec: 20,
  points: 1000,
  speedBonus: true,
  explanation: '',
  options: [
    { id: 'a', text: 'Ada Lovelace', image: null, correct: true },
    { id: 'b', text: 'Marie Curie', image: null, correct: false },
  ],
  cover: cover(),
  ...o,
});

function game(questions: Question[], readSeconds = 5): LiveGame {
  const doc: QuizDoc = { title: 'Cover', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds, leaderboardEvery: 1 }, questions };
  const g = createGame({ pin: '777777', quizId: 1, hostId: 1, doc, now: 0, awards: [] });
  assert.ok(join(g, { clientId: 'client-ana', name: 'Ana', now: 0 }).ok);
  return g;
}

test('the setting: optional and validated', () => {
  assert.ok(questionSchema.safeParse(who()).success);
  assert.ok(questionSchema.safeParse(who({ cover: null })).success);
  const { cover: _, ...old } = who();
  assert.ok(questionSchema.safeParse(old).success, 'questions saved before the setting still load');
  assert.ok(questionSchema.safeParse(who({ cover: cover({ image: null, layers: [] }) })).success, 'a draft: nothing painted yet');

  const layers: CoverLayer[] = [
    { kind: 'brush', color: '#ff0000', width: 0.05, points: [0.1, 0.1, 0.2, 0.25, 0.3, 0.3] },
    { kind: 'pixelate', shape: 'rect', x: 0, y: 0, w: 1, h: 0.5, size: 0.05 },
    { kind: 'blur', shape: 'ellipse', x: 0.5, y: 0.5, w: 0.2, h: 0.2, radius: 0.03 },
    { kind: 'sticker', emoji: '🙈', x: 0.5, y: 0.3, size: 0.3, rotate: -15 },
  ];
  assert.ok(questionSchema.safeParse(who({ cover: cover({ layers }) })).success);
  const bad: unknown[] = [
    { kind: 'box', shape: 'star', x: 0, y: 0, w: 1, h: 1, color: '#000000' },
    { kind: 'box', shape: 'rect', x: 0, y: 0, w: 1, h: 1, color: 'black' },
    { kind: 'box', shape: 'rect', x: 0, y: 1.5, w: 1, h: 1, color: '#000000' },
    { kind: 'brush', color: '#000000', width: 0.05, points: [0.1, 0.2, 0.3] },
    { kind: 'brush', color: '#000000', width: 0.9, points: [0.1, 0.2] },
    { kind: 'pixelate', shape: 'rect', x: 0, y: 0, w: 1, h: 1, size: 0.001 },
    { kind: 'blur', shape: 'rect', x: 0, y: 0, w: 1, h: 1, radius: 0.5 },
    { kind: 'sticker', emoji: '', x: 0.5, y: 0.5, size: 0.3, rotate: 0 },
    { kind: 'sticker', emoji: '🙈', x: 0.5, y: 0.5, size: 0.3, rotate: 400 },
    { kind: 'laser', x: 0, y: 0 },
  ];
  for (const l of bad) assert.ok(!questionSchema.safeParse(who({ cover: cover({ layers: [l as CoverLayer] }) })).success, JSON.stringify(l));
  assert.ok(!questionSchema.safeParse(who({ cover: cover({ layers: Array(COVER_LIMITS.layers + 1).fill(box) }) })).success, 'too many layers');
  const long: CoverLayer = { kind: 'brush', color: '#000000', width: 0.05, points: Array(COVER_LIMITS.points * 2).fill(0.5) };
  assert.ok(questionSchema.safeParse(who({ cover: cover({ layers: [long] }) })).success);
  assert.ok(!questionSchema.safeParse(who({ cover: cover({ layers: [long, long] }) })).success, 'too many brush points in all');
  assert.ok(!questionSchema.safeParse(who({ cover: cover({ image: 'face.png' }) })).success, 'the copy is an uploaded image');
});

test('where it applies: an image, a type that doesn\'t answer on it; it replaces a picture reveal', () => {
  assert.deepEqual(coverOf(who()), cover());
  assert.equal(coverOf(who({ image: null })), null);
  const pin = { ...who(), type: 'pin', target: { x: 0.5, y: 0.5 }, radius: 0.05, maxDistance: 0.2, aspect: 1 } as unknown as PinQuestion;
  assert.equal(coverOf(pin), null, 'a pin question answers on its picture: never covered');
  assert.equal(toPublicQuestion(pin).image, IMG);
  assert.equal(toPublicQuestion(pin).cover, undefined);

  const both = who({ reveal: defaultReveal() });
  assert.equal(revealOf(both), null, 'a cover wins over a picture reveal');
  assert.equal(toPublicQuestion(both).reveal, undefined);
  assert.deepEqual(revealOf(who({ cover: null, reveal: defaultReveal() })), defaultReveal());

  assert.deepEqual(featuresOf(who()), ['type.single', 'cover']);
  assert.deepEqual(featuresOf(who({ cover: null })), ['type.single']);
});

test('playable only once the covered copy matches the picture', () => {
  assert.deepEqual(playIssues(who()), []);
  assert.deepEqual(playIssues(who({ cover: cover({ layers: [] }) })), [{ code: 'cover_empty' }]);
  assert.deepEqual(playIssues(who({ cover: cover({ image: null }) })), [{ code: 'cover_unsaved' }], 'still being uploaded');
  assert.deepEqual(playIssues(who({ cover: cover({ of: `${'e'.repeat(32)}.png` }) })), [{ code: 'cover_unsaved' }], 'drawn on another picture');
  assert.deepEqual(playIssues(who({ cover: null })), []);
});

test('redaction: before the reveal everyone gets the covered copy, never the picture', () => {
  const g = game([who(), who({ id: 'q2', cover: null })]);
  assert.ok(start(g, 0).ok);
  for (const phase of ['intro', 'open']) {
    assert.equal(g.phase, phase);
    const pub = publicView(g, 1000);
    assert.equal(pub.question!.image, COPY, `${phase}: phones see the covered copy`);
    assert.equal(pub.question!.cover, COPY);
    assert.ok(!JSON.stringify(pub).includes(IMG), `${phase}: the picture is nowhere in the public state`);
    assert.ok(!JSON.stringify(selfView(g, [...g.players.values()][0])).includes(IMG), `${phase}: nor in a player's own view`);
    const host = hostView(g, 1000);
    assert.equal(host.question!.image, COPY, `${phase}: the big screen shows it covered too`);
    assert.equal(host.peekImage, IMG, `${phase}: the host can peek`);
    assert.ok(next(g, 6000).ok);
  }
  assert.equal(g.phase, 'reveal');
  const shown = publicView(g, 7000).question!;
  assert.equal(shown.image, IMG, 'at the reveal everyone gets the picture');
  assert.equal(shown.cover, COPY, '…and the copy, to wipe it off');
  assert.equal(hostView(g, 7000).peekImage, null);

  assert.ok(next(g, 8000).ok);
  assert.equal(g.phase, 'leaderboard');
  assert.equal(hostView(g, 8000).question!.image, IMG, 'the host screen keeps the picture after the reveal');

  // A question without a cover is untouched.
  assert.ok(next(g, 9000).ok);
  assert.equal(g.phase, 'intro');
  assert.equal(publicView(g, 9000).question!.image, IMG);
  assert.equal(publicView(g, 9000).question!.cover, undefined);
  assert.equal(hostView(g, 9000).peekImage, null);
});

test('a cover that isn\'t ready hides the picture altogether rather than showing it', () => {
  for (const c of [cover({ image: null }), cover({ of: `${'e'.repeat(32)}.png` })]) {
    const q = who({ cover: c });
    assert.equal(toPublicQuestion(q).image, null);
    assert.equal(toPublicQuestion(q).cover, undefined);
    assert.equal(toPublicQuestion(q, true).image, IMG, 'shown once revealed');
  }
  // Answering still works the same.
  const g = game([who()], 0);
  assert.ok(start(g, 0).ok);
  assert.ok(submitAnswer(g, [...g.players.keys()][0], 0, 'a', 1000).ok);
});

test('image refs: the copy counts as the question\'s, and dropping a ref makes the cover unplayable', () => {
  assert.deepEqual(imagesOf(who()), [IMG, COPY]);
  assert.deepEqual(imagesOf(who({ cover: cover({ image: null }) })), [IMG]);
  const renamed = mapImages(who(), (r) => (r ? `${r[0].repeat(32)}.png` : r)) as SingleQuestion;
  assert.equal(renamed.image, `${'c'.repeat(32)}.png`);
  assert.deepEqual(renamed.cover, { ...cover(), image: `${'d'.repeat(32)}.png`, of: `${'c'.repeat(32)}.png` }, 'renamed together: still playable');
  assert.deepEqual(playIssues(renamed), []);
  const stripped = mapImages(who(), (r) => (r === COPY ? null : r));
  assert.deepEqual(playIssues(stripped), [{ code: 'cover_unsaved' }]);
  assert.equal(toPublicQuestion(stripped).image, null, 'never shown uncovered');
  const { cover: _, ...plain } = who();
  assert.ok(!('cover' in mapImages(plain as Question, (r) => r)), 'no cover key added to questions without one');
});

test('a restart keeps the cover', () => {
  const g = game([who()], 0);
  assert.ok(start(g, 0).ok);
  const back = fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(g))))!;
  assert.ok(back);
  assert.equal(publicView(back, 1000).question!.image, COPY);
  assert.equal(hostView(back, 1000).peekImage, IMG);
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
  usersRepo(db).create({ email: 'host@example.com', displayName: 'Host', passwordHash: await hashPassword('password-123'), role: 'host', status: 'active' });
  host = client(url);
  await host.call('POST', '/auth/login', { email: 'host@example.com', password: 'password-123' });
});

after(() => {
  for (const s of sockets) s.close();
  close();
});

test('over sockets: a host saves a cover; phones get only the copy until the reveal', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Who is it?' })).body.quiz;
  const settings = { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 };
  const png = (n: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n)]);
  const image = (await host.upload('/media', png(16), 'image/png')).body.ref as string;
  const copy = (await host.upload('/media', png(24), 'image/png')).body.ref as string;
  assert.notEqual(image, copy);

  const missing = who({ image, cover: cover({ of: image, image: `${'f'.repeat(32)}.webp` }) });
  const refused = await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, settings, questions: [missing] }, revision: 0 });
  assert.equal(refused.status, 400, 'a copy that was never uploaded is refused like any image');

  const q = who({ image, cover: cover({ of: image, image: copy }) });
  const saved = await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, settings, questions: [q] }, revision: 0 });
  assert.equal(saved.status, 200, 'a host (not only admins) can use it');
  assert.deepEqual((await host.call('GET', `/quizzes/${quiz.id}`)).body.quiz.doc.questions[0].cover, q.cover, 'saved as is');

  const h = sock(host.cookie);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const hs: { last: HostGameState | null } = { last: null };
  h.on('host:state', (s) => (hs.last = s));
  const p = sock();
  const states: PublicGameState[] = [];
  p.on('game:state', (s) => states.push(s));
  assert.ok((await p.timeout(2000).emitWithAck('player:join', { pin: opened.pin, name: 'Ana', clientId: 'client-cover-1' })).ok);
  await h.timeout(2000).emitWithAck('host:start');
  await sleep(50);
  assert.equal(states.at(-1)?.phase, 'open');
  assert.equal(hs.last?.question?.image, copy);
  assert.equal(hs.last?.peekImage, image);
  assert.ok((await p.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'a' })).ok);
  await sleep(100);
  assert.equal(states.at(-1)?.phase, 'reveal');
  const early = states.filter((s) => s.phase !== 'reveal');
  assert.ok(early.length > 0);
  assert.ok(early.every((s) => !JSON.stringify(s).includes(image)), 'the picture never reached the phone before the reveal');
  assert.equal(states.at(-1)?.question?.image, image);
  assert.equal(states.at(-1)?.question?.cover, copy);
});

test('a cover that is still being saved can\'t be hosted', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Unsaved' })).body.quiz;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const image = (await host.upload('/media', png, 'image/png')).body.ref as string;
  const q = who({ image, cover: cover({ of: image, image: null }) });
  assert.equal((await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, questions: [q] }, revision: 0 })).status, 200, 'a draft saves');
  const h = sock(host.cookie);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.equal(opened.ok, false);
});
