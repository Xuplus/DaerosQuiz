// Picture reveal: the setting on a question's image, what players may see
// (phones get the picture and draw the effect themselves, so no big screen is needed), restart safety, the
// shared effect maths every screen draws from, and a game over real sockets.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, HostGameState, PublicGameState, ServerToClientEvents } from '../../shared/protocol';
import {
  REVEAL_PATTERNS,
  defaultReveal,
  ownsImage,
  questionSchema,
  revealSchema,
  revealOf,
  toPublicQuestion,
  type PinQuestion,
  type Question,
  type RevealSettings,
  type SingleQuestion,
} from '../../shared/questionTypes';
import {
  MAX_PIXELS,
  blurAt,
  cellOrder,
  cellsDone,
  gridRows,
  pixelRows,
  pixelsAt,
  revealHolds,
  revealProgress,
  spotlightAt,
  spotlightFull,
  tileLayout,
  zoomAt,
  zoomViewToImage,
} from '../../shared/reveal';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import { usersRepo } from './db/users';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { createGame, join, next, setPaused, start, type LiveGame } from './live/engine';
import { hostView, publicView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const IMG = `${'c'.repeat(32)}.webp`;
const reveal = (o: Partial<RevealSettings> = {}): RevealSettings => ({ ...defaultReveal(), ...o });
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
  reveal: reveal({ effect: 'zoom', focus: { x: 0.3, y: 0.4 } }),
  ...o,
});

function game(questions: Question[], readSeconds = 5): LiveGame {
  const doc: QuizDoc = { title: 'Reveal', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds, leaderboardEvery: 10 }, questions };
  const g = createGame({ pin: '777777', quizId: 1, hostId: 1, doc, now: 0, awards: [] });
  assert.ok(join(g, { clientId: 'client-ana', name: 'Ana', now: 0 }).ok);
  return g;
}

test('the setting: optional, validated, and only where it can apply', () => {
  assert.ok(questionSchema.safeParse(who()).success);
  assert.ok(questionSchema.safeParse(who({ reveal: null })).success);
  const { reveal: _, ...old } = who();
  assert.ok(questionSchema.safeParse(old).success, 'questions saved before the setting still load');
  for (const bad of [{ effect: 'swirl' }, { until: 0.1 }, { pixels: 2 }, { zoom: 101 }, { grid: 30 }, { tiles: 9 }, { pattern: 'zigzag' }, { focus: { x: 2, y: 0 } }]) {
    assert.ok(!questionSchema.safeParse(who({ reveal: { ...reveal(), ...bad } as RevealSettings })).success, JSON.stringify(bad));
  }

  assert.deepEqual(revealOf(who()), who().reveal);
  assert.equal(revealOf(who({ image: null })), null, 'no picture, nothing to reveal');
  assert.equal(ownsImage('pin'), true);
  assert.equal(ownsImage('single'), false);
  const pin: PinQuestion = { ...who(), type: 'pin', target: { x: 0.5, y: 0.5 }, radius: 0.05, maxDistance: 0.2, aspect: 1 } as unknown as PinQuestion;
  assert.equal(revealOf(pin), null, 'a pin question answers on its picture: never hidden');
  assert.equal(toPublicQuestion(pin).reveal, undefined);
  assert.deepEqual(toPublicQuestion(who()).reveal, who().reveal);
  assert.equal(toPublicQuestion(who({ reveal: null })).reveal, undefined);
});

test('phones get the picture and the setting in every phase, so they can draw the effect themselves', () => {
  const g = game([who(), who({ id: 'q2', reveal: null })]);
  assert.ok(start(g, 0).ok);
  assert.equal(g.phase, 'intro');
  for (const phase of ['intro', 'open']) {
    assert.equal(g.phase, phase);
    const pub = publicView(g, 1000).question!;
    assert.equal(pub.image, IMG, `${phase}: phones draw the picture clearing up`);
    assert.deepEqual(pub.reveal, who().reveal, `${phase}: …with the same effect as the big screen`);
    assert.equal(hostView(g, 1000).question!.image, IMG, `${phase}: the big screen too`);
    assert.ok(next(g, 6000).ok);
  }
  assert.equal(g.phase, 'reveal');
  assert.equal(publicView(g, 7000).question!.image, IMG, 'at the reveal everyone sees it');

  // A question without the setting is untouched.
  assert.ok(next(g, 9000).ok);
  assert.equal(g.phase, 'intro');
  assert.equal(publicView(g, 9000).question!.image, IMG);
  assert.equal(publicView(g, 9000).question!.reveal, undefined);
});

