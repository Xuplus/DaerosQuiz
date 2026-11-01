import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';
import { CSRF_HEADER, type ApiErrorCode } from '../../../shared/api';
import type { User, UsersRepo } from '../db/users';
import { SESSION_COOKIE, parseCookies, type SessionsRepo } from './sessions';

declare global {
  namespace Express {
    interface Request {
      user?: User;
      sessionToken?: string;
    }
  }
}

export function fail(res: Response, status: number, error: ApiErrorCode, issues?: string[]): void {
  res.status(status).json(issues ? { ok: false, error, issues } : { ok: false, error });
}

/** Express 4 doesn't catch rejected promises; route them to the error handler. */
export const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

/** Validate a body against a shared zod schema; replies 400 and returns undefined on failure. */
export function parseBody<T>(schema: ZodType<T>, req: Request, res: Response): T | undefined {
  const r = schema.safeParse(req.body);
  if (r.success) return r.data;
  fail(res, 400, 'bad_request', r.error.issues.map((i) => i.path.join('.') || i.message));
  return undefined;
}

/**
 * CSRF defence: mutations must carry the custom header. Browsers can't add it
 * cross-site without a CORS preflight, which this API never grants.
 */
export const requireCsrfHeader: RequestHandler = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (req.get(CSRF_HEADER) !== '1') return fail(res, 403, 'csrf');
  next();
};

export interface CookieCtx {
  /** Cookie path = the game's BASE_PATH, so it never collides with other games on the domain. */
  path: string;
}

export function setSessionCookie(req: Request, res: Response, ctx: CookieCtx, token: string, expiresAt: number): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure, // true behind Caddy (trust proxy), false on http://localhost
    path: ctx.path,
    maxAge: Math.max(0, expiresAt - Date.now()),
  });
}

export function clearSessionCookie(req: Request, res: Response, ctx: CookieCtx): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: ctx.path });
}

/** Attach req.user from the session cookie, if any. Never rejects. */
export function loadUser(users: UsersRepo, sessions: SessionsRepo, ctx: CookieCtx): RequestHandler {
  return (req, res, next) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return next();
    const s = sessions.lookup(token);
    const user = s && users.findById(s.userId);
    if (!s || !user || user.status !== 'active') {
      if (s) sessions.revoke(token); // disabled/deleted accounts lose their sessions
      clearSessionCookie(req, res, ctx);
      return next();
    }
    req.user = user;
    req.sessionToken = token;
    if (s.renewedUntil) setSessionCookie(req, res, ctx, token, s.renewedUntil);
    next();
  };
}

/**
 * Require a logged-in user. A user flagged must-change-password (after an
 * admin reset) is blocked everywhere except routes that pass allowPwChange.
 */
export function requireUser(opts: { allowPwChange?: boolean } = {}): RequestHandler {
  return (req, res, next) => {
    if (!req.user) return fail(res, 401, 'unauthorized');
    if (req.user.mustChangePassword && !opts.allowPwChange) return fail(res, 403, 'must_change_password');
    next();
  };
}

export const requireAdmin: RequestHandler = (req, res, next) => {
  if (req.user?.role !== 'admin') return fail(res, 403, 'forbidden');
  next();
};
