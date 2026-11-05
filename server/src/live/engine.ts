// The live-game state machine. Pure apart from id generation: every function
// takes `now` and mutates the game, so it's unit-testable with a fake clock.
// GameManager owns the timers and sockets; this file owns the rules.
//
// lobby → ([wager] → intro → open → reveal → [leaderboard])×N → podium → [awards] → ended
import { createHash, randomBytes } from 'crypto';
import { AWARDS, defaultStyle, type AwardStyle, type GameAward } from '../../../shared/awards';
import {
  NAME_MAX,
  WAGER_MS,
  cleanName,
  type GamePhase,
  type LiveErrorCode,
  type QuestionResult,
  type RevealInfo,
} from '../../../shared/protocol';
import { isNameAllowed } from '../../../shared/names';
import { CATCH_START_MS, TICK_MS } from '../../../shared/catchGame';
import { seatClientId } from '../../../shared/controllers';
import {
  acceptAnswer,
  buttonsPlayable,
  closeAnswers,
  cutoffOf,
  grade,
  isUntimed,
  isWager,
  penaltyOf,
  solutionOf,
  summarizeAnswers,
  turnsOf,
  type Answer,
  type Question,
} from '../../../shared/questionTypes';
import type { QuizDoc } from '../../../shared/schemas/quiz';
import { PLAYER_CAP } from '../../../shared/schemas/settings';
import { WAGER_SHARES, scoreAnswer, wagerStake } from '../../../shared/scoring';
import { pickAwards } from './awards';

/** Late answers within this window after the deadline still count (network jitter). */
export const ANSWER_GRACE_MS = 300;
/** Half the player's median RTT is subtracted from their time, capped here. */
export const MAX_LATENCY_COMP_MS = 250;
/** How long reveal/leaderboard stay up in auto-advance mode. */
export const AUTO_ADVANCE_MS = 6000;
/** Comeback bonus: this share of a question's points for players below the median score. */
export const COMEBACK_SHARE = 0.25;
/** Default and hard cap; each game takes its own `maxPlayers` from the admin settings. */
export const MAX_PLAYERS = PLAYER_CAP;

export interface LiveAnswer {
  /** As the question type accepted it (opaque here). */
  answer: Answer;
  fraction: number;
  responseMs: number;
  /** Filled in at reveal. */
  points: number;
}

/** A bet on a wager question. */
export interface LiveBet {
  /** % of the score (one of WAGER_SHARES). */
  share: number;
  /** Points staked, fixed when the bet is placed. */
  amount: number;
  /** Filled in at reveal: +amount if won, minus what was lost otherwise. */
  delta: number | null;
}

/** A turn on a buzzer question (Buzz in): who has it, and the main clock it stopped. */
export interface LiveBuzz {
  playerId: string;
  /** When they buzzed (server clock). */
  at: number;
  /** Their response time: since the question opened, as for any answer. */
  ms: number;
  /** When the turn runs out; null when the host judges it. */
  endsAt: number | null;
  /** Time that was left on the question (ms), for when the clock resumes. */
  left: number;
}

export interface LivePlayer {
  id: string;
  clientId: string;
  name: string;
  score: number;
  streak: number;
  correctCount: number;
  /** Total response time of fully-correct answers: the leaderboard tie-break. */
  correctMs: number;
  connected: boolean;
  socketId: string | null;
  /** Recent round-trip times (ms) from server pings. */
  rtts: number[];
  joinedAt: number;
  answers: Map<number, LiveAnswer>;
  /** Bets on wager questions, by question index. */
  bets: Map<number, LiveBet>;
  lastResult: QuestionResult | null;
  /** Below the median score when the current question started (comeback bonus). */
  comeback: boolean;
  /** Rank after each question closed, by question index (null = not in the game yet). */
  ranks: (number | null)[];
  /** Questions that closed while connected but unanswered. */
  idle: number;
  /** A physical controller's seat (1–6), answered for by the presenter page; null for phones. */
  seat: number | null;
}

