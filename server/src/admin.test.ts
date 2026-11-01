// Phase 6: admin settings (sign-up policy, limits), live-game admin, quiz
// restore/transfer, the audit log, and game reports with CSV export.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, HostGameState, ServerToClientEvents } from '../../shared/protocol';
import { DEFAULT_APP_SETTINGS } from '../../shared/schemas/settings';
import { hashPassword } from './auth/password';
import type { DB } from './db';
import { usersRepo } from './db/users';
import { BASE, client, startTestServer, type Client } from './testUtil';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;

let url = '';
let db: DB;
let close: () => void = () => {};
let admin: Client;
let host: Client;
let other: Client;
let otherId = 0;
const sockets: Sock[] = [];

function sock(cookie?: string): Sock {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: cookie ? { Cookie: cookie } : undefined, forceNew: true });
  sockets.push(s);
  return s;
}

async function login(email: string, password: string): Promise<Client> {
  const c = client(url);
  const r = await c.call('POST', '/auth/login', { email, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return c;
}

const opt = (id: string, text: string, correct: boolean) => ({ id, text, image: null, correct });
const single = (id: string, correct: 'a' | 'b') => ({
  id,
  type: 'single' as const,
  prompt: `Question ${id}`,
  image: null,
  timeLimitSec: 20,
  points: 1000,
  speedBonus: true,
  explanation: '',
  options: [opt('a', 'Alpha', correct === 'a'), opt('b', 'Beta', correct === 'b')],
});
const tf = { id: 'tf', type: 'true_false' as const, prompt: 'Sky is blue', image: null, timeLimitSec: 20, points: 1000, speedBonus: false, explanation: '', answer: true };

async function makeQuiz(c: Client, title: string, questions: unknown[]): Promise<number> {
  const quiz = (await c.call('POST', '/quizzes', { title })).body.quiz;
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 }, questions };
  assert.equal((await c.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);
  return quiz.id;
}

/** A host socket that keeps the latest host:state, with a helper to wait on it. */
async function openGame(c: Client, quizId: number) {
  const s = sock(c.cookie);
  let state: HostGameState | null = null;
  s.on('host:state', (x) => (state = x));
  const r = await s.timeout(2000).emitWithAck('host:open', { quizId });
  if (!r.ok) throw new Error(r.error);
  const until = async (pred: (x: HostGameState) => boolean) => {
    const t = Date.now() + 3000;
    while (!(state && pred(state))) {
      if (Date.now() > t) throw new Error(`timed out in phase ${state?.phase}`);
      await new Promise((res) => setTimeout(res, 10));
    }
    return state;
  };
  return { s, pin: r.pin, until };
}

async function joinPlayer(pin: string, name: string, i: number) {
  const s = sock();
  const r = await s.timeout(2000).emitWithAck('player:join', { pin, name, clientId: `admin-test-${i}-xxxx` });
  return { s, r };
}

const putSettings = (patch: Partial<typeof DEFAULT_APP_SETTINGS>) => admin.call('PUT', '/admin/settings', { ...DEFAULT_APP_SETTINGS, ...patch });
const auditOf = async (group?: string) => (await admin.call('GET', `/admin/audit${group ? `?group=${group}` : ''}`)).body.entries as any[];

before(async () => {
  ({ url, db, close } = await startTestServer());
  const users = usersRepo(db);
  const pw = await hashPassword('password-123');
  users.create({ email: 'admin@example.com', displayName: 'Admin', passwordHash: pw, role: 'admin', status: 'active' });
  users.create({ email: 'host@example.com', displayName: 'Host', passwordHash: pw, status: 'active' }).id;
  otherId = users.create({ email: 'other@example.com', displayName: 'Other', passwordHash: pw, status: 'active' }).id;
  admin = await login('admin@example.com', 'password-123');
  host = await login('host@example.com', 'password-123');
  other = await login('other@example.com', 'password-123');
});

after(() => {
  for (const s of sockets) s.close();
  close();
});

test('admin endpoints are admin-only', async () => {
  for (const [method, route] of [
    ['GET', '/admin/settings'],
    ['PUT', '/admin/settings'],
    ['GET', '/admin/audit'],
    ['GET', '/admin/quizzes'],
    ['GET', '/admin/games/live'],
  ]) {
    assert.equal((await host.call(method, route, method === 'PUT' ? DEFAULT_APP_SETTINGS : undefined)).status, 403, route);
  }
});

test('settings: defaults, validation, and the audit hides the invite code', async () => {
  assert.deepEqual((await admin.call('GET', '/admin/settings')).body.settings, DEFAULT_APP_SETTINGS);
  // Invite policy needs a code of 6+ characters.
  const bad = await putSettings({ signupPolicy: 'invite', inviteCode: 'abc' });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.issues, ['inviteCode']);
  assert.equal((await putSettings({ maxPlayersPerGame: 500 })).status, 400);

  const ok = await putSettings({ signupPolicy: 'invite', inviteCode: 'Secret-42' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.settings.signupPolicy, 'invite');
  const [entry] = await auditOf('settings');
  assert.equal(entry.action, 'settings.update');
  assert.equal(entry.actorName, 'Admin');
  assert.deepEqual(entry.detail, { signupPolicy: { from: 'approval', to: 'invite' }, inviteCode: 'changed' });
  assert.equal(JSON.stringify(await auditOf()).includes('Secret-42'), false);
  // Saving the same values again logs nothing.
  await putSettings({ signupPolicy: 'invite', inviteCode: 'Secret-42' });
  assert.equal((await auditOf('settings')).length, 1);
});

test('sign-up policy: invite code activates at once; closed refuses', async () => {
  await putSettings({ signupPolicy: 'invite', inviteCode: 'Secret-42' });
  assert.equal((await client(url).call('GET', '/auth/signup-policy')).body.policy, 'invite');
  const form = { email: 'invited@example.com', displayName: 'Invited', password: 'password-123' };
  assert.equal((await client(url).call('POST', '/auth/signup', form)).body.error, 'bad_invite');
  assert.equal((await client(url).call('POST', '/auth/signup', { ...form, inviteCode: 'nope' })).body.error, 'bad_invite');
  const r = await client(url).call('POST', '/auth/signup', { ...form, inviteCode: 'secret-42' });
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'active');
  await login(form.email, form.password);

  await putSettings({ signupPolicy: 'closed' });
  const closed = await client(url).call('POST', '/auth/signup', { ...form, email: 'late@example.com' });
  assert.equal(closed.status, 403);
  assert.equal(closed.body.error, 'signup_closed');

  // Back to approval: new accounts wait again.
  await putSettings({});
  assert.equal((await client(url).call('POST', '/auth/signup', { ...form, email: 'waits@example.com' })).body.status, 'pending');
});

