-- Snapshots of games in memory, so a restart (every auto-deploy) or a crash
-- doesn't end a running quiz. One row per live game, upserted by GameManager
-- and deleted when the game is dropped. Times are epoch milliseconds.

CREATE TABLE live_checkpoints (
  pin           TEXT PRIMARY KEY,
  snapshot_json TEXT NOT NULL,
  updated_at    INTEGER NOT NULL
);
