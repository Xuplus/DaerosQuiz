import type { GameReport, GameSummary, PlayerReport, QuestionReport } from '../../../shared/api';
import type { GameAward } from '../../../shared/awards';
import { describeAnswer, isWager, solutionOf, summarizeAnswers, toPublicQuestion, type AnswerLabels } from '../../../shared/questionTypes';
import type { QuizDoc } from '../../../shared/schemas/quiz';
import { positions, rankings, type LiveGame } from '../live/engine';
import type { DB } from './index';

/** Questions that reached the reveal: the current one only counts once it was revealed. */
function questionsPlayed(g: LiveGame): number {
  if (g.questionIndex < 0) return 0;
  return g.reveal ? g.questionIndex + 1 : g.questionIndex;
}

/**
 * Persist a finished (or ended-early) game's results in one transaction.
 * Answers to a question that was never revealed (the game ended while it was
 * open) were never scored, so they're left out.
 */
export function saveResults(db: DB, g: LiveGame): number {
  return db.transaction(() => {
    const played = questionsPlayed(g);
    const info = db
      .prepare(
        `INSERT INTO games (quiz_id, host_id, pin, title, quiz_snapshot_json, started_at, ended_at, player_count, questions_played, awards_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(g.quizId, g.hostId, g.pin, g.title, JSON.stringify(g.doc), g.startedAt, g.endedAt ?? Date.now(), g.players.size, played, JSON.stringify(g.awards));
    const gameId = Number(info.lastInsertRowid);
    const player = db.prepare(
      'INSERT INTO game_players (game_id, player_key, name, final_score, final_rank, correct_count) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const answer = db.prepare(
      `INSERT INTO game_answers (game_id, question_index, player_key, answer_json, fraction, points, response_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const wager = db.prepare(
      'INSERT INTO game_wagers (game_id, question_index, player_key, share, amount, delta) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const ranked = rankings(g);
    const at = positions(g, ranked);
    ranked.forEach((p) => {
      player.run(gameId, p.id, p.name, p.score, at.get(p.id), p.correctCount);
      for (const [qi, a] of p.answers) {
        if (qi < played) answer.run(gameId, qi, p.id, JSON.stringify(a.answer), a.fraction, a.points, a.responseMs);
      }
      // Only settled bets above 0 (a bet on a question that was never revealed changed nothing).
      for (const [qi, b] of p.bets) {
        if (qi < played && b.amount > 0 && b.delta !== null) wager.run(gameId, qi, p.id, b.share, b.amount, b.delta);
      }
    });
    return gameId;
  })();
}

interface GameRow {
  id: number;
  title: string;
  pin: string;
  quiz_id: number | null;
  host_id: number | null;
  host_name: string | null;
  started_at: number | null;
  ended_at: number;
  player_count: number;
  question_count: number;
  questions_played: number;
}

const toSummary = (r: GameRow): GameSummary => ({
  id: r.id,
  title: r.title,
  pin: r.pin,
  quizId: r.quiz_id,
  hostId: r.host_id,
  hostName: r.host_name,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  playerCount: r.player_count,
  questionCount: r.question_count,
  questionsPlayed: r.questions_played,
});

const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/** Played games, read side: the reports list, one game's report, deletion. */
export function resultsRepo(db: DB) {
  const selectGame = `SELECT g.id, g.title, g.pin, g.quiz_id, g.host_id, u.display_name AS host_name, g.started_at, g.ended_at,
      g.player_count, json_array_length(g.quiz_snapshot_json, '$.questions') AS question_count,
      COALESCE(g.questions_played, (SELECT COUNT(DISTINCT a.question_index) FROM game_answers a WHERE a.game_id = g.id)) AS questions_played
    FROM games g LEFT JOIN users u ON u.id = g.host_id`;

  return {
    /** hostId set = that host's games; unset = everyone's (admin). Newest first. */
    list(opts: { hostId?: number; search?: string } = {}): GameSummary[] {
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (opts.hostId !== undefined) {
        where.push('g.host_id = ?');
        params.push(opts.hostId);
      }
      const search = opts.search?.trim();
      if (search) {
        const like = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
        where.push(`(g.title LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR g.pin = ?)`);
        params.push(like, like, search);
      }
      const rows = db
        .prepare(`${selectGame} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY COALESCE(g.started_at, g.ended_at) DESC, g.id DESC LIMIT 300`)
        .all(...params) as GameRow[];
      return rows.map(toSummary);
    },

    summary(id: number): GameSummary | undefined {
      const r = db.prepare(`${selectGame} WHERE g.id = ?`).get(id) as GameRow | undefined;
      return r && toSummary(r);
    },

    report(id: number): GameReport | undefined {
      const game = this.summary(id);
      if (!game) return undefined;
      const { quiz_snapshot_json, awards_json } = db.prepare('SELECT quiz_snapshot_json, awards_json FROM games WHERE id = ?').get(id) as {
        quiz_snapshot_json: string;
        awards_json: string | null;
      };
      const doc = JSON.parse(quiz_snapshot_json) as QuizDoc;
      const answers = db
        .prepare('SELECT question_index, player_key, answer_json, fraction, points, response_ms FROM game_answers WHERE game_id = ?')
        .all(id) as { question_index: number; player_key: string; answer_json: string; fraction: number; points: number; response_ms: number }[];
      const players = db
        .prepare('SELECT player_key, name, final_score, final_rank, correct_count FROM game_players WHERE game_id = ? ORDER BY final_rank')
        .all(id) as { player_key: string; name: string; final_score: number; final_rank: number; correct_count: number }[];
      const wagers = db.prepare('SELECT question_index, player_key, share, delta FROM game_wagers WHERE game_id = ?').all(id) as {
        question_index: number;
        player_key: string;
        share: number;
        delta: number;
      }[];
      const names = new Map(players.map((p) => [p.player_key, p.name]));
      const sum = (xs: { delta: number }[]) => xs.reduce((n, w) => n + w.delta, 0);

      const wagerSummary = (ws: typeof wagers) => ({
        bets: ws.length,
        allIn: ws.filter((w) => w.share === 100).length,
        won: ws.filter((w) => w.delta > 0).length,
        net: sum(ws),
      });
      const questions = doc.questions.map((q, index): QuestionReport => {
        const mine = answers.filter((a) => a.question_index === index);
        const entries = mine.map((a) => ({ name: names.get(a.player_key) ?? '', answer: JSON.parse(a.answer_json) as unknown, fraction: a.fraction, responseMs: a.response_ms }));
        return {
          index,
          type: q.type,
          prompt: q.prompt,
          image: q.image,
          points: q.points,
          timeLimitSec: q.timeLimitSec,
          played: index < game.questionsPlayed,
          // The game is over: a covered picture shows uncovered.
          question: toPublicQuestion(q, true),
          solution: solutionOf(q),
          summary: summarizeAnswers(q, entries),
          answered: mine.length,
          correct: mine.filter((a) => a.fraction >= 1).length,
          partial: mine.filter((a) => a.fraction > 0 && a.fraction < 1).length,
          avgResponseMs: avg(mine.map((a) => a.response_ms)),
          avgPoints: avg(mine.map((a) => a.points)),
          wager: isWager(q) ? wagerSummary(wagers.filter((w) => w.question_index === index)) : null,
        };
      });

      const playerReports = players.map((p): PlayerReport => {
        const mine = answers.filter((a) => a.player_key === p.player_key);
        const bets = wagers.filter((w) => w.player_key === p.player_key);
        return {
          rank: p.final_rank,
          name: p.name,
          score: p.final_score,
          correctCount: p.correct_count,
          answered: mine.length,
          avgResponseMs: avg(mine.map((a) => a.response_ms)),
          wagerNet: bets.length ? sum(bets) : null,
        };
      });
      const awards = (JSON.parse(awards_json ?? '[]') as GameAward[]).map((a) => ({ ...a, winner: names.get(a.playerId) ?? '' }));
      return { game, questions, players: playerReports, awards };
    },

    /** Every answer, one row per player × question, put into words for the CSV export. */
    answerRows(id: number, labels: AnswerLabels) {
      const { quiz_snapshot_json } = db.prepare('SELECT quiz_snapshot_json FROM games WHERE id = ?').get(id) as { quiz_snapshot_json: string };
      const doc = JSON.parse(quiz_snapshot_json) as QuizDoc;
      const rows = db
        .prepare(
          `SELECT p.final_rank AS rank, p.name, a.question_index, a.answer_json, a.fraction, a.points, a.response_ms
           FROM game_answers a JOIN game_players p ON p.game_id = a.game_id AND p.player_key = a.player_key
           WHERE a.game_id = ? ORDER BY p.final_rank, a.question_index`,
        )
        .all(id) as { rank: number; name: string; question_index: number; answer_json: string; fraction: number; points: number; response_ms: number }[];
      return rows.map(({ answer_json, ...r }) => {
        const q = doc.questions[r.question_index];
        return { ...r, answer: q ? describeAnswer(q, JSON.parse(answer_json), labels) : '' };
      });
    },

    delete(id: number): void {
      db.prepare('DELETE FROM games WHERE id = ?').run(id);
    },
  };
}

export type ResultsRepo = ReturnType<typeof resultsRepo>;
