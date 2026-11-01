import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import type { MeResponse, SignupPolicyResponse, SignupResponse } from '../../../shared/api';
import { changePasswordSchema, deleteAccountSchema, loginSchema, signupSchema } from '../../../shared/schemas/auth';
import type { DB } from '../db';
import type { SettingsRepo } from '../db/settings';
import { activeAdminCount, audit, deleteAccount, toPublic, type UsersRepo } from '../db/users';
import type { GameManager } from '../live/manager';
import {
  ah,
  clearSessionCookie,
  fail,
  parseBody,
  requireUser,
  setSessionCookie,
  type CookieCtx,
} from '../auth/middleware';
import { DUMMY_HASH_PROMISE, hashPassword, verifyPassword } from '../auth/password';
import { RateLimiter } from '../auth/rateLimit';
import type { SessionsRepo } from '../auth/sessions';

const MIN = 60_000;

export function authRoutes(deps: {
  db: DB;
  users: UsersRepo;
  sessions: SessionsRepo;
  settings: SettingsRepo;
  cookie: CookieCtx;
  games: GameManager;
  mediaDir: string;
}) {
  const { db, users, sessions, settings, cookie, games, mediaDir } = deps;
  const r = Router();

  const signupByIp = new RateLimiter(5, 60 * MIN);
  const loginByIp = new RateLimiter(20, 10 * MIN);
  const loginByEmail = new RateLimiter(8, 10 * MIN);

  r.get('/signup-policy', (_req, res) => {
    const { signupPolicy, nameRetentionDays } = settings.get();
    const out: SignupPolicyResponse = { ok: true, policy: signupPolicy, nameRetentionDays };
    res.json(out);
  });

  r.post(
    '/signup',
    ah(async (req, res) => {
      const { signupPolicy, inviteCode } = settings.get();
      if (signupPolicy === 'closed') return fail(res, 403, 'signup_closed');
      // Counts every attempt, so the invite code can't be guessed quickly either.
      if (!signupByIp.take(`ip:${req.ip}`)) return fail(res, 429, 'rate_limited');
      const body = parseBody(signupSchema, req, res);
      if (!body) return;
      const invited = signupPolicy === 'invite';
      if (invited && body.inviteCode?.toLowerCase() !== inviteCode.toLowerCase()) return fail(res, 400, 'bad_invite');
      if (users.findByEmail(body.email)) return fail(res, 409, 'email_taken');
      // Without an invite, new hosts start pending until an admin approves them.
      const passwordHash = await hashPassword(body.password);
      let user;
      try {
        user = users.create({ email: body.email, displayName: body.displayName, passwordHash, status: invited ? 'active' : 'pending' });
      } catch (e) {
        // Lost a race with a concurrent signup for the same email.
        if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return fail(res, 409, 'email_taken');
        throw e;
      }
      audit(db, null, 'user.signup', { type: 'user', id: user.id }, invited ? { invite: true } : undefined);
      const out: SignupResponse = { ok: true, status: user.status };
      res.status(201).json(out);
    }),
  );

  r.post(
    '/login',
    ah(async (req, res) => {
      const body = parseBody(loginSchema, req, res);
      if (!body) return;
      if (!loginByIp.take(`ip:${req.ip}`) || !loginByEmail.take(`email:${body.email}`)) {
        return fail(res, 429, 'rate_limited');
      }
      const user = users.findByEmail(body.email);
      // Always run one scrypt so unknown emails take as long as wrong passwords.
      const ok = await verifyPassword(body.password, user?.passwordHash ?? (await DUMMY_HASH_PROMISE));
      if (!user || !ok) return fail(res, 401, 'bad_credentials');
      // Status is only revealed to someone who knows the password.
      if (user.status === 'pending') return fail(res, 403, 'account_pending');
      if (user.status === 'disabled') return fail(res, 403, 'account_disabled');

      loginByEmail.reset(`email:${body.email}`);
      const { token, expiresAt } = sessions.create(user.id, req.get('user-agent'));
      setSessionCookie(req, res, cookie, token, expiresAt);
      users.touchLogin(user.id);
      const out: MeResponse = { ok: true, user: toPublic(users.findById(user.id)!) };
      res.json(out);
    }),
  );

  r.post('/logout', (req, res) => {
    if (req.sessionToken) sessions.revoke(req.sessionToken);
    clearSessionCookie(req, res, cookie);
    res.json({ ok: true });
  });

  r.get('/me', requireUser({ allowPwChange: true }), (req, res) => {
    const out: MeResponse = { ok: true, user: toPublic(req.user!) };
    res.json(out);
  });

  r.post(
    '/password',
    requireUser({ allowPwChange: true }),
    ah(async (req, res) => {
      const body = parseBody(changePasswordSchema, req, res);
      if (!body) return;
      const user = req.user!;
      if (!(await verifyPassword(body.current, user.passwordHash))) return fail(res, 400, 'wrong_password');
      users.setPassword(user.id, await hashPassword(body.next), false);
      // Log out every other device; keep this one.
      sessions.revokeAllForUser(user.id, req.sessionToken);
      audit(db, user.id, 'user.password_changed', { type: 'user', id: user.id });
      const out: MeResponse = { ok: true, user: toPublic(users.findById(user.id)!) };
      res.json(out);
    }),
  );

  // Delete my account (password again). Live games I host end first.
  r.delete(
    '/account',
    requireUser({ allowPwChange: true }),
    ah(async (req, res) => {
      const body = parseBody(deleteAccountSchema, req, res);
      if (!body) return;
      const user = req.user!;
      if (!(await verifyPassword(body.password, user.passwordHash))) return fail(res, 400, 'wrong_password');
      if (user.role === 'admin' && user.status === 'active' && activeAdminCount(db) <= 1) return fail(res, 409, 'last_admin');
      for (const g of games.list()) if (g.hostId === user.id) games.endGame(g);
      const orphans = deleteAccount(db, user.id);
      for (const ref of orphans) fs.rm(path.join(mediaDir, ref), { force: true }, () => {});
      audit(db, null, 'user.delete_self', { type: 'user', id: user.id });
      clearSessionCookie(req, res, cookie);
      res.json({ ok: true });
    }),
  );

  const sweep = () => {
    signupByIp.sweep();
    loginByIp.sweep();
    loginByEmail.sweep();
  };

  return { router: r, sweep };
}
