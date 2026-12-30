// Socket protocol shared by client and server. One source of truth: change
// here first. Bump PROTOCOL_VERSION whenever an event's shape changes, so a
// stale browser tab (open across a deploy) is told to reload instead of
// sending messages the new server no longer understands.
import type { SeatLights } from './controllers';
import type { ShownAward } from './awards';
import type { Answer, AnswerSummary, Solution, DartStep } from './questionTypes';
import type { PlayIssue, PublicQuestion } from './questionTypes/common';

export const PROTOCOL_VERSION = 23;

export interface HelloRequest {
  protocol: number;
}

export type HelloResponse =
  | { ok: true; protocol: number; serverTime: number }
  | { ok: false; error: 'protocol_mismatch'; protocol: number };

// ---------------------------------------------------------------- live games

/**
 * lobby → ([wager] → intro → open → reveal → [leaderboard])×N → podium → [awards] → ended.
 * wager = players bet part of their score (wager questions only; the prompt stays hidden);
 * intro = question shown, answers hidden (reading isn't timed); open = timer
 * running; reveal = correct answer + distribution; podium = final results;
 * awards = one end-of-game award at a time (skipped when nobody won one).
 */
export type GamePhase = 'lobby' | 'wager' | 'intro' | 'open' | 'reveal' | 'leaderboard' | 'podium' | 'awards' | 'ended';

export interface LeaderboardEntry {
  playerId: string;
  name: string;
  score: number;
  rank: number;
  /** Rank before the last scored question (null before the second question), for ▲/▼ movement. */
  prevRank: number | null;
  /** Points won on the last scored question (a quiz with games: during the last game). */
  gained: number;
  /** Between games: what the points of the next one are worth for this player, in % (null: no position bonus). */
  nextPct: number | null;
  /** Consecutive correct answers (🔥 from STREAK_FLAME). */
  streak: number;
}

/** The game being played, in a quiz split into games (shared/games.ts). */
export interface GameInfo {
  title: string;
  /** 0-based, among the quiz's games. */
  index: number;
  count: number;
  /** The question's place within the game, 0-based. */
  question: number;
  questions: number;
  /** A game played letter by letter: how each one went. Null for the others. */
  letters: { letter: string; state: 'right' | 'missed' | 'now' | 'todo' }[] | null;
}

/** How long players have to place their bet on a wager question. */
export const WAGER_MS = 10_000;

/** The wager on the current question (wager questions only, until its reveal). */
export interface WagerInfo {
  points: number;
  /** The author's hint (may be empty). */
  hint: string;
  /** When betting closes (wager phase only). */
  endsAt: number | null;
  /** Players who have chosen (0% included). Bets themselves stay private. */
  decided: number;
  /** Players who bet 100%. */
  allIn: number;
  /** Players who won their bet (reveal only). */
  won: number | null;
}

/** Streaks this long or longer get a flame. */
export const STREAK_FLAME = 3;

/** The reveal of a question; `solution` and `summary` are shaped by the question type. */
export interface RevealInfo {
  /** What was right (choice: the correct tally keys; number: the value; order: the item order). */
  solution: Solution;
  /** How the room answered (choice: picks per key; number: a histogram; order: right per position). */
  summary: AnswerSummary;
  answered: number;
  explanation: string;
}

/**
 * What every player sees — identical for all players, broadcast once per
 * change, and never containing correct answers before REVEAL. Times are
 * server epoch ms; `serverNow` lets the client correct for clock skew.
 */
export interface PublicGameState {
  pin: string;
  title: string;
  phase: GamePhase;
  paused: boolean;
  /** When the pause began (server ms): countdowns show the time left as of then. */
  pausedAt: number | null;
  /** Paused because the server restarted; the host resumes once players are back. */
  restored: boolean;
  locked: boolean;
  playerCount: number;
  answeredCount: number;
  questionIndex: number;
  questionCount: number;
  /** Null in a quiz without games, and outside questions and leaderboards. */
  game: GameInfo | null;
  /** The game that comes after this screen (lobby and leaderboard): its title. */
  nextGame: string | null;
  /** Scores are kept secret until the current game ends. */
  scoresHidden: boolean;
  question: PublicQuestion | null;
  introEndsAt: number | null;
  /** Length of the intro (reading time), for the countdown bar. */
  readMs: number;
  openedAt: number | null;
  closesAt: number | null;
  /** While a mini game (Coin catch, Echo) is open: its seed, so every phone plays the same game. */
  playSeed: string | null;
  /** Buzz in: whose turn it is (the question's clock is stopped meanwhile: `closesAt` is null). */
  buzz: BuzzInfo | null;
  /** Pass the bomb: who holds it and the part of its fuse that shows (when it goes off is never sent). */
  bomb: BombInfo | null;
  /** Poisonous dart: the step being played, the bet and who's in it. */
  dart: DartInfo | null;
  reveal: RevealInfo | null;
  leaderboard: LeaderboardEntry[] | null;
  /** Whether players may send emoji reactions right now (host setting + phase). */
  reactions: boolean;
  wager: WagerInfo | null;
  /** Awards revealed so far (awards phase), all of them once ended; null before. */
  awards: ShownAward[] | null;
  /** The award on screen in the awards phase. */
  awardIndex: number;
  awardCount: number;
  serverNow: number;
}

