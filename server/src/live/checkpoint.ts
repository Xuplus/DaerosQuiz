// Restart safety. GameManager writes a snapshot of every game to
// live_checkpoints on each phase change (and shortly after other changes), and
// on shutdown. On boot, recent games come back with every player offline;
// players rejoin with their clientId, keeping name and score.
import { randomBytes } from 'crypto';
import { legacyAnswer, solutionOf, summarizeAnswers } from '../../../shared/questionTypes';
import { quizDocSchema, type QuizDoc } from '../../../shared/schemas/quiz';
import type { DB } from '../db';
import { MAX_PLAYERS, answerEntries, currentQuestion, defaultAwardStyles, type LiveAnswer, type LiveBet, type LiveGame, type LivePlayer } from './engine';

/** Bump when the snapshot shape changes; older snapshots are then dropped, not misread. */
const SNAPSHOT_VERSION = 1;

/** Snapshots from before phase 11 stored an answer as its tally keys. */
type AnswerSnap = Omit<LiveAnswer, 'answer'> & { answer?: LiveAnswer['answer']; keys?: string[] };
// `bets` is optional: snapshots from before wager questions lack it.
type PlayerSnap = Omit<LivePlayer, 'answers' | 'bets' | 'connected' | 'socketId'> & { answers: [number, AnswerSnap][]; bets?: [number, LiveBet][] };
type GameSnap = Omit<LiveGame, 'players' | 'banned' | 'prevRanks'> & {
  v: number;
  players: PlayerSnap[];
  banned: string[];
  prevRanks: [string, number][];
};

export function toSnapshot(g: LiveGame): string {
  const snap: GameSnap = {
    ...g,
    v: SNAPSHOT_VERSION,
    players: [...g.players.values()].map(({ answers, bets, connected: _c, socketId: _s, ...p }) => ({ ...p, answers: [...answers], bets: [...bets] })),
    banned: [...g.banned],
    prevRanks: [...g.prevRanks],
  };
  return JSON.stringify(snap);
}

function answersOf(doc: QuizDoc, answers: [number, AnswerSnap][]): Map<number, LiveAnswer> {
  return new Map(
    answers.map(([i, { keys, answer, ...a }]) => {
      const q = doc.questions[i];
      return [i, { ...a, answer: answer !== undefined ? answer : q ? (legacyAnswer(q, keys ?? []) as LiveAnswer['answer']) : (keys ?? []) }];
    }),
  );
}

/** Rebuild a game; every player starts offline. Null if the snapshot is from another version or unreadable. */
export function fromSnapshot(json: string): LiveGame | null {
  let s: GameSnap;
  try {
    s = JSON.parse(json) as GameSnap;
  } catch {
    return null;
  }
  const doc = s?.v === SNAPSHOT_VERSION ? quizDocSchema.safeParse(s.doc) : null;
  if (!doc?.success) return null;
  const { v: _v, players, banned, prevRanks, ...rest } = s;
  const g: LiveGame = {
    ...rest,
    // Parsed: settings added since get their defaults.
    doc: doc.data,
    // Added after version 1 shipped: older snapshots lack it.
    maxPlayers: rest.maxPlayers ?? MAX_PLAYERS,
    reactionsOn: rest.reactionsOn ?? true,
    awardStyles: rest.awardStyles ?? defaultAwardStyles(),
    awards: rest.awards ?? [],
    awardIndex: rest.awardIndex ?? -1,
    wagerEndsAt: rest.wagerEndsAt ?? null,
    buzz: rest.buzz ?? null,
    bomb: rest.bomb ? { ...rest.bomb, hidden: rest.bomb.hidden ?? 10_000 } : null,
    dart: rest.dart ?? null,
    seatNames: rest.seatNames ?? {},
    phones: (rest.phones ?? []).map((p) => ({ ...p, socketId: null })),
    seed: rest.seed ?? randomBytes(16).toString('hex'),
    players: new Map(players.map((p) => [p.id, { ...p, comeback: p.comeback ?? false, pct: p.pct ?? 100, gameScore: p.gameScore ?? p.score, ranks: p.ranks ?? [], idle: p.idle ?? 0, seat: p.seat ?? null, connected: false, socketId: null, answers: answersOf(rest.doc, p.answers), bets: new Map(p.bets ?? []) }])),
    banned: new Set(banned),
    prevRanks: new Map(prevRanks),
  };
  // A reveal saved before phase 11 had { correct, counts }: rebuild it from the answers.
  const q = currentQuestion(g);
  const old: { solution?: unknown; answered: number; explanation: string } | null = g.reveal;
  if (old && old.solution === undefined && q) {
    g.reveal = { solution: solutionOf(q), summary: summarizeAnswers(q, answerEntries(g)), answered: old.answered, explanation: old.explanation };
  }
  return g;
}

export function checkpointsRepo(db: DB) {
  const upsert = db.prepare(
    `INSERT INTO live_checkpoints (pin, snapshot_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(pin) DO UPDATE SET snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at`,
  );
  const del = db.prepare('DELETE FROM live_checkpoints WHERE pin = ?');
  const all = db.prepare('SELECT pin, snapshot_json, updated_at FROM live_checkpoints');
  return {
    save: (g: LiveGame, now: number) => upsert.run(g.pin, toSnapshot(g), now),
    delete: (pin: string) => del.run(pin),
    all: () => all.all() as { pin: string; snapshot_json: string; updated_at: number }[],
  };
}
