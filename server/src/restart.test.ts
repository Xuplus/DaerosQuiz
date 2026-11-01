// Restart safety: a server restart (every auto-deploy) in the middle of a
// question doesn't end the game. Two app instances share one database file
// and one port, like pm2 restarting the process.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, HostGameState, PlayerSelf, ServerToClientEvents } from '../../shared/protocol';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { createApp, type App } from './app';
import { hashPassword } from './auth/password';
import { openDb, type DB } from './db';
import { checkpointsRepo, fromSnapshot, toSnapshot } from './live/checkpoint';
import { createGame, join, restoreAfterRestart, setPaused, start, submitAnswer } from './live/engine';
import { usersRepo } from './db/users';
import { BASE, client } from './testUtil';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;

const dir = mkdtempSync(path.join(tmpdir(), 'dq-restart-'));
const dist = dir;
const dbFile = path.join(dir, 'quiz.db');
const sockets: Sock[] = [];
let running: { app: App; db: DB } | null = null;

writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>dq</title>');

async function boot(port = 0): Promise<{ app: App; db: DB; port: number }> {
  const db = openDb(dbFile);
  const app = createApp({ base: BASE, clientDist: dist, db, mediaDir: path.join(dir, 'media') });
  await new Promise<void>((r) => app.httpServer.listen(port, '127.0.0.1', r));
  running = { app, db };
  return { app, db, port: (app.httpServer.address() as AddressInfo).port };
}

function stop(): Promise<void> {
  const r = running!;
  running = null;
  return new Promise((done) =>
    r.app.close(() => {
      r.db.close();
      done();
    }),
  );
}

function sock(port: number, cookie?: string): Sock {
  const s: Sock = connect(`http://127.0.0.1:${port}`, {
    path: `${BASE}/socket.io`,
    transports: ['websocket'],
    extraHeaders: cookie ? { Cookie: cookie } : undefined,
    forceNew: true,
    reconnectionDelay: 50,
    reconnectionDelayMax: 200,
  });
  sockets.push(s);
  return s;
}

const once = <T>(s: Sock, event: string, pred: (x: T) => boolean = () => true, ms = 5000) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    const h = (x: T) => {
      if (!pred(x)) return;
      clearTimeout(timer);
      s.off(event as never, h as never);
      resolve(x);
    };
    s.on(event as never, h as never);
  });

after(async () => {
  for (const s of sockets) s.close();
  if (running) await stop();
  rmSync(dir, { recursive: true, force: true });
});

const opt = (id: string, correct: boolean) => ({ id, text: id, image: null, correct });
const question = (id: string) => ({
  id,
  type: 'single' as const,
  prompt: `Question ${id}`,
  image: null,
  timeLimitSec: 20,
  points: 1000,
  speedBonus: true,
  explanation: '',
  options: [opt('a', false), opt('b', true)],
});
const doc: QuizDoc = {
  title: 'Restart',
  description: '',
  language: 'en',
  settings: { ...DEFAULT_SETTINGS, readSeconds: 0, leaderboardEvery: 10, shuffleOptions: false },
  questions: [question('q1'), question('q2')],
};

test('a snapshot round-trips, and a running clock is frozen as of the snapshot', () => {
  const g = createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0 });
  const ana = join(g, { clientId: 'client-ana-1', name: 'Ana', now: 0 });
  join(g, { clientId: 'client-bob-1', name: 'Bob', now: 0 });
  assert.ok(ana.ok);
  start(g, 1000);
  submitAnswer(g, ana.player.id, 0, 'b', 3000);
  g.banned.add('client-evil-1');

  const back = fromSnapshot(toSnapshot(g))!;
  assert.deepEqual({ ...back, players: null }, { ...g, players: null });
  const p = back.players.get(ana.player.id)!;
  assert.deepEqual([p.name, p.connected, p.socketId, p.answers.get(0)?.answer], ['Ana', false, null, 'b']);

  // Saved 5 s into a 20 s question; restored much later: 15 s still to go once resumed.
  restoreAfterRestart(back, 6000);
  assert.deepEqual([back.paused, back.restored, back.remainingMs], [true, true, 15000 + 300]);
  setPaused(back, false, 60_000);
  assert.equal(back.closesAt! - 60_000, 15_000);
  assert.equal(back.restored, false);

  assert.equal(fromSnapshot('{"v":0}'), null, 'snapshots from another version are dropped');
  assert.equal(fromSnapshot('not json'), null);
});

