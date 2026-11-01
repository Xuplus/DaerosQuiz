import type { DB } from '.';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Forget player names in games that ended more than `days` ago (0 = keep them):
 * report rows keep their rank, score and answers, the name becomes ''. Names in
 * the audit log (kicks and renames) go too. Idempotent; runs at boot and hourly.
 */
export function purgePlayerNames(db: DB, days: number, now = Date.now()): { players: number; audit: number } {
  if (days <= 0) return { players: 0, audit: 0 };
  const cutoff = now - days * DAY;
  return db.transaction(() => {
    const players = db
      .prepare(`UPDATE game_players SET name = '' WHERE name <> '' AND game_id IN (SELECT id FROM games WHERE ended_at < ?)`)
      .run(cutoff).changes;
    const audit = db
      .prepare(
        `UPDATE audit_log SET detail_json = json_remove(detail_json, '$.player', '$.to')
         WHERE action IN ('game.kick', 'game.rename') AND at < ?
           AND (json_extract(detail_json, '$.player') IS NOT NULL OR json_extract(detail_json, '$.to') IS NOT NULL)`,
      )
      .run(cutoff).changes;
    return { players, audit };
  })();
}
