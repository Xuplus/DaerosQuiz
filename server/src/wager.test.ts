// Phase 10: wager questions — the betting phase, stakes ("house money"),
// winning and losing, privacy, restart safety, the awards and reports.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { AWARDS, defaultStyle } from '../../shared/awards';
import { WAGER_MS, type ClientToServerEvents, type PublicGameState, type ServerToClientEvents } from '../../shared/protocol';
import type { Question } from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import { usersRepo } from './db/users';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import {
  createGame,
  join,
  next,
  onDeadline,
  restoreAfterRestart,
  setConnected,
  setPaused,
  start,
  submitAnswer,
  submitBet,
  type LiveGame,
  type LivePlayer,
} from './live/engine';
import { hostView, publicView, selfView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const tf = (i: number, o: Partial<Question> = {}): Question =>
  ({ id: `t${i}`, type: 'true_false', prompt: 'secret prompt', image: null, timeLimitSec: 10, points: 1000, speedBonus: false, explanation: '', answer: true, ...o }) as Question;
const bet = (i: number, hint = '') => tf(i, { wager: true, hint });

function game(questions: Question[], awards = AWARDS.map(defaultStyle)): LiveGame {
  const doc: QuizDoc = { title: 'Wager', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 0, leaderboardEvery: 10 }, questions };
  return createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0, awards });
}

function players(g: LiveGame, names: string[]): LivePlayer[] {
  return names.map((name) => {
    const r = join(g, { clientId: `client-${name}`, name, now: 0 });
    assert.ok(r.ok);
    return r.player;
  });
}

test('wager: bet before the question, win it with a right answer, lose it otherwise, never below 0', () => {
  const g = game([tf(0), bet(1, 'History'), bet(2)]);
  const [ana, bob, cy, dee] = players(g, ['Ana', 'Bob', 'Cy', 'Dee']);
  start(g, 0);
  assert.equal(g.phase, 'open', 'a normal question has no betting phase');
  for (const [p, a, ms] of [[ana, true, 500], [bob, true, 2000], [cy, false, 3000], [dee, false, 4000]] as const) assert.ok(submitAnswer(g, p.id, 0, a, ms).ok);
  assert.deepEqual([ana.score, bob.score, cy.score, dee.score], [1000, 1000, 0, 0]);

  // Question 2 is a wager: players see the points and the hint, never the prompt.
  next(g, 5000);
  assert.equal(g.phase, 'wager');
  const pub = publicView(g, 5000);
  assert.equal(pub.question, null);
  assert.deepEqual(pub.wager, { points: 1000, hint: 'History', endsAt: 5000 + WAGER_MS, decided: 0, allIn: 0, won: null });
  assert.ok(!JSON.stringify(pub).includes('secret prompt'));
  assert.equal(submitAnswer(g, ana.id, 1, true, 5500).ok, false, 'no answers while betting');

  assert.deepEqual(submitBet(g, ana.id, 1, 30, 6000), { ok: false, error: 'bad_request' }, 'only 0/25/50/100');
  assert.ok(submitBet(g, ana.id, 1, 100, 6000).ok);
  assert.deepEqual(submitBet(g, ana.id, 1, 0, 6000), { ok: false, error: 'already_answered' }, 'first bet is final');
  assert.ok(submitBet(g, bob.id, 1, 50, 6000).ok);
  assert.ok(submitBet(g, cy.id, 1, 100, 6000).ok); // 0 points: bets the question's 1000 anyway ("house money")
  assert.deepEqual(selfView(g, ana).bet, { share: 100, amount: 1000 });
  assert.deepEqual(selfView(g, cy).bet, { share: 100, amount: 1000 });
  assert.equal(selfView(g, dee).bet, null);
  assert.deepEqual([publicView(g, 6000).wager!.decided, publicView(g, 6000).wager!.allIn], [3, 2]);
  assert.deepEqual(
    hostView(g, 6000).players.map((p) => [p.name, p.answered]),
    [['Ana', true], ['Bob', true], ['Cy', true], ['Dee', false]],
    'the host sees who has chosen, not how much',
  );

  // Dee never bets: betting closes on the timer and the question opens.
  assert.ok(onDeadline(g, 5000 + WAGER_MS));
  assert.equal(g.phase, 'open');
  assert.equal(publicView(g, 15_000).wager!.endsAt, null);
  for (const [p, a, ms] of [[ana, true, 500], [bob, false, 2000], [cy, true, 3000], [dee, false, 4000]] as const) assert.ok(submitAnswer(g, p.id, 1, a, 15_000 + ms).ok);
  assert.equal(g.phase, 'reveal');
  assert.deepEqual([ana.score, bob.score, cy.score, dee.score], [3000, 500, 2000, 0]);
  assert.equal(publicView(g, 20_000).wager!.won, 2);
  assert.deepEqual(ana.lastResult!.wager, { amount: 1000, delta: 1000 });
  assert.deepEqual([bob.lastResult!.points, bob.lastResult!.wager], [0, { amount: 500, delta: -500 }]);
  assert.equal(dee.lastResult!.wager, null);
  const gained = Object.fromEntries(hostView(g, 20_000).leaderboard!.map((e) => [e.name, e.gained]));
  assert.deepEqual(gained, { Ana: 2000, Cy: 2000, Bob: -500, Dee: 0 }, 'net change, bets included');

  // Question 3: everyone bets, so it opens at once. Bob (500) may bet up to 1000 but can only lose
  // what he has; Ana bets 25% and doesn't answer; Cy leaves after betting; Dee bets 0.
  next(g, 20_000);
  assert.equal(g.phase, 'wager');
  for (const [p, share] of [[ana, 25], [bob, 100], [cy, 50], [dee, 0]] as const) assert.ok(submitBet(g, p.id, 2, share, 21_000).ok);
  assert.equal(g.phase, 'open', 'everyone chose: no need to wait');
  setConnected(g, cy.id, false, 21_500);
  assert.ok(submitAnswer(g, bob.id, 2, false, 23_000).ok);
  assert.ok(submitAnswer(g, dee.id, 2, true, 25_000).ok);
  next(g, 26_000);
  assert.deepEqual([ana.score, bob.score, cy.score, dee.score], [2250, 0, 1000, 1000]);
  assert.deepEqual(bob.bets.get(2), { share: 100, amount: 1000, delta: -500 });
  assert.equal(dee.lastResult!.wager, null, 'a 0% bet is no bet');
});

