// Online backup of the SQLite DB into DATA_DIR/backups, keeping the newest 14.
// Safe while the server is running (uses SQLite's backup API, not a file copy).
//
//   npm run backup
//
// Nightly via the deploy user's crontab (crontab -e):
//   15 4 * * * cd $HOME/DaerosQuiz && npm run -s backup >> $HOME/.local/state/daerosquiz-backup.log 2>&1
import { mkdirSync, readdirSync, rmSync } from 'fs';
import path from 'path';
import { dataDir, openDb } from '../db';

const KEEP = 14;

async function main(): Promise<void> {
  const dir = path.join(dataDir(), 'backups');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `quiz-${stamp}.db`);
  mkdirSync(dir, { recursive: true });
  const db = openDb();
  await db.backup(file);
  db.close();

  const old = readdirSync(dir)
    .filter((f) => /^quiz-.*\.db$/.test(f))
    .sort()
    .reverse()
    .slice(KEEP);
  for (const f of old) rmSync(path.join(dir, f));
  console.log(`${new Date().toISOString()} backup ok: ${file} (pruned ${old.length})`);
}

main().catch((e) => {
  console.error('backup failed:', e);
  process.exit(1);
});
