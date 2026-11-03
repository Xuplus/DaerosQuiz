import { Router, type Request, type Response } from 'express';
import { AWARDS_BY_ID, awardStyleSchema } from '../../../shared/awards';
import type {
  AuditEntry,
  AwardsResponse,
  AuditResponse,
  LiveGameSummary,
  LiveGamesResponse,
  QuizListResponse,
  ResetPasswordResponse,
  SettingsResponse,
  UserStatus,
  UsersResponse,
} from '../../../shared/api';
import { setRoleSchema, setStatusSchema } from '../../../shared/schemas/auth';
import { FEATURES, featureAccessOf } from '../../../shared/features';
import { appSettingsSchema, transferQuizSchema } from '../../../shared/schemas/settings';
import type { DB } from '../db';
import { awardsRepo } from '../db/awards';
import type { MediaRepo } from '../db/media';
import type { QuizzesRepo } from '../db/quizzes';
import type { SettingsRepo } from '../db/settings';
import { audit, toPublic, type User, type UsersRepo } from '../db/users';
import { ah, fail, parseBody, requireAdmin, requireUser } from '../auth/middleware';
import { hashPassword, tempPassword } from '../auth/password';
import type { SessionsRepo } from '../auth/sessions';
import type { GameManager } from '../live/manager';

const AUDIT_PAGE = 100;
/** Audit filters: an action prefix ('user.' matches user.approve, user.role, …). */
const AUDIT_GROUPS = new Set(['user', 'quiz', 'game', 'settings']);

const searchOf = (req: Request) => (typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined);