/** A turn on a Buzz in question. */
export interface BuzzInfo {
  playerId: string;
  name: string;
  /** A controller seat's number, or null for a phone. */
  seat: number | null;
  /** When the turn runs out (server ms); null when the host judges it. */
  endsAt: number | null;
  /** When they buzzed (server ms): the question's clock stopped then… */
  at: number;
  /** …with this much time left on it (ms); null when there's no time limit. */
  left: number | null;
}

/** A player as the screens name them (Pass the bomb, Poisonous dart). */
export interface PlayerTag {
  playerId: string;
  name: string;
  /** A controller seat's number, or null for a phone. */
  seat: number | null;
  /** What the points they win are worth in this game, in % (the position bonus; 100: as they are). */
  pct: number;
}

/**
 * How a bomb question ended: a right answer (the bomb moves on), a wrong one
 * (the fuse gets shorter), it went off, or the host skipped the question.
 */
export type BombOutcome = 'passed' | 'wrong' | 'boom' | 'skipped';

export interface BombInfo {
  holder: PlayerTag;
  /** Null until the question ends. */
  outcome: BombOutcome | null;
  /** Who gets it next, once passed (null when no question is left for them). */
  next: PlayerTag | null;
  /** The part of the fuse outside the bomb. How much more burns inside, hidden, is random and never sent. */
  fuse: {
    /** While it burns: when (server time) the spark goes into the bomb; may be past. Null: it isn't burning. */
    endsAt: number | null;
    /** What shows of it (ms) while it isn't burning (0: it's inside). */
    ms: number;
    /** What the wrong answer took off the part that shows (ms). */
    cut: number;
  };
}

/**
 * How a dart question ended: whoever got it was right (they win the stake) or
 * wrong (the bidder does), nobody bet, or the host cancelled it.
 */
export type DartOutcome = 'right' | 'wrong' | 'nobody' | 'skipped';

export interface DartInfo {
  step: DartStep;
  /** The highest bet, and whose it is (the bidder, once the betting is over). */
  top: number;
  bidder: PlayerTag | null;
  /** While picking: who can get it, in button order (▲ ◆ ● ■, then the big one). */
  targets: PlayerTag[];
  /** Who has to answer. */
  target: PlayerTag | null;
  /** The bidder ran out of time: the target was drawn. */
  random: boolean;
  outcome: DartOutcome | null;
}

export interface QuestionResult {
  questionIndex: number;
  answered: boolean;
  /** 1 correct, 0 wrong, in between = partial credit. */
  fraction: number;
  points: number;
  streak: number;
  /** Part of `points` that came from the comeback bonus. */
  comebackBonus: number;
  /** The bet on a wager question: `delta` is +amount (won) or what was lost; not part of `points`. */
  wager: { amount: number; delta: number } | null;
  /** The position bonus on what was won: worth `pct` % of `base` (absent: nothing won, or nothing to multiply). */
  bonus?: { base: number; pct: number };
}

/** One player's private view (sent only to that player's sockets). */
export interface PlayerSelf {
  playerId: string;
  /**
   * The question this view was made for. `game:state` for a new question can
   * arrive just before it, so `myAnswer` / `optionOrder` only apply when it matches.
   */
  questionIndex: number;
  name: string;
  /** While `scoresHidden`: the score and rank when the current game began. */
  score: number;
  rank: number;
  streak: number;
  /** Below the median score: the comeback bonus applies to the current question. */
  comeback: boolean;
  /** My answer to the current question, if I've answered (its shape depends on the type). */
  myAnswer: Answer | null;
  /** Option (or item) ids in the order *this* player sees them (per-player shuffle). */
  optionOrder: string[] | null;
  /** My bet on the current wager question (share in %, points staked). */
  bet: { share: number; amount: number } | null;
  lastResult: QuestionResult | null;
  /** The player ranked just above me, for "x points behind Ana". */
  ahead: { name: string; gap: number } | null;
  /** My end-of-game numbers (podium onwards). */
  card: PlayerCard | null;
}

