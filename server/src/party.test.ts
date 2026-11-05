// Party types: Stop the clock, Cash out, Odd one out, Echo and Buzz in — the
// pure type rules, how the live engine runs them, and their controller pads.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seatLights, seatPad, SEAT_COLOURS, WHITE } from '../../shared/controllers';
import { ECHO_GAP_MS, ECHO_START_MS, ECHO_STEP_MS, echoMinMs, echoPress, echoRounds, echoSequence, echoView, type EchoPress } from '../../shared/echoGame';
import { crashMs } from '../../shared/questionTypes/cashout';
import {
  acceptAnswer,
  buttonsPlayable,
  grade,
  oddShare,
  playIssues,
  potShare,
  toPublicQuestion,
  type BuzzQuestion,
  type CashoutQuestion,
  type ClockQuestion,
  type EchoQuestion,
  type OddQuestion,
  type Question,
} from '../../shared/questionTypes';
import { DEFAULT_SETTINGS, type QuizDoc } from '../../shared/schemas/quiz';
import { buzzIn, createGame, join, judge, next, onDeadline, questionSeed, restoreAfterRestart, setConnected, setPaused, start, submitAnswer, type LiveGame } from './live/engine';
import { fromSnapshot, toSnapshot } from './live/checkpoint';
import { hostView, publicView, selfView } from './live/views';

const base = { prompt: 'Q', image: null, timeLimitSec: 20, points: 1000, speedBonus: true, explanation: '' };
const opts = [
  { id: 'a', text: 'A', image: null, correct: true },
  { id: 'b', text: 'B', image: null, correct: false },
  { id: 'c', text: 'C', image: null, correct: false },
];
const clockQ = (x: Partial<ClockQuestion> = {}): ClockQuestion => ({ ...base, id: 'k', type: 'clock', targetSec: 10, shownSec: 3, marginSec: 3, ...x });
const cashQ = (x: Partial<CashoutQuestion> = {}): CashoutQuestion => ({ ...base, id: 'c', type: 'cashout', ...x });
const oddQ = (x: Partial<OddQuestion> = {}): OddQuestion => ({ ...base, id: 'o', type: 'odd', options: opts, ...x });
const echoQ = (x: Partial<EchoQuestion> = {}): EchoQuestion => ({ ...base, id: 'e', type: 'echo', timeLimitSec: 60, goal: 5, speed: 'normal', ...x });
const buzzQ = (x: Partial<BuzzQuestion> = {}): BuzzQuestion => ({ ...base, id: 'z', type: 'buzz', options: opts, judged: false, answer: '', answerSec: 5, penalty: 50, ...x });

/** A game on these questions, started, with players Ana, Bob (and Cy), the first question open at t=1000. */
function game(questions: Question[], names = ['Ana', 'Bob']) {
  const doc: QuizDoc = { title: 'Party', description: '', language: 'en', settings: { ...DEFAULT_SETTINGS, readSeconds: 0 }, questions };
  const g = createGame({ pin: '123456', quizId: 1, hostId: 1, doc, now: 0 });
  const ids = names.map((name, i) => {
    const r = join(g, { clientId: `c${i}`, name, now: 0 });
    assert.ok(r.ok);
    return r.player.id;
  });
  assert.ok(start(g, 1000).ok);
  assert.equal(g.phase, 'open');
  return { g, ids };
}
const scoreOf = (g: LiveGame, id: string) => g.players.get(id)!.score;

// ------------------------------------------------------------ Stop the clock

test('stop the clock: issues, grading, and the server times the press', () => {
  assert.deepEqual(playIssues(clockQ()), []);
  assert.deepEqual(
    playIssues(clockQ({ shownSec: 10, timeLimitSec: 12 })).map((i) => i.code),
    ['bad_shown', 'bad_clock_time'],
  );
  const q = clockQ();
  assert.equal(grade(q, { ms: 10_050 }), 1, 'spot on');
  assert.equal(grade(q, { ms: 13_000 }), 0, 'at the margin: nothing');
  const half = grade(q, { ms: 8_450 });
  assert.ok(half > 0.45 && half < 0.55, `halfway: about half (${half})`);
  assert.equal(toPublicQuestion(q).clock?.targetSec, 10);
  assert.ok(buttonsPlayable(q), 'the big button stops it');

  const { g, ids } = game([q]);
  // Whatever the phone says, the server's clock decides.
  assert.ok(submitAnswer(g, ids[0], 0, { ms: 10_000 }, 1000 + 7000).ok);
  assert.deepEqual(g.players.get(ids[0])!.answers.get(0)!.answer, { ms: 7000 });
  assert.ok(submitAnswer(g, ids[1], 0, { ms: 0 }, 1000 + 10_020).ok);
  assert.equal(g.phase, 'reveal');
  assert.equal(scoreOf(g, ids[1]), 1000, 'no speed bonus: a late, exact press gets it all');
  assert.ok(scoreOf(g, ids[0]) < 500);
  const s = g.reveal!.summary;
  assert.ok(s.kind === 'clock' && s.closest[0].name === 'Bob' && s.exact === 1);
});

