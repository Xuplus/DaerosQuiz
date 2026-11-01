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
const { httpServer, restored, sweep, close } = createApp({ base: BASE, clientDist, db, mediaDir });
if (restored) console.log(`Restored ${restored} live game(s) from checkpoints`);

httpServer.listen(PORT, () => {
  console.log(`Daero's Quiz server listening on :${PORT}${BASE || '/'} (data: ${dataDir()})`);
});

setInterval(sweep, 60 * 60 * 1000).unref();

// pm2 sends SIGINT on restart (every auto-deploy) and kills us 1.6 s later.
// Checkpoint every game first (synchronous, milliseconds), then tell everyone
// to hang on: the next process restores the games and sockets reconnect.
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
