// The live-game state machine. Pure apart from id generation: every function
// takes `now` and mutates the game, so it's unit-testable with a fake clock.
// GameManager owns the timers and sockets; this file owns the rules.
//
// lobby → ([wager] → intro → open → reveal → [leaderboard])×N → podium → [awards] → ended
import { createHash, randomBytes, randomInt } from 'crypto';
import { AWARDS, defaultStyle, type AwardStyle, type GameAward } from '../../../shared/awards';
import {
  NAME_MAX,
  WAGER_MS,
  cleanName,
  type BombOutcome,
  type DartOutcome,
  type GamePhase,
  type LiveErrorCode,
  type QuestionResult,
  type RevealInfo,
} from '../../../shared/protocol';
import { isNameAllowed } from '../../../shared/names';
import { CATCH_START_MS, TICK_MS } from '../../../shared/catchGame';
import { seatClientId } from '../../../shared/controllers';
import { positionPct, sectionAt, sectionsOf, sharedPositions } from '../../../shared/games';
import {
  acceptAnswer,
  bombOf,
  buttonsPlayable,
  closeAnswers,
  cutoffOf,
  dartOf,
  grade,
  isAloud,
  isSolo,
  isUntimed,
  isWager,
  penaltyOf,
  solutionOf,
  summarizeAnswers,
  turnsOf,
  type Answer,
  type DartAnswer,
  type DartStep,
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
/** Pass the bomb: how long the outcome of a question shows before the next one opens by itself (the fuse doesn't burn meanwhile). */
export const BOMB_PASS_MS = 2500;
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
  /** Time that was left on the question (ms), for when the clock resumes; null without a time limit. */
  left: number | null;
}

/** Pass the bomb: the fuse and who holds it, kept from one bomb question to the next. */
export interface LiveBomb {
  holderId: string;
  /** What was left of the whole fuse when the question opened, or once it ended (ms). A secret: no view sends it. */
  left: number;
  /** How much of the fuse's end is inside the bomb, out of sight (ms): random, and as secret. */
  hidden: number;
  /** A new fuse (its first question gets the reading time). */
  fresh: boolean;
  /** How the current question ended. */
  outcome: BombOutcome | null;
  /** Who gets it next, once passed. */
  nextId: string | null;
}

/** Poisonous dart: the question's betting, and who has to answer. The step's clock is `openedAt`–`closesAt`. */
export interface LiveDart {
  step: DartStep;
  /** The highest bet (0: none yet) and whose it is. */
  top: number;
  bidderId: string | null;
  /** Who the bidder can pick, in button order (fixed when the picking starts). */
  targets: string[];
  targetId: string | null;
  /** The target was drawn: the bidder didn't pick in time. */
  random: boolean;
  outcome: DartOutcome | null;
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
  /** What points won in this game are worth, in % (position bonus; 100 in the first game). */
  pct: number;
  /** Score when the current game began (what players see until it ends). */
  gameScore: number;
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
  /** Pass the bomb: on its questions only (null when nobody is in the game). */
  bomb: LiveBomb | null;
  /** Poisonous dart: on its questions only, once open. */
  dart: LiveDart | null;
  /** Ranks just before the last question was scored, or the last game began (leaderboard movement). */
  prevRanks: Map<string, number>;
  players: Map<string, LivePlayer>;
  /** clientIds of kicked players. */
  banned: Set<string>;
  /** Phones standing in for controllers: the key each one shows, and its socket while connected. */
  phones: { seat: number; key: string; socketId: string | null }[];
  /** Names the host gave the controllers' teams, by seat: a seat that joins (again) takes its own. */
  seatNames: Record<number, string>;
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
    bomb: null,
    dart: null,
    prevRanks: new Map(),
    players: new Map(),
    banned: new Set(),
    phones: [],
    seatNames: {},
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
/** The quiz is split into games: scores only show when one ends, and tied players share a position. */
export const hasGames = (g: LiveGame) => sectionsOf(g.doc).length > 0;
const SCORE_PHASES = new Set<GamePhase>(['lobby', 'leaderboard', 'podium', 'awards', 'ended']);
export const scoresHidden = (g: LiveGame) => hasGames(g) && !SCORE_PHASES.has(g.phase);
/** How long the question shows before its answers (the host reads it out: no wait, they can buzz at once). */
export const readMs = (g: LiveGame): number => {
  const q = currentQuestion(g);
  if (q && isAloud(q)) return 0;
  // The dart: the betting is reading time enough.
  if (q && dartOf(q)) return 0;
  // The bomb: time to see who it landed on when a fuse is lit, then the questions come one after another.
  if (q && bombOf(q) && !g.bomb?.fresh) return 0;
  return 1000 * (sectionAt(g.doc, g.questionIndex)?.readSeconds ?? g.doc.settings.readSeconds);
};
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
    score: g.doc.settings.startPoints,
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
    pct: 100,
    gameScore: g.doc.settings.startPoints,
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
  const player = newPlayer(g, seatClientId(o.seat), g.seatNames[o.seat] ?? o.name, o.now, o.seat);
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
  if (p.seat !== null) g.seatNames[p.seat] = p.name;
  if (p.name !== old) g.lastActivity = now;
  return { ok: true };
}