// ------------------------------------------------------------------ Cash out

test('cash out: the pot, the secret crash, and nothing after it', () => {
  assert.equal(potShare(20_000, 0), 0);
  assert.equal(potShare(20_000, 20_000), 1);
  assert.ok(potShare(20_000, 10_000) < 0.5, 'it grows faster and faster');
  const q = cashQ();
  const { g, ids } = game([q, q], ['Ana', 'Bob', 'Cy']);
  const crash = crashMs(q, questionSeed(g));
  assert.ok(crash >= 3000 && crash <= 19_000, 'between 15 % and 95 % of the time');
  assert.equal(g.deadline, 1000 + crash + 300, 'the question ends at the crash');

  // The crash never leaves the server before the reveal.
  const pub = JSON.stringify(publicView(g, 1000));
  const host = JSON.stringify(hostView(g, 1000));
  for (const v of [pub, host]) assert.ok(!v.includes(String(crash)), 'no crash time in any view');
  assert.equal(publicView(g, 1000).playSeed, null, 'nor the seed it comes from');

  const early = Math.floor(crash / 2);
  assert.ok(submitAnswer(g, ids[0], 0, { ms: 0 }, 1000 + early).ok);
  assert.ok(submitAnswer(g, ids[1], 0, { ms: 0 }, 1000 + crash - 1).ok);
  assert.equal(submitAnswer(g, ids[2], 0, { ms: 0 }, 1000 + crash + 5).ok, false, 'too late: it crashed');
  assert.ok(onDeadline(g, 1000 + crash + 300));
  assert.equal(g.phase, 'reveal');
  assert.equal(scoreOf(g, ids[0]), Math.round(1000 * potShare(20_000, early)));
  assert.ok(scoreOf(g, ids[1]) > scoreOf(g, ids[0]), 'the braver, the more');
  assert.equal(scoreOf(g, ids[2]), 0);
  const s = g.reveal!.summary;
  assert.ok(s.kind === 'cashout' && s.crashMs === crash && s.bravest[0].name === 'Bob');
  assert.deepEqual(g.players.get(ids[0])!.answers.get(0)!.answer, { ms: early, crash }, 'kept with the crash, for the report');
});

// -------------------------------------------------------------- Odd one out

test('odd one out: scored at the close, by how few picked the same', () => {
  assert.equal(oddShare(1, 1), 1, 'alone in the game');
  assert.equal(oddShare(1, 4), 1);
  assert.equal(oddShare(4, 4), 0);
  assert.equal(oddShare(2, 3), 0.5);
  assert.deepEqual(playIssues(oddQ()), [], 'no right answer needed');
  const { g, ids } = game([oddQ()], ['Ana', 'Bob', 'Cy']);
  assert.ok(submitAnswer(g, ids[0], 0, 'a', 2000).ok);
  assert.ok(submitAnswer(g, ids[1], 0, 'a', 3000).ok);
  assert.ok(submitAnswer(g, ids[2], 0, 'b', 4000).ok);
  assert.equal(g.phase, 'reveal');
  assert.equal(scoreOf(g, ids[2]), 1000, 'the odd one out');
  assert.equal(scoreOf(g, ids[0]), 500);
  assert.equal(g.players.get(ids[2])!.answers.get(0)!.fraction, 1);
  const s = g.reveal!.summary;
  assert.ok(s.kind === 'choice' && s.counts.a === 2 && s.counts.b === 1);
});

// ---------------------------------------------------------------------- Echo

/** Play the sequence back perfectly for `rounds` rounds, pressing as soon as it's allowed. */
function playEcho(seq: number[], rounds: number): EchoPress[] {
  let presses: EchoPress[] = [];
  let ms = 0;
  for (let r = 1; r <= rounds; r++) {
    for (let j = 0; j < r; j++) {
      while (echoView(seq, 'normal', presses, ms).stage !== 'input') ms += 10;
      presses = echoPress(seq, 'normal', presses, seq[j], ms);
      ms += 10;
    }
  }
  return presses;
}

