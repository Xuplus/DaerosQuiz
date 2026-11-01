// Phase 7 (launch): the player-name blocklist, host rename, deleting your own
// account, and forgetting player names after the retention period.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { isNameAllowed } from '../../shared/names';
import type { ClientToServerEvents, HostGameState, PlayerSelf, ServerToClientEvents } from '../../shared/protocol';
import { DEFAULT_APP_SETTINGS } from '../../shared/schemas/settings';
import { hashPassword } from './auth/password';
import type { DB } from './db';
import { purgePlayerNames } from './db/retention';
import { audit, usersRepo } from './db/users';
import { BASE, client, startTestServer, type Client } from './testUtil';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;

let url = '';
let db: DB;
let close: () => void = () => {};
let admin: Client;
let host: Client;
let hostId = 0;
let otherId = 0;
const sockets: Sock[] = [];
const PW = 'password-123';
const DAY = 24 * 60 * 60 * 1000;

function sock(cookie?: string): Sock {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: cookie ? { Cookie: cookie } : undefined, forceNew: true });
  sockets.push(s);
  return s;
}

async function login(email: string, password = PW): Promise<Client> {
  const c = client(url);
  const r = await c.call('POST', '/auth/login', { email, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return c;
}

const tf = { id: 'tf', type: 'true_false' as const, prompt: 'Sky is blue', image: null, timeLimitSec: 20, points: 1000, speedBonus: false, explanation: '', answer: true };

async function makeQuiz(c: Client, title: string): Promise<number> {
  const quiz = (await c.call('POST', '/quizzes', { title })).body.quiz;
  const doc = { ...quiz.doc, questions: [tf] };
  assert.equal((await c.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);
  return quiz.id;
}

/** A host socket that keeps the latest host:state, with a helper to wait on it. */
async function hostSocket(c: Client, open: { quizId: number } | { pin: string }) {
  const s = sock(c.cookie);
  let state: HostGameState | null = null;
  s.on('host:state', (x) => (state = x));
  let pin: string;
  if ('quizId' in open) {
    const r = await s.timeout(2000).emitWithAck('host:open', open);
    if (!r.ok) throw new Error(r.error);
    pin = r.pin;
  } else {
    const r = await s.timeout(2000).emitWithAck('host:attach', open);
    if (!r.ok) throw new Error(r.error);
    pin = open.pin;
  }
  const until = async (pred: (x: HostGameState) => boolean) => {
    const t = Date.now() + 3000;
    while (!(state && pred(state))) {
      if (Date.now() > t) throw new Error(`timed out in phase ${state?.phase}`);
      await new Promise((res) => setTimeout(res, 10));
    }
    return state;
  };
  return { s, pin, until };
}

before(async () => {
  ({ url, db, close } = await startTestServer());
  const users = usersRepo(db);
  const pw = await hashPassword(PW);
  users.create({ email: 'admin@example.com', displayName: 'Admin', passwordHash: pw, role: 'admin', status: 'active' });
  hostId = users.create({ email: 'host@example.com', displayName: 'Host', passwordHash: pw, status: 'active' }).id;
  otherId = users.create({ email: 'other@example.com', displayName: 'Other', passwordHash: pw, status: 'active' }).id;
  admin = await login('admin@example.com');
  host = await login('host@example.com');
});

after(() => {
  for (const s of sockets) s.close();
  close();
});

test('name blocklist: catches disguises, leaves real names alone', () => {
  for (const name of ['puta', 'P U T A', 'p.u.t.a', 'Puuuuta', 'PUT4', 'hijo de puta', 'fuck you', 'FuCk', 'f.u.c.k', 'sh1t', 'Gilipollas', 'gilipolllllas', 'Mierda', 'nazi', 'Coño', 'joder', 'C@br0n']) {
    assert.equal(isNameAllowed(name), false, name);
  }
  for (const name of ['Ana', 'Pola', 'Computadora', 'Analía', 'Dickens', 'Hancock', 'Penélope', 'Constanza', 'Torpedo', 'Mamadou', 'Sussex', 'Sofía 2', 'Ñoño', 'Jose']) {
    assert.equal(isNameAllowed(name), true, name);
  }
});

test('players with blocked names cannot join; the host (and an admin) can rename', async () => {
  const quizId = await makeQuiz(host, 'Names');
  const { s, pin, until } = await hostSocket(host, { quizId });
  const join = (name: string, i: number) => {
    const p = sock();
    let me: PlayerSelf | null = null;
    p.on('game:you', (x) => (me = x));
    return { p, me: () => me, r: p.timeout(2000).emitWithAck('player:join', { pin, name, clientId: `launch-test-${i}-xxxx` }) };
  };
  const bad = join('P.U.T.A', 1);
  assert.deepEqual(await bad.r, { ok: false, error: 'name_not_allowed' });
  const ana = join('Ana', 2);
  const bea = join('Bea', 3);
  assert.equal((await ana.r).ok, true);
  assert.equal((await bea.r).ok, true);
  const st = await until((x) => x.players.length === 2);
  const id = (name: string) => st.players.find((p) => p.name === name)!.id;

  // Names stay unique (case-insensitively); the player's own screen follows.
  assert.deepEqual(await s.timeout(2000).emitWithAck('host:rename', { playerId: id('Bea'), name: 'ana' }), { ok: true });
  await until((x) => x.players.some((p) => p.name === 'ana 2'));
  const t = Date.now() + 2000;
  while (bea.me()?.name !== 'ana 2' && Date.now() < t) await new Promise((res) => setTimeout(res, 10));
  assert.equal(bea.me()?.name, 'ana 2');
  // Renaming to your own name isn't a clash; empty names are refused.
  assert.deepEqual(await s.timeout(2000).emitWithAck('host:rename', { playerId: id('Ana'), name: 'Ana' }), { ok: true });
  assert.deepEqual(await s.timeout(2000).emitWithAck('host:rename', { playerId: id('Ana'), name: '   ' }), { ok: false, error: 'bad_request' });
  // The host decides: no blocklist on rename.
  assert.equal((await until((x) => x.players.some((p) => p.name === 'Ana'))).players.length, 2);

  // An admin renaming in someone else's game is audited; the host's own renames aren't.
  const adm = await hostSocket(admin, { pin });
  assert.deepEqual(await adm.s.timeout(2000).emitWithAck('host:rename', { playerId: id('Ana'), name: 'Ana B' }), { ok: true });
  const entries = (await admin.call('GET', '/admin/audit?group=game')).body.entries as any[];
  assert.equal(entries.filter((e) => e.action === 'game.rename').length, 1);
  assert.deepEqual(
    { player: entries[0].detail.player, to: entries[0].detail.to },
    { player: 'Ana', to: 'Ana B' },
  );
  s.emit('host:end');
});

test('player names are forgotten after the retention period', async () => {
  const now = Date.now();
  const doc = { title: 'Old', description: '', language: 'en', settings: {}, questions: [] };
  const addGame = (endedAt: number) => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO games (quiz_id, host_id, pin, title, quiz_snapshot_json, started_at, ended_at, player_count, questions_played)
           VALUES (NULL, ?, '123456', 'Old game', ?, ?, ?, 1, 0)`,
        )
        .run(hostId, JSON.stringify(doc), endedAt - 60_000, endedAt).lastInsertRowid,
    );
    db.prepare(`INSERT INTO game_players (game_id, player_key, name, final_score, final_rank, correct_count) VALUES (?, 'p1', 'Lucía', 500, 1, 1)`).run(id);
    return id;
  };
  const oldGame = addGame(now - 100 * DAY);
  const newGame = addGame(now - 10 * DAY);
  audit(db, 1, 'game.kick', { type: 'quiz', id: 1 }, { pin: '123456', player: 'Lucía' });
  db.prepare(`UPDATE audit_log SET at = ? WHERE action = 'game.kick'`).run(now - 100 * DAY);

  assert.deepEqual(purgePlayerNames(db, 0, now), { players: 0, audit: 0 }); // 0 = keep
  assert.deepEqual(purgePlayerNames(db, 90, now), { players: 1, audit: 1 });
  assert.deepEqual(purgePlayerNames(db, 90, now), { players: 0, audit: 0 }); // idempotent

  const names = (id: number) => (db.prepare('SELECT name FROM game_players WHERE game_id = ?').all(id) as { name: string }[]).map((r) => r.name);
  assert.deepEqual(names(oldGame), ['']);
  assert.deepEqual(names(newGame), ['Lucía']);
  const kick = db.prepare(`SELECT detail_json FROM audit_log WHERE action = 'game.kick'`).get() as { detail_json: string };
  assert.deepEqual(JSON.parse(kick.detail_json), { pin: '123456' });

  // Scores stay; the CSV shows a placeholder for the name.
  const report = (await host.call('GET', `/games/${oldGame}`)).body.report;
  assert.deepEqual(report.players.map((p: any) => [p.name, p.score]), [['', 500]]);
  const res = await fetch(`${url}${BASE}/api/games/${oldGame}/csv?kind=players&lang=es&sep=semicolon`, { headers: { Cookie: host.cookie! } });
  assert.match(await res.text(), /\r\n1;Jugador 1;500;/);

  // The setting is validated, and public for the privacy page.
  assert.equal((await admin.call('PUT', '/admin/settings', { ...DEFAULT_APP_SETTINGS, nameRetentionDays: -1 })).status, 400);
  assert.equal((await admin.call('PUT', '/admin/settings', { ...DEFAULT_APP_SETTINGS, nameRetentionDays: 30 })).status, 200);
  assert.equal((await client(url).call('GET', '/auth/signup-policy')).body.nameRetentionDays, 30);
});

test('deleting your own account', async () => {
  const users = usersRepo(db);
  const leaverId = users.create({ email: 'leaver@example.com', displayName: 'Leaver', passwordHash: await hashPassword(PW), status: 'active' }).id;
  const leaver = await login('leaver@example.com');
  const quizId = await makeQuiz(leaver, 'Mine');
  // Two images: one also used in another host's quiz (moves to them), one only mine (deleted).
  const shared = 'a'.repeat(32);
  const mine = 'b'.repeat(32);
  for (const id of [shared, mine]) db.prepare(`INSERT INTO media (id, ext, owner_id, bytes, created_at) VALUES (?, 'webp', ?, 10, 0)`).run(id, leaverId);
  const otherQuiz = Number(
    db.prepare(`INSERT INTO quizzes (owner_id, title, settings_json, created_at, updated_at) VALUES (?, 'Copy', '{}', 0, 0)`).run(otherId).lastInsertRowid,
  );
  db.prepare(`INSERT INTO questions (quiz_id, id, position, type, schema_version, data_json) VALUES (?, 'q', 0, 'true_false', 1, ?)`).run(
    otherQuiz,
    JSON.stringify({ image: `${shared}.webp` }),
  );
  // A live game I'm hosting ends with the account.
  const { pin } = await hostSocket(leaver, { quizId });

  assert.deepEqual((await leaver.call('DELETE', '/auth/account', { password: 'wrong-password' })).body, { ok: false, error: 'wrong_password' });
  // The only admin can't leave the site without an admin.
  assert.deepEqual((await admin.call('DELETE', '/auth/account', { password: PW })).body, { ok: false, error: 'last_admin' });

  const r = await leaver.call('DELETE', '/auth/account', { password: PW });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await leaver.call('GET', '/auth/me')).status, 401);
  assert.equal((await client(url).call('POST', '/auth/login', { email: 'leaver@example.com', password: PW })).status, 401);
  assert.equal(users.findById(leaverId), undefined);
  assert.equal(db.prepare('SELECT 1 FROM quizzes WHERE owner_id = ?').get(leaverId), undefined);
  assert.deepEqual(db.prepare('SELECT id, owner_id FROM media WHERE id IN (?, ?)').all(shared, mine), [{ id: shared, owner_id: otherId }]);
  const live = (await admin.call('GET', '/admin/games/live')).body.games as any[];
  assert.equal(live.find((g) => g.pin === pin)?.phase ?? 'ended', 'ended');
  const [entry] = (await admin.call('GET', '/admin/audit?group=user')).body.entries as any[];
  assert.equal(entry.action, 'user.delete_self');
  assert.equal(entry.targetId, leaverId);
});