export interface LiveGame {
  pin: string;
  quizId: number;
  hostId: number;
  title: string;
  /** Snapshot taken when the game opened; editing the quiz doesn't affect it. */
  doc: QuizDoc;
  /** Secret: each question's mini-game seed is derived from it (`questionSeed`). */
  seed: string;
  phase: GamePhase;
  paused: boolean;
  pausedAt: number | null;
  /** Paused because the server restarted mid-question (cleared on resume). */
  restored: boolean;
  /** Time left on the deadline when paused. */
  remainingMs: number | null;
  locked: boolean;
  /** Player cap for this game (admin setting when it opened). */
  maxPlayers: number;
  /** Host switch for emoji reactions. */
  reactionsOn: boolean;
  /** The enabled awards as configured when the game opened. */
  awardStyles: AwardStyle[];
  /** Picked at the podium, presented one by one in the awards phase. */
  awards: GameAward[];
  /** The award on screen (awards phase); -1 before. */
  awardIndex: number;
  /** -1 in the lobby. */
  questionIndex: number;
  /** When betting closes (wager phase). */
  wagerEndsAt: number | null;
  introEndsAt: number | null;
  openedAt: number | null;
  closesAt: number | null;
  /** When GameManager should call onDeadline (null = waiting for the host). */
  deadline: number | null;
  reveal: RevealInfo | null;
  /** Buzz in: the turn being played (the question's clock is stopped: `closesAt` is null). */
  buzz: LiveBuzz | null;
  /** Ranks just before the last question was scored (leaderboard movement). */
  prevRanks: Map<string, number>;
  players: Map<string, LivePlayer>;
  /** clientIds of kicked players. */
  banned: Set<string>;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  lastActivity: number;
  persisted: boolean;
}

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: LiveErrorCode };
const err = (error: LiveErrorCode) => ({ ok: false as const, error });

/** Every award that is on by default, with its default name and emoji. */
export const defaultAwardStyles = (): AwardStyle[] => AWARDS.map(defaultStyle).filter((s) => s.enabled);

export function createGame(o: {
  pin: string;
  quizId: number;
  hostId: number;
  doc: QuizDoc;
  now: number;
  maxPlayers?: number;
  awards?: AwardStyle[];
}): LiveGame {
  return {
    pin: o.pin,
    quizId: o.quizId,
    hostId: o.hostId,
    title: o.doc.title,
    doc: o.doc,
    seed: randomBytes(16).toString('hex'),
    phase: 'lobby',
    paused: false,
    pausedAt: null,
    restored: false,
    remainingMs: null,
    locked: false,
    maxPlayers: Math.min(o.maxPlayers ?? MAX_PLAYERS, MAX_PLAYERS),
    reactionsOn: true,
    awardStyles: (o.awards ?? defaultAwardStyles()).filter((s) => s.enabled),
    awards: [],
    awardIndex: -1,
    questionIndex: -1,
    wagerEndsAt: null,
    introEndsAt: null,
    openedAt: null,
    closesAt: null,
    deadline: null,
    reveal: null,
    buzz: null,
    prevRanks: new Map(),
    players: new Map(),
    banned: new Set(),
    createdAt: o.now,
    startedAt: null,
    endedAt: null,
    lastActivity: o.now,
    persisted: false,
  };
}

/**
 * The current question's seed for mini games: the same for every player, new
 * for every question and game, and not guessable from earlier ones.
 */
export const questionSeed = (g: LiveGame) => createHash('sha256').update(`${g.seed}:${g.questionIndex}`).digest('hex').slice(0, 16);
/** Mini games: answers may be at most this many ticks ahead of the server's clock (a phone's clock is a bit off). */
const TICK_SLACK = 50;

export const currentQuestion = (g: LiveGame): Question | undefined => g.doc.questions[g.questionIndex];
export const isOver = (g: LiveGame) => g.phase === 'podium' || g.phase === 'awards' || g.phase === 'ended';

/** Reactions only between questions: never while one is on screen (no distraction, no load during the answer storm). */
const REACTION_PHASES = new Set<GamePhase>(['lobby', 'reveal', 'leaderboard', 'podium', 'awards']);
export const reactionsAllowed = (g: LiveGame) => g.reactionsOn && REACTION_PHASES.has(g.phase);

// ------------------------------------------------------------------ players

