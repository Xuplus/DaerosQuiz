// Physical controllers: the button pads per question type, what the seats'
// lights show, seats as players in the engine, and the presenter's socket events.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { io as connect, type Socket } from 'socket.io-client';
import { BUTTON_COLOURS, SEAT_COLOURS, WHITE, seatLights, seatPad, type SeatState } from '../../shared/controllers';
import { MasterReader, idleLights, lightsCommand, parseMasterLine, vibrateCommand } from '../../shared/controllerSerial';
import type { ClientToServerEvents, HostGameState, ServerToClientEvents } from '../../shared/protocol';
import { buttonsPlayable, padKeys, padPress, toPublicQuestion, type Question } from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { hashPassword } from './auth/password';
import { usersRepo } from './db/users';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { createGame, join, joinSeat, nameSeat, next, removePlayer, renamePlayer, seatPlayer, skipQuestions, start, submitAnswer, type LiveGame } from './live/engine';
import { hostView } from './live/views';
import { BASE, client, startTestServer, type Client } from './testUtil';

const base = { prompt: 'Q', image: null, timeLimitSec: 20, points: 1000, speedBonus: false, explanation: '' };
const opt = (id: string, correct = false) => ({ id, text: id.toUpperCase(), image: null, correct });
const tf = (id = 'tf'): Question => ({ ...base, id, type: 'true_false', answer: false });
const single = (n = 4, id = 's'): Question => ({ ...base, id, type: 'single', options: ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, n).map((k, i) => opt(k, i === 1)) });
const multi = (): Question => ({ ...base, id: 'm', type: 'multi', scoring: 'all_or_nothing', options: [opt('a', true), opt('b'), opt('c', true)] });
const order = (n = 4): Question => ({
  ...base,
  id: 'o',
  type: 'order',
  scoring: 'all_or_nothing',
  items: ['i1', 'i2', 'i3', 'i4', 'i5'].slice(0, n).map((id) => ({ id, text: id, image: null })),
});
const num = (): Question => ({ ...base, id: 'n', type: 'number', answer: 5, unit: '', decimals: 0, tolerance: 0, maxDistance: 10, slider: null }) as unknown as Question;

test('pads: which questions fit four buttons, and how presses make an answer', () => {
  const pub = toPublicQuestion;
  assert.deepEqual(padKeys(pub(tf())), ['true', 'false']);
  assert.deepEqual(padPress(pub(tf()), [], 2), { picked: ['false'], answer: false }, 'button 2 (◆) = false');
  assert.deepEqual(padPress(pub(tf()), [], 3), { picked: [] }, 'no third tile');
  assert.deepEqual(padPress(pub(tf()), [], 0), { picked: [] }, 'the big button does nothing here');

  assert.deepEqual(padPress(pub(single()), [], 3), { picked: ['c'], answer: 'c' }, 'one press answers');
  assert.equal(buttonsPlayable(single(4)), true);
  assert.equal(buttonsPlayable(single(5)), false, 'a fifth option has no button');

  // Multi: tick, untick, send with the big button (in tile order).
  const m = pub(multi());
  let r = padPress(m, [], 0)!;
  assert.equal(r.answer, undefined, 'nothing ticked: nothing to send');
  r = padPress(m, r.picked, 3)!;
  r = padPress(m, r.picked, 2)!;
  r = padPress(m, r.picked, 2)!;
  r = padPress(m, r.picked, 1)!;
  assert.deepEqual(r, { picked: ['c', 'a'] });
  assert.deepEqual(padPress(m, r.picked, 0), { picked: ['c', 'a'], answer: ['a', 'c'] });

  // Order: press in order, the last one fills itself in; the big button starts over.
  const o = pub(order());
  const keys = padKeys(o)!;
  assert.deepEqual([...keys].sort(), ['i1', 'i2', 'i3', 'i4'], 'button k = the k-th (scrambled) item on screen');
  r = padPress(o, [], 2)!;
  r = padPress(o, r.picked, 2)!;
  assert.deepEqual(r.picked, [keys[1]], 'pressing an item twice does nothing');
  assert.deepEqual(padPress(o, r.picked, 0), { picked: [] });
  r = padPress(o, r.picked, 4)!;
  r = padPress(o, r.picked, 1)!;
  assert.deepEqual(r, { picked: [keys[1], keys[3], keys[0], keys[2]], answer: [keys[1], keys[3], keys[0], keys[2]] });
  assert.equal(buttonsPlayable(order(5)), false);

  assert.equal(buttonsPlayable(num()), false, 'numbers need typing');
});

