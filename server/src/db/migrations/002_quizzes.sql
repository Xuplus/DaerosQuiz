-- Quizzes, their questions, and uploaded images. Times are epoch milliseconds.

CREATE TABLE quizzes (
  id            INTEGER PRIMARY KEY,
  owner_id      INTEGER NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  language      TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'es')),
  settings_json TEXT NOT NULL,
  -- Everything is public to hosts for now; a private flag later is UI-only.
  visibility    TEXT NOT NULL DEFAULT 'public',
  -- Incremented on every save; optimistic concurrency between tabs/devices.
  revision      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX quizzes_owner ON quizzes(owner_id) WHERE deleted_at IS NULL;

-- One row per question. `data_json` is the whole question object (a member of
-- the shared/questionTypes discriminated union), so new types need no migration.
-- `schema_version` lets old rows be upgraded on read if a type's shape changes.
CREATE TABLE questions (
  quiz_id        INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  id             TEXT NOT NULL,
  position       INTEGER NOT NULL,
  type           TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  data_json      TEXT NOT NULL,
  PRIMARY KEY (quiz_id, id)
);
CREATE INDEX questions_order ON questions(quiz_id, position);

-- Uploaded images live on disk at DATA_DIR/media/<id>.<ext>; this tracks owner
-- and size for quotas. Files are immutable and shared by duplicated quizzes.
CREATE TABLE media (
  id          TEXT PRIMARY KEY,
  ext         TEXT NOT NULL CHECK (ext IN ('jpg', 'png', 'webp', 'gif')),
  owner_id    INTEGER NOT NULL REFERENCES users(id),
  bytes       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX media_owner ON media(owner_id);