/** The personal card on a player's phone at the end (rank and score are in PlayerSelf). */
export interface PlayerCard {
  correct: number;
  /** Scored questions the player was in the game for. */
  questions: number;
  bestStreak: number;
  /** Fastest fully-correct answer. */
  fastestMs: number | null;
  avgMs: number | null;
}

export interface HostPlayer {
  id: string;
  name: string;
  score: number;
  connected: boolean;
  answered: boolean;
  /** A physical controller's seat (1–6), played through the presenter page; null for phones. */
  seat: number | null;
  /** At the reveal: how right this player's answer was (null = no answer). */
  fraction: number | null;
}

/** A phone standing in for a seat's controller (`host:phone`). */
export interface SeatPhone {
  seat: number;
  /** What the phone shows to take the seat: only in the QR code, never in a player's view. */
  key: string;
  /** Its page is open and connected. */
  on: boolean;
}

/** The host's control view: public state plus players, live tallies and answers. */
export interface HostGameState extends PublicGameState {
  quizId: number;
  players: HostPlayer[];
  /** The answers so far, summed up like at the reveal (host only, while OPEN). */
  liveSummary: AnswerSummary | null;
  /** What's right on the current question (host only: never render before REVEAL on a shared screen). */
  solution: Solution | null;
  /** The picture under an image cover before the reveal (host only, for peeking: never render it on a shared screen). */
  peekImage: string | null;
  /** A question the host reads out, before the reveal (host only: never render it on a shared screen). */
  readPrompt: string | null;
  /** Player cap for this game. */
  maxPlayers: number;
  /** Host switch for emoji reactions (on by default). */
  reactionsOn: boolean;
  /** Phones standing in for controllers. */
  phones: SeatPhone[];
  /** The names the host gave the controllers' teams, by seat (before or after they join; none: the seat's colour). */
  seatNames: Record<number, string>;
  /** In the lobby: questions controller seats can't answer (they must be skipped before a game with seats starts). */
  buttonless: { question: number; type: string; prompt: string }[] | null;
}

/** The only emojis players can send. Index = what goes over the wire. */
export const REACTIONS = ['😂', '🔥', '😮', '👏', '😭', '💀'] as const;
/** One reaction per player per this long; the server drops extra taps. */
export const REACTION_COOLDOWN_MS = 1000;
/** Reaction counts since the last batch, by index into REACTIONS. */
export type ReactionBatch = Record<number, number>;

export type LiveErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'game_not_found'
  | 'game_locked'
  | 'game_full'
  | 'name_not_allowed'
  | 'kicked'
  | 'not_in_game'
  | 'quiz_not_found'
  | 'quiz_not_ready'
  | 'feature_restricted'
  | 'too_many_games'
  | 'no_players'
  | 'too_late'
  | 'already_answered'
  | 'paused'
  | 'wrong_phase'
  | 'seats_incompatible';

export type Ack<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: LiveErrorCode; issues?: { question: number; issues: PlayIssue[] }[] };

export interface ClientToServerEvents {
  hello: (req: HelloRequest, cb: (res: HelloResponse) => void) => void;

  // Players (no account).
  'player:join': (req: { pin: string; name: string; clientId: string }, cb: (res: Ack<{ playerId: string }>) => void) => void;
  'player:rejoin': (req: { pin: string; clientId: string }, cb: (res: Ack<{ playerId: string }>) => void) => void;
  'player:answer': (req: { questionIndex: number; answer: unknown }, cb: (res: Ack) => void) => void;
  /** Bet on a wager question; `share` is one of WAGER_SHARES. First bet is final. */
  'player:bet': (req: { questionIndex: number; share: number }, cb: (res: Ack) => void) => void;
  /** Buzz in: ask for the turn (the first one wins it). */
  'player:buzz': (req: { questionIndex: number }, cb: (res: Ack) => void) => void;
  'player:leave': () => void;
  /** An emoji reaction (index into REACTIONS); fire-and-forget, rate-limited, batched. */
  'player:react': (req: { r: number }) => void;