test('lights: join, answer, lock in, reveal', () => {
  const q = toPublicQuestion(multi());
  const s = (o: Partial<SeatState>): SeatState => ({ seat: 2, joined: true, phase: 'open', paused: false, pad: seatPad('open', q), picked: [], answered: false, fraction: null, ...o });
  const seat = SEAT_COLOURS[1];
  assert.deepEqual(seatLights(s({ joined: false })).big, { rgb: WHITE, effect: 'pulse' }, 'not in yet: "press me"');
  const open = seatLights(s({}));
  assert.deepEqual(open.big, { rgb: seat, effect: 'solid' });
  assert.deepEqual(
    open.small.map((l) => l.rgb),
    [BUTTON_COLOURS[0], BUTTON_COLOURS[1], BUTTON_COLOURS[2], null],
    'three options: three buttons lit in the tiles’ colours',
  );
  const ticked = seatLights(s({ picked: ['b'] }));
  assert.deepEqual(ticked.big, { rgb: WHITE, effect: 'pulse' }, 'the big button now sends');
  assert.deepEqual(ticked.small[1], { rgb: WHITE, effect: 'solid' }, 'ticked: white');
  const sent = seatLights(s({ picked: ['b'], answered: true }));
  assert.deepEqual(sent.big, { rgb: seat, effect: 'flash' });
  assert.deepEqual(
    sent.small.map((l) => l.rgb),
    [null, BUTTON_COLOURS[1], null, null],
    'only the chosen button stays lit',
  );
  assert.equal(seatLights(s({ phase: 'reveal', picked: ['b'], answered: true, fraction: 1 })).big.rgb, '30a46c');
  assert.equal(seatLights(s({ phase: 'reveal', picked: ['b'], answered: true, fraction: 0 })).big.rgb, 'e5484d');
  assert.deepEqual(seatLights(s({ phase: 'leaderboard' })).small.map((l) => l.rgb), [null, null, null, null]);
  const bet = seatPad('wager', null)!;
  assert.deepEqual(bet.press([], 4), { picked: ['100'], answer: 100 }, 'wager: ■ = all in');
});