test('a restart keeps the setting', () => {
  const g = game([who()], 0);
  assert.ok(start(g, 0).ok);
  assert.equal(g.phase, 'open');
  const back = fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(g))))!;
  assert.ok(back);
  assert.deepEqual(publicView(back, 1000).question!.reveal, who().reveal);
  assert.deepEqual(hostView(back, 1000).question!.reveal, who().reveal);
});

test('progress follows the server clock: hidden in the intro, frozen while paused, clear at `until`', () => {
  const clock = { phase: 'open', openedAt: 10_000, closesAt: 30_000, pausedAt: null };
  assert.equal(revealProgress({ ...clock, phase: 'intro' }, 0.8, 50_000), 0);
  assert.equal(revealProgress(clock, 0.8, 10_000), 0);
  assert.equal(revealProgress(clock, 0.8, 18_000), 0.5);
  assert.equal(revealProgress(clock, 0.8, 26_000), 1, 'clear at 80% of the time');
  assert.equal(revealProgress(clock, 0.8, 99_000), 1);
  assert.equal(revealProgress({ ...clock, pausedAt: 14_000 }, 0.8, 25_000), 0.25, 'frozen at the pause');
  assert.equal(revealProgress({ ...clock, phase: 'reveal' }, 0.8, 0), 1);

  // The engine moves both ends on resume, so progress picks up where it stopped.
  const g = game([who()], 0);
  assert.ok(start(g, 0).ok);
  const r = who().reveal!;
  setPaused(g, true, 4000);
  const at = (now: number) => revealProgress({ ...g, pausedAt: g.paused ? g.pausedAt : null }, r.until, now);
  assert.equal(at(9000), 0.25);
  setPaused(g, false, 60_000);
  assert.equal(at(60_000), 0.25);
  assert.equal(at(64_000), 0.5);
});

test('a held reveal stays at its starting level the whole question and clears at the reveal', () => {
  const clock = { phase: 'open', openedAt: 10_000, closesAt: 30_000, pausedAt: null };
  assert.equal(revealProgress({ ...clock, phase: 'intro' }, 0.8, 50_000, true), 0);
  for (const now of [10_000, 18_000, 26_000, 99_000]) assert.equal(revealProgress(clock, 0.8, now, true), 0, `still hidden at ${now}`);
  assert.equal(revealProgress({ ...clock, pausedAt: 14_000 }, 0.8, 25_000, true), 0);
  assert.equal(revealProgress({ ...clock, phase: 'reveal' }, 0.8, 0, true), 1, 'clear with the answer');

  assert.equal(revealHolds(reveal({ effect: 'pixelate', hold: true })), true);
  assert.equal(revealHolds(reveal({ effect: 'pixelate' })), false, 'off unless asked for');
  assert.equal(revealHolds(reveal({ effect: 'blocks', hold: true })), false, 'blocks would stay all black: they always clear up');
  for (const effect of ['pixelate', 'zoom', 'blur', 'spotlight', 'tiles'] as const) assert.equal(revealHolds(reveal({ effect, hold: true })), true, effect);

  // Optional: older settings still load; the flag must be a boolean; it reaches phones with the rest of the setting.
  assert.ok(revealSchema.safeParse(defaultReveal()).success);
  assert.ok(revealSchema.safeParse(reveal({ hold: true })).success);
  assert.ok(!revealSchema.safeParse({ ...reveal(), hold: 'yes' }).success);
  const held = who({ reveal: reveal({ effect: 'blur', hold: true }) });
  assert.equal(toPublicQuestion(held).reveal?.hold, true);
  const g = game([held], 0);
  assert.ok(start(g, 0).ok);
  const back = fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(g))))!;
  assert.equal(publicView(back, 1000).question!.reveal?.hold, true, 'survives a restart');
});

