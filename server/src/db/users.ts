import type { PublicUser, Role, UserStatus } from '../../../shared/api';
import type { DB } from './index';

interface UserRow {
  id: number;
  email: string;
  display_name: string;
  password_hash: string;
  role: Role;
  status: UserStatus;
  must_change_pw: number;
  created_at: number;
  last_login_at: number | null;
}

/** Internal user, including the hash. Never send this to a client — use toPublic. */
export interface User extends PublicUser {
  passwordHash: string;
}

function fromRow(r: UserRow): User {
  return {
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    passwordHash: r.password_hash,
    role: r.role,
    status: r.status,
    mustChangePassword: r.must_change_pw === 1,
    createdAt: r.created_at,
    lastLoginAt: r.last_login_at,
  };
}

export function toPublic({ passwordHash: _omit, ...u }: User): PublicUser {
  return u;
}

export function usersRepo(db: DB) {
  const byId = db.prepare<[number], UserRow>('SELECT * FROM users WHERE id = ?');
  const byEmail = db.prepare<[string], UserRow>('SELECT * FROM users WHERE email = ?');

  return {
    findById(id: number): User | undefined {
      const r = byId.get(id);
      return r && fromRow(r);
    },
    findByEmail(email: string): User | undefined {
      const r = byEmail.get(email);
      return r && fromRow(r);
    },
    create(u: { email: string; displayName: string; passwordHash: string; role?: Role; status?: UserStatus }): User {
      const info = db
        .prepare(
          `INSERT INTO users (email, display_name, password_hash, role, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(u.email, u.displayName, u.passwordHash, u.role ?? 'host', u.status ?? 'pending', Date.now());
      return this.findById(Number(info.lastInsertRowid))!;
    },
    /** Pending first (they need action), then newest. `search` matches name or email. */
    list(status?: UserStatus, search?: string): User[] {
      const where: string[] = [];
      const params: string[] = [];
      if (status) {
        where.push('status = ?');
        params.push(status);
      }
      const q = search?.trim();
      if (q) {
        const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
        where.push(`(display_name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')`);
        params.push(like, like);
      }
      const rows = db
        .prepare<string[], UserRow>(
          `SELECT * FROM users ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC`,
        )
        .all(...params);
      return rows.map(fromRow);
    },
    setStatus(id: number, status: UserStatus): void {
      db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
    },
    setRole(id: number, role: Role): void {
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    },
    setPassword(id: number, passwordHash: string, mustChange: boolean): void {
      db.prepare('UPDATE users SET password_hash = ?, must_change_pw = ? WHERE id = ?').run(
        passwordHash,
        mustChange ? 1 : 0,
        id,
      );
    },
    touchLogin(id: number): void {
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), id);
    },
    countActiveAdmins(): number {
      return (
        db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'`).get() as { n: number }
      ).n;
    },
  };
}

export type UsersRepo = ReturnType<typeof usersRepo>;

/**
 * Like audit(), but skipped if the same actor logged the same action on the
 * same target within `windowMs` (an admin's autosaves on someone's quiz).
 */
export function auditOnce(db: DB, actorId: number, action: string, target: { type: string; id: number }, windowMs: number): void {
  const recent = db
    .prepare(`SELECT 1 FROM audit_log WHERE actor_id = ? AND action = ? AND target_type = ? AND target_id = ? AND at > ? LIMIT 1`)
    .get(actorId, action, target.type, target.id, Date.now() - windowMs);
  if (!recent) audit(db, actorId, action, target);
}

export function audit(
  db: DB,
  actorId: number | null,
  action: string,
  target?: { type: string; id: number },
  detail?: unknown,
): void {
  db.prepare(
    `INSERT INTO audit_log (actor_id, action, target_type, target_id, detail_json, at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(actorId, action, target?.type ?? null, target?.id ?? null, detail === undefined ? null : JSON.stringify(detail), Date.now());
}
