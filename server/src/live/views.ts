// Redaction: the ONLY way game state leaves the server. Players get
// publicView (identical for everyone, no correct answers before REVEAL) and
// their own selfView; the host's control screen gets hostView.
import type { ShownAward } from '../../../shared/awards';
import { positionPct, sectionsOf } from '../../../shared/games';
import type { BombInfo, DartInfo, PlayerTag, BuzzInfo, GameInfo, HostGameState, LeaderboardEntry, PlayerSelf, PublicGameState, WagerInfo } from '../../../shared/protocol';
import { bombOf, isAloud, isPlayed, isQuiet, isWager, seededShuffle, solutionOf, summarizeAnswers, toPublicQuestion, type PublicQuestion } from '../../../shared/questionTypes';
import { playerCard } from './awards';
import { answerEntries, answeredCount, buttonlessQuestions, currentQuestion, hasGames, isOver, positions, questionSeed, rankings, reactionsAllowed, readMs, scoresHidden, type LiveBomb, type LiveGame, type LivePlayer } from './engine';

const LEADERBOARD_SIZE = 10;
const SHOWS_QUESTION = new Set(['intro', 'open', 'reveal']);
const SHOWS_BOARD = new Set(['leaderboard', 'podium', 'awards', 'ended']);
/** A wager question's bet stays on screen from betting until its reveal. */
const SHOWS_WAGER = new Set(['wager', 'intro', 'open', 'reveal']);

export function publicView(g: LiveGame, now: number, ranked = rankings(g)): PublicGameState {
  const q = currentQuestion(g);
  // A covered picture: only the covered copy until the reveal.
  let question = q && SHOWS_QUESTION.has(g.phase) ? toPublicQuestion(q, g.phase === 'reveal') : null;
  // During the read-only intro, players see the question but not the answers.
  if (question && g.phase === 'intro') question = { ...question, options: undefined, match: undefined };
  // The dart: the options only show to whoever has to answer them, and everyone else, in the last step.
  if (question && g.dart) question = withDart(g, question, g.phase === 'open' && g.dart.step !== 'answer');
  return {
    pin: g.pin,
    title: g.title,
    phase: g.phase,
    paused: g.paused,
    pausedAt: g.paused ? g.pausedAt : null,
    restored: g.restored,
    locked: g.locked,
    playerCount: g.players.size,
    answeredCount: g.phase === 'open' || g.phase === 'reveal' ? answeredCount(g) : 0,
    questionIndex: g.questionIndex,
    questionCount: g.doc.questions.length,
    ...gameInfo(g),
    scoresHidden: scoresHidden(g),
    question,
    introEndsAt: g.introEndsAt,
    readMs: readMs(g),
    openedAt: g.openedAt,
    closesAt: g.closesAt,
    // Only once it's open: knowing the rain during the intro would be a head start.
    playSeed: q && g.phase === 'open' && isPlayed(q.type) ? questionSeed(g) : null,
    buzz: buzzInfo(g),
    bomb: bombInfo(g),
    dart: dartInfo(g),
    reveal: g.phase === 'reveal' ? g.reveal : null,
    leaderboard: SHOWS_BOARD.has(g.phase) ? board(g, ranked) : null,
    reactions: reactionsAllowed(g),
    wager: wagerInfo(g),
    awards: shownAwards(g),
    awardIndex: g.awardIndex,
    awardCount: g.awards.length,
    serverNow: now,
  };
}

/** Which game this is and which comes next (a quiz split into games). */
function gameInfo(g: LiveGame): { game: GameInfo | null; nextGame: string | null } {
  const sections = sectionsOf(g.doc);
  const i = g.questionIndex;
  if (!sections.length || isOver(g)) return { game: null, nextGame: null };
  if (g.phase === 'lobby') return { game: null, nextGame: sections[0].title || null };
  const index = sections.findIndex((s) => i >= s.from && i <= s.to);
  const s = sections[index];
  const letters = g.doc.questions.slice(s.from, s.to + 1).map((q) => toPublicQuestion(q).buzz?.letter ?? '');
  const closed = (k: number) => k < i || (k === i && g.reveal !== null);
  const state = (k: number) => (!closed(k) ? (k === i ? 'now' : 'todo') : [...g.players.values()].some((p) => p.answers.get(k)?.fraction === 1) ? 'right' : 'missed');
  return {
    game: {
      title: s.title,
      index,
      count: sections.length,
      question: i - s.from,
      questions: s.to - s.from + 1,
      letters: letters.some(Boolean) ? letters.map((letter, k) => ({ letter, state: state(s.from + k) })) : null,
    },
    nextGame: g.phase === 'leaderboard' ? (sections[index + 1]?.title || null) : null,
  };
}