test('serial: reading the master’s lines (hardware/CONTROLLERS.md §6.1)', () => {
  assert.deepEqual(parseMasterLine('HELLO DQM 1 100 6 24:6F:28:AA:BB:CC'), { kind: 'hello', version: 1, fw: '100', channel: 6, mac: '24:6F:28:AA:BB:CC' });
  assert.deepEqual(parseMasterLine('SEAT 2 ON 3890 100 -55\r'), { kind: 'seat', seat: 2, link: 'on', batteryMv: 3890, fw: '100', rssi: -55 });
  assert.equal((parseMasterLine('SEAT 2 ON 0 100 -55') as { batteryMv: number | null }).batteryMv, null, 'no battery reading');
  assert.deepEqual(parseMasterLine('SEAT 3 OFF'), { kind: 'seat', seat: 3, link: 'off', batteryMv: null, fw: null, rssi: null });
  assert.equal(parseMasterLine('SEAT 4 EMPTY')?.kind, 'seat');
  assert.deepEqual(parseMasterLine('P 2 1'), { kind: 'press', seat: 2, button: 1 });
  assert.deepEqual(parseMasterLine('P 6 B'), { kind: 'press', seat: 6, button: 0 });
  assert.deepEqual(parseMasterLine('R 1 4'), { kind: 'release', seat: 1, button: 4 });
  assert.deepEqual(parseMasterLine('PAIRING 3'), { kind: 'pairing', seat: 3 });
  assert.deepEqual(parseMasterLine('PAIRING OFF'), { kind: 'pairing_off' });
  assert.deepEqual(parseMasterLine('PAIRED 3 AA:BB:CC:DD:EE:FF'), { kind: 'paired', seat: 3, mac: 'AA:BB:CC:DD:EE:FF' });
  assert.deepEqual(parseMasterLine('OK L'), { kind: 'ok', command: 'L' });
  assert.deepEqual(parseMasterLine('ERR bad_seat'), { kind: 'err', code: 'bad_seat' });
  assert.deepEqual(parseMasterLine('END'), { kind: 'end' });
  for (const junk of ['# radio rx 0.4 ms', '', 'P 7 1', 'P 0 1', 'P 1 5', 'P 1 b', 'P 01 1', 'P 1 1 extra', 'SEAT 2 MAYBE', 'HELLO XYZ 1', 'ets Jun  8 2016 00:22:57', 'x'.repeat(300)]) {
    assert.equal(parseMasterLine(junk), null, junk);
  }

  // Boot noise before the first HELLO is dropped; lines can arrive in pieces.
  const r = new MasterReader();
  assert.deepEqual(r.push('rst:0x1 (POWERON_RESET)\nP 1 1\nHEL'), []);
  assert.deepEqual(
    r.push('LO DQM 1 100 1 x\r\nP 1').map((l) => l.kind),
    ['hello'],
  );
  assert.deepEqual(r.push(' B\n# debug\n'), [{ kind: 'press', seat: 1, button: 0 }]);
  r.reset();
  assert.deepEqual(r.push('P 1 1\n'), [], 'reopened: wait for HELLO again');
});

test('serial: the lights and buzz commands (§6.2)', () => {
  const q = toPublicQuestion(single());
  const s = (o: Partial<SeatState>) => seatLights({ seat: 3, joined: true, phase: 'open', paused: false, pad: seatPad('open', q), picked: [], answered: false, fraction: null, ...o });
  const open = s({});
  assert.equal(lightsCommand(3, open), 'L 3 8e4ec6 e5484d 3e8ef7 e2a400 30a46c');
  assert.equal(lightsCommand(3, open, open), null, 'nothing changed: nothing sent');
  const done = s({ picked: ['b'], answered: true });
  assert.equal(lightsCommand(3, done, open), 'L 3 8e4ec6:f 0 - 0 0', 'lock in: the flash and the chosen button');
  assert.equal(lightsCommand(3, done, done), null, 'the flash runs once');
  assert.equal(lightsCommand(1, seatLights({ seat: 1, joined: false, phase: 'lobby', paused: false, pad: null, picked: [], answered: false, fraction: null })), 'L 1 ffffff:p 0 0 0 0');
  assert.equal(lightsCommand('*', idleLights(1)), 'L * 10243e 0 0 0 0', 'idle: the seat colour at 25 %');
  assert.equal(vibrateCommand(2, 5000), 'V 2 1000');
});

function game(questions: Question[]): LiveGame {
  const doc: QuizDoc = { title: 'Pads', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 0, leaderboardEvery: 10 }, questions };
  return createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0 });
}

