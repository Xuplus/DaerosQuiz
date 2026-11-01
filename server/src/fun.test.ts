// Phase 8: streak flames (streak on leaderboard rows), the comeback bonus and
// emoji reactions (batched, rate-limited, only between questions).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import type { Question } from '../../shared/questionTypes';
import type { ClientToServerEvents, HostGameState, PublicGameState, ReactionBatch, ServerToClientEvents } from '../../shared/protocol';
import { DEFAULT_SETTINGS, quizDocSchema, type QuizDoc, type QuizSettings } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import type { DB } from './db';
import { usersRepo } from './db/users';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { createGame, join, next, start, submitAnswer, type LiveGame } from './live/engine';
import { publicView, selfView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const tf = (i: number): Question => ({ id: `t${i}`, type: 'true_false', prompt: 'x', image: null, timeLimitSec: 10, points: 1000, speedBonus: false, explanation: '', answer: true });

function game(settings: Partial<QuizSettings> = {}, n = 3): LiveGame {
  const doc: QuizDoc = {
    title: 'Fun',
    description: '',
    language: 'en',
    settings: { ...DEFAULT_SETTINGS, readSeconds: 0, leaderboardEvery: 10, ...settings },
    questions: Array.from({ length: n }, (_, i) => tf(i)),
  };
  return createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0 });
}

function players(g: LiveGame, names: string[]) {
  return names.map((name) => {
    const r = join(g, { clientId: `client-${name}`, name, now: 0 });
    assert.ok(r.ok);
    return r.player;
  });
}

test('comeback bonus: +25% for players strictly below the median, frozen when the question starts', () => {
  const g = game({ comebackBonus: true });
  const [ana, bob, cy, dee] = players(g, ['Ana', 'Bob', 'Cy', 'Dee']);
  start(g, 0);
  // Question 1: nobody gets it (everyone is tied at 0). Ana and Bob right, Cy and Dee wrong.
  assert.ok([ana, bob, cy, dee].every((p) => !p.comeback));
  for (const [p, a] of [[ana, true], [bob, true], [cy, false], [dee, false]] as const) assert.ok(submitAnswer(g, p.id, 0, a, 1).ok);
  assert.equal(g.phase, 'reveal');
  assert.equal(ana.lastResult?.comebackBonus, 0);
  next(g, 2);

  // Question 2: scores 1000/1000/0/0 → median 500 → Cy and Dee qualify.
  assert.equal(g.questionIndex, 1);
  assert.deepEqual([ana, bob, cy, dee].map((p) => p.comeback), [false, false, true, true]);
  assert.equal(selfView(g, cy).comeback, true);
  for (const p of [ana, bob, cy]) assert.ok(submitAnswer(g, p.id, 1, true, 3).ok);
  assert.ok(submitAnswer(g, dee.id, 1, false, 3).ok);
  assert.equal(ana.score, 2000);
  assert.equal(cy.score, 1250);
  assert.equal(cy.lastResult?.comebackBonus, 250);
  assert.equal(dee.lastResult?.comebackBonus, 0, 'only on points actually won');
  next(g, 4);

  // Question 3: 2000/2000/1250/0 → median 1625 → Cy and Dee again.
  assert.deepEqual([ana, bob, cy, dee].map((p) => p.comeback), [false, false, true, true]);
});

test('comeback bonus is off by default, and old quiz docs without the setting still load', () => {
  const g = game();
  const [ana, bob] = players(g, ['Ana', 'Bob']);
  start(g, 0);
  submitAnswer(g, ana.id, 0, true, 1);
  submitAnswer(g, bob.id, 0, false, 1);
  next(g, 2);
  assert.equal(bob.comeback, false);
  submitAnswer(g, bob.id, 1, true, 3);
  submitAnswer(g, ana.id, 1, true, 3);
  assert.equal(bob.score, 1000);

  const { comebackBonus: _c, ...oldSettings } = DEFAULT_SETTINGS;
  const parsed = quizDocSchema.parse({ title: 'Old', description: '', language: 'en', settings: oldSettings, questions: [] });
  assert.equal(parsed.settings.comebackBonus, false);
});

test('leaderboard rows carry the streak; reactions are allowed only between questions', () => {
  const g = game({ streakBonus: false });
  const [ana] = players(g, ['Ana']);
  assert.equal(publicView(g, 0).reactions, true, 'lobby');
  start(g, 0);
  assert.equal(publicView(g, 0).reactions, false, 'question open');
  for (let i = 0; i < 3; i++) {
    submitAnswer(g, ana.id, i, true, i * 10 + 1);
    assert.equal(publicView(g, 0).reactions, true, 'reveal');
    next(g, i * 10 + 2);
  }
  assert.equal(g.phase, 'podium');
  const view = publicView(g, 100);
  assert.equal(view.leaderboard?.[0].streak, 3);
  assert.equal(view.reactions, true, 'podium');
  g.reactionsOn = false;
  assert.equal(publicView(g, 100).reactions, false, 'host switched them off');
});