test('settings: player cap and games per host apply to new games', async () => {
  await putSettings({ maxPlayersPerGame: 2, maxGamesPerHost: 1 });
  const quizId = await makeQuiz(host, 'Limits', [single('q1', 'a')]);
  const g = await openGame(host, quizId);
  assert.equal((await g.until((s) => s.phase === 'lobby')).maxPlayers, 2);
  assert.ok((await joinPlayer(g.pin, 'P1', 1)).r.ok);
  assert.ok((await joinPlayer(g.pin, 'P2', 2)).r.ok);
  assert.deepEqual((await joinPlayer(g.pin, 'P3', 3)).r, { ok: false, error: 'game_full' });
  await assert.rejects(openGame(host, quizId), /too_many_games/);
  g.s.emit('host:end');
  await putSettings({});
});

test('reports: a played game with stats, access control, CSV and deletion', async () => {
  const quizId = await makeQuiz(host, 'Report quiz', [single('q1', 'b'), tf]);
  const g = await openGame(host, quizId);
  const ana = await joinPlayer(g.pin, 'Ana', 10);
  const evil = await joinPlayer(g.pin, '=HYPERLINK("x")', 11);
  await g.until((s) => s.players.length === 2);

  assert.ok((await g.s.timeout(2000).emitWithAck('host:start')).ok);
  await g.until((s) => s.phase === 'open');
  assert.ok((await ana.s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'b' })).ok);
  assert.ok((await evil.s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'a' })).ok);
  await g.until((s) => s.phase === 'reveal');
  await g.s.timeout(2000).emitWithAck('host:next', {});
  await g.until((s) => s.phase === 'open' && s.questionIndex === 1);
  assert.ok((await ana.s.timeout(2000).emitWithAck('player:answer', { questionIndex: 1, answer: true })).ok);
  await g.s.timeout(2000).emitWithAck('host:next', {}); // close early: only Ana answered
  await g.until((s) => s.phase === 'reveal');
  await g.s.timeout(2000).emitWithAck('host:next', {});
  await g.until((s) => s.phase === 'podium');

  const list = (await host.call('GET', '/games')).body.games;
  const game = list.find((x: any) => x.quizId === quizId);
  assert.ok(game, 'game is listed');
  assert.equal(game.title, 'Report quiz');
  assert.equal(game.playerCount, 2);
  assert.equal(game.questionCount, 2);
  assert.equal(game.questionsPlayed, 2);
  assert.equal(game.hostName, 'Host');

  const { report } = (await host.call('GET', `/games/${game.id}`)).body;
  assert.deepEqual(
    report.players.map((p: any) => [p.rank, p.name, p.correctCount, p.answered]),
    [
      [1, 'Ana', 2, 2],
      [2, '=HYPERLINK("x")', 0, 1],
    ],
  );
  const [q1, q2] = report.questions;
  assert.deepEqual([q1.answered, q1.correct, q1.played], [2, 1, true]);
  assert.deepEqual(q1.question.options.map((o: any) => [o.id, o.text]), [
    ['a', 'Alpha'],
    ['b', 'Beta'],
  ]);
  assert.deepEqual([q1.solution, q1.summary], [
    { kind: 'choice', correct: ['b'] },
    { kind: 'choice', counts: { a: 1, b: 1 } },
  ]);
  assert.deepEqual([q2.solution, q2.summary], [
    { kind: 'choice', correct: ['true'] },
    { kind: 'choice', counts: { true: 1, false: 0 } },
  ]);
  assert.equal(q2.avgPoints, 1000); // no speed bonus on the true/false question

  // Only the host and admins can see it.
  assert.equal((await other.call('GET', `/games/${game.id}`)).status, 404);
  assert.equal((await other.call('GET', `/games/${game.id}/csv`)).status, 404);
  assert.equal((await other.call('GET', '/games')).body.games.length, 0);
  assert.equal((await other.call('GET', '/games?scope=all')).body.games.length, 0);
  assert.ok((await admin.call('GET', '/games?scope=all')).body.games.some((x: any) => x.id === game.id));
  assert.equal((await admin.call('GET', `/games/${game.id}`)).status, 200);

  // CSV: BOM, separator and headers per language, formula-looking names defused.
  const res = await fetch(`${url}${BASE}/api/games/${game.id}/csv?kind=players&sep=semicolon&lang=es`, { headers: { Cookie: host.cookie! } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /^text\/csv/);
  assert.match(res.headers.get('content-disposition')!, /attachment; filename="daerosquiz-report-quiz-\d{4}-\d\d-\d\d-players\.csv"/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM, so Excel reads UTF-8
  const lines = bytes.subarray(3).toString('utf8').trimEnd().split('\r\n');
  assert.equal(lines[0], 'Puesto;Jugador;Puntos;Aciertos;Respondidas;Tiempo medio (ms)');
  assert.match(lines[1], /^1;Ana;\d+;2;2;\d+$/);
  assert.match(lines[2], /^2;"'=HYPERLINK\(""x""\)";0;0;1;\d+$/);

  const answers = await (await fetch(`${url}${BASE}/api/games/${game.id}/csv?kind=answers`, { headers: { Cookie: host.cookie! } })).text();
  const rows = answers.trimEnd().split('\r\n'); // text() drops the BOM
  assert.equal(rows[0], 'Rank,Player,#,Question,Answer,Result,Points,Time (ms)');
  assert.equal(rows.length, 4);
  assert.match(rows[1], /^1,Ana,1,Question q1,Beta,correct,\d+,\d+$/);
  assert.match(rows[2], /^1,Ana,2,Sky is blue,True,correct,1000,\d+$/);

  const questions = await (await fetch(`${url}${BASE}/api/games/${game.id}/csv?kind=questions`, { headers: { Cookie: host.cookie! } })).text();
  assert.match(questions.split('\r\n')[1], /^1,Question q1,single,1000,2,1,0,50,\d+,\d+$/);

  // Deleting: others can't; the host can, and it's audited.
  assert.equal((await other.call('DELETE', `/games/${game.id}`)).status, 404);
  assert.equal((await host.call('DELETE', `/games/${game.id}`)).status, 200);
  assert.equal((await host.call('GET', `/games/${game.id}`)).status, 404);
  const [del] = await auditOf('game');
  assert.equal(del.action, 'game.delete');
  assert.equal(del.actorName, 'Host');
  assert.equal(del.detail.title, 'Report quiz');
});