// Every mutation here writes an audit_log row (PLAN.md §8).
export function adminRoutes(deps: {
  db: DB;
  users: UsersRepo;
  sessions: SessionsRepo;
  quizzes: QuizzesRepo;
  settings: SettingsRepo;
  games: GameManager;
  media: MediaRepo;
}) {
  const { db, users, sessions, quizzes, settings, games, media } = deps;
  const awards = awardsRepo(db);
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

  // ------------------------------------------------------------------ users

  r.get('/users', (req, res) => {
    const status = req.query.status;
    const filter = status === 'pending' || status === 'active' || status === 'disabled' ? (status as UserStatus) : undefined;
    const out: UsersResponse = { ok: true, users: users.list(filter, searchOf(req)).map(toPublic) };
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

  // ---------------------------------------------------------------- quizzes
  // Live quizzes are edited through the normal editor (admins can edit any);
  // here: the deleted ones, restoring them, and changing owners.

  r.get('/quizzes', (req, res) => {
    const out: QuizListResponse = { ok: true, quizzes: quizzes.list({ search: searchOf(req), deleted: req.query.deleted === '1' }) };
    res.json(out);
  });

  r.post('/quizzes/:id/restore', (req, res) => {
    const quiz = quizzes.meta(Number(req.params.id));
    if (!quiz) return fail(res, 404, 'not_found');
    if (quiz.deletedAt !== null) {
      quizzes.restore(quiz.id);
      audit(db, req.user!.id, 'quiz.restore', { type: 'quiz', id: quiz.id }, { owner: quiz.ownerId });
    }
    res.json({ ok: true });
  });

  r.post('/quizzes/:id/owner', (req, res) => {
    const body = parseBody(transferQuizSchema, req, res);
    if (!body) return;
    const quiz = quizzes.meta(Number(req.params.id));
    if (!quiz) return fail(res, 404, 'not_found');
    const from = users.findById(quiz.ownerId);
    const to = users.findById(body.ownerId);
    if (!to || to.status !== 'active') return fail(res, 400, 'bad_request', ['ownerId']);
    if (to.id !== quiz.ownerId) {
      quizzes.setOwner(quiz.id, to.id);
      audit(db, req.user!.id, 'quiz.transfer', { type: 'quiz', id: quiz.id }, { from: from?.displayName ?? quiz.ownerId, to: to.displayName });
    }
    res.json({ ok: true });
  });

  // ------------------------------------------------------------- live games

  r.get('/games/live', (_req, res) => {
    const names = new Map<number, string>();
    const hostName = (id: number) => {
      if (!names.has(id)) names.set(id, users.findById(id)?.displayName ?? '?');
      return names.get(id)!;
    };
    const list = games.list().map((g): LiveGameSummary => {
      const players = [...g.players.values()];
      return {
        pin: g.pin,
        title: g.title,
        quizId: g.quizId,
        hostId: g.hostId,
        hostName: hostName(g.hostId),
        phase: g.phase,
        paused: g.paused,
        questionIndex: g.questionIndex,
        questionCount: g.doc.questions.length,
        players: players.length,
        connected: players.filter((p) => p.connected).length,
        createdAt: g.createdAt,
        startedAt: g.startedAt,
        lastActivity: g.lastActivity,
      };
    });
    const out: LiveGamesResponse = { ok: true, games: list };
    res.json(out);
  });

  r.post('/games/:pin/end', (req, res) => {
    const g = games.get(String(req.params.pin));
    if (!g) return fail(res, 404, 'not_found');
    if (g.phase !== 'ended') {
      audit(db, req.user!.id, 'game.end', { type: 'quiz', id: g.quizId }, { pin: g.pin, title: g.title, hostId: g.hostId });
      games.endGame(g);
    }
    res.json({ ok: true });
  });

  // --------------------------------------------------------------- settings

  r.get('/settings', (_req, res) => {
    const out: SettingsResponse = { ok: true, settings: settings.get() };
    res.json(out);
  });

  r.put('/settings', (req, res) => {
    const body = parseBody(appSettingsSchema, req, res);
    if (!body) return;
    const before = settings.get();
    const changed = settings.set(body);
    if (changed.length) {
      // The invite code itself stays out of the log.
      // Feature access is logged per feature that changed (`feature.<id>`).
      const detail = Object.fromEntries(
        changed.flatMap((k): [string, unknown][] => {
          if (k === 'inviteCode') return [[k, 'changed']];
          if (k === 'featureAccess') {
            const from = featureAccessOf(before.featureAccess);
            const to = featureAccessOf(body.featureAccess);
            return FEATURES.filter((f) => from[f.id] !== to[f.id]).map((f) => [`feature.${f.id}`, { from: from[f.id], to: to[f.id] }]);
          }
          return [[k, { from: before[k], to: body[k] }]];
        }),
      );
      if (Object.keys(detail).length) audit(db, req.user!.id, 'settings.update', undefined, detail);
    }
    const out: SettingsResponse = { ok: true, settings: settings.get() };
    res.json(out);
  });

  // ----------------------------------------------------------------- awards
  // The catalog is in code (shared/awards.ts); this only stores changes to it.
  // Running games keep the awards they opened with.

  const awardsOut = (res: Response) => {
    const out: AwardsResponse = { ok: true, awards: awards.styles() };
    res.json(out);
  };

  r.get('/awards', (_req, res) => awardsOut(res));

  r.put('/awards/:id', (req, res) => {
    const id = String(req.params.id);
    if (!AWARDS_BY_ID.has(id)) return fail(res, 404, 'not_found');
    const body = parseBody(awardStyleSchema, req, res);
    if (!body) return;
    if (body.image && media.missing([body.image]).length) return fail(res, 400, 'bad_request', ['image']);
    awards.set(id, body);
    audit(db, req.user!.id, 'settings.award', undefined, { award: id, enabled: body.enabled });
    awardsOut(res);
  });

  r.delete('/awards/:id', (req, res) => {
    const id = String(req.params.id);
    if (!AWARDS_BY_ID.has(id)) return fail(res, 404, 'not_found');
    awards.reset(id);
    audit(db, req.user!.id, 'settings.award_reset', undefined, { award: id });
    awardsOut(res);
  });

  // -------------------------------------------------------------- audit log

  r.get('/audit', (req, res) => {
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const group = typeof req.query.group === 'string' && AUDIT_GROUPS.has(req.query.group) ? req.query.group : null;
    const rows = db
      .prepare(
        `SELECT a.id, a.at, a.action, a.actor_id, au.display_name AS actor_name, a.target_type, a.target_id, a.detail_json,
           CASE a.target_type WHEN 'user' THEN tu.display_name WHEN 'quiz' THEN tq.title WHEN 'game' THEN tg.title END AS target_label
         FROM audit_log a
         LEFT JOIN users au ON au.id = a.actor_id
         LEFT JOIN users tu ON a.target_type = 'user' AND tu.id = a.target_id
         LEFT JOIN quizzes tq ON a.target_type = 'quiz' AND tq.id = a.target_id
         LEFT JOIN games tg ON a.target_type = 'game' AND tg.id = a.target_id
         WHERE a.id < ? ${group ? `AND a.action LIKE ?` : ''}
         ORDER BY a.id DESC LIMIT ?`,
      )
      .all(...[before, ...(group ? [`${group}.%`] : []), AUDIT_PAGE + 1]) as {
      id: number;
      at: number;
      action: string;
      actor_id: number | null;
      actor_name: string | null;
      target_type: string | null;
      target_id: number | null;
      target_label: string | null;
      detail_json: string | null;
    }[];
    const entries = rows.slice(0, AUDIT_PAGE).map(
      (a): AuditEntry => ({
        id: a.id,
        at: a.at,
        action: a.action,
        actorId: a.actor_id,
        actorName: a.actor_name,
        targetType: a.target_type,
        targetId: a.target_id,
        targetLabel: a.target_label,
        detail: a.detail_json ? (JSON.parse(a.detail_json) as Record<string, unknown>) : null,
      }),
    );
    const out: AuditResponse = { ok: true, entries, more: rows.length > AUDIT_PAGE };
    res.json(out);
  });

  return r;
}