test('a restart mid-question keeps the game, players, answers and time left', async () => {
  let { db, port } = await boot();
  usersRepo(db).create({ email: 'host@example.com', displayName: 'Host', passwordHash: await hashPassword('password-123'), role: 'host', status: 'active' });
  const host = client(`http://127.0.0.1:${port}`);
  await host.call('POST', '/auth/login', { email: 'host@example.com', password: 'password-123' });
  const quiz = (await host.call('POST', '/quizzes', { title: 'Restart' })).body.quiz;
  assert.equal((await host.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);

  const h = sock(port, host.cookie);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const pin = opened.pin;
  const players = ['Ana', 'Bob'].map((name) => ({ s: sock(port), name, clientId: `client-${name}-1` }));
  for (const p of players) assert.ok((await p.s.timeout(2000).emitWithAck('player:join', { pin, name: p.name, clientId: p.clientId })).ok);
  assert.ok((await h.timeout(2000).emitWithAck('host:start')).ok);
  assert.ok((await players[0].s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'b' })).ok);

  // Restart: everyone hears it's coming, then the new process restores the game.
  const all = [h, ...players.map((p) => p.s)];
  const warned = all.map((s) => once(s, 'srv:restarting'));
  const dropped = all.map((s) => once(s, 'disconnect'));
  await stop();
  await Promise.all([...warned, ...dropped]);
  const reconnected = all.map((s) => once(s, 'connect'));
  ({ db } = await boot(port));
  assert.equal(running!.app.restored, 1);

  // Sockets reconnect by themselves; the pages rejoin on 'connect' as the client does.
  await Promise.all(reconnected);
  const back = once<HostGameState>(h, 'host:state', (s) => s.players.every((p) => p.connected));
  assert.ok((await h.timeout(2000).emitWithAck('host:attach', { pin })).ok);
  const selves = players.map((p) => once<PlayerSelf>(p.s, 'game:you'));
  for (const p of players) assert.ok((await p.s.timeout(2000).emitWithAck('player:rejoin', { pin, clientId: p.clientId })).ok);
  const hs = await back;
  assert.deepEqual([hs.phase, hs.questionIndex, hs.paused, hs.restored], ['open', 0, true, true]);
  assert.deepEqual(
    hs.players.map((p) => [p.name, p.answered]),
    [
      ['Ana', true],
      ['Bob', false],
    ],
  );
  const [ana, bob] = await Promise.all(selves);
  assert.deepEqual([ana.myAnswer, bob.myAnswer], ['b', null]);

  // The host resumes with the time that was left; Bob's answer closes the question.
  const resumed = once<HostGameState>(h, 'host:state', (s) => !s.paused);
  h.emit('host:pause', { paused: false });
  const r = await resumed;
  assert.ok(r.closesAt! - r.serverNow > 15_000, 'no answer time lost to the restart');
  const reveal = once<HostGameState>(h, 'host:state', (s) => s.phase === 'reveal');
  assert.ok((await players[1].s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'b' })).ok);
  const rv = await reveal;
  assert.deepEqual(rv.reveal?.summary, { kind: 'choice', counts: { a: 0, b: 2 } });
  assert.ok(rv.players.every((p) => p.score > 0));
});

test('stale and unreadable checkpoints are dropped at boot', async () => {
  if (running) await stop();
  const db = openDb(dbFile);
  const g = createGame({ pin: '654321', quizId: 1, hostId: 1, doc, now: Date.now() - 3 * 60 * 60_000 });
  const repo = checkpointsRepo(db);
  repo.save(g, Date.now());
  db.prepare("INSERT OR REPLACE INTO live_checkpoints (pin, snapshot_json, updated_at) VALUES ('111111', '{broken', 0)").run();
  db.close();
  await boot();
  assert.equal(running!.app.restored, 1, 'only the game from the previous test comes back');
  const left = checkpointsRepo(running!.db).all().map((r) => r.pin);
  assert.equal(left.length, 1);
  assert.ok(!left.includes('654321') && !left.includes('111111'));
  assert.equal(running!.app.games.get('654321'), undefined);
});
