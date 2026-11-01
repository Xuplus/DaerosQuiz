import { rankings, type LiveGame } from '../live/engine';
import type { DB } from './index';

/** Persist a finished (or ended-early) game's results in one transaction. */
export function saveResults(db: DB, g: LiveGame): number {
  return db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO games (quiz_id, host_id, pin, title, quiz_snapshot_json, started_at, ended_at, player_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(g.quizId, g.hostId, g.pin, g.title, JSON.stringify(g.doc), g.startedAt, g.endedAt ?? Date.now(), g.players.size);
    const gameId = Number(info.lastInsertRowid);
    const player = db.prepare(
      'INSERT INTO game_players (game_id, player_key, name, final_score, final_rank, correct_count) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const answer = db.prepare(
      `INSERT INTO game_answers (game_id, question_index, player_key, answer_json, fraction, points, response_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    rankings(g).forEach((p, i) => {
      player.run(gameId, p.id, p.name, p.score, i + 1, p.correctCount);
      for (const [qi, a] of p.answers) answer.run(gameId, qi, p.id, JSON.stringify(a.keys), a.fraction, a.points, a.responseMs);
    });
    return gameId;
  })();
}
