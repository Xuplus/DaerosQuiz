// Live games over real sockets: a host and several players play a quiz end to end.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, HealthResponse, HostGameState, PlayerSelf, PublicGameState, ServerToClientEvents } from '../../shared/protocol';
import { hashPassword } from './auth/password';
import type { DB } from './db';
import { usersRepo } from './db/users';
import { BASE, client, startTestServer, type Client } from './testUtil';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;

let url = '';
let db: DB;
let close: () => void = () => {};
let host: Client;
const sockets: Sock[] = [];

function sock(cookie?: string): Sock {
  const s: Sock = connect(url, {
    path: `${BASE}/socket.io`,
    transports: ['websocket'],
    extraHeaders: cookie ? { Cookie: cookie } : undefined,
    forceNew: true,
  });
  sockets.push(s);
  return s;
}

/** Resolve with the next event payload matching `pred`. */
function waitFor<E extends 'game:state' | 'game:you' | 'host:state' | 'game:kicked'>(
  s: Sock,
  event: E,
  pred: (x: Parameters<ServerToClientEvents[E]>[0]) => boolean = () => true,
  ms = 3000,
): Promise<Parameters<ServerToClientEvents[E]>[0]> {
  return new Promise((resolve, reject) => {
    const seen: string[] = [];
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}; saw ${seen.join(" ")}`)), ms);
    const handler = (x: never) => {
      seen.push(String(JSON.stringify(x)).slice(0, 120));
      if (!pred(x)) return;
      clearTimeout(timer);
      s.off(event, handler as never);
      resolve(x);
    };
    s.on(event, handler as never);
  });
}

const opt = (id: string, correct: boolean) => ({ id, text: id, image: null, correct });
const q = (id: string, correct: string) => ({
  id,
  type: 'single' as const,
  prompt: `Question ${id}`,
  image: null,
  timeLimitSec: 20,
  points: 1000,
  speedBonus: true,
  explanation: '',
  options: [opt('a', correct === 'a'), opt('b', correct === 'b')],
});

async function makeQuiz(questions: unknown[], settings: Record<string, unknown> = {}): Promise<number> {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Live test' })).body.quiz;
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10, ...settings }, questions };
  assert.equal((await host.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);
  return quiz.id;
}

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

test('anonymous sockets cannot host', async () => {
  const s = sock();
  const r = await s.timeout(2000).emitWithAck('host:open', { quizId: 1 });
  assert.deepEqual(r, { ok: false, error: 'unauthorized' });
});

test('a quiz with issues cannot be opened', async () => {
  const bad = { ...q('x', 'a'), options: [opt('a', false), opt('b', false)] };
  const quizId = await makeQuiz([bad]);
  const r = await sock(host.cookie).timeout(2000).emitWithAck('host:open', { quizId });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error, 'quiz_not_ready');
  assert.deepEqual(!r.ok && r.issues, [{ question: 0, issues: [{ code: 'need_one_correct' }] }]);
});

test('full game over sockets', async () => {
  const quizId = await makeQuiz([q('q1', 'b'), q('q2', 'a')]);
  const h = sock(host.cookie);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId });
  assert.ok(opened.ok);
  const pin = opened.pin;
  assert.match(pin, /^\d{6}$/);

  // Three players join; names collide and get de-duplicated.
  const players = ['Ana', 'Ana', 'Bob'].map((name, i) => ({ s: sock(), name, clientId: `client-${i}-xxxx` }));
  const joined: { playerId: string }[] = [];
  const allJoined = waitFor(h, 'host:state', (s) => s.players.length === 3);
  for (const p of players) {
    const r = await p.s.timeout(2000).emitWithAck('player:join', { pin, name: p.name, clientId: p.clientId });
    assert.ok(r.ok, JSON.stringify(r));
    joined.push(r);
  }
  const hs = await allJoined;
  assert.deepEqual(hs.players.map((p) => p.name).sort(), ['Ana', 'Ana 2', 'Bob']);

  // Unknown PIN / bad input
  assert.deepEqual(await sock().timeout(2000).emitWithAck('player:join', { pin: '000000', name: 'X', clientId: 'client-zzzz' }), {
    ok: false,
    error: 'game_not_found',
  });
  assert.deepEqual(await sock().timeout(2000).emitWithAck('player:join', { pin, name: 'X', clientId: 'bad' }), { ok: false, error: 'bad_request' });

  // Start → open (readSeconds 0). Players get the question without correctness.
  const openState = waitFor(players[0].s, 'game:state', (s) => s.phase === 'open');
  const myOrder = waitFor(players[0].s, 'game:you', (y) => y.optionOrder !== null);
  assert.ok((await h.timeout(2000).emitWithAck('host:start')).ok);
  const st: PublicGameState = await openState;
  assert.equal(st.question?.prompt, 'Question q1');
  assert.equal(JSON.stringify(st).includes('correct'), false);
  assert.deepEqual([...(await myOrder).optionOrder!].sort(), ['a', 'b']);

  // Answers: Ana right, Ana 2 wrong, Bob right. Last answer closes the question.
  const reveal = waitFor(players[2].s, 'game:state', (s) => s.phase === 'reveal');
  const bobSelf = waitFor(players[2].s, 'game:you', (y) => y.lastResult?.questionIndex === 0);
  assert.ok((await players[0].s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'b' })).ok);
  assert.deepEqual(await players[0].s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'a' }), {
    ok: false,
    error: 'already_answered',
  });
  await players[1].s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'a' });
  await players[2].s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'b' });
  const rv = await reveal;
  assert.deepEqual(rv.reveal?.solution, { kind: 'choice', correct: ['b'] });
  assert.deepEqual(rv.reveal?.summary, { kind: 'choice', counts: { a: 1, b: 2 } });
  const me: PlayerSelf = await bobSelf;
  assert.equal(me.lastResult?.fraction, 1);
  assert.ok(me.score > 900 && me.score <= 1000, `fast answer scores near 1000, got ${me.score}`);

  // Kick "Ana 2": banned from rejoining.
  const kicked = waitFor(players[1].s, 'game:kicked');
  h.emit('host:kick', { playerId: joined[1].playerId });
  await kicked;
  assert.deepEqual(await players[1].s.timeout(2000).emitWithAck('player:rejoin', { pin, clientId: players[1].clientId }), {
    ok: false,
    error: 'kicked',
  });

  // Bob reconnects on a new socket and keeps his score.
  players[2].s.close();
  const bob2 = sock();
  const re = await bob2.timeout(2000).emitWithAck('player:rejoin', { pin, clientId: players[2].clientId });
  assert.ok(re.ok && re.playerId === joined[2].playerId);
  players[2].s = bob2;

  // Next question; nobody answers in time → host closes it early with Next.
  // (Listeners are attached before emitting: the state can arrive before the ack.)
  const q2Open = waitFor(h, 'host:state', (s) => s.phase === 'open' && s.questionIndex === 1);
  await h.timeout(2000).emitWithAck('host:next', {});
  await q2Open;
  const q2Reveal = waitFor(h, 'host:state', (s) => s.phase === 'reveal');
  await h.timeout(2000).emitWithAck('host:next', {});
  const hostReveal: HostGameState = await q2Reveal;
  assert.deepEqual(hostReveal.solution, { kind: 'choice', correct: ['a'] });

  // Last question → podium; results are saved.
  const podium = waitFor(players[0].s, 'game:state', (s) => s.phase === 'podium');
  await h.timeout(2000).emitWithAck('host:next', {});
  const pd = await podium;
  assert.equal(pd.leaderboard?.length, 2);
  const row = db.prepare('SELECT player_count FROM games WHERE pin = ?').get(pin) as { player_count: number };
  assert.equal(row.player_count, 2);
  const answers = db.prepare('SELECT COUNT(*) AS n FROM game_answers').get() as { n: number };
  assert.equal(answers.n, 2, "kicked player's answers go with them");

  // Health counts the game as live until it ends.
  const health = (await (await fetch(`${url}${BASE}/health`)).json()) as HealthResponse;
  assert.equal(health.liveGames, 0, 'podium games no longer block deploys');
});

test('another host cannot control the game', async () => {
  const quizId = await makeQuiz([q('z', 'a')]);
  const h = sock(host.cookie);
  const { pin } = (await h.timeout(2000).emitWithAck('host:open', { quizId })) as { pin: string };

  usersRepo(db).create({ email: 'other@example.com', displayName: 'Other', passwordHash: await hashPassword('password-123'), role: 'host', status: 'active' });
  const other = client(url);
  await other.call('POST', '/auth/login', { email: 'other@example.com', password: 'password-123' });
  const r = await sock(other.cookie).timeout(2000).emitWithAck('host:attach', { pin });
  assert.deepEqual(r, { ok: false, error: 'forbidden' });

  const health = (await (await fetch(`${url}${BASE}/health`)).json()) as HealthResponse;
  assert.equal(health.liveGames, 1, 'an open lobby counts as live');
});