test('engine: seats are players, can’t be taken over by a phone, and need button questions', () => {
  const g = game([tf(), num(), single(6, 's6'), single()]);
  const blue = joinSeat(g, { seat: 1, name: 'Blue', now: 0 });
  assert.ok(blue.ok && !blue.rejoined);
  assert.equal(blue.player.seat, 1);
  const again = joinSeat(g, { seat: 1, name: 'Whatever', now: 5 });
  assert.ok(again.ok && again.rejoined && again.player === blue.player, 'the same seat comes back');
  assert.ok(join(g, { clientId: 'phone-1234', name: 'Ana', now: 0 }).ok, 'phones can play too');
  assert.deepEqual(join(g, { clientId: 'seat:1', name: 'Eve', now: 0 }), { ok: false, error: 'bad_request' }, 'a seat isn’t a phone’s');

  assert.deepEqual(
    hostView(g, 0).buttonless?.map((b) => [b.question, b.type]),
    [
      [1, 'number'],
      [2, 'single'],
    ],
  );
  assert.deepEqual(start(g, 0), { ok: false, error: 'seats_incompatible' });
  assert.deepEqual(skipQuestions(g, [0, 1, 2, 3], 0), { ok: false, error: 'bad_request' }, 'something must be left');
  assert.ok(skipQuestions(g, [1, 2], 0).ok);
  assert.deepEqual(
    g.doc.questions.map((q) => q.id),
    ['tf', 's'],
  );
  assert.equal(hostView(g, 0).buttonless?.length, 0);
  assert.ok(start(g, 0).ok);
  assert.deepEqual(skipQuestions(g, [0], 0), { ok: false, error: 'wrong_phase' }, 'only in the lobby');

  assert.ok(submitAnswer(g, blue.player.id, 0, false, 1500).ok);
  const view = hostView(g, 1500).players.find((p) => p.seat === 1)!;
  assert.equal(view.answered, true);
  next(g, 2000); // reveal
  assert.equal(hostView(g, 2000).players.find((p) => p.seat === 1)!.fraction, 1);
  assert.equal(hostView(g, 2000).players.find((p) => p.seat === null)!.fraction, null, 'no answer, no fraction');

  // A seat survives a restart (offline until the presenter is back).
  const back = fromSnapshot(toSnapshot(g))!;
  assert.equal(seatPlayer(back, 1)?.seat, 1);
  assert.equal(seatPlayer(back, 1)?.connected, false);

  removePlayer(g, blue.player.id, 2000, false);
  assert.equal(seatPlayer(g, 1), undefined);
});

// ------------------------------------------------------------------ sockets

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
let url = '';
let close: () => void = () => {};
let host: Client;
const sockets: Sock[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls until `f` gives something truthy (host states are coalesced). */
async function until<T>(f: () => T, ms = 2000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const v = f();
    if (v) return v;
  }
  throw new Error('timed out');
}

function sock(cookie?: string): Sock {
  const s: Sock = connect(url, { path: `${BASE}/socket.io`, transports: ['websocket'], extraHeaders: cookie ? { Cookie: cookie } : undefined, forceNew: true });
  sockets.push(s);
  return s;
}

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

