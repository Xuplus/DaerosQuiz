import { createServer, type Server as HttpServer } from 'http';
import path from 'path';
import express from 'express';
import { Server } from 'socket.io';
import { PROTOCOL_VERSION, type HealthResponse } from '../../shared/protocol';
import { createApi } from './api';
import { serveMedia } from './api/media';
import type { DB } from './db';
import { quizzesRepo } from './db/quizzes';
import { purgePlayerNames } from './db/retention';
import { settingsRepo } from './db/settings';
import { usersRepo } from './db/users';
import { sessionsRepo } from './auth/sessions';
import { GameManager, type IO } from './live/manager';
import { registerLiveSockets } from './live/sockets';

/**
 * Normalize BASE_PATH: leading slash, no trailing slash; empty = served at the
 * root. See the platform contract in CLAUDE.md — never hard-code the prefix.
 */
export function normalizeBase(raw: string | undefined): string {
  let b = raw || '';
  if (b && !b.startsWith('/')) b = '/' + b;
  return b.replace(/\/+$/, '');
}

export interface AppOptions {
  base: string;
  clientDist: string;
  db: DB;
  /** Uploaded images (DATA_DIR/media in production). */
  mediaDir: string;
}

export interface App {
  httpServer: HttpServer;
  io: IO;
  games: GameManager;
  /** Games brought back from checkpoints at boot. */
  restored: number;
  /** Periodic housekeeping (expired sessions, rate-limit windows). index.ts runs it hourly. */
  sweep: () => void;
  /**
   * Graceful stop: checkpoint every game, tell everyone to hang on, close.
   * Closing the engine (rather than disconnecting each socket) leaves clients
   * reconnecting by themselves, so the next process picks them back up.
   */
  close: (done?: () => void) => void;
}

/** Build the HTTP + Socket.IO server without listening (index.ts listens; tests use a random port). */
export function createApp({ base: BASE, clientDist, db, mediaDir }: AppOptions): App {
  const app = express();
  app.disable('x-powered-by');
  // Caddy on the same box sets X-Forwarded-For/-Proto: makes req.ip the real
  // client (for rate limits) and req.secure true (for Secure cookies).
  app.set('trust proxy', 'loopback');
  const httpServer = createServer(app);
  // Upgrade requests on other paths are held open by engine.io for a moment
  // with no 'error' listener, so a client reset there was an uncaught
  // exception that killed the process (and every live game with it).
  httpServer.on('upgrade', (_req, socket) => socket.on('error', () => socket.destroy()));

  const io: IO = new Server(httpServer, {
    path: `${BASE}/socket.io`,
    cors: { origin: true },
    // Socket messages are tiny (answers, host commands); refuse big payloads.
    maxHttpBufferSize: 64 * 1024,
  });
  const games = new GameManager(io, db);
  const restored = games.restore();
  const settings = settingsRepo(db);

  // Built client (after `npm run build` in /client), under the base path.
  app.use(BASE || '/', express.static(clientDist));

  app.get(`${BASE}/health`, (_req, res) => {
    const body: HealthResponse = {
      ok: true,
      protocol: PROTOCOL_VERSION,
      liveGames: games.countLive(),
      players: io.engine.clientsCount,
    };
    res.json(body);
  });

  // REST API: auth, admin, quizzes, game reports, image uploads.
  const api = createApi({ db, base: BASE, mediaDir, settings, games });
  app.use(`${BASE}/api`, api.router);
  app.use(`${BASE}/media`, serveMedia(mediaDir));

  const live = registerLiveSockets(io, games, { db, users: usersRepo(db), sessions: sessionsRepo(db), quizzes: quizzesRepo(db), settings });

  io.on('connection', (socket) => {
    socket.on('hello', ({ protocol }, cb) => {
      if (typeof cb !== 'function') return;
      if (protocol !== PROTOCOL_VERSION) {
        return cb({ ok: false, error: 'protocol_mismatch', protocol: PROTOCOL_VERSION });
      }
      cb({ ok: true, protocol: PROTOCOL_VERSION, serverTime: Date.now() });
    });
  });

  // SPA fallback (after API/static routes). Redirect the bare base path to its
  // trailing-slash form so relative asset URLs resolve correctly.
  if (BASE) app.get(BASE, (_req, res) => res.redirect(`${BASE}/`));
  app.get(`${BASE}/*`, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));

  const purgeNames = () => purgePlayerNames(db, settings.get().nameRetentionDays);
  purgeNames();
  const sweep = () => {
    api.sweep();
    live.sweep();
    purgeNames();
  };
  const close = (done?: () => void) => {
    games.shutdown();
    io.emit('srv:restarting');
    io.close(() => done?.());
  };
  return { httpServer, io, games, restored, sweep, close };
}