test('wager: not on a 0-point question; pause and restart keep the bets and the clock', () => {
  const g = game([bet(0), tf(1, { wager: true, points: 0 })]);
  const [a, b] = players(g, ['A', 'B']);
  start(g, 0);
  assert.equal(g.phase, 'wager', 'the first question can be a wager: everyone bets house money');
  assert.ok(submitBet(g, a.id, 0, 50, 1000).ok);
  assert.equal(a.bets.get(0)!.amount, 500);

  setPaused(g, true, 2000);
  assert.deepEqual(submitBet(g, b.id, 0, 25, 3000), { ok: false, error: 'paused' });
  setPaused(g, false, 5000);
  assert.equal(g.wagerEndsAt, WAGER_MS + 3000, 'the pause shifts the betting clock');

  const back = fromSnapshot(toSnapshot(g))!;
  assert.deepEqual(back.players.get(a.id)!.bets.get(0), { share: 50, amount: 500, delta: null });
  assert.equal(back.wagerEndsAt, g.wagerEndsAt);
  restoreAfterRestart(back, 6000);
  assert.deepEqual([back.paused, back.remainingMs], [true, WAGER_MS + 3000 - 6000]);

  // Snapshots from before wagers still load.
  const old = JSON.parse(toSnapshot(g));
  delete old.wagerEndsAt;
  for (const p of old.players) delete p.bets;
  const fromOld = fromSnapshot(JSON.stringify(old))!;
  assert.equal(fromOld.wagerEndsAt, null);
  assert.equal(fromOld.players.get(a.id)!.bets.size, 0);

  next(g, 6000); // host closes betting
  assert.equal(g.phase, 'open');
  assert.ok(submitAnswer(g, a.id, 0, true, 7000).ok);
  assert.ok(submitAnswer(g, b.id, 0, true, 7000).ok);
  next(g, 8000);
  assert.equal(g.phase, 'open', 'a wager flag on a 0-point question is ignored');
  assert.equal(publicView(g, 8000).wager, null);
});