test('echo: the sequence, the stages, and the replay', () => {
  const seq = echoSequence('s');
  assert.deepEqual(seq, echoSequence('s'));
  assert.notDeepEqual(seq, echoSequence('t'));
  assert.equal(echoView(seq, 'normal', [], 0).stage, 'wait');
  assert.deepEqual(echoView(seq, 'normal', [], ECHO_START_MS + 10), { stage: 'show', round: 1, rounds: 0, lit: seq[0], flash: null, entered: 0 });
  assert.equal(echoView(seq, 'normal', [], ECHO_START_MS + ECHO_STEP_MS.normal + 1).stage, 'input');
  assert.deepEqual(echoPress(seq, 'normal', [], 0, 100), [], 'no presses while it shows');

  const presses = playEcho(seq, 4);
  const v = echoView(seq, 'normal', presses, presses[presses.length - 1].at + 50);
  assert.equal(v.rounds, 4);
  assert.equal(v.flash, seq[3]);
  assert.equal(echoView(seq, 'normal', presses, presses[presses.length - 1].at + ECHO_GAP_MS + 5).stage, 'show', 'next round shows after the gap');
  assert.equal(echoRounds(seq, presses.map((p) => p.b)), 4);
  const wrong = (seq[0] + 1) % 4;
  assert.equal(echoRounds(seq, [wrong]), 0);
  assert.equal(echoView(seq, 'normal', [{ b: wrong, at: ECHO_START_MS + 700 }], ECHO_START_MS + 800).stage, 'over');
  assert.ok(presses[presses.length - 1].at >= echoMinMs('normal', 4), 'no faster than the shortest possible');
});

test('echo live: the server replays the presses and caps by time', () => {
  const q = echoQ();
  assert.deepEqual(playIssues(q), []);
  assert.deepEqual(playIssues(echoQ({ timeLimitSec: 10 })).map((i) => i.code), ['bad_echo_time']);
  const { g, ids } = game([q]);
  const seq = echoSequence(questionSeed(g));
  assert.equal(publicView(g, 1000).playSeed, questionSeed(g));
  const buttons = playEcho(seq, 6).map((p) => p.b);
  // Claims are ignored; six rounds can't be played in 3 s.
  assert.ok(submitAnswer(g, ids[0], 0, { rounds: 30, presses: buttons }, 1000 + 3000).ok);
  const fast = g.players.get(ids[0])!.answers.get(0)!.answer as { rounds: number };
  assert.ok(fast.rounds < 6, `capped by the clock (${fast.rounds})`);
  assert.ok(submitAnswer(g, ids[1], 0, { rounds: 0, presses: buttons }, 1000 + 59_000).ok);
  assert.deepEqual(g.players.get(ids[1])!.answers.get(0)!.answer, { rounds: 6 });
  assert.equal(scoreOf(g, ids[1]), 1000, 'past the goal: full points');
  assert.equal(acceptAnswer(q, { rounds: 3 }, { seed: 'x', maxTicks: 0, elapsedMs: 50_000 }), null, 'no presses, no score');
});

test('echo pad: the presenter plays it for a seat', () => {
  const q = toPublicQuestion(echoQ());
  const seed = 'seat-seed';
  const seq = echoSequence(seed);
  const at = (ms: number) => seatPad('open', q, { ms, seed })!;
  const lights = (ms: number, picked: string[] = []) => seatLights({ seat: 1, joined: true, phase: 'open', paused: false, pad: at(ms), picked, answered: false, fraction: null });
  const showing = lights(ECHO_START_MS + 10);
  assert.equal(showing.small[seq[0]].rgb !== null, true, 'the sequence lights its button');
  assert.equal(showing.small.filter((l) => l.rgb !== null).length, 1);
  assert.equal(showing.big.rgb, SEAT_COLOURS[0]);
  const t = ECHO_START_MS + ECHO_STEP_MS.normal + 50;
  assert.ok(lights(t).small.every((l) => l.rgb !== null), 'your turn: all four lit');
  const r = at(t).press([], (seq[0] + 1) as 1 | 2 | 3 | 4);
  assert.equal(r.picked.length, 1);
  assert.equal(r.answer, undefined, 'round 1 done: the game goes on');
  const miss = at(t + 2000).press(r.picked, (((seq[0] + 1) % 4) + 1) as 1 | 2 | 3 | 4);
  assert.deepEqual(miss.answer, undefined, 'still showing round 2: not a press');
  const t2 = t + ECHO_GAP_MS + 2 * ECHO_STEP_MS.normal + 100;
  const wrong = at(t2).press(r.picked, (((seq[0] + 1) % 4) + 1) as 1 | 2 | 3 | 4);
  assert.deepEqual(wrong.answer, { rounds: 1, presses: [seq[0], (seq[0] + 1) % 4] }, 'a miss ends the game: the answer goes');
  assert.equal(at(t).press([], 0).answer, undefined, 'the big button does nothing');
  assert.equal(at(t).due!([]), undefined, 'not due yet');
  assert.deepEqual(at(59_500).due!([]), { rounds: 0, presses: [] }, 'due just before time is up');
});

