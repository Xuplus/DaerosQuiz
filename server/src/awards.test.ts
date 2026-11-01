// Phase 9: end-of-game awards (who wins, how they're picked and shown), the
// personal card, the admin Awards page and awards in reports.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { AWARDS, defaultStyle, type AwardStyle } from '../../shared/awards';
import type { ClientToServerEvents, HostGameState, ServerToClientEvents } from '../../shared/protocol';
import type { Question } from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import type { DB } from './db';
import { awardsRepo } from './db/awards';
import { mediaRepo } from './db/media';
import { deleteAccount, usersRepo } from './db/users';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { createGame, join, next, start, submitAnswer, type LiveGame, type LivePlayer } from './live/engine';
import { publicView, selfView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const tf = (i: number, points = 1000): Question => ({ id: `t${i}`, type: 'true_false', prompt: 'x', image: null, timeLimitSec: 10, points, speedBonus: false, explanation: '', answer: true });

function game(questions: Question[], awards?: AwardStyle[]): LiveGame {
  const doc: QuizDoc = { title: 'Awards', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 0, leaderboardEvery: 10 }, questions };
  return createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0, awards });
}

function players(g: LiveGame, names: string[]): LivePlayer[] {
  return names.map((name) => {
    const r = join(g, { clientId: `client-${name}`, name, now: 0 });
    assert.ok(r.ok);
    return r.player;
  });
}

/** Play every question: each player answers `plan(question)` after `ms` (null = no answer), then go to the podium. */
function play(g: LiveGame, plan: (q: number) => [LivePlayer, boolean, number][]) {
  let opened = 0;
  start(g, opened);
  for (let q = 0; q < g.doc.questions.length; q++) {
    for (const [p, answer, ms] of plan(q)) assert.ok(submitAnswer(g, p.id, q, answer, opened + ms).ok);
    if (g.phase === 'open') next(g, opened + 11_000); // somebody didn't answer: close it
    assert.equal(g.phase, 'reveal');
    next(g, (opened += 12_000));
  }
  assert.equal(g.phase, 'podium');
}

test('awards: the starred ones always, the rest spread around, at most 6, in catalog order', () => {
  const g = game(Array.from({ length: 6 }, (_, i) => tf(i)));
  const [ana, bob, cy, dee] = players(g, ['Ana', 'Bob', 'Cy', 'Dee']);
  // Ana: always right in 0.5 s. Bob: always right in 9 s. Cy: always wrong in 1 s. Dee: right every other question, 5 s.
  play(g, (q) => [
    [ana, true, 500],
    [bob, true, 9000],
    [cy, false, 1000],
    [dee, q % 2 === 0, 5000],
  ]);
  const got = g.awards.map((a) => [a.id, g.players.get(a.playerId)!.name, a.value]);
  assert.deepEqual(got, [
    ['speed_demon', 'Ana', 500],
    ['best_thinker', 'Bob', 9000],
    ['quick_draw', 'Ana', 500],
    ['cold_streak', 'Cy', 6],
    ['on_fire', 'Ana', 6], // Bob has 6 too: ties go to the faster player
    ['perfectionist', 'Dee', 50], // Ana and Bob are flawless (its own award), Dee got the one free slot
  ]);
  assert.equal(g.awards[0].unit, 'avg_sec');
  assert.deepEqual(g.awards[0].name, { en: 'Speed demon', es: 'Rayo veloz' });
  // Ranks after every question, for the rank-based awards.
  assert.deepEqual(dee.ranks, [2, 3, 3, 3, 3, 3]);
});

test('awards: rank-based and teasing ones, admin switches, warm-ups and late joiners', () => {
  const styles = AWARDS.map(defaultStyle).map((s) => ({ ...s, enabled: ['comeback_kid', 'ghost', 'wooden_spoon', 'never_gave_up', 'trigger_happy'].includes(s.id) }));
  styles.find((s) => s.id === 'ghost')!.name.en = 'Casper';
  // A 0-point warm-up first: it counts for nothing.
  const g = game([tf(0, 0), ...Array.from({ length: 6 }, (_, i) => tf(i + 1))], styles);
  const ps = players(g, ['A', 'B', 'C', 'D', 'E', 'F']);
  const [a, b, c, d, e, f] = ps;
  play(g, (q) => {
    if (q === 0) return ps.map((p) => [p, true, 100] as [LivePlayer, boolean, number]);
    // A starts strong then fades; F is last but answers everything; E answers nothing (connected).
    const out: [LivePlayer, boolean, number][] = [
      [a, q <= 2, 1000],
      [b, true, 3000],
      [c, q >= 3, 1500],
      [d, q % 2 === 1, 4000],
      [f, false, 1500],
    ];
    return out;
  });
  const won = new Map(g.awards.map((x) => [x.id, [g.players.get(x.playerId)!.name, x.value]]));
  assert.deepEqual(won.get('ghost'), ['E', 6], 'never answered while connected (warm-up not counted)');
  assert.equal(g.awards.find((x) => x.id === 'ghost')!.name.en, 'Casper', "the admin's name");
  assert.deepEqual(won.get('wooden_spoon'), ['F', 0]);
  assert.deepEqual(won.get('trigger_happy'), ['F', 6]);
  assert.equal(won.has('never_gave_up'), true);
  assert.equal(won.has('speed_demon'), false, 'switched off');
  assert.equal(e.idle, 6);
  assert.ok(c.ranks.length === 7 && c.ranks.every((r) => r !== null));
});