test('effects: every one starts hidden and ends clear, changing steadily in between', () => {
  const r = reveal({ pixels: 6, zoom: 10, blur: 0.08, radius: 0.05, focus: { x: 0.98, y: 0.01 } });

  assert.equal(pixelsAt(r, 0), 6);
  assert.equal(pixelsAt(r, 1), null, 'clear');
  let prev = 0;
  for (let p = 0; p < 1; p += 0.05) {
    const n = pixelsAt(r, p) ?? MAX_PIXELS;
    assert.ok(n >= prev, 'sharper and sharper');
    prev = n;
  }

  const z0 = zoomAt(r, 0);
  assert.equal(z0.scale, 10);
  assert.deepEqual([z0.left, z0.top], [0.9, 0], 'the window stays inside the picture, as near the focus as it can');
  assert.deepEqual(zoomAt(r, 1), { scale: 1, left: 0, top: 0 });
  const mid = zoomAt(reveal({ zoom: 4, focus: { x: 0.5, y: 0.5 } }), 0);
  assert.deepEqual([mid.left, mid.top], [0.375, 0.375], 'centred on the focus');
  assert.deepEqual(zoomViewToImage(mid, { x: 0.5, y: 0.5 }), { x: 0.5, y: 0.5 }, 'a tap in the middle of the zoomed view is the focus');
  assert.ok(Math.abs(zoomAt(r, 0.5).scale - Math.sqrt(10)) < 1e-9, 'zooms out in equal ratios');

  // Pixel rows follow the columns all the way up (no cap), so pixels stay square.
  assert.equal(pixelRows(8, 1.5), 5);
  assert.equal(pixelRows(120, 1.5), 80);
  assert.equal(pixelRows(120, 0.5), 240);
  assert.equal(pixelRows(3, 4), 1);

  // Zoom goes up to 100×.
  assert.ok(revealSchema.safeParse(reveal({ zoom: 100 })).success);
  const z100 = zoomAt(reveal({ zoom: 100, focus: { x: 0.5, y: 0.5 } }), 0);
  assert.equal(z100.scale, 100);
  assert.ok(Math.abs(z100.left - 0.495) < 1e-9 && Math.abs(z100.top - 0.495) < 1e-9);

  assert.equal(blurAt(r, 0), 0.08);
  assert.equal(blurAt(r, 1), 0);
  assert.ok(blurAt(r, 0.5) < 0.04);

  assert.equal(spotlightAt(r, 0, 2), 0.05);
  assert.equal(spotlightAt(r, 1, 2), null);
  // From near the top-right corner of a 2:1 picture, the far corner is bottom-left.
  assert.ok(Math.abs(spotlightFull(r.focus, 2) - Math.hypot(0.98, 0.99 / 2)) < 1e-9);
  assert.ok(Math.abs(spotlightAt(r, 0.999, 2)! - spotlightFull(r.focus, 2)) < 0.01, 'reaches every corner by the end');
});

