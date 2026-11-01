import { mkdirSync, readdirSync, readFileSync } from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

export type DB = Database.Database;

/**
 * Persistent data dir (DB, uploads, backups). Lives OUTSIDE the repo because
 * the auto-deploy webhook runs `git reset --hard`. deploy/*.sh use the same default.
 */
export function dataDir(): string {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'daerosquiz');
}

/** Open (and migrate) the database. Pass ':memory:' in tests. */
export function openDb(file = path.join(dataDir(), 'quiz.db')): DB {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  // WAL lets the create-admin CLI write while the server is running.
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Apply migrations/NNN_name.sql in order, each once, each in a transaction.
 * Never edit a migration that has shipped — add a new one.
 */
export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);
  const applied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((r) => (r as { name: string }).name),
  );
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(file, Date.now());
    })();
  }
}