test('awards: none with a single player; late joiners only count from when they joined', () => {
  const solo = game([tf(0), tf(1), tf(2)]);
  const [ana] = players(solo, ['Ana']);
  play(solo, () => [[ana, true, 500]]);
  assert.deepEqual(solo.awards, []);
  next(solo, 99_000);
  assert.equal(solo.phase, 'ended', 'no awards → straight from the podium to the end');

  const g = game([tf(0), tf(1), tf(2), tf(3)]);
  const [x, y] = players(g, ['X', 'Y']);
  let late: LivePlayer | undefined;
  play(g, (q) => {
    if (q === 1) late = players(g, ['Late'])[0]; // joins during question 2
    return [[x, true, 1000], [y, q === 0, 2000], ...(late && q >= 2 ? [[late, true, 300] as [LivePlayer, boolean, number]] : [])];
  });
  assert.deepEqual(late!.ranks.slice(0, 1), [null]);
  const card = selfView(g, late!).card!;
  assert.deepEqual([card.correct, card.questions, card.bestStreak, card.fastestMs], [2, 3, 2, 300], 'counted from question 2 (missed it: joined while open)');
});

test('awards are revealed one by one; the personal card arrives at the podium; checkpoints keep them', () => {
  const g = game([tf(0), tf(1), tf(2)]);
  const [ana, bob] = players(g, ['Ana', 'Bob']);
  play(g, () => [
    [ana, true, 800],
    [bob, false, 3000],
  ]);
  const n = g.awards.length;
  assert.ok(n >= 3);
  assert.equal(publicView(g, 0).awards, null, 'nothing shown on the podium yet');
  assert.equal(publicView(g, 0).awardCount, n);
  assert.deepEqual(selfView(g, ana).card, { correct: 3, questions: 3, bestStreak: 3, fastestMs: 800, avgMs: 800 });

  next(g, 50_000);
  assert.deepEqual([g.phase, g.awardIndex], ['awards', 0]);
  const first = publicView(g, 0).awards!;
  assert.equal(first.length, 1);
  assert.equal(first[0].winner, g.players.get(first[0].playerId)!.name);
  next(g, 51_000);
  assert.equal(publicView(g, 0).awards!.length, 2);
  assert.equal(publicView(g, 0).reactions, true, 'reactions allowed during awards');

  const back = fromSnapshot(toSnapshot(g))!;
  assert.deepEqual([back.phase, back.awardIndex, back.awards.length], ['awards', 1, n]);
  assert.deepEqual(back.players.get(ana.id)!.ranks, [1, 1, 1]);

  const old = JSON.parse(toSnapshot(g));
  delete old.awards;
  delete old.awardIndex;
  delete old.awardStyles;
  for (const p of old.players) {
    delete p.ranks;
    delete p.idle;
  }
  const restored = fromSnapshot(JSON.stringify(old))!;
  assert.deepEqual([restored.awards, restored.awardIndex, restored.players.get(ana.id)!.idle], [[], -1, 0]);
  assert.ok(restored.awardStyles.length > 0);

  for (let i = 1; i < n; i++) next(g, 52_000 + i);
  assert.equal(g.phase, 'ended');
  assert.equal(publicView(g, 0).awards!.length, n, 'all of them once ended');
});

// ------------------------------------------------------- admin and reports

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
let url = '';
let db: DB;
let close: () => void = () => {};
let admin: Client;
const sockets: Sock[] = [];

function sock(cookie?: string): Sock {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: cookie ? { Cookie: cookie } : undefined, forceNew: true });
  sockets.push(s);
  return s;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const edit = (s: AwardStyle, patch: Partial<AwardStyle>) => {
  const { enabled, emoji, image, name, description } = { ...s, ...patch };
  return { enabled, emoji, image, name, description };
};

before(async () => {
  ({ url, db, close } = await startTestServer());
  usersRepo(db).create({ email: 'admin@example.com', displayName: 'Admin', passwordHash: await hashPassword('password-123'), role: 'admin', status: 'active' });
  admin = client(url);
  await admin.call('POST', '/auth/login', { email: 'admin@example.com', password: 'password-123' });
});

after(() => {
  for (const s of sockets) s.close();
  close();
});

