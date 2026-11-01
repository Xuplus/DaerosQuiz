-- Results of played games (written once when a game reaches the podium or is
-- ended). Live state itself is in memory. Times are epoch milliseconds.

CREATE TABLE games (
  id                 INTEGER PRIMARY KEY,
  quiz_id            INTEGER REFERENCES quizzes(id) ON DELETE SET NULL,
  host_id            INTEGER REFERENCES users(id) ON DELETE SET NULL,
  pin                TEXT NOT NULL,
  title              TEXT NOT NULL,
  -- The quiz exactly as played, so reports survive later edits.
  quiz_snapshot_json TEXT NOT NULL,
  started_at         INTEGER,
  ended_at           INTEGER NOT NULL,
  player_count       INTEGER NOT NULL
);
CREATE INDEX games_host ON games(host_id);
CREATE INDEX games_quiz ON games(quiz_id);

CREATE TABLE game_players (
  game_id       INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_key    TEXT NOT NULL,
  name          TEXT NOT NULL,
  final_score   INTEGER NOT NULL,
  final_rank    INTEGER NOT NULL,
  correct_count INTEGER NOT NULL,
  PRIMARY KEY (game_id, player_key)
);

CREATE TABLE game_answers (
  game_id        INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  question_index INTEGER NOT NULL,
  player_key     TEXT NOT NULL,
  answer_json    TEXT NOT NULL,
  fraction       REAL NOT NULL,
  points         INTEGER NOT NULL,
  response_ms    INTEGER NOT NULL,
  PRIMARY KEY (game_id, question_index, player_key)
);