  // Hosts (session cookie on the socket handshake).
  /** `from`: a test game with only the questions from this one (an index) on; its results aren't saved. */
  'host:open': (req: { quizId: number; from?: number }, cb: (res: Ack<{ pin: string }>) => void) => void;
  'host:attach': (req: { pin: string }, cb: (res: Ack) => void) => void;
  'host:start': (cb: (res: Ack) => void) => void;
  /**
   * Universal "advance": wager→intro (close bets), intro→open, open→reveal (close early), reveal→next, … podium→awards→ended.
   * Screens send the phase and question they showed; if the game has moved on since (betting or a question
   * closed by itself), the press is ignored with `wrong_phase` instead of skipping a step.
   */
  'host:next': (req: { phase?: GamePhase; questionIndex?: number; step?: DartStep | null }, cb: (res: Ack) => void) => void;
  'host:pause': (req: { paused: boolean }) => void;
  'host:lock': (req: { locked: boolean }) => void;
  'host:kick': (req: { playerId: string }) => void;
  'host:rename': (req: { playerId: string; name: string }, cb: (res: Ack) => void) => void;
  'host:reactions': (req: { on: boolean }) => void;
  'host:end': () => void;

  // Physical controllers (hardware/CONTROLLERS.md): the presenter page answers for each seat.
  /** A seat's controller came online (joins the game as a player named `name`, or reconnects) or went offline. */
  'host:seat': (req: { seat: number; name: string; online: boolean }, cb: (res: Ack) => void) => void;
  /** Name a seat's team, whether it's in yet or not. `own` false: back to its colour (`name` in the host's language). */
  'host:seatName': (req: { seat: number; name: string; own: boolean }, cb: (res: Ack) => void) => void;
  /** A controller seat buzzes (Buzz in), from the presenter page that owns it. */
  'host:seatBuzz': (req: { seat: number; questionIndex: number }, cb: (res: Ack) => void) => void;
  /** Buzz in, judged: the spoken answer of the player whose turn it is was right or wrong. */
  /** At a reveal: leave out the rest of this game's questions and go to its scores. */
  'host:finishGame': (req: { questionIndex: number }, cb: (res: Ack) => void) => void;
  'host:judge': (req: { questionIndex: number; right: boolean }, cb: (res: Ack) => void) => void;
  'host:seatAnswer': (req: { seat: number; questionIndex: number; answer: unknown }, cb: (res: Ack) => void) => void;
  'host:seatBet': (req: { seat: number; questionIndex: number; share: number }, cb: (res: Ack) => void) => void;
  /** Let a phone stand in for this seat's controller (a new key each time; it comes in `HostGameState.phones`), or stop it. */
  'host:phone': (req: { seat: number; on: boolean }, cb: (res: Ack) => void) => void;
  /** From the presenter page to a seat's phone: its buttons' lights (null: nobody is listening), and a buzz (ms). */
  'host:phoneShow': (req: { seat: number; lights?: SeatLights | null; buzz?: number }) => void;

  // A phone standing in for a controller: a set of buttons for the presenter page, not a player.
  'pad:join': (req: { pin: string; seat: number; key: string }, cb: (res: Ack) => void) => void;
  /** 0 = the big button, 1–4 = the small ones. */
  'pad:press': (req: { button: number }) => void;

  /** Lobby only: leave these questions out of this game (e.g. the ones seats can't answer). */
  'host:skip': (req: { questions: number[] }, cb: (res: Ack) => void) => void;
}

export interface ServerToClientEvents {
  'game:state': (s: PublicGameState) => void;
  'game:you': (s: PlayerSelf) => void;
  'game:kicked': () => void;
  'host:state': (s: HostGameState) => void;
  /** Everyone's reactions, batched (≤ 2 per second, volatile). */
  'game:reactions': (b: ReactionBatch) => void;
  /** To the presenter page: a button pressed on a seat's phone. */
  'host:padPress': (e: { seat: number; button: number }) => void;
  /** To a phone standing in for a controller: what to light (null: the big screen isn't there), a buzz. */
  'pad:show': (e: { lights?: SeatLights | null; buzz?: number }) => void;
  /** This phone isn't the seat's controller any more (another took over, the host stopped it, the game is gone). */
  'pad:gone': () => void;
  /** Server-initiated ping; the ack round trip measures latency for fair timing. */
  'srv:ping': (cb: () => void) => void;
  /** The server is about to restart (a deploy): keep the page open, it reconnects by itself. */
  'srv:restarting': () => void;
}

/** GET {BASE}/health — also polled by deploy/redeploy.sh to wait for idle. */
export interface HealthResponse {
  ok: true;
  protocol: number;
  liveGames: number;
  players: number;
}

/** Player names: trimmed, single-spaced, no control characters. */
export const NAME_MAX = 20;
export function cleanName(raw: string): string {
  return raw
    .replace(/[\p{C}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);
}

export const PIN_LENGTH = 6;
export const isPin = (s: string) => /^\d{6}$/.test(s);
export const isClientId = (s: string) => /^[A-Za-z0-9_-]{8,64}$/.test(s);