test('wager awards: High roller and All in', () => {
  const styles = AWARDS.map(defaultStyle).map((s) => ({ ...s, enabled: s.id === 'high_roller' || s.id === 'all_in' }));
  const g = game([tf(0), bet(1), bet(2)], styles);
  const [a, b, c] = players(g, ['A', 'B', 'C']);
  start(g, 0);
  for (const p of [a, b, c]) assert.ok(submitAnswer(g, p.id, 0, true, p === a ? 500 : 3000).ok);
  next(g, 5000);
  // B goes all in twice (wins 1000, then loses); A bets half and wins; C bets nothing.
  for (const [p, share] of [[a, 50], [b, 100], [c, 0]] as const) assert.ok(submitBet(g, p.id, 1, share, 5500).ok);
  for (const p of [a, b, c]) assert.ok(submitAnswer(g, p.id, 1, true, 6000).ok);
  next(g, 7000);
  for (const [p, share] of [[a, 0], [b, 100], [c, 0]] as const) assert.ok(submitBet(g, p.id, 2, share, 7500).ok);
  for (const p of [a, b, c]) assert.ok(submitAnswer(g, p.id, 2, p !== b, 8000).ok);
  next(g, 9000);
  assert.equal(g.phase, 'podium');
  assert.deepEqual(
    g.awards.map((x) => [x.id, g.players.get(x.playerId)!.name, x.value]),
    [
      ['high_roller', 'B', 1000],
      ['all_in', 'B', 2],
    ],
  );
});

// ------------------------------------------------------- sockets and reports

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
let url = '';
let close: () => void = () => {};
let host: Client;
const sockets: Sock[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sock(cookie?: string): Sock {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: cookie ? { Cookie: cookie } : undefined, forceNew: true });
  sockets.push(s);
  return s;
}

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

test('wager over sockets: bets are acked and private; reports show won and lost bets', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Bets' })).body.quiz;
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 }, questions: [tf(0), bet(1, 'Space')] };
  const saved = await host.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 });
  assert.equal(saved.status, 200);
  const reloaded = (await host.call('GET', `/quizzes/${quiz.id}`)).body.quiz.doc.questions[1];
  assert.deepEqual([reloaded.wager, reloaded.hint], [true, 'Space'], 'wager and hint are saved');

  const h = sock(host.cookie);
  const opened = await h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const ps = [sock(), sock()];
  let seen: PublicGameState | null = null;
  ps[1].on('game:state', (s) => (seen = s));
  for (const [i, p] of ps.entries()) assert.ok((await p.timeout(2000).emitWithAck('player:join', { pin: opened.pin, name: `P${i}`, clientId: `client-bet-${i}` })).ok);
  await h.timeout(2000).emitWithAck('host:start');
  await sleep(50);
  for (const p of ps) assert.ok((await p.timeout(2000).emitWithAck('player:answer', { questionIndex: 0, answer: true })).ok);
  await h.timeout(2000).emitWithAck('host:next', {});
  await sleep(100);
  assert.equal(seen!.phase, 'wager');
  assert.equal(seen!.question, null);
  assert.equal(seen!.wager!.hint, 'Space');

  assert.deepEqual(await ps[0].timeout(2000).emitWithAck('player:bet', { questionIndex: 1, share: 99 }), { ok: false, error: 'bad_request' });
  assert.ok((await ps[0].timeout(2000).emitWithAck('player:bet', { questionIndex: 1, share: 100 })).ok);
  await sleep(300);
  assert.deepEqual([seen!.wager!.decided, seen!.wager!.allIn], [1, 1], 'counts only');
  assert.ok((await ps[1].timeout(2000).emitWithAck('player:bet', { questionIndex: 1, share: 50 })).ok);
  await sleep(100);
  assert.equal(seen!.phase, 'open');
  const stale = await h.timeout(2000).emitWithAck('host:next', { phase: 'wager', questionIndex: 1 });
  assert.deepEqual(stale, { ok: false, error: 'wrong_phase' }, '"Close the bets" pressed as betting closed by itself');
  await sleep(50);
  assert.equal(seen!.phase, 'open', 'the question was not closed by it');
  assert.ok((await ps[0].timeout(2000).emitWithAck('player:answer', { questionIndex: 1, answer: true })).ok);
  assert.ok((await ps[1].timeout(2000).emitWithAck('player:answer', { questionIndex: 1, answer: false })).ok);
  await h.timeout(2000).emitWithAck('host:next', {}); // reveal → podium
  await sleep(100);

  const games = await host.call('GET', '/games?scope=all');
  const report = (await host.call('GET', `/games/${games.body.games[0].id}`)).body.report;
  assert.equal(report.questions[0].wager, null);
  assert.deepEqual(report.questions[1].wager, { bets: 2, allIn: 1, won: 1, net: 500 });
  assert.deepEqual(
    report.players.map((p: { name: string; score: number; wagerNet: number | null }) => [p.name, p.score, p.wagerNet]),
    [
      ['P0', 3000, 1000],
      ['P1', 500, -500],
    ],
  );
});
