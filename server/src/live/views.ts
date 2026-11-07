// Redaction: the ONLY way game state leaves the server. Players get
// publicView (identical for everyone, no correct answers before REVEAL) and
// their own selfView; the host's control screen gets hostView.
import type { ShownAward } from '../../../shared/awards';
import type { BuzzInfo, HostGameState, LeaderboardEntry, PlayerSelf, PublicGameState, WagerInfo } from '../../../shared/protocol';
import { isPlayed, isWager, seededShuffle, solutionOf, summarizeAnswers, toPublicQuestion } from '../../../shared/questionTypes';
import { playerCard } from './awards';
import { answerEntries, answeredCount, buttonlessQuestions, currentQuestion, isOver, questionSeed, rankings, reactionsAllowed, type LiveGame, type LivePlayer } from './engine';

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
    question,
    introEndsAt: g.introEndsAt,
    readMs: g.doc.settings.readSeconds * 1000,
    openedAt: g.openedAt,
    closesAt: g.closesAt,
    // Only once it's open: knowing the rain during the intro would be a head start.
    playSeed: q && g.phase === 'open' && isPlayed(q.type) ? questionSeed(g) : null,
    buzz: buzzInfo(g),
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

function buzzInfo(g: LiveGame): BuzzInfo | null {
  const b = g.phase === 'open' ? g.buzz : null;
  const p = b && g.players.get(b.playerId);
  return b && p ? { playerId: p.id, name: p.name, seat: p.seat, endsAt: b.endsAt, at: b.at, left: b.left } : null;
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
  return ranked.slice(0, LEADERBOARD_SIZE).map((p, i) => ({
    playerId: p.id,
    name: p.name,
    score: p.score,
    rank: i + 1,
    prevRank: g.prevRanks.get(p.id) ?? null,
    // Net change on the last question: a lost bet can make it negative.
    gained: p.lastResult?.questionIndex === g.questionIndex ? p.lastResult.points + (p.lastResult.wager?.delta ?? 0) : 0,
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
    question,
    // Under a cover: the picture, for the host's own peek (the presenter never shows it before the reveal).
    peekImage: q && question?.cover && !revealed ? q.image : null,
    leaderboard: g.phase === 'lobby' ? null : board(g, ranked),
    quizId: g.quizId,
    players: (g.phase === 'lobby' ? [...g.players.values()] : ranked).map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      connected: p.connected,
      // While players bet: whether this one has chosen (never how much).
      answered: g.phase === 'wager' ? p.bets.has(g.questionIndex) : p.answers.has(g.questionIndex),
      seat: p.seat,
      fraction: g.phase === 'reveal' && p.lastResult?.questionIndex === g.questionIndex && p.lastResult.answered ? p.lastResult.fraction : null,
    })),
    liveSummary: q && g.phase === 'open' ? summarizeAnswers(q, answerEntries(g)) : null,
    solution: q ? solutionOf(q) : null,
    maxPlayers: g.maxPlayers,
    reactionsOn: g.reactionsOn,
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
  if (options) {
    // Deterministic per player, so a reconnect shows the same order.
    const ids = options.map((o) => o.id);
    optionOrder = g.doc.settings.shuffleOptions ? seededShuffle(ids, `${p.id}:${g.questionIndex}`) : ids;
  }
  const showResult = g.phase === 'reveal' || SHOWS_BOARD.has(g.phase);
  const bet = q && isWager(q) && SHOWS_WAGER.has(g.phase) ? p.bets.get(g.questionIndex) : undefined;
  return {
    playerId: p.id,
    questionIndex: g.questionIndex,
    name: p.name,
    score: p.score,
    rank: idx + 1,
    streak: p.streak,
    comeback: p.comeback,
    myAnswer: p.answers.get(g.questionIndex)?.answer ?? null,
    optionOrder,
    bet: bet ? { share: bet.share, amount: bet.amount } : null,
    lastResult: showResult ? p.lastResult : null,
    ahead: above ? { name: above.name, gap: above.score - p.score } : null,
    card: isOver(g) && g.startedAt !== null ? playerCard(g, p) : null,
  };
}