test('admin Awards page: rename, switch off, reset; new games use it and reports show the awards', async () => {
  const list = await admin.call('GET', '/admin/awards');
  assert.equal(list.status, 200);
  assert.equal(list.body.awards.length, AWARDS.length);
  const style = (id: string) => (list.body.awards as AwardStyle[]).find((s) => s.id === id)!;
  assert.equal(style('ghost').enabled, false, 'off by default');

  assert.equal((await admin.call('PUT', '/admin/awards/nope', edit(style('on_fire'), {}))).status, 404);
  assert.equal((await admin.call('PUT', '/admin/awards/on_fire', edit(style('on_fire'), { image: `${'0'.repeat(32)}.png` }))).status, 400, 'unknown image');
  const renamed = await admin.call('PUT', '/admin/awards/on_fire', edit(style('on_fire'), { name: { en: 'Hot hands', es: '' }, emoji: '🙌' }));
  assert.equal(renamed.status, 200);
  const onFire = (renamed.body.awards as AwardStyle[]).find((s) => s.id === 'on_fire')!;
  assert.deepEqual([onFire.name, onFire.emoji], [{ en: 'Hot hands', es: 'En racha' }, '🙌'], 'an empty field keeps the default');
  assert.equal((await admin.call('PUT', '/admin/awards/speed_demon', edit(style('speed_demon'), { enabled: false }))).status, 200);
  assert.equal((await admin.call('PUT', '/admin/awards/quick_draw', edit(style('quick_draw'), { name: { en: 'Zap', es: 'Zas' } }))).status, 200);
  const reset = await admin.call('DELETE', '/admin/awards/quick_draw');
  assert.equal((reset.body.awards as AwardStyle[]).find((s) => s.id === 'quick_draw')!.name.en, 'Quick draw');
  const audit = await admin.call('GET', '/admin/audit?group=settings');
  assert.deepEqual(audit.body.entries.map((e: { action: string }) => e.action).slice(0, 2), ['settings.award_reset', 'settings.award']);

  // A game after the changes: 3 questions, P0 always right and fast, P1 always wrong.
  const quiz = (await admin.call('POST', '/quizzes', { title: 'Awards' })).body.quiz;
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 }, questions: [tf(0), tf(1), tf(2)] };
  assert.equal((await admin.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);
  const h = sock(admin.cookie);
  let hs: HostGameState | null = null;
  h.on('host:state', (s) => (hs = s));
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const ps = [sock(), sock()];
  for (const [i, p] of ps.entries()) assert.ok((await p.timeout(2000).emitWithAck('player:join', { pin: opened.pin, name: `P${i}`, clientId: `client-award-${i}` })).ok);
  await h.timeout(2000).emitWithAck('host:start');
  for (let q = 0; q < 3; q++) {
    await sleep(50);
    assert.ok((await ps[0].timeout(2000).emitWithAck('player:answer', { questionIndex: q, answer: true })).ok);
    assert.ok((await ps[1].timeout(2000).emitWithAck('player:answer', { questionIndex: q, answer: false })).ok);
    await h.timeout(2000).emitWithAck('host:next', {}); // reveal → next question, or the podium
  }
  await sleep(100);
  assert.equal(hs!.phase, 'podium');
  const count = hs!.awardCount;
  assert.ok(count >= 2);
  for (let i = 0; i < count; i++) await h.timeout(2000).emitWithAck('host:next', {});
  await sleep(100);
  assert.equal(hs!.phase, 'awards');
  const shown = hs!.awards!;
  assert.equal(shown.length, count);
  assert.equal(shown.some((a) => a.id === 'speed_demon'), false, 'switched off');
  const hot = shown.find((a) => a.id === 'on_fire')!;
  assert.deepEqual([hot.name.en, hot.emoji, hot.winner, hot.value], ['Hot hands', '🙌', 'P0', 3]);

  const games = await admin.call('GET', '/games?scope=all');
  const report = await admin.call('GET', `/games/${games.body.games[0].id}`);
  assert.equal(report.status, 200);
  assert.deepEqual(
    report.body.report.awards.map((a: { id: string; winner: string }) => [a.id, a.winner]),
    shown.map((a) => [a.id, a.winner]),
  );
});

test("deleting an admin's account keeps the images awards use", async () => {
  const users = usersRepo(db);
  const a = users.create({ email: 'a2@example.com', displayName: 'A2', passwordHash: 'x', role: 'admin', status: 'active' });
  const media = mediaRepo(db);
  const used = media.create(a.id, 'png', 10);
  const unused = media.create(a.id, 'png', 10);
  const style = awardsRepo(db).styles().find((s) => s.id === 'on_fire')!;
  awardsRepo(db).set('on_fire', { ...style, image: used });
  assert.deepEqual(deleteAccount(db, a.id), [unused]);
  assert.deepEqual(media.missing([used]), []);
  assert.equal(awardsRepo(db).styles().find((s) => s.id === 'on_fire')!.image, used);
});
