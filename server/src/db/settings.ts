import { DEFAULT_APP_SETTINGS, appSettingsSchema, type AppSettings } from '../../../shared/schemas/settings';
import type { DB } from './index';

const KEYS = Object.keys(DEFAULT_APP_SETTINGS) as (keyof AppSettings)[];

/**
 * Admin settings, cached in memory (one process; every write goes through
 * `set`). Read on sign-up and when a game opens, never per answer.
 */
export function settingsRepo(db: DB) {
  let cache: AppSettings | null = null;
  const upsert = db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  );

  function load(): AppSettings {
    const stored: Record<string, unknown> = {};
    for (const r of db.prepare('SELECT key, value_json FROM app_settings').all() as { key: string; value_json: string }[]) {
      try {
        stored[r.key] = JSON.parse(r.value_json);
      } catch {
        // Unreadable row: its default applies.
      }
    }
    const parsed = appSettingsSchema.safeParse({ ...DEFAULT_APP_SETTINGS, ...stored });
    if (parsed.success) return parsed.data;
    console.error('app_settings are invalid; using defaults:', parsed.error.issues);
    return { ...DEFAULT_APP_SETTINGS };
  }

  return {
    get(): AppSettings {
      return (cache ??= load());
    },
    /** Save a validated settings object; returns the keys that changed. */
    set(next: AppSettings): (keyof AppSettings)[] {
      const prev = this.get();
      const changed = KEYS.filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
      const now = Date.now();
      db.transaction(() => {
        for (const k of changed) upsert.run(k, JSON.stringify(next[k]), now);
      })();
      cache = { ...next };
      return changed;
    },
  };
}

export type SettingsRepo = ReturnType<typeof settingsRepo>;
