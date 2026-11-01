import path from 'path';
import { createApp, normalizeBase } from './app';
import { dataDir, openDb } from './db';

const PORT = Number(process.env.PORT) || 3002;

// Optional sub-path the app is mounted under (e.g. "/daerosquiz") so multiple
// games can share one domain. Empty = served at the root.
const BASE = normalizeBase(process.env.BASE_PATH);

const db = openDb();
const clientDist = path.resolve(__dirname, '../../client/dist');
const mediaDir = path.join(dataDir(), 'media');
const { httpServer, io, games, sweep } = createApp({ base: BASE, clientDist, db, mediaDir });

httpServer.listen(PORT, () => {
  console.log(`Daero's Quiz server listening on :${PORT}${BASE || '/'} (data: ${dataDir()})`);
});

setInterval(sweep, 60 * 60 * 1000).unref();

// pm2 sends SIGINT on restart (every auto-deploy). Phase 5 checkpoints live
// games here before exiting so a push doesn't end a running quiz.
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  games.shutdown();
  io.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