test('a game ended mid-question drops the unrevealed answers', async () => {
  const quizId = await makeQuiz(host, 'Ended mid-question', [single('q1', 'a')]);
  const g = await openGame(host, quizId);
  const a = await joinPlayer(g.pin, 'A', 30);
  await joinPlayer(g.pin, 'B', 31);
  await g.until((s) => s.players.length === 2);
  await g.s.timeout(2000).emitWithAck('host:start');
  await g.until((s) => s.phase === 'open');
  assert.ok((await a.s.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: 'a' })).ok);
  g.s.emit('host:end');
  await g.until((s) => s.phase === 'ended');
  const game = (await host.call('GET', '/games')).body.games.find((x: any) => x.quizId === quizId);
  assert.equal(game.questionsPlayed, 0);
  const { report } = (await host.call('GET', `/games/${game.id}`)).body;
  assert.deepEqual([report.questions[0].played, report.questions[0].answered], [false, 0]);
});

test('admin live games: list and end another host’s game', async () => {
  const quizId = await makeQuiz(host, 'Live admin', [single('q1', 'a')]);
  const g = await openGame(host, quizId);
  await joinPlayer(g.pin, 'Watcher', 40);
  await g.until((s) => s.players.length === 1);
  const live = (await admin.call('GET', '/admin/games/live')).body.games.find((x: any) => x.pin === g.pin);
  assert.deepEqual(
    { title: live.title, hostName: live.hostName, phase: live.phase, players: live.players, connected: live.connected, questionCount: live.questionCount },
    { title: 'Live admin', hostName: 'Host', phase: 'lobby', players: 1, connected: 1, questionCount: 1 },
  );
  assert.equal((await admin.call('POST', '/admin/games/000000/end')).status, 404);
  assert.equal((await admin.call('POST', `/admin/games/${g.pin}/end`)).status, 200);
  // Ended from the lobby: nothing to keep, so it's gone.
  assert.equal((await admin.call('GET', '/admin/games/live')).body.games.some((x: any) => x.pin === g.pin), false);
  const [entry] = await auditOf('game');
  assert.equal(entry.action, 'game.end');
  assert.equal(entry.targetLabel, 'Live admin');
  assert.equal(entry.detail.pin, g.pin);
});