test('checkpoints keep the comeback set and the reactions switch; older snapshots get defaults', () => {
  const g = game({ comebackBonus: true });
  const [, bob] = players(g, ['Ana', 'Bob']);
  bob.comeback = true;
  g.reactionsOn = false;
  const back = fromSnapshot(toSnapshot(g))!;
  assert.equal(back.reactionsOn, false);
  assert.equal(back.players.get(bob.id)?.comeback, true);

  const old = JSON.parse(toSnapshot(g));
  delete old.reactionsOn;
  for (const p of old.players) delete p.comeback;
  const restored = fromSnapshot(JSON.stringify(old))!;
  assert.equal(restored.reactionsOn, true);
  assert.equal(restored.players.get(bob.id)?.comeback, false);
});

// ------------------------------------------------------------- over sockets

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
let url = '';
let db: DB;
let close: () => void = () => {};
let host: Client;
const sockets: Sock[] = [];

function sock(cookie?: string): Sock {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: cookie ? { Cookie: cookie } : undefined, forceNew: true });
  sockets.push(s);
  return s;
}

/** Collect every reaction batch a socket receives. */
function batches(s: Sock): ReactionBatch[] {
  const out: ReactionBatch[] = [];
  s.on('game:reactions', (b) => out.push(b));
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sum = (bs: ReactionBatch[]) => {
  const total: Record<number, number> = {};
  for (const b of bs) for (const [k, n] of Object.entries(b)) total[Number(k)] = (total[Number(k)] ?? 0) + n;
  return total;
};

before(async () => {
  ({ url, db, close } = await startTestServer());
  usersRepo(db).create({ email: 'host@example.com', displayName: 'Host', passwordHash: await hashPassword('password-123'), role: 'host', status: 'active' });
  host = client(url);
  await host.call('POST', '/auth/login', { email: 'host@example.com', password: 'password-123' });
});

after(() => {
  for (const s of sockets) s.close();
  close();
});

test('reactions are batched to players and hosts, rate-limited, and refused while a question is open or switched off', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Reactions' })).body.quiz;
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0 }, questions: [tf(0)] };
  assert.equal((await host.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);

  const h = sock(host.cookie);
  let hostState: HostGameState | null = null;
  h.on('host:state', (s) => (hostState = s));
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const hostBatches = batches(h);

  const ps = [0, 1, 2].map(() => sock());
  const playerBatches = ps.map(batches);
  let lastPublic: PublicGameState | null = null;
  ps[0].on('game:state', (s) => (lastPublic = s));
  for (const [i, p] of ps.entries()) {
    const r = await p.timeout(2000).emitWithAck('player:join', { pin: opened.pin, name: `P${i}`, clientId: `client-react-${i}` });
    assert.ok(r.ok);
  }

  // Lobby: P0 taps 😂 three times quickly (only the first counts), P1 🔥, P2 😂, plus junk.
  for (let i = 0; i < 3; i++) ps[0].emit('player:react', { r: 0 });
  ps[1].emit('player:react', { r: 1 });
  ps[2].emit('player:react', { r: 0 });
  ps[2].emit('player:react', { r: 99 });
  ps[1].emit('player:react', { r: 'x' as unknown as number });
  await sleep(800);
  assert.equal(hostBatches.length, 1, 'one batch, not one message per tap');
  assert.deepEqual(hostBatches[0], { 0: 2, 1: 1 });
  for (const pb of playerBatches) assert.deepEqual(pb, [{ 0: 2, 1: 1 }]);

  // Question open: taps are dropped.
  await h.timeout(2000).emitWithAck('host:start');
  await sleep(1100); // past the per-player cooldown
  assert.equal(lastPublic!.phase, 'open');
  assert.equal(lastPublic!.reactions, false);
  ps[0].emit('player:react', { r: 2 });
  await sleep(700);
  assert.equal(hostBatches.length, 1);

  // Reveal: allowed again, until the host switches them off.
  for (const p of ps) assert.ok((await p.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: true })).ok);
  await sleep(100);
  assert.equal(lastPublic!.phase, 'reveal');
  ps[0].emit('player:react', { r: 3 });
  await sleep(700);
  assert.deepEqual(sum(hostBatches.slice(1)), { 3: 1 });

  h.emit('host:reactions', { on: false });
  await sleep(400);
  assert.equal(hostState!.reactionsOn, false);
  assert.equal(lastPublic!.reactions, false);
  await sleep(700);
  ps[1].emit('player:react', { r: 4 });
  await sleep(700);
  assert.equal(hostBatches.length, 2, 'nothing while switched off');
});