function buzzInfo(g: LiveGame): BuzzInfo | null {
  const b = g.phase === 'open' ? g.buzz : null;
  const p = b && g.players.get(b.playerId);
  return b && p ? { playerId: p.id, name: p.name, seat: p.seat, endsAt: b.endsAt, at: b.at, left: b.left } : null;
}

const tag = (g: LiveGame, id: string): PlayerTag => {
  const p = g.players.get(id);
  return { playerId: id, name: p?.name ?? '', seat: p?.seat ?? null, pct: p?.pct ?? 100 };
};

/** The step the dart is in, on the question (for pads). */
const withDart = (g: LiveGame, q: PublicQuestion, hideOptions: boolean): PublicQuestion => ({
  ...q,
  ...(hideOptions ? { options: undefined } : {}),
  dart: { step: g.dart!.step, top: g.dart!.top, targets: g.dart!.targets },
});

/** The dart's betting (an open auction) and who has to answer. */
function dartInfo(g: LiveGame): DartInfo | null {
  const d = SHOWS_QUESTION.has(g.phase) ? g.dart : null;
  if (!d) return null;
  const { step, top, random, outcome } = d;
  return { step, top, random, outcome, bidder: d.bidderId ? tag(g, d.bidderId) : null, targets: step === 'pick' ? d.targets.map((id) => tag(g, id)) : [], target: d.targetId ? tag(g, d.targetId) : null };
}

/**
 * The part of the fuse outside the bomb. It's always as long on a new bomb, so
 * watching it (or timing it) says nothing about the random part inside: that,
 * and the deadline, never leave the server.
 */
function fuseShown(g: LiveGame, b: LiveBomb): BombInfo['fuse'] {
  const out = (left: number) => Math.max(0, left - b.hidden);
  const still = (left: number, cut = 0) => ({ endsAt: null, ms: out(left), cut });
  if (b.outcome === 'wrong') return still(b.left, out(b.left + bombOf(currentQuestion(g)!)!.cutMs) - out(b.left));
  if (b.outcome || g.phase !== 'open') return still(b.left);
  if (g.paused || g.deadline === null) return still(g.remainingMs ?? b.left);
  return { endsAt: g.deadline - b.hidden, ms: out(b.left), cut: 0 };
}

/** Who holds the bomb, the fuse that shows and how the question went. */
function bombInfo(g: LiveGame): BombInfo | null {
  const b = SHOWS_QUESTION.has(g.phase) ? g.bomb : null;
  if (!b) return null;
  return { holder: tag(g, b.holderId), outcome: b.outcome, next: b.nextId ? tag(g, b.nextId) : null, fuse: fuseShown(g, b) };
}

/** The current wager question's bet, as counts only: who bet what stays private. */
function wagerInfo(g: LiveGame): WagerInfo | null {
  const q = currentQuestion(g);
  if (!q || !isWager(q) || !SHOWS_WAGER.has(g.phase)) return null;
  const bets = [...g.players.values()].flatMap((p) => p.bets.get(g.questionIndex) ?? []);
  return {
    points: q.points,
    hint: q.hint ?? '',
    endsAt: g.phase === 'wager' ? g.wagerEndsAt : null,
    decided: bets.length,
    allIn: bets.filter((b) => b.share === 100 && b.amount > 0).length,
    won: g.phase === 'reveal' ? bets.filter((b) => (b.delta ?? 0) > 0).length : null,
  };
}

/** Only the awards revealed so far, so phones don't spoil the next one. */
function shownAwards(g: LiveGame): ShownAward[] | null {
  const n = g.phase === 'awards' ? g.awardIndex + 1 : g.phase === 'ended' ? g.awards.length : 0;
  if (!n) return null;
  return g.awards.slice(0, n).map((a) => ({ ...a, winner: g.players.get(a.playerId)?.name ?? '' }));
}

function board(g: LiveGame, ranked: LivePlayer[]): LeaderboardEntry[] {
  const at = positions(g, ranked);
  const games = hasGames(g);
  return ranked.slice(0, LEADERBOARD_SIZE).map((p) => ({
    playerId: p.id,
    name: p.name,
    score: p.score,
    rank: at.get(p.id)!,
    prevRank: g.prevRanks.get(p.id) ?? null,
    // Net change on the last question: a lost bet can make it negative.
    gained: games ? p.score - p.gameScore : p.lastResult?.questionIndex === g.questionIndex ? p.lastResult.points + (p.lastResult.wager?.delta ?? 0) : 0,
    nextPct: games && g.doc.settings.positionBonus && g.phase === 'leaderboard' ? positionPct(at.get(p.id)!) : null,
    streak: p.streak,
  }));
}

