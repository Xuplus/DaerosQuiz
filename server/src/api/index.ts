import express, { Router, type ErrorRequestHandler } from 'express';
import type { DB } from '../db';
import { mediaRepo } from '../db/media';
import { quizzesRepo } from '../db/quizzes';
import { resultsRepo } from '../db/results';
import type { SettingsRepo } from '../db/settings';
import { usersRepo } from '../db/users';
import { fail, loadUser, requireCsrfHeader } from '../auth/middleware';
import { sessionsRepo } from '../auth/sessions';
import type { GameManager } from '../live/manager';
import { adminRoutes } from './admin';
import { authRoutes } from './auth';
import { mediaRoutes } from './media';
import { quizRoutes } from './quizzes';
import { reportRoutes } from './reports';

/** The REST API, mounted at {BASE}/api. Returns the router plus a periodic sweep. */
export function createApi(deps: { db: DB; base: string; mediaDir: string; settings: SettingsRepo; games: GameManager }) {
  const { db, base, mediaDir, settings, games } = deps;
  const users = usersRepo(db);
  const sessions = sessionsRepo(db);
  const quizzes = quizzesRepo(db);
  const media = mediaRepo(db);
  const cookie = { path: base || '/' };

  const api = Router();
  // A full quiz document (≤100 questions) is well under 1 MB. Image uploads
  // use their own raw parser in ./media.ts.
  api.use(express.json({ limit: '1mb' }));
  api.use(requireCsrfHeader);
  api.use(loadUser(users, sessions, cookie));

  const auth = authRoutes({ db, users, sessions, settings, cookie, games, mediaDir });
  const uploads = mediaRoutes({ media, mediaDir });
  api.use('/auth', auth.router);
  api.use('/admin', adminRoutes({ db, users, sessions, quizzes, settings, games, media }));
  api.use('/quizzes', quizRoutes({ db, quizzes, media, settings }));
  api.use('/games', reportRoutes({ db, results: resultsRepo(db) }));
  api.use('/media', uploads.router);

  // Unknown API routes are a JSON 404, never the SPA's index.html.
  api.use((_req, res) => fail(res, 404, 'not_found'));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if ((err as { type?: string }).type === 'entity.parse.failed') return fail(res, 400, 'bad_request');
    if ((err as { type?: string }).type === 'entity.too.large') return fail(res, 413, 'too_large');
    console.error('API error:', err);
    fail(res, 500, 'server_error');
  };
  api.use(onError);

  const sweep = () => {
    sessions.sweepExpired();
    auth.sweep();
    uploads.sweep();
  };

  return { router: api, sweep };
}
