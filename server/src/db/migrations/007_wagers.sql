-- Wager questions (phase 10): the settled bets of a played game, one row per
-- player x wager question they bet on (bets of 0 are not stored).
CREATE TABLE game_wagers (
  game_id        INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  question_index INTEGER NOT NULL,
  player_key     TEXT NOT NULL,
  -- % of the score bet (25, 50 or 100).
  share          INTEGER NOT NULL,
  amount         INTEGER NOT NULL,
  -- +amount when won, minus what was lost otherwise.
  delta          INTEGER NOT NULL,
  PRIMARY KEY (game_id, question_index, player_key)
);