/** Host names a controller's team, before or after it joins (`own` false: back to the seat's colour, `wanted`). */
export function nameSeat(g: LiveGame, seat: number, wanted: string, own: boolean, now: number): Result {
  const name = cleanName(wanted);
  if (!name) return err('bad_request');
  const p = seatPlayer(g, seat);
  if (p) renamePlayer(g, p.id, name, now);
  else g.seatNames[seat] = name;
  if (!own) delete g.seatNames[seat];
  g.lastActivity = now;
  return { ok: true };
}

/** Remove a player; kicked players can't come back with the same device. */
export function removePlayer(g: LiveGame, playerId: string, now: number, ban: boolean): void {
  const p = g.players.get(playerId);
  if (!p) return;
  dropTurn(g, playerId, now);
  g.players.delete(playerId);
  // Someone else gets the bomb; the fuse goes on.
  if (g.bomb?.holderId === playerId && g.bomb.outcome === null) {
    const p = randomPlayer(g);
    if (p) g.bomb.holderId = p.id;
    else g.bomb = null;
  }
  leaveDart(g, playerId, now);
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
  g.bomb = bombFor(g, index);
  g.dart = null;
  if (sectionAt(g.doc, index)?.from === index) enterGame(g);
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

/** A new game begins: note where everyone stands, and what their points will be worth. */
function enterGame(g: LiveGame): void {
  const at = positions(g);
  g.prevRanks = g.questionIndex === 0 ? new Map() : at;
  for (const p of g.players.values()) {
    p.gameScore = p.score;
    p.pct = g.doc.settings.positionBonus && g.questionIndex > 0 ? positionPct(at.get(p.id)!) : 100;
  }
}

/** Show the question (reading time first, if any). */
function enterIntro(g: LiveGame, now: number): void {
  g.wagerEndsAt = null;
  const ms = readMs(g);
  if (ms > 0) {
    g.phase = 'intro';
    g.introEndsAt = now + ms;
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
  g.buzz = null;
  if (isAloud(q)) {
    // Read out by the host: open until someone's right, everyone's out or the host moves on.
    g.closesAt = null;
    g.deadline = null;
    return;
  }
  if (dartOf(q)) {
    g.dart = { step: 'bet', top: 0, bidderId: null, targets: [], targetId: null, random: false, outcome: null };
    return dartStep(g, 'bet', now);
  }
  if (bombOf(q)) {
    // When it goes off is a secret: no closing time, just the fuse (views show the part outside the bomb). (No grace: it's off when it's off.)
    g.closesAt = null;
    g.deadline = g.bomb ? now + g.bomb.left : null;
    return;
  }
  g.closesAt = now + q.timeLimitSec * 1000;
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
  const solo = isSolo(q);
  const dart = g.dart;
  let answered = 0;
  g.buzz = null;
  // Before the first question everyone is tied, so there's no movement to show.
  // (In a quiz with games they're from when the game began: `enterGame`.)
  if (!hasGames(g)) g.prevRanks = i === 0 ? new Map() : positions(g);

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
    if (q.points > 0 && !solo && (a || !turns)) p.streak = fraction === 1 ? p.streak + 1 : 0;
    let points = a
      ? scoreAnswer({ points: q.points, timeLimitSec: q.timeLimitSec, speedBonus: q.speedBonus && !isUntimed(q.type) && !isAloud(q), speedSteps: q.speedSteps, speedWeight: s.speedWeight, fraction, responseMs: a.responseMs })
      : 0;
    // A wrong answer can cost points (Buzz in), never below 0. (Not -lost: no -0.)
    if (a && fraction === 0 && penalty > 0) points = 0 - Math.min(p.score, Math.round(q.points * penalty));
    // The bomb: a right answer only passes it on; whoever it goes off on pays.
    if (bombOf(q)) points = g.bomb?.outcome === 'boom' && g.bomb.holderId === p.id ? 0 - Math.min(p.score, q.points) : 0;
    // The dart: whoever answers right wins the bet (the bidder's side of it is settled below).
    if (dartOf(q)) points = dart?.outcome === 'right' && dart.targetId === p.id ? dart.top : 0;
    // Streak bonus: +10% of the question's points per consecutive correct answer after the first, max +50%.
    if (points > 0 && !solo && s.streakBonus && p.streak > 1) points += Math.round(q.points * Math.min(0.5, 0.1 * (p.streak - 1)));
    const comebackBonus = points > 0 && !solo && p.comeback ? Math.round(q.points * COMEBACK_SHARE * fraction) : 0;
    points += comebackBonus;
    // The position bonus applies to anything won, never to what's lost.
    const base = Math.max(0, points);
    if (points > 0) points = worth(p, points);
    if (a) a.points = points;
    p.score += points;
    // A bet is won only with a fully right answer; otherwise it's lost (never below 0).
    // (The dart's bidder wins it when the other one doesn't answer right.)
    const bet = isWager(q) || dart ? p.bets.get(i) : undefined;
    if (bet) {
      const lost = Math.min(bet.amount, p.score);
      bet.delta = (dart ? dart.outcome === 'wrong' : fraction === 1) ? worth(p, bet.amount) : 0 - lost; // not -lost: no -0 when nothing was lost
      p.score += bet.delta;
    }
    if (a && fraction === 1) {
      p.correctCount++;
      // Ties go to the fastest: having held the bomb more often mustn't count against a team.
      if (!solo) p.correctMs += a.responseMs;
    }
    if (!a && p.connected && !turns && !solo) p.idle++;
    const wager = bet && bet.amount > 0 ? { amount: bet.amount, delta: bet.delta! } : null;
    p.lastResult = { questionIndex: i, answered: !!a, fraction, points, streak: p.streak, comebackBonus, wager };
    // (The dart's stake is all there is to win; a wager's has its own line.)
    const won = dart && bet?.delta && bet.delta > 0 ? bet.amount : base;
    if (won > 0 && p.pct !== 100) p.lastResult.bonus = { base: won, pct: p.pct };
  }
  // Rank history, for the awards (comeback kid, rollercoaster…).
  rankings(g).forEach((p, r) => {
    while (p.ranks.length < i) p.ranks.push(null);
    p.ranks[i] = r + 1;
  });

  g.reveal = { solution: solutionOf(q), summary: summarizeAnswers(q, answerEntries(g), { seed }), answered, explanation: q.explanation };
  g.phase = 'reveal';
  g.deadline = s.autoAdvance ? now + AUTO_ADVANCE_MS : null;
  // The bomb goes straight on to the next question while its fuse burns; after a bang the host lights the next one.
  if (g.bomb) g.deadline = g.bomb.outcome !== 'boom' && bombRunsOn(g) ? now + BOMB_PASS_MS : null;
}

/** Points won, by the player's position after the last game. */
const worth = (p: LivePlayer, points: number) => Math.round((points * p.pct) / 100);

function afterReveal(g: LiveGame, now: number): void {
  const i = g.questionIndex;
  if (i >= g.doc.questions.length - 1) return toPodium(g, now);
  // Split into games: the scores show when one ends.
  const game = sectionAt(g.doc, i);
  if (game ? game.to === i : (i + 1) % g.doc.settings.leaderboardEvery === 0) {
    g.phase = 'leaderboard';
    g.deadline = g.doc.settings.autoAdvance ? now + AUTO_ADVANCE_MS : null;
  } else {
    enterQuestion(g, i + 1, now);
  }
}

/** Leave out the rest of this game's questions (from a reveal) and go to its scores. */
export function finishGame(g: LiveGame, questionIndex: number, now: number): Result {
  if (g.paused) return err('paused');
  if (g.phase !== 'reveal' || questionIndex !== g.questionIndex) return err('wrong_phase');
  const game = sectionAt(g.doc, questionIndex);
  if (!game) return err('bad_request');
  g.doc = { ...g.doc, questions: g.doc.questions.filter((_, i) => i <= questionIndex || i > game.to) };
  g.lastActivity = now;
  afterReveal(g, now);
  return { ok: true };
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
      if (g.dart) nextDart(g, now);
      else if (g.bomb) endBomb(g, 'skipped', fuseLeft(g, now), now);
      else closeQuestion(g, now);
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
  if (g.phase === 'open' && g.dart) {
    if (g.dart.step === 'answer') endDart(g, 'wrong', now);
    else nextDart(g, now);
    return true;
  }
  if (g.phase === 'open' && g.bomb) {
    endBomb(g, 'boom', 0, now);
    return true;
  }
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
  if (dartOf(q)) return dartMove(g, p, q, answer, now);
  if (bombOf(q)) return bombAnswer(g, p, q, answer, now);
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

/** Longest response time kept for a buzz on a question without a time limit. */
const MAX_BUZZ_MS = 240_000;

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
  if (g.buzz || (g.closesAt !== null && now > g.closesAt + ANSWER_GRACE_MS)) return err('too_late');
  const ms = Math.min(isAloud(q) ? MAX_BUZZ_MS : q.timeLimitSec * 1000, Math.max(0, now - g.openedAt! - latencyCompMs(p)));
  const endsAt = turns.turnMs === null ? null : now + turns.turnMs;
  g.buzz = { playerId, at: now, ms, endsAt, left: g.closesAt === null ? null : Math.max(0, g.closesAt - now) };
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
  if (b.left === null) return; // no time limit: nothing was running
  g.closesAt = t + b.left;
  if (g.paused) g.remainingMs = b.left + ANSWER_GRACE_MS;
  else g.deadline = g.closesAt + ANSWER_GRACE_MS;
}

// ----------------------------------------------------------------- the bomb
// Pass the bomb: one fuse runs across consecutive bomb questions, burning only
// while one is open. The deadline of an open question is the fuse's end.

/** Longest response time kept for an answer to a question without a time limit. */
const MAX_BOMB_MS = 240_000;

/** Someone at random, online if anyone is; not `except` unless there's nobody else. */
function randomPlayer(g: LiveGame, except?: string): LivePlayer | undefined {
  const all = [...g.players.values()];
  const online = all.filter((p) => p.connected);
  const from = online.length ? online : all;
  const others = from.filter((p) => p.id !== except);
  const pool = others.length ? others : from;
  return pool.length ? pool[randomInt(pool.length)] : undefined;
}

/** The bomb for a question about to start: the one burning, in the right hands, or a new one on someone at random. */
function bombFor(g: LiveGame, index: number): LiveBomb | null {
  const rules = bombOf(g.doc.questions[index]);
  if (!rules) return null;
  const old = g.bomb;
  const burning = old !== null && old.outcome !== 'boom' && sectionAt(g.doc, index)?.from !== index;
  // Whoever should have it, unless they left or went offline between questions.
  const due = burning ? g.players.get(old.outcome === 'passed' && old.nextId ? old.nextId : old.holderId) : undefined;
  const holder = due?.connected ? due : randomPlayer(g);
  if (!holder) return null;
  const hidden = burning ? old.hidden : randomInt(rules.hiddenMs[0], rules.hiddenMs[1] + 1);
  return { holderId: holder.id, left: burning ? old.left : rules.fuseMs + hidden, hidden, fresh: !burning, outcome: null, nextId: null };
}

/** Whether another question follows with the same fuse. */
function bombRunsOn(g: LiveGame): boolean {
  const i = g.questionIndex + 1;
  const q = g.doc.questions[i];
  return !!q && bombOf(q) !== null && sectionAt(g.doc, i)?.from !== i;
}

/** What's left of the fuse on the open question. */
const fuseLeft = (g: LiveGame, now: number) => Math.max(0, (g.deadline ?? now) - now);

/** The holder's answer. */
function bombAnswer(g: LiveGame, p: LivePlayer, q: Question, answer: unknown, now: number): Result {
  const b = g.bomb;
  if (!b || b.holderId !== p.id) return err('wrong_phase');
  const left = fuseLeft(g, now);
  if (left <= 0) return err('too_late');
  const responseMs = Math.min(MAX_BOMB_MS, Math.max(0, now - g.openedAt! - latencyCompMs(p)));
  const accepted = acceptAnswer(q, answer, { seed: questionSeed(g), maxTicks: 0, elapsedMs: responseMs });
  if (!accepted) return err('bad_request');
  const fraction = grade(q, accepted.answer);
  p.answers.set(g.questionIndex, { answer: accepted.answer, fraction, responseMs, points: 0 });
  g.lastActivity = now;
  if (fraction === 1) endBomb(g, 'passed', left, now);
  else {
    // The cut can be the end of it.
    const rest = left - bombOf(q)!.cutMs;
    endBomb(g, rest > 0 ? 'wrong' : 'boom', Math.max(0, rest), now);
  }
  return { ok: true };
}

/** The bomb question is over: note how, and what's left of the fuse. */
function endBomb(g: LiveGame, outcome: BombOutcome, left: number, now: number): void {
  const b = g.bomb!;
  Object.assign(b, { outcome, left, nextId: outcome === 'passed' && bombRunsOn(g) ? (randomPlayer(g, b.holderId)?.id ?? null) : null });
  const p = g.players.get(b.holderId);
  if (outcome === 'boom' && p) {
    const a = p.answers.get(g.questionIndex);
    // Kept as an answer, so the results show what it cost.
    p.answers.set(g.questionIndex, {
      answer: bombOf(currentQuestion(g)!)!.exploded(a?.answer ?? null),
      fraction: 0,
      responseMs: a?.responseMs ?? Math.min(MAX_BOMB_MS, Math.max(0, now - g.openedAt!)),
      points: 0,
    });
  }
  closeQuestion(g, now);
}

// ----------------------------------------------------------------- the dart
// Poisonous dart: betting, then the highest bidder picks who answers, then
// that player answers for the stake. Each step has its own clock.

function dartStep(g: LiveGame, step: DartStep, now: number): void {
  const rules = dartOf(currentQuestion(g)!)!;
  g.dart!.step = step;
  g.openedAt = now;
  g.closesAt = now + (step === 'bet' ? rules.betMs : step === 'pick' ? rules.pickMs : rules.answerMs);
  g.deadline = g.closesAt + ANSWER_GRACE_MS;
}

/** The betting is over: the highest bidder picks someone (controllers first: they have the buttons' order). */
function dartPick(g: LiveGame, now: number): void {
  const d = g.dart!;
  if (!d.bidderId) return endDart(g, 'nobody', now);
  const others = [...g.players.values()].filter((p) => p.id !== d.bidderId);
  const online = others.filter((p) => p.connected);
  d.targets = (online.length ? online : others).sort((a, b) => (a.seat ?? 99) - (b.seat ?? 99) || a.joinedAt - b.joinedAt).map((p) => p.id);
  if (!d.targets.length) return endDart(g, 'skipped', now);
  dartStep(g, 'pick', now);
}

function dartSend(g: LiveGame, to: string, random: boolean, now: number): void {
  Object.assign(g.dart!, { targetId: to, random });
  dartStep(g, 'answer', now);
}

/** On from the current step: the host pressed Next, or its time is up. (An answer that's skipped costs nobody anything.) */
function nextDart(g: LiveGame, now: number): void {
  const d = g.dart!;
  if (d.step === 'bet') dartPick(g, now);
  else if (d.step === 'pick') dartSend(g, d.targets[randomInt(d.targets.length)], true, now);
  else endDart(g, 'skipped', now);
}

/** What a player sends: a bet, who gets it, or the answer. Something meant for an earlier step does nothing. */
function dartMove(g: LiveGame, p: LivePlayer, q: Question, move: unknown, now: number): Result {
  const d = g.dart!;
  const rules = dartOf(q)!;
  if (typeof move !== 'object' || move === null) return err('bad_request');
  const { bet, to } = move as DartAnswer;
  if (now > g.closesAt! + ANSWER_GRACE_MS) return err('too_late');
  if (d.step === 'bet') {
    if (bet === undefined) return err('wrong_phase');
    if (!rules.bets.includes(bet)) return err('bad_request');
    if (bet <= d.top) return err('too_late'); // someone was first
    Object.assign(d, { top: bet, bidderId: p.id });
    g.lastActivity = now;
    // Nobody can top it.
    if (bet === Math.max(...rules.bets)) dartPick(g, now);
    return { ok: true };
  }
  if (d.step === 'pick') {
    if (d.bidderId !== p.id || to === undefined || now < g.openedAt! + rules.guardMs) return err('wrong_phase');
    if (!d.targets.includes(to)) return err('bad_request');
    g.lastActivity = now;
    dartSend(g, to, false, now);
    return { ok: true };
  }
  if (d.targetId !== p.id || bet !== undefined || to !== undefined) return err('wrong_phase');
  const responseMs = Math.min(rules.answerMs, Math.max(0, now - g.openedAt! - latencyCompMs(p)));
  const accepted = acceptAnswer(q, move, { seed: questionSeed(g), maxTicks: 0, elapsedMs: responseMs });
  if (!accepted) return err('bad_request');
  const fraction = grade(q, accepted.answer);
  p.answers.set(g.questionIndex, { answer: accepted.answer, fraction, responseMs, points: 0 });
  g.lastActivity = now;
  endDart(g, fraction === 1 ? 'right' : 'wrong', now);
  return { ok: true };
}

/** The dart question is over: the bidder's stake is settled like a wager (`closeQuestion`). */
function endDart(g: LiveGame, outcome: DartOutcome, now: number): void {
  const d = g.dart!;
  d.outcome = outcome;
  const bidder = d.bidderId ? g.players.get(d.bidderId) : undefined;
  // (Not a share of the score: that's for wagers.)
  if (bidder && (outcome === 'right' || outcome === 'wrong')) bidder.bets.set(g.questionIndex, { share: 0, amount: d.top, delta: null });
  closeQuestion(g, now);
}

/** Someone was removed: their bet goes, and a question that needs them is cancelled. */
function leaveDart(g: LiveGame, playerId: string, now: number): void {
  const d = g.dart;
  if (g.phase !== 'open' || !d) return;
  d.targets = d.targets.filter((id) => id !== playerId);
  const needed = d.bidderId === playerId || d.targetId === playerId;
  if (d.step === 'bet') {
    if (needed) Object.assign(d, { top: 0, bidderId: null });
  } else if (needed || !d.targets.length) endDart(g, 'skipped', now);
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
  if (g.phase === 'open' && (g.bomb || g.dart)) return; // only its holder answers, and that ends it
  const connected = [...g.players.values()].filter((p) => p.connected);
  if (!connected.length) return;
  const i = g.questionIndex;
  if (g.phase === 'open' && connected.every((p) => p.answers.has(i))) closeQuestion(g, now);
  else if (g.phase === 'wager' && connected.every((p) => p.bets.has(i))) enterIntro(g, now);
}

/** The answers to the current question, for the type's summary (reveal, host tally). */
export function answerEntries(g: LiveGame) {
  const out: { name: string; answer: Answer; fraction: number; responseMs: number; pct?: number }[] = [];
  for (const p of g.players.values()) {
    const a = p.answers.get(g.questionIndex);
    if (a) out.push({ name: p.name, answer: a.answer, fraction: a.fraction, responseMs: a.responseMs, ...(p.pct === 100 ? {} : { pct: p.pct }) });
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

/** Everyone's position (1 = first). In a quiz with games, players with the same score share it. */
export function positions(g: LiveGame, ranked = rankings(g)): Map<string, number> {
  const shared = hasGames(g) ? sharedPositions(ranked.map((p) => p.score)) : null;
  return new Map(ranked.map((p, i) => [p.id, shared ? shared[i] : i + 1]));
}