export function hostView(g: LiveGame, now: number): HostGameState {
  const ranked = rankings(g);
  const q = currentQuestion(g);
  const revealed = g.reveal !== null && (g.phase === 'reveal' || g.phase === 'leaderboard');
  const question = q && (SHOWS_QUESTION.has(g.phase) || g.phase === 'leaderboard') ? toPublicQuestion(q, revealed) : null;
  return {
    ...publicView(g, now, ranked),
    // The host sees answer options even during the intro.
    question: question && g.dart ? withDart(g, question, false) : question,
    // Under a cover: the picture, for the host's own peek (the presenter never shows it before the reveal).
    peekImage: q && question?.cover && !revealed ? q.image : null,
    readPrompt: q && question && isAloud(q) && !revealed ? q.prompt : null,
    leaderboard: g.phase === 'lobby' || scoresHidden(g) ? null : board(g, ranked),
    quizId: g.quizId,
    players: (g.phase === 'lobby' || scoresHidden(g) ? [...g.players.values()] : ranked).map((p) => ({
      id: p.id,
      name: p.name,
      // Kept back even from the host's screens until the game ends: one of them may be projected.
      score: scoresHidden(g) ? p.gameScore : p.score,
      connected: p.connected,
      // While players bet: whether this one has chosen (never how much).
      answered: g.phase === 'wager' ? p.bets.has(g.questionIndex) : p.answers.has(g.questionIndex),
      seat: p.seat,
      fraction: g.phase === 'reveal' && p.lastResult?.questionIndex === g.questionIndex && p.lastResult.answered ? p.lastResult.fraction : null,
    })),
    // Not for a quiet type: it would say who locked in, and what.
    liveSummary: q && g.phase === 'open' && !isQuiet(q.type) ? summarizeAnswers(q, answerEntries(g)) : null,
    solution: q ? solutionOf(q) : null,
    maxPlayers: g.maxPlayers,
    reactionsOn: g.reactionsOn,
    seatNames: g.seatNames,
    phones: g.phones.map(({ seat, key, socketId }) => ({ seat, key, on: socketId !== null })),
    buttonless:
      g.phase === 'lobby'
        ? buttonlessQuestions(g).map((i) => ({ question: i, type: g.doc.questions[i].type, prompt: g.doc.questions[i].prompt }))
        : null,
  };
}

export function selfView(g: LiveGame, p: LivePlayer, ranked = rankings(g)): PlayerSelf {
  const q = currentQuestion(g);
  const idx = ranked.indexOf(p);
  const above = idx > 0 ? ranked[idx - 1] : null;
  let optionOrder: string[] | null = null;
  const options = q && (g.phase === 'open' || g.phase === 'reveal') ? toPublicQuestion(q).options : undefined;
  if (options && !(g.phase === 'open' && g.dart && g.dart.step !== 'answer')) {
    // Deterministic per player, so a reconnect shows the same order.
    const ids = options.map((o) => o.id);
    optionOrder = g.doc.settings.shuffleOptions ? seededShuffle(ids, `${p.id}:${g.questionIndex}`) : ids;
  }
  // A bet is a share of the real score, so that's shown while betting.
  const hidden = scoresHidden(g) && g.phase !== 'wager';
  const showResult = g.phase === 'reveal' || SHOWS_BOARD.has(g.phase);
  const bet = q && isWager(q) && SHOWS_WAGER.has(g.phase) ? p.bets.get(g.questionIndex) : undefined;
  return {
    playerId: p.id,
    questionIndex: g.questionIndex,
    name: p.name,
    score: hidden ? p.gameScore : p.score,
    rank: hidden ? (g.prevRanks.get(p.id) ?? 1) : positions(g, ranked).get(p.id)!,
    streak: p.streak,
    comeback: p.comeback,
    myAnswer: p.answers.get(g.questionIndex)?.answer ?? null,
    optionOrder,
    bet: bet ? { share: bet.share, amount: bet.amount } : null,
    lastResult: showResult ? p.lastResult : null,
    ahead: above && !hidden ? { name: above.name, gap: above.score - p.score } : null,
    card: isOver(g) && g.startedAt !== null ? playerCard(g, p) : null,
  };
}
