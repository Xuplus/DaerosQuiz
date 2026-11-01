import express, { Router, type ErrorRequestHandler } from 'express';
import type { DB } from '../db';
import { usersRepo } from '../db/users';
import { fail, loadUser, requireCsrfHeader } from '../auth/middleware';
import { sessionsRepo } from '../auth/sessions';
import { adminRoutes } from './admin';
import { authRoutes } from './auth';

/** The REST API, mounted at {BASE}/api. Returns the router plus a periodic sweep. */
export function createApi({ db, base }: { db: DB; base: string }) {
  const users = usersRepo(db);
  const sessions = sessionsRepo(db);
  const cookie = { path: base || '/' };

  const api = Router();
  api.use(express.json({ limit: '100kb' }));
  api.use(requireCsrfHeader);
  api.use(loadUser(users, sessions, cookie));

  const auth = authRoutes({ db, users, sessions, cookie });
  api.use('/auth', auth.router);
  api.use('/admin', adminRoutes({ db, users, sessions }));

  // Unknown API routes are a JSON 404, never the SPA's index.html.
  api.use((_req, res) => fail(res, 404, 'not_found'));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if ((err as { type?: string }).type === 'entity.parse.failed') return fail(res, 400, 'bad_request');
    if ((err as { type?: string }).type === 'entity.too.large') return fail(res, 413, 'bad_request');
    console.error('API error:', err);
    fail(res, 500, 'server_error');
  };
  api.use(onError);

  const sweep = () => {
    sessions.sweepExpired();
    auth.sweep();
  };

  return { router: api, sweep };
}