test('sockets: the presenter answers for its seats; they go offline with it', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Pads' })).body.quiz;
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0, leaderboardEvery: 10 }, questions: [tf('q1'), tf('q2')] };
  assert.equal((await host.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);

  const control = sock(host.cookie);
  const opened = await control.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const present = sock(host.cookie);
  let last: HostGameState | null = null;
  present.on('host:state', (s) => (last = s));
  assert.ok((await present.timeout(2000).emitWithAck('host:attach', { pin: opened.pin })).ok);

  assert.deepEqual(await present.timeout(2000).emitWithAck('host:seat', { seat: 7, name: 'x', online: true }), { ok: false, error: 'bad_request' });
  assert.ok((await present.timeout(2000).emitWithAck('host:seat', { seat: 1, name: 'Blue', online: true })).ok);
  assert.ok((await present.timeout(2000).emitWithAck('host:seat', { seat: 2, name: 'Orange', online: true })).ok);
  // Kicking a seat frees it (no ban): the controller can join again.
  const orange = (await until(() => last?.players.find((p) => p.seat === 2)))!;
  control.emit('host:kick', { playerId: orange.id });
  await until(() => !last!.players.some((p) => p.seat === 2));
  assert.ok((await present.timeout(2000).emitWithAck('host:seat', { seat: 2, name: 'Orange', online: true })).ok);

  // A phone can't pose as a seat.
  const phone = sock();
  assert.deepEqual(await phone.timeout(2000).emitWithAck('player:rejoin', { pin: opened.pin, clientId: 'seat:1' }), { ok: false, error: 'not_in_game' });
  // Nor can a phone answer for one: the seat events are for hosts.
  assert.deepEqual(await phone.timeout(2000).emitWithAck('host:seatAnswer', { seat: 1, questionIndex: 0, answer: false }), { ok: false, error: 'unauthorized' });

  assert.ok((await control.timeout(2000).emitWithAck('host:start')).ok);
  assert.ok((await present.timeout(2000).emitWithAck('host:seatAnswer', { seat: 1, questionIndex: 0, answer: false })).ok);
  assert.deepEqual(await present.timeout(2000).emitWithAck('host:seatAnswer', { seat: 1, questionIndex: 0, answer: true }), { ok: false, error: 'already_answered' });
  assert.deepEqual(await present.timeout(2000).emitWithAck('host:seatAnswer', { seat: 3, questionIndex: 0, answer: true }), { ok: false, error: 'not_in_game' });
  assert.ok((await present.timeout(2000).emitWithAck('host:seatAnswer', { seat: 2, questionIndex: 0, answer: true })).ok);
  await until(() => last!.phase === 'reveal');
  const seats = last!.players.filter((p) => p.seat !== null).sort((a, b) => a.seat! - b.seat!);
  assert.deepEqual(
    seats.map((p) => [p.name, p.fraction, p.score > 0]),
    [
      ['Blue', 1, true],
      ['Orange', 0, false],
    ],
  );

  // The presenter closes: its seats go offline, so nobody waits for them.
  present.close();
  await sleep(150);
  const after = await new Promise<HostGameState>((r) => {
    control.once('host:state', r);
    control.emit('host:attach', { pin: opened.pin }, () => {});
  });
  assert.deepEqual(
    after.players.filter((p) => p.seat !== null).map((p) => p.connected),
    [false, false],
  );
});