// ------------------------------------------------------------------- Buzz in

test('buzz in, options: turns, a stopped clock, penalties', () => {
  const q = buzzQ();
  assert.deepEqual(playIssues(q), []);
  assert.deepEqual(playIssues(buzzQ({ judged: true })).map((i) => i.code), ['need_answer_text']);
  assert.ok(toPublicQuestion(q).options, 'options shown');
  assert.equal(toPublicQuestion(buzzQ({ judged: true, answer: 'Paris' })).options, undefined, 'judged: no options');

  const { g, ids } = game([q, q], ['Ana', 'Bob', 'Cy']);
  const [ana, bob, cy] = ids;
  g.players.get(ana)!.score = 800;
  assert.equal(submitAnswer(g, ana, 0, { ms: 0, pick: 'a', right: false }, 1500).ok, false, 'buzz first');
  assert.ok(buzzIn(g, ana, 0, 3000).ok);
  assert.equal(g.closesAt, null, 'the clock stops');
  assert.equal(g.deadline, 3000 + 5000 + 300);
  assert.deepEqual(publicView(g, 3000).buzz, { playerId: ana, name: 'Ana', seat: null, endsAt: 8000, at: 3000, left: 18_000 });
  assert.equal(buzzIn(g, bob, 0, 3001).ok, false, 'someone was first');
  assert.equal(submitAnswer(g, bob, 0, { ms: 0, pick: 'a', right: false }, 3002).ok, false, 'not your turn');

  // A wrong pick: points lost, the clock goes on where it stopped.
  assert.ok(submitAnswer(g, ana, 0, { ms: 0, pick: 'b', right: true }, 4000).ok);
  assert.equal(g.phase, 'open');
  assert.equal(g.buzz, null);
  assert.equal(g.closesAt, 4000 + (21_000 - 3000), 'time left as when Ana buzzed');
  assert.equal(g.openedAt, 1000 + 1000, 'the turn is not question time');
  assert.equal(buzzIn(g, ana, 0, 4100).ok, false, 'one go each');

  // Bob's turn runs out: wrong too.
  assert.ok(buzzIn(g, bob, 0, 5000).ok);
  assert.ok(onDeadline(g, 5000 + 5300));
  assert.equal(g.phase, 'open');
  assert.equal(g.players.get(bob)!.answers.get(0)!.fraction, 0);

  // Cy gets it right: the question ends.
  assert.ok(buzzIn(g, cy, 0, 12_000).ok);
  const cyMs = g.buzz!.ms;
  assert.ok(submitAnswer(g, cy, 0, { ms: 0, pick: 'a', right: false }, 12_500).ok);
  assert.equal(g.phase, 'reveal');
  assert.equal(g.players.get(cy)!.answers.get(0)!.responseMs, cyMs, 'timed by the buzz');
  assert.ok(scoreOf(g, cy) > 500);
  assert.equal(scoreOf(g, ana), 800 - 500, 'half the points lost');
  assert.equal(scoreOf(g, bob), 0, 'never below 0');
  assert.equal(g.players.get(bob)!.lastResult!.points, 0);
  const s = g.reveal!.summary;
  assert.ok(s.kind === 'buzz');
  assert.deepEqual(
    s.turns.map((t) => [t.name, t.right]),
    [['Ana', false], ['Bob', false], ['Cy', true]],
  );
});