test('grids: every pattern takes every cell once, the same way on every screen', () => {
  assert.equal(gridRows(8, 16 / 9), 5);
  assert.equal(gridRows(4, 0.5), 8, 'tall picture: more rows than columns');
  const [cols, rows] = [6, 4];
  for (const pattern of REVEAL_PATTERNS) {
    const order = cellOrder(cols, rows, pattern, IMG);
    assert.deepEqual([...order].sort((a, b) => a - b), [...Array(24).keys()], pattern);
    assert.deepEqual(cellOrder(cols, rows, pattern, IMG), order, `${pattern}: deterministic`);
  }
  assert.deepEqual(cellOrder(cols, rows, 'rows', IMG).slice(0, 7), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(cellOrder(cols, rows, 'columns', IMG).slice(0, 5), [0, 6, 12, 18, 1]);
  assert.deepEqual(cellOrder(cols, rows, 'spiral', IMG).slice(0, 10), [0, 1, 2, 3, 4, 5, 11, 17, 23, 22], 'round the edge first');
  assert.deepEqual(cellOrder(cols, rows, 'spiral', IMG).slice(-8).sort(), [7, 8, 9, 10, 13, 14, 15, 16].sort(), 'the inner ring last');
  assert.equal(cellOrder(5, 5, 'spiral', IMG).at(-1), 12, 'the very middle last');
  assert.deepEqual(cellOrder(cols, rows, 'center', IMG).slice(0, 4).sort(), [14, 15, 8, 9].sort(), 'the middle first');
  assert.equal(cellOrder(cols, rows, 'diagonal', IMG)[0], 0);
  assert.equal(cellOrder(cols, rows, 'diagonal', IMG).at(-1), 23);
  assert.notDeepEqual(cellOrder(cols, rows, 'random', IMG), cellOrder(cols, rows, 'random', `${'d'.repeat(32)}.webp`), 'another picture, another order');

  assert.equal(cellsDone(24, 0), 0, 'blocked out: starts all black');
  assert.equal(cellsDone(24, 0.5), 12);
  assert.equal(cellsDone(24, 0.99), 23);
  assert.equal(cellsDone(24, 1), 24);
});

test('tiles: always a full shuffle of the picture; a tile put back stays, the others are never home by chance', () => {
  const order = cellOrder(4, 3, 'random', IMG);
  let before = tileLayout(order, 0, IMG);
  for (let done = 0; done <= 12; done++) {
    const at = tileLayout(order, done, IMG);
    assert.deepEqual([...at].sort((a, b) => a - b), [...Array(12).keys()], 'one tile per cell');
    const placed = new Set(order.slice(0, done));
    for (let tile = 0; tile < 12; tile++) {
      if (placed.has(tile)) assert.equal(at[tile], tile, 'back in place');
      else if (12 - done > 1) assert.notEqual(at[tile], tile, 'a loose tile is never home');
    }
    if (done > 0) assert.ok(at.filter((cell, tile) => cell !== before[tile]).length <= 2, 'putting one tile back moves at most two');
    before = at;
  }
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

test('over sockets: the setting is saved; phones get the picture while it is being revealed', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Who is it?' })).body.quiz;
  const settings = { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const image = (await host.upload('/media', png, 'image/png')).body.ref as string;
  const q = who({ image, reveal: reveal({ effect: 'tiles', tiles: 3, pattern: 'spiral' }) });
  const saved = await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...quiz.doc, settings, questions: [q] }, revision: 0 });
  assert.equal(saved.status, 200);
  assert.deepEqual((await host.call('GET', `/quizzes/${quiz.id}`)).body.quiz.doc.questions[0].reveal, q.reveal, 'saved as is');

  const h = sock(host.cookie);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const hs: { last: HostGameState | null } = { last: null };
  h.on('host:state', (s) => (hs.last = s));
  const p = sock();
  const states: PublicGameState[] = [];
  p.on('game:state', (s) => states.push(s));
  assert.ok((await p.timeout(2000).emitWithAck('player:join', { pin: opened.pin, name: 'Ana', clientId: 'client-reveal-1' })).ok);
  await h.timeout(2000).emitWithAck('host:start');
  await sleep(50);
  assert.equal(states.at(-1)?.phase, 'open');
  assert.equal(hs.last?.question?.image, image, 'the big screen has it');
  assert.ok((await p.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'a' })).ok);
  await sleep(100);
  assert.equal(states.at(-1)?.phase, 'reveal');
  const open = states.filter((s) => s.phase === 'open');
  assert.ok(open.length > 0);
  assert.ok(open.every((s) => s.question?.image === image && s.question.reveal?.effect === 'tiles'), 'phones have the picture and the effect while open');
  assert.equal(states.at(-1)?.question?.image, image);
});
