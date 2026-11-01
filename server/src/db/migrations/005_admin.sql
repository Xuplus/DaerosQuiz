-- Admin settings and reports. Times are epoch milliseconds.

-- Site-wide settings (sign-up policy, limits), one row per key. Keys never
-- saved fall back to the defaults in shared/schemas/settings.ts.
CREATE TABLE app_settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Questions that reached the answer reveal; NULL for games saved before this
-- column existed (reports then count the questions that have answers).
ALTER TABLE games ADD COLUMN questions_played INTEGER;

CREATE INDEX games_ended ON games(ended_at);
