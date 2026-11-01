// Redaction: the ONLY way game state leaves the server. Players get
// publicView (identical for everyone, no correct answers before REVEAL) and
// their own selfView; the host's control screen gets hostView.
import type { ShownAward } from '../../../shared/awards';
import type { HostGameState, LeaderboardEntry, PlayerSelf, PublicGameState } from '../../../shared/protocol';
import { answerKeysOf, toPublicQuestion } from '../../../shared/questionTypes';
import { playerCard } from './awards';
import { answeredCount, currentQuestion, isOver, rankings, reactionsAllowed, type LiveGame, type LivePlayer } from './engine';

const LEADERBOARD_SIZE = 10;
const SHOWS_QUESTION = new Set(['intro', 'open', 'reveal']);
const SHOWS_BOARD = new Set(['leaderboard', 'podium', 'awards', 'ended']);

export function publicView(g: LiveGame, now: number, ranked = rankings(g)): PublicGameState {
  const q = currentQuestion(g);
  let question = q && SHOWS_QUESTION.has(g.phase) ? toPublicQuestion(q) : null;
  // During the read-only intro, players see the question but not the answers.
  if (question && g.phase === 'intro') question = { ...question, options: undefined };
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
    reveal: g.phase === 'reveal' ? g.reveal : null,
    leaderboard: SHOWS_BOARD.has(g.phase) ? board(g, ranked) : null,
    reactions: reactionsAllowed(g),
    awards: shownAwards(g),
    awardIndex: g.awardIndex,
    awardCount: g.awards.length,
    serverNow: now,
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
    gained: p.lastResult?.questionIndex === g.questionIndex ? p.lastResult.points : 0,
    streak: p.streak,
  }));
}

export function hostView(g: LiveGame, now: number): HostGameState {
  const ranked = rankings(g);
  const q = currentQuestion(g);
  const liveCounts: Record<string, number> = {};
  if (q) {
    for (const k of answerKeysOf(q).all) liveCounts[k] = 0;
    for (const p of g.players.values()) for (const k of p.answers.get(g.questionIndex)?.keys ?? []) liveCounts[k]++;
  }
  return {
    ...publicView(g, now, ranked),
    // The host sees answer options even during the intro.
    question: q && (SHOWS_QUESTION.has(g.phase) || g.phase === 'leaderboard') ? toPublicQuestion(q) : null,
    leaderboard: g.phase === 'lobby' ? null : board(g, ranked),
    quizId: g.quizId,
    players: (g.phase === 'lobby' ? [...g.players.values()] : ranked).map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      connected: p.connected,
      answered: p.answers.has(g.questionIndex),
    })),
    liveCounts,
    correctKeys: q ? answerKeysOf(q).correct : [],
    maxPlayers: g.maxPlayers,
    reactionsOn: g.reactionsOn,
  };
}

/** Deterministic per-player shuffle (same order on every reconnect). */
function shuffledIds(ids: string[], seed: string): string[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  const rand = () => {
    // mulberry32
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function selfView(g: LiveGame, p: LivePlayer, ranked = rankings(g)): PlayerSelf {
  const q = currentQuestion(g);
  const idx = ranked.indexOf(p);
  const above = idx > 0 ? ranked[idx - 1] : null;
  let optionOrder: string[] | null = null;
  if (q && 'options' in q && (g.phase === 'open' || g.phase === 'reveal')) {
    const ids = q.options.map((o) => o.id);
    optionOrder = g.doc.settings.shuffleOptions ? shuffledIds(ids, `${p.id}:${g.questionIndex}`) : ids;
  }
  const showResult = g.phase === 'reveal' || SHOWS_BOARD.has(g.phase);
  return {
    playerId: p.id,
    name: p.name,
    score: p.score,
    rank: idx + 1,
    streak: p.streak,
    comeback: p.comeback,
    myAnswer: p.answers.get(g.questionIndex)?.keys ?? null,
    optionOrder,
    lastResult: showResult ? p.lastResult : null,
    ahead: above ? { name: above.name, gap: above.score - p.score } : null,
    card: isOver(g) && g.startedAt !== null ? playerCard(g, p) : null,
  };
}