test('sockets: a phone stands in for a controller, as buttons and lights only', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Phones' })).body.quiz;
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0 }, questions: [tf('q1')] };
  await host.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 });
  const present = sock(host.cookie);
  let last: HostGameState | null = null;
  const presses: { seat: number; button: number }[] = [];
  present.on('host:state', (s) => (last = s));
  present.on('host:padPress', (e) => presses.push(e));
  const opened = await present.timeout(2000).emitWithAck('host:open', { quizId: quiz.id });
  assert.ok(opened.ok);
  const pin = opened.pin;
  const keyOf = (seat: number) => last?.phones.find((p) => p.seat === seat)?.key;
  const onOf = (seat: number) => last?.phones.find((p) => p.seat === seat)?.on;

  const phone = sock();
  const shows: unknown[] = [];
  let gone = 0;
  phone.on('pad:show', (e) => shows.push(e));
  phone.on('pad:gone', () => gone++);
  // Only hosts hand out seats, and the PIN isn't enough to take one.
  assert.deepEqual(await phone.timeout(2000).emitWithAck('host:phone', { seat: 3, on: true }), { ok: false, error: 'unauthorized' });
  assert.deepEqual(await present.timeout(2000).emitWithAck('host:phone', { seat: 7, on: true }), { ok: false, error: 'bad_request' });
  assert.ok((await present.timeout(2000).emitWithAck('host:phone', { seat: 3, on: true })).ok);
  const key = (await until(() => keyOf(3)))!;
  assert.deepEqual(await phone.timeout(2000).emitWithAck('pad:join', { pin, seat: 3, key: 'guess' }), { ok: false, error: 'forbidden' });
  assert.deepEqual(await phone.timeout(2000).emitWithAck('pad:join', { pin, seat: 2, key }), { ok: false, error: 'forbidden' }, 'a key is for its own seat');
  phone.emit('pad:press', { button: 0 });

  // Lights sent before it comes are waiting for it.
  const lights = idleLights(3);
  present.emit('host:phoneShow', { seat: 3, lights });
  assert.ok((await present.timeout(2000).emitWithAck('host:attach', { pin })).ok); // the lights are in by now
  assert.ok((await phone.timeout(2000).emitWithAck('pad:join', { pin, seat: 3, key })).ok);
  await until(() => onOf(3));
  assert.equal(last!.playerCount, 0, 'the phone is not a player');
  await until(() => shows.length);
  assert.deepEqual(shows, [{ lights }]);
  phone.emit('pad:press', { button: 0 });
  phone.emit('pad:press', { button: 9 });
  phone.emit('pad:press', { button: 4 });
  await until(() => presses.length === 2);
  assert.deepEqual(presses, [{ seat: 3, button: 0 }, { seat: 3, button: 4 }], 'nothing from before it had the seat, no made-up buttons');

  // The key never reaches players.
  const player = sock();
  let pub = '';
  player.on('game:state', (s) => (pub = JSON.stringify(s)));
  assert.ok((await player.timeout(2000).emitWithAck('player:join', { pin, name: 'Ann', clientId: 'client-ann-1' })).ok);
  await until(() => pub);
  assert.ok(!pub.includes(key) && !pub.includes('phones'));

  // It drops and comes back with the same key; the lights come again.
  phone.disconnect();
  await until(() => onOf(3) === false);
  const again = sock();
  let shownAgain: unknown = null;
  again.on('pad:show', (e) => (shownAgain = e));
  let goneAgain = 0;
  again.on('pad:gone', () => goneAgain++);
  assert.ok((await again.timeout(2000).emitWithAck('pad:join', { pin, seat: 3, key })).ok);
  await until(() => shownAgain);
  assert.deepEqual(shownAgain, { lights });
  // A new code replaces it.
  assert.ok((await present.timeout(2000).emitWithAck('host:phone', { seat: 3, on: true })).ok);
  await until(() => goneAgain);
  assert.equal((await again.timeout(2000).emitWithAck('pad:join', { pin, seat: 3, key })).ok, false, 'the old key is dead');
  await until(() => keyOf(3) !== key);
  // The big screen goes away: the phone is told.
  assert.ok((await again.timeout(2000).emitWithAck('pad:join', { pin, seat: 3, key: keyOf(3)! })).ok);
  shownAgain = null;
  present.close();
  await until(() => shownAgain);
  assert.deepEqual(shownAgain, { lights: null });
});

test('a phone standing in keeps its key through a restart, offline until it reconnects', () => {
  const g = createGame({ pin: '123456', quizId: 1, hostId: 1, doc: { title: '', description: '', language: 'en', settings: DEFAULT_SETTINGS, questions: [tf()] }, now: 0 });
  g.phones.push({ seat: 2, key: 'k', socketId: 'gone' });
  assert.deepEqual(fromSnapshot(toSnapshot(g))!.phones, [{ seat: 2, key: 'k', socketId: null }]);
  const old = JSON.parse(toSnapshot(g));
  delete old.phones;
  assert.deepEqual(fromSnapshot(JSON.stringify(old))!.phones, []);
});