/** "Ana", "Ana 2", "Ana 3"… (case-insensitive), always within NAME_MAX. */
export function uniqueName(g: LiveGame, wanted: string): string {
  const taken = new Set([...g.players.values()].map((p) => p.name.toLowerCase()));
  const base = cleanName(wanted) || 'Player';
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const name = base.slice(0, NAME_MAX - suffix.length) + suffix;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export function findByClientId(g: LiveGame, clientId: string): LivePlayer | undefined {
  for (const p of g.players.values()) if (p.clientId === clientId) return p;
  return undefined;
}

/** Join (or re-join with the same clientId, keeping score and name). */
export function join(
  g: LiveGame,
  o: { clientId: string; name: string; now: number },
): Result<{ player: LivePlayer; rejoined: boolean }> {
  if (g.banned.has(o.clientId)) return err('kicked');
  const existing = findByClientId(g, o.clientId);
  if (existing?.seat) return err('bad_request'); // a seat is the presenter's, not a phone's
  if (existing) {
    existing.connected = true;
    return { ok: true, player: existing, rejoined: true };
  }
  if (isOver(g)) return err('game_locked');
  if (g.locked) return err('game_locked');
  if (g.players.size >= g.maxPlayers) return err('game_full');
  if (!isNameAllowed(o.name)) return err('name_not_allowed');
  const player = newPlayer(g, o.clientId, o.name, o.now);
  g.players.set(player.id, player);
  g.lastActivity = o.now;
  return { ok: true, player, rejoined: false };
}

function newPlayer(g: LiveGame, clientId: string, name: string, now: number, seat: number | null = null): LivePlayer {
  return {
    id: randomBytes(8).toString('hex'),
    clientId,
    name: uniqueName(g, name),
    score: 0,
    streak: 0,
    correctCount: 0,
    correctMs: 0,
    connected: true,
    socketId: null,
    rtts: [],
    joinedAt: now,
    answers: new Map(),
    bets: new Map(),
    lastResult: null,
    comeback: false,
    ranks: [],
    idle: 0,
    seat,
  };
}

/** The player playing on a controller seat. */
export function seatPlayer(g: LiveGame, seat: number): LivePlayer | undefined {
  return findByClientId(g, seatClientId(seat));
}

/**
 * A controller seat joins (its big button, on the presenter page) or comes back
 * online. The host is trusted: no name blocklist, but the lobby lock and the
 * player cap still apply to new seats.
 */
export function joinSeat(g: LiveGame, o: { seat: number; name: string; now: number }): Result<{ player: LivePlayer; rejoined: boolean }> {
  const existing = seatPlayer(g, o.seat);
  if (existing) {
    existing.connected = true;
    return { ok: true, player: existing, rejoined: true };
  }
  if (isOver(g) || g.locked) return err('game_locked');
  if (g.players.size >= g.maxPlayers) return err('game_full');
  const player = newPlayer(g, seatClientId(o.seat), o.name, o.now, o.seat);
  g.players.set(player.id, player);
  g.lastActivity = o.now;
  return { ok: true, player, rejoined: false };
}

/** Questions a controller seat can't answer (too many options, or a type without buttons). */
export const buttonlessQuestions = (g: LiveGame) => g.doc.questions.flatMap((q, i) => (buttonsPlayable(q) ? [] : [i]));
const hasSeats = (g: LiveGame) => [...g.players.values()].some((p) => p.seat !== null);

/** Lobby only: leave questions out of this game (the quiz itself is untouched). At least one must remain. */
export function skipQuestions(g: LiveGame, indexes: number[], now: number): Result {
  if (g.phase !== 'lobby') return err('wrong_phase');
  const drop = new Set(indexes);
  if (![...drop].every((i) => Number.isInteger(i) && i >= 0 && i < g.doc.questions.length)) return err('bad_request');
  const questions = g.doc.questions.filter((_, i) => !drop.has(i));
  if (!questions.length) return err('bad_request');
  g.doc = { ...g.doc, questions };
  g.lastActivity = now;
  return { ok: true };
}

/** Host renames a player (no blocklist: the host decides). Keeps names unique. */
export function renamePlayer(g: LiveGame, playerId: string, wanted: string, now: number): Result {
  const p = g.players.get(playerId);
  if (!p) return err('not_in_game');
  if (!cleanName(wanted)) return err('bad_request');
  const old = p.name;
  p.name = ''; // so the player's own current name doesn't count as taken
  p.name = uniqueName(g, wanted);
  if (p.name !== old) g.lastActivity = now;
  return { ok: true };
}

/** Remove a player; kicked players can't come back with the same device. */
export function removePlayer(g: LiveGame, playerId: string, now: number, ban: boolean): void {
  const p = g.players.get(playerId);
  if (!p) return;
  dropTurn(g, playerId, now);
  g.players.delete(playerId);
  if (ban) g.banned.add(p.clientId);
  maybeCloseEarly(g, now);
}

export function setConnected(g: LiveGame, playerId: string, connected: boolean, now: number): void {
  const p = g.players.get(playerId);
  if (!p) return;
  p.connected = connected;
  if (!connected) {
    p.socketId = null;
    dropTurn(g, playerId, now);
    maybeCloseEarly(g, now);
  }
}

// ---------------------------------------------------------------- lifecycle

export function start(g: LiveGame, now: number): Result {
  if (g.phase !== 'lobby') return err('wrong_phase');
  if (g.players.size === 0) return err('no_players');
  // Seats can only press buttons: the host skips what they can't answer first.
  if (hasSeats(g) && buttonlessQuestions(g).length) return err('seats_incompatible');
  g.startedAt = now;
  if (g.doc.settings.lockLobbyOnStart) g.locked = true;
  enterQuestion(g, 0, now);
  return { ok: true };
}

function enterQuestion(g: LiveGame, index: number, now: number): void {
  g.questionIndex = index;
  g.reveal = null;
  g.buzz = null;
  markComeback(g);
  g.openedAt = null;
  g.closesAt = null;
  if (isWager(currentQuestion(g)!)) {
    g.phase = 'wager';
    g.wagerEndsAt = now + WAGER_MS;
    g.deadline = g.wagerEndsAt;
    return;
  }
  enterIntro(g, now);
}

/** Show the question (reading time first, if any). */
function enterIntro(g: LiveGame, now: number): void {
  g.wagerEndsAt = null;
  const readMs = g.doc.settings.readSeconds * 1000;
  if (readMs > 0) {
    g.phase = 'intro';
    g.introEndsAt = now + readMs;
    g.deadline = g.introEndsAt;
  } else {
    openQuestion(g, now);
  }
}

/**
 * Freeze who gets the comeback bonus for this question: players strictly below
 * the median score. Not on the first question, when everyone is tied at 0.
 */
function markComeback(g: LiveGame): void {
  const players = [...g.players.values()];
  const on = g.doc.settings.comebackBonus && g.questionIndex > 0;
  const s = players.map((p) => p.score).sort((a, b) => a - b);
  const mid = s.length / 2;
  const median = s.length % 2 ? s[Math.floor(mid)] : (s[mid - 1] + s[mid]) / 2;
  for (const p of players) p.comeback = on && p.score < median;
}

function openQuestion(g: LiveGame, now: number): void {
  const q = currentQuestion(g)!;
  g.phase = 'open';
  g.introEndsAt = null;
  g.openedAt = now;
  g.closesAt = now + q.timeLimitSec * 1000;
  g.buzz = null;
  // Cash out: the question ends at its (secret) crash; the countdown still shows the time limit.
  const cutoff = cutoffOf(q, questionSeed(g));
  g.deadline = (cutoff === null ? g.closesAt : Math.min(g.closesAt, now + cutoff)) + ANSWER_GRACE_MS;
}

/** Score everyone for the current question and show the answer. */
function closeQuestion(g: LiveGame, now: number): void {
  const q = currentQuestion(g)!;
  const i = g.questionIndex;
  const s = g.doc.settings;
  const seed = questionSeed(g);
  const turns = turnsOf(q) !== null;
  const penalty = penaltyOf(q);
  let answered = 0;
  g.buzz = null;
  // Before the first question everyone is tied, so there's no movement to show.
  g.prevRanks = i === 0 ? new Map() : new Map(rankings(g).map((p, r) => [p.id, r + 1]));

  // Types that score from everyone's answers (Odd one out) or write a secret in (Cash out).
  const withAnswers = [...g.players.values()].filter((p) => p.answers.has(i));
  const closed = closeAnswers(
    q,
    withAnswers.map((p) => p.answers.get(i)!.answer),
    seed,
  );
  if (closed)
    withAnswers.forEach((p, k) => {
      const a = p.answers.get(i)!;
      a.answer = closed[k].answer;
      a.fraction = closed[k].fraction;
    });

  for (const p of g.players.values()) {
    const a = p.answers.get(i);
    if (a) answered++;
    const fraction = a?.fraction ?? 0;
    // Warm-up (0-point) questions don't touch streaks; nor does not buzzing in (only one player can be right).
    if (q.points > 0 && (a || !turns)) p.streak = fraction === 1 ? p.streak + 1 : 0;
    let points = a
      ? scoreAnswer({ points: q.points, timeLimitSec: q.timeLimitSec, speedBonus: q.speedBonus && !isUntimed(q.type), speedWeight: s.speedWeight, fraction, responseMs: a.responseMs })
      : 0;
    // A wrong answer can cost points (Buzz in), never below 0. (Not -lost: no -0.)
    if (a && fraction === 0 && penalty > 0) points = 0 - Math.min(p.score, Math.round(q.points * penalty));
    // Streak bonus: +10% of the question's points per consecutive correct answer after the first, max +50%.
    if (points > 0 && s.streakBonus && p.streak > 1) points += Math.round(q.points * Math.min(0.5, 0.1 * (p.streak - 1)));
    const comebackBonus = points > 0 && p.comeback ? Math.round(q.points * COMEBACK_SHARE * fraction) : 0;
    points += comebackBonus;
    if (a) a.points = points;
    p.score += points;
    // A bet is won only with a fully right answer; otherwise it's lost (never below 0).
    const bet = isWager(q) ? p.bets.get(i) : undefined;
    if (bet) {
      const lost = Math.min(bet.amount, p.score);
      bet.delta = fraction === 1 ? bet.amount : 0 - lost; // not -lost: no -0 when nothing was lost
      p.score += bet.delta;
    }
    if (a && fraction === 1) {
      p.correctCount++;
      p.correctMs += a.responseMs;
    }
    if (!a && p.connected && !turns) p.idle++;
    const wager = bet && bet.amount > 0 ? { amount: bet.amount, delta: bet.delta! } : null;
    p.lastResult = { questionIndex: i, answered: !!a, fraction, points, streak: p.streak, comebackBonus, wager };
  }
  // Rank history, for the awards (comeback kid, rollercoaster…).
  rankings(g).forEach((p, r) => {
    while (p.ranks.length < i) p.ranks.push(null);
    p.ranks[i] = r + 1;
  });

  g.reveal = { solution: solutionOf(q), summary: summarizeAnswers(q, answerEntries(g), { seed }), answered, explanation: q.explanation };
  g.phase = 'reveal';
  g.deadline = s.autoAdvance ? now + AUTO_ADVANCE_MS : null;
}

function afterReveal(g: LiveGame, now: number): void {
  const i = g.questionIndex;
  if (i >= g.doc.questions.length - 1) return toPodium(g, now);
  if ((i + 1) % g.doc.settings.leaderboardEvery === 0) {
    g.phase = 'leaderboard';
    g.deadline = g.doc.settings.autoAdvance ? now + AUTO_ADVANCE_MS : null;
  } else {
    enterQuestion(g, i + 1, now);
  }
}

function toPodium(g: LiveGame, now: number): void {
  g.phase = 'podium';
  g.deadline = null;
  g.endedAt = now;
  g.awards = pickAwards(g, rankings(g));
  g.awardIndex = -1;
}

/** Podium → each award in turn → ended (straight to ended when nobody won one). */
function nextAward(g: LiveGame, now: number): void {
  if (g.awardIndex >= g.awards.length - 1) return end(g, now);
  g.phase = 'awards';
  g.awardIndex++;
  g.deadline = g.doc.settings.autoAdvance ? now + AUTO_ADVANCE_MS : null;
}

/** End now (host pressed End). Scores so far stand; an open question isn't scored. */
export function end(g: LiveGame, now: number): void {
  g.phase = 'ended';
  g.deadline = null;
  g.paused = false;
  g.restored = false;
  g.endedAt ??= now;
}

/** The host's universal "Next" button. */
export function next(g: LiveGame, now: number): Result {
  if (g.paused) return err('paused');
  g.lastActivity = now;
  switch (g.phase) {
    case 'lobby':
      return start(g, now);
    case 'wager':
      enterIntro(g, now);
      break;
    case 'intro':
      openQuestion(g, now);
      break;
    case 'open':
      closeQuestion(g, now);
      break;
    case 'reveal':
      afterReveal(g, now);
      break;
    case 'leaderboard':
      enterQuestion(g, g.questionIndex + 1, now);
      break;
    case 'podium':
    case 'awards':
      nextAward(g, now);
      break;
    case 'ended':
      return err('wrong_phase');
  }
  return { ok: true };
}

/** Timer fired. Ignored if stale (paused, or the deadline moved). */
export function onDeadline(g: LiveGame, now: number): boolean {
  if (g.paused || g.deadline === null || now < g.deadline) return false;
  // A turn ran out (Buzz in): that's a wrong answer, and the question goes on.
  if (g.phase === 'open' && g.buzz) {
    const b = g.buzz;
    const p = g.players.get(b.playerId);
    const turns = turnsOf(currentQuestion(g)!);
    if (p && turns) endTurn(g, p, turns.verdict(b.ms, false), now);
    else dropTurn(g, b.playerId, now);
    return true;
  }
  if (g.phase === 'wager' || g.phase === 'intro' || g.phase === 'open' || g.phase === 'reveal' || g.phase === 'leaderboard' || g.phase === 'awards') {
    next(g, now);
    return true;
  }
  return false;
}

/** Pausing freezes the clock: on resume every timestamp shifts by the pause length. */
export function setPaused(g: LiveGame, paused: boolean, now: number): void {
  if (paused === g.paused || isOver(g)) return;
  g.lastActivity = now;
  if (paused) {
    g.paused = true;
    g.pausedAt = now;
    g.remainingMs = g.deadline === null ? null : Math.max(0, g.deadline - now);
    g.deadline = null;
    return;
  }
  const delta = now - (g.pausedAt ?? now);
  if (g.wagerEndsAt !== null) g.wagerEndsAt += delta;
  if (g.introEndsAt !== null) g.introEndsAt += delta;
  if (g.openedAt !== null) g.openedAt += delta;
  if (g.closesAt !== null) g.closesAt += delta;
  if (g.buzz) {
    g.buzz.at += delta;
    if (g.buzz.endsAt !== null) g.buzz.endsAt += delta;
  }
  if (g.remainingMs !== null) g.deadline = now + g.remainingMs;
  g.paused = false;
  g.restored = false;
  g.pausedAt = null;
  g.remainingMs = null;
}

/**
 * A game back from a checkpoint (`savedAt`) after a restart. A running clock
 * is frozen as of the snapshot, so nobody loses answer time to the downtime,
 * and the host resumes once players have reconnected.
 */
export function restoreAfterRestart(g: LiveGame, savedAt: number): void {
  if (g.phase === 'lobby' || isOver(g)) return;
  // Everyone is offline now: a turn being played (Buzz in) is lost, its question goes on.
  if (g.buzz) resumeClock(g, savedAt);
  if (g.paused) {
    g.restored = true;
    return;
  }
  if (g.deadline === null) return; // waiting for the host's Next anyway
  g.paused = true;
  g.restored = true;
  g.pausedAt = savedAt;
  g.remainingMs = Math.max(0, g.deadline - savedAt);
  g.deadline = null;
}

// ------------------------------------------------------------------ answers

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export function latencyCompMs(p: LivePlayer): number {
  return Math.min(MAX_LATENCY_COMP_MS, Math.round(median(p.rtts) / 2));
}

/**
 * Record a player's answer. The server's clock decides the response time
 * (minus capped latency compensation); first answer is final.
 */
export function submitAnswer(g: LiveGame, playerId: string, questionIndex: number, answer: unknown, now: number): Result {
  const p = g.players.get(playerId);
  if (!p) return err('not_in_game');
  if (g.paused) return err('paused');
  if (questionIndex !== g.questionIndex) return err('too_late');
  if (g.phase !== 'open') return err(g.phase === 'intro' ? 'wrong_phase' : 'too_late');
  if (p.answers.has(questionIndex)) return err('already_answered');
  const q = currentQuestion(g)!;
  if (turnsOf(q)) return turnAnswer(g, p, q, answer, now);
  if (now > g.closesAt! + ANSWER_GRACE_MS) return err('too_late');
  const sinceOpen = now - g.openedAt!;
  const responseMs = Math.min(q.timeLimitSec * 1000, Math.max(0, sinceOpen - latencyCompMs(p)));
  // Cash out: nothing after the crash.
  const cutoff = cutoffOf(q, questionSeed(g));
  if (cutoff !== null && responseMs >= cutoff) return err('too_late');
  // A mini game is replayed from the seed, only as far as it can have got by now.
  const accepted = acceptAnswer(q, answer, {
    seed: questionSeed(g),
    maxTicks: Math.floor((sinceOpen - CATCH_START_MS) / TICK_MS) + TICK_SLACK,
    elapsedMs: responseMs,
  });
  if (!accepted) return err('bad_request');
  p.answers.set(questionIndex, { answer: accepted.answer, fraction: grade(q, accepted.answer), responseMs, points: 0 });
  g.lastActivity = now;
  maybeCloseEarly(g, now);
  return { ok: true };
}

// -------------------------------------------------------------------- turns
// Buzz in: the first to buzz gets a turn and the question's clock stops; a
// right answer ends the question, a wrong one (or the turn running out) gives
// the others another go.

/** A player buzzes on the current buzzer question. */
export function buzzIn(g: LiveGame, playerId: string, questionIndex: number, now: number): Result {
  const p = g.players.get(playerId);
  if (!p) return err('not_in_game');
  if (g.paused) return err('paused');
  if (questionIndex !== g.questionIndex) return err('too_late');
  if (g.phase !== 'open') return err(g.phase === 'intro' ? 'wrong_phase' : 'too_late');
  const q = currentQuestion(g)!;
  const turns = turnsOf(q);
  if (!turns) return err('wrong_phase');
  if (p.answers.has(questionIndex)) return err('already_answered');
  // Someone else was first.
  if (g.buzz || g.closesAt === null || now > g.closesAt + ANSWER_GRACE_MS) return err('too_late');
  const ms = Math.min(q.timeLimitSec * 1000, Math.max(0, now - g.openedAt! - latencyCompMs(p)));
  const endsAt = turns.turnMs === null ? null : now + turns.turnMs;
  g.buzz = { playerId, at: now, ms, endsAt, left: Math.max(0, g.closesAt - now) };
  g.closesAt = null;
  g.deadline = endsAt === null ? null : endsAt + ANSWER_GRACE_MS;
  g.lastActivity = now;
  return { ok: true };
}

/** The answer of the player whose turn it is (options; a judged turn's comes from the host). */
function turnAnswer(g: LiveGame, p: LivePlayer, q: Question, answer: unknown, now: number): Result {
  const b = g.buzz;
  if (!b || b.playerId !== p.id || b.endsAt === null) return err('wrong_phase');
  if (now > b.endsAt + ANSWER_GRACE_MS) return err('too_late');
  // The response time is when they buzzed.
  const accepted = acceptAnswer(q, answer, { seed: questionSeed(g), maxTicks: 0, elapsedMs: b.ms });
  if (!accepted) return err('bad_request');
  endTurn(g, p, accepted.answer, now);
  return { ok: true };
}

/** The host marks the turn's spoken answer right or wrong (judged buzzer questions). */
export function judge(g: LiveGame, questionIndex: number, right: boolean, now: number): Result {
  if (g.paused) return err('paused');
  if (g.phase !== 'open' || questionIndex !== g.questionIndex) return err('wrong_phase');
  const b = g.buzz;
  const turns = turnsOf(currentQuestion(g)!);
  if (!b || !turns || turns.turnMs !== null) return err('wrong_phase');
  const p = g.players.get(b.playerId);
  if (!p) {
    dropTurn(g, b.playerId, now);
    return err('not_in_game');
  }
  endTurn(g, p, turns.verdict(b.ms, right), now);
  return { ok: true };
}

/** The turn's answer is in: a right one ends the question, otherwise its clock goes on. */
function endTurn(g: LiveGame, p: LivePlayer, answer: Answer, now: number): void {
  const q = currentQuestion(g)!;
  const fraction = grade(q, answer);
  p.answers.set(g.questionIndex, { answer, fraction, responseMs: g.buzz!.ms, points: 0 });
  g.lastActivity = now;
  if (fraction === 1) return closeQuestion(g, now);
  resumeClock(g, now);
  maybeCloseEarly(g, now);
}

/** The player with the turn left: nobody answered, the question goes on (they may buzz again). */
function dropTurn(g: LiveGame, playerId: string, now: number): void {
  if (g.phase === 'open' && g.buzz?.playerId === playerId) resumeClock(g, now);
}

/** End the turn and restart the question's clock where it stopped (paused: as of the pause). */
function resumeClock(g: LiveGame, now: number): void {
  const b = g.buzz;
  if (!b) return;
  const t = g.paused ? (g.pausedAt ?? now) : now;
  g.buzz = null;
  // The turn didn't count as question time (later buzzers' response times).
  g.openedAt! += Math.max(0, t - b.at);
  g.closesAt = t + b.left;
  if (g.paused) g.remainingMs = b.left + ANSWER_GRACE_MS;
  else g.deadline = g.closesAt + ANSWER_GRACE_MS;
}

/** Place a bet on the current wager question. The stake is fixed now; first bet is final. */
export function submitBet(g: LiveGame, playerId: string, questionIndex: number, share: unknown, now: number): Result {
  const p = g.players.get(playerId);
  if (!p) return err('not_in_game');
  if (g.paused) return err('paused');
  if (questionIndex !== g.questionIndex || g.phase !== 'wager') return err('too_late');
  if (p.bets.has(questionIndex)) return err('already_answered');
  if (!(WAGER_SHARES as readonly unknown[]).includes(share)) return err('bad_request');
  const q = currentQuestion(g)!;
  p.bets.set(questionIndex, { share: share as number, amount: wagerStake(p.score, q.points, share as number), delta: null });
  g.lastActivity = now;
  maybeCloseEarly(g, now);
  return { ok: true };
}

/** Move on as soon as every connected player has answered (or, in the wager phase, bet). */
export function maybeCloseEarly(g: LiveGame, now: number): void {
  if ((g.phase !== 'open' && g.phase !== 'wager') || g.paused) return;
  const connected = [...g.players.values()].filter((p) => p.connected);
  if (!connected.length) return;
  const i = g.questionIndex;
  if (g.phase === 'open' && connected.every((p) => p.answers.has(i))) closeQuestion(g, now);
  else if (g.phase === 'wager' && connected.every((p) => p.bets.has(i))) enterIntro(g, now);
}

/** The answers to the current question, for the type's summary (reveal, host tally). */
export function answerEntries(g: LiveGame) {
  const out: { name: string; answer: Answer; fraction: number; responseMs: number }[] = [];
  for (const p of g.players.values()) {
    const a = p.answers.get(g.questionIndex);
    if (a) out.push({ name: p.name, answer: a.answer, fraction: a.fraction, responseMs: a.responseMs });
  }
  return out;
}

export function answeredCount(g: LiveGame): number {
  let n = 0;
  for (const p of g.players.values()) if (p.answers.has(g.questionIndex)) n++;
  return n;
}

/** Score desc, then faster total correct time, then who joined first. */
export function rankings(g: LiveGame): LivePlayer[] {
  return [...g.players.values()].sort((a, b) => b.score - a.score || a.correctMs - b.correctMs || a.joinedAt - b.joinedAt);
}