test('admin quizzes: deleted list, restore, transfer, and edits are audited once', async () => {
  const quizId = await makeQuiz(host, 'Restore me', [single('q1', 'a')]);
  assert.equal((await host.call('DELETE', `/quizzes/${quizId}`)).status, 200);
  const deleted = (await admin.call('GET', '/admin/quizzes?deleted=1')).body.quizzes;
  const row = deleted.find((q: any) => q.id === quizId);
  assert.ok(row?.deletedAt, 'listed as deleted');
  assert.equal((await admin.call('GET', '/admin/quizzes')).body.quizzes.some((q: any) => q.id === quizId), false);

  assert.equal((await admin.call('POST', `/admin/quizzes/${quizId}/restore`)).status, 200);
  assert.ok((await host.call('GET', '/quizzes')).body.quizzes.some((q: any) => q.id === quizId));

  // Transfer: only to an active account.
  const pending = usersRepo(db).create({ email: 'pend@example.com', displayName: 'Pend', passwordHash: 'x' });
  assert.equal((await admin.call('POST', `/admin/quizzes/${quizId}/owner`, { ownerId: pending.id })).status, 400);
  assert.equal((await admin.call('POST', `/admin/quizzes/${quizId}/owner`, { ownerId: otherId })).status, 200);
  assert.equal((await other.call('GET', `/quizzes/${quizId}`)).body.quiz.canEdit, true);
  assert.equal((await host.call('GET', `/quizzes/${quizId}`)).body.quiz.canEdit, false);

  // An admin's autosaves on someone's quiz: one audit row, not one per save.
  const { quiz } = (await admin.call('GET', `/quizzes/${quizId}`)).body;
  let revision = quiz.revision;
  for (const title of ['Edited 1', 'Edited 2']) {
    const r = await admin.call('PUT', `/quizzes/${quizId}`, { doc: { ...quiz.doc, title }, revision });
    revision = r.body.revision;
  }
  const quizLog = (await auditOf('quiz')).filter((e) => e.targetId === quizId).map((e) => e.action);
  assert.deepEqual(quizLog, ['quiz.edit', 'quiz.transfer', 'quiz.restore', 'quiz.delete']);
  const transfer = (await auditOf('quiz')).find((e) => e.action === 'quiz.transfer');
  assert.deepEqual(transfer.detail, { from: 'Host', to: 'Other' });
  assert.equal(transfer.targetLabel, 'Edited 2');
});

test('audit log: user actions, filters and paging', async () => {
  const users = (await admin.call('GET', '/admin/users?q=pend')).body.users;
  assert.deepEqual(users.map((u: any) => u.email), ['pend@example.com']);
  await admin.call('POST', `/admin/users/${users[0].id}/status`, { status: 'active' });
  const [approve] = await auditOf('user');
  assert.equal(approve.action, 'user.approve');
  assert.equal(approve.targetLabel, 'Pend');
  assert.ok((await auditOf('user')).every((e) => e.action.startsWith('user.')));

  const first = (await admin.call('GET', '/admin/audit')).body;
  assert.equal(first.more, false);
  const older = (await admin.call('GET', `/admin/audit?before=${first.entries[1].id}`)).body.entries;
  assert.equal(older[0].id, first.entries[2].id);
});