test('team names belong to the seat: before it joins, after, back to its colour, and through a restart', () => {
  let g = createGame({ pin: '123456', quizId: 1, hostId: 1, doc: { title: '', description: '', language: 'en', settings: DEFAULT_SETTINGS, questions: [tf()] }, now: 0 });
  const nameOf = (seat: number) => seatPlayer(g, seat)?.name;
  assert.ok(nameSeat(g, 1, '  The Grapes  ', true, 0).ok);
  assert.equal(g.players.size, 0, 'naming a seat does not add a player');
  assert.deepEqual(hostView(g, 0).seatNames, { 1: 'The Grapes' });
  g = fromSnapshot(toSnapshot(g))!;
  joinSeat(g, { seat: 1, name: 'Blue', now: 1 });
  joinSeat(g, { seat: 2, name: 'Orange', now: 1 });
  assert.deepEqual([nameOf(1), nameOf(2)], ['The Grapes', 'Orange']);

  // While it's in, whichever way it's renamed; the name survives being removed and joining again.
  nameSeat(g, 1, 'Party Poopers', true, 2);
  assert.equal(nameOf(1), 'Party Poopers');
  renamePlayer(g, seatPlayer(g, 2)!.id, 'Cava Lovers', 2);
  removePlayer(g, seatPlayer(g, 2)!.id, 3, false);
  joinSeat(g, { seat: 2, name: 'Orange', now: 4 });
  assert.equal(nameOf(2), 'Cava Lovers');

  // Names stay unique; an empty one is refused; back to the colour.
  nameSeat(g, 2, 'party poopers', true, 5);
  assert.equal(nameOf(2), 'party poopers 2');
  assert.deepEqual(nameSeat(g, 2, '  ', true, 5), { ok: false, error: 'bad_request' });
  nameSeat(g, 2, 'Orange', false, 6);
  assert.equal(nameOf(2), 'Orange');
  assert.deepEqual(g.seatNames, { 1: 'Party Poopers' });

  const old = JSON.parse(toSnapshot(g));
  delete old.seatNames;
  assert.deepEqual(fromSnapshot(JSON.stringify(old))!.seatNames, {});
});

test('sockets: only a host names the teams', async () => {
  const s = sock();
  assert.deepEqual(await s.timeout(2000).emitWithAck('host:seatName', { seat: 1, name: 'Hackers', own: true }), { ok: false, error: 'unauthorized' });
});

test('sockets: a test game starts at any question and is never saved; a full one is', async () => {
  const quiz = (await host.call('POST', '/quizzes', { title: 'Try' })).body.quiz;
  // q1 isn't ready: it only matters to a game that plays it.
  const doc = { ...quiz.doc, settings: { ...quiz.doc.settings, readSeconds: 0 }, questions: [{ ...tf('q1'), prompt: '' }, tf('q2'), tf('q3')] };
  assert.equal((await host.call('PUT', `/quizzes/${quiz.id}`, { doc, revision: 0 })).status, 200);
  const h = sock(host.cookie);
  const state: { last: HostGameState | null } = { last: null };
  h.on('host:state', (s) => (state.last = s));
  const open = (from?: unknown) => h.timeout(2000).emitWithAck('host:open', { quizId: quiz.id, from } as { quizId: number });
  assert.equal(((await open()) as { error?: string }).error, 'quiz_not_ready');
  for (const bad of [-1, 3, 1.5, '1', null]) assert.deepEqual(await open(bad), { ok: false, error: 'bad_request' });

  const playOut = async (from?: number) => {
    const r = await open(from);
    assert.ok(r.ok);
    assert.ok((await h.timeout(2000).emitWithAck('host:seat', { seat: 1, name: 'Blue', online: true })).ok);
    assert.ok((await h.timeout(2000).emitWithAck('host:start')).ok);
    await until(() => state.last?.pin === r.pin && state.last?.phase === 'open');
    const first = { prompt: state.last!.question!.prompt, count: state.last!.questionCount };
    h.emit('host:end');
    await until(() => state.last?.phase === 'ended' || state.last?.phase === 'podium');
    return first;
  };
  const saved = async () => (await host.call('GET', '/games')).body.games.filter((g: { title: string }) => g.title.includes('Try')).length;
  assert.deepEqual(await playOut(1), { prompt: tf('q2').prompt, count: 2 });
  assert.equal(await saved(), 0);
  assert.equal((await host.call('PUT', `/quizzes/${quiz.id}`, { doc: { ...doc, questions: [tf('q1'), tf('q2')] }, revision: 1 })).status, 200);
  await playOut();
  assert.equal(await saved(), 1);
});