test('buzz in, judged: the host decides; not buzzing keeps a streak', () => {
  const q = buzzQ({ judged: true, answer: 'Paris', penalty: 0 });
  const { g, ids } = game([q, q]);
  const [ana, bob] = ids;
  g.players.get(bob)!.streak = 3;
  assert.ok(buzzIn(g, ana, 0, 2000).ok);
  assert.equal(g.deadline, null, 'no time limit on a judged turn');
  assert.equal(publicView(g, 2000).buzz?.endsAt, null);
  assert.equal(submitAnswer(g, ana, 0, { ms: 0, pick: 'a', right: true }, 2500).ok, false, 'phones can\'t answer');
  assert.ok(judge(g, 0, false, 3000).ok);
  assert.equal(g.phase, 'open');
  assert.equal(judge(g, 0, true, 3001).ok, false, 'nobody has the turn');
  assert.ok(buzzIn(g, bob, 0, 4000).ok);
  assert.ok(judge(g, 0, true, 6000).ok);
  assert.equal(g.phase, 'reveal');
  assert.equal(g.players.get(bob)!.streak, 4);
  assert.equal(scoreOf(g, ana), 0, 'no penalty set');
  assert.equal(hostView(g, 6000).solution?.kind, 'buzz');

  // Next question: nobody buzzes; streaks and idle counts are kept.
  g.doc.settings.leaderboardEvery = 99;
  assert.ok(next(g, 7000).ok);
  assert.equal(g.phase, 'open');
  assert.ok(onDeadline(g, g.deadline!));
  assert.equal(g.players.get(bob)!.streak, 4, 'not buzzing doesn\'t break a streak');
  assert.equal(g.players.get(ana)!.idle, 0);
});

test('buzz in: leaving, pausing and restarting during a turn', () => {
  const q = buzzQ();
  const { g, ids } = game([q]);
  const [ana, bob] = ids;
  // The player with the turn drops: the question goes on, they can buzz again later.
  assert.ok(buzzIn(g, ana, 0, 3000).ok);
  setConnected(g, ana, false, 3500);
  assert.equal(g.buzz, null);
  assert.equal(g.closesAt, 3500 + 18_000);
  assert.equal(g.players.get(ana)!.answers.has(0), false);
  setConnected(g, ana, true, 3600);

  // A pause freezes the turn too.
  assert.ok(buzzIn(g, bob, 0, 4000).ok);
  setPaused(g, true, 5000);
  setPaused(g, false, 65_000);
  assert.equal(g.buzz!.endsAt, 9000 + 60_000);
  assert.equal(g.deadline, 9300 + 60_000);

  // A restart loses the turn (everyone is offline), keeping the time left.
  const back = fromSnapshot(toSnapshot(g))!;
  assert.equal(back.buzz?.playerId, bob);
  restoreAfterRestart(back, 66_000);
  assert.equal(back.buzz, null);
  assert.ok(back.paused && back.restored);
  // Bob buzzed with 17.5 s left (Ana's drop restarted the clock at 3500 with 18 s).
  assert.equal(back.remainingMs, 17_500 + 300);
  setPaused(back, false, 100_000);
  assert.equal(back.closesAt, 117_500);
  assert.ok(selfView(back, back.players.get(bob)!).myAnswer === null);
});

test('buzz pad: the big button buzzes, the turn answers', () => {
  const q = toPublicQuestion(buzzQ());
  const pad = (turn: 'mine' | 'other' | null) => seatPad('open', q, { turn })!;
  const lights = (turn: 'mine' | 'other' | null, answered = false) =>
    seatLights({ seat: 2, joined: true, phase: 'open', paused: false, pad: pad(turn), picked: [], answered, fraction: null });
  assert.deepEqual(pad(null).press([], 0), { picked: [], buzz: true });
  assert.deepEqual(pad(null).press([], 1), { picked: [] }, 'pick only on your turn');
  assert.deepEqual(pad('mine').press([], 1), { picked: ['a'], answer: { ms: 0, pick: 'a', right: false } });
  assert.deepEqual(pad('other').press([], 1), { picked: [] });
  assert.deepEqual(lights(null).big, { rgb: WHITE, effect: 'pulse' }, 'press me');
  assert.deepEqual(lights('mine').big, { rgb: SEAT_COLOURS[1], effect: 'blink' }, 'your turn');
  assert.equal(lights('mine').small.filter((l) => l.rgb).length, 3, 'one per option');
  assert.equal(lights('other').big.rgb, null);
  assert.equal(lights(null, true).big.rgb, null, 'out of this one');
  const judged = toPublicQuestion(buzzQ({ judged: true, answer: 'x' }));
  assert.deepEqual(seatPad('open', judged)!.keys, []);
  assert.equal(seatPad('open', judged)!.help, 'pad_help_buzz_say');
  assert.ok(buttonsPlayable(buzzQ({ judged: true, answer: 'x' })));
});
