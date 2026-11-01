import { createHash, randomBytes } from 'crypto';
import type { DB } from '../db';

export const SESSION_COOKIE = 'dq_sid';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Sliding expiry: extend once less than this much time is left, so active
// hosts stay logged in without a DB write on every request.
const RENEW_BELOW_MS = 15 * 24 * 60 * 60 * 1000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function sessionsRepo(db: DB) {
  return {
    /** Returns the raw token for the cookie; only its hash is stored. */
    create(userId: number, userAgent?: string): { token: string; expiresAt: number } {
      const token = randomBytes(32).toString('base64url');
      const now = Date.now();
      const expiresAt = now + SESSION_TTL_MS;
      db.prepare(
        'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
      ).run(sha256(token), userId, now, expiresAt, userAgent?.slice(0, 200) ?? null);
      return { token, expiresAt };
    },

    /** Resolve a token to its user id; `renewedUntil` is set when the expiry was extended. */
    lookup(token: string): { userId: number; renewedUntil?: number } | undefined {
      const hash = sha256(token);
      const row = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?').get(hash) as
        | { user_id: number; expires_at: number }
        | undefined;
      const now = Date.now();
      if (!row) return undefined;
      if (row.expires_at <= now) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
        return undefined;
      }
      if (row.expires_at - now < RENEW_BELOW_MS) {
        const renewedUntil = now + SESSION_TTL_MS;
        db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(renewedUntil, hash);
        return { userId: row.user_id, renewedUntil };
      }
      return { userId: row.user_id };
    },

    revoke(token: string): void {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    },

    /** Log a user out everywhere, optionally keeping the current session. */
    revokeAllForUser(userId: number, exceptToken?: string): void {
      if (exceptToken) {
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, sha256(exceptToken));
      } else {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      }
    },

    sweepExpired(): number {
      return db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now()).changes;
    },
  };
}

export type SessionsRepo = ReturnType<typeof sessionsRepo>;

/** Minimal Cookie header parser (no dependency; also used for the socket handshake later). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* malformed value — ignore */
    }
  }
  return out;
}
