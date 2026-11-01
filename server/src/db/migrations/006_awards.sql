-- End-of-game awards (phase 9). Times are epoch milliseconds.

-- Admin changes to the award catalog in shared/awards.ts, one row per changed
-- award. A NULL column keeps that award's default; awards without a row are
-- all defaults.
CREATE TABLE award_overrides (
  award_id   TEXT PRIMARY KEY,
  enabled    INTEGER,
  emoji      TEXT,
  -- Media ref, shown instead of the emoji.
  image      TEXT,
  name_en    TEXT,
  name_es    TEXT,
  desc_en    TEXT,
  desc_es    TEXT,
  updated_at INTEGER NOT NULL
);

-- The awards given in a game (GameAward[]; winners by player_key, so names
-- come from game_players and are forgotten with them). NULL before phase 9.
ALTER TABLE games ADD COLUMN awards_json TEXT;
