import { Router, type Request, type Response } from 'express';
import type { ResetPasswordResponse, UserStatus, UsersResponse } from '../../../shared/api';
import { setRoleSchema, setStatusSchema } from '../../../shared/schemas/auth';
import type { DB } from '../db';
import { audit, toPublic, type User, type UsersRepo } from '../db/users';
import { ah, fail, parseBody, requireAdmin, requireUser } from '../auth/middleware';
import { hashPassword, tempPassword } from '../auth/password';
import type { SessionsRepo } from '../auth/sessions';

export function adminRoutes(deps: { db: DB; users: UsersRepo; sessions: SessionsRepo }) {
  const { db, users, sessions } = deps;
  const r = Router();
  r.use(requireUser(), requireAdmin);

  /** Resolve :id to a user other than the acting admin, or reply with an error. */
  function target(req: Request, res: Response): User | undefined {
    const user = users.findById(Number(req.params.id));
    if (!user) return void fail(res, 404, 'not_found');
    // Admins can't disable, demote or reset themselves — avoids locking the
    // last admin out. (Own password changes go through /auth/password.)
    if (user.id === req.user!.id) return void fail(res, 400, 'self_action');
    return user;
  }

  r.get('/users', (req, res) => {
    const status = req.query.status;
    const filter = status === 'pending' || status === 'active' || status === 'disabled' ? (status as UserStatus) : undefined;
    const out: UsersResponse = { ok: true, users: users.list(filter).map(toPublic) };
    res.json(out);
  });

  // Approve a pending host, disable an account, or re-enable it.
  r.post('/users/:id/status', (req, res) => {
    const body = parseBody(setStatusSchema, req, res);
    const user = body && target(req, res);
    if (!body || !user) return;
    users.setStatus(user.id, body.status);
    if (body.status === 'disabled') sessions.revokeAllForUser(user.id);
    const action = body.status === 'disabled' ? 'user.disable' : user.status === 'pending' ? 'user.approve' : 'user.enable';
    audit(db, req.user!.id, action, { type: 'user', id: user.id });
    res.json({ ok: true, user: toPublic(users.findById(user.id)!) });
  });

  r.post('/users/:id/role', (req, res) => {
    const body = parseBody(setRoleSchema, req, res);
    const user = body && target(req, res);
    if (!body || !user) return;
    users.setRole(user.id, body.role);
    audit(db, req.user!.id, 'user.role', { type: 'user', id: user.id }, { from: user.role, to: body.role });
    res.json({ ok: true, user: toPublic(users.findById(user.id)!) });
  });

  // No SMTP: the admin hands the temporary password over themselves, and the
  // user must pick a new one on next login.
  r.post(
    '/users/:id/reset-password',
    ah(async (req, res) => {
      const user = target(req, res);
      if (!user) return;
      const temp = tempPassword();
      users.setPassword(user.id, await hashPassword(temp), true);
      sessions.revokeAllForUser(user.id);
      audit(db, req.user!.id, 'user.reset_password', { type: 'user', id: user.id });
      const out: ResetPasswordResponse = { ok: true, tempPassword: temp };
      res.json(out);
    }),
  );

  return r;
}
