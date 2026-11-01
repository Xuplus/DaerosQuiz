import { AWARDS, defaultStyle, type AwardStyle, type AwardStyleInput } from '../../../shared/awards';
import type { DB } from './index';

interface Row {
  award_id: string;
  enabled: number | null;
  emoji: string | null;
  image: string | null;
  name_en: string | null;
  name_es: string | null;
  desc_en: string | null;
  desc_es: string | null;
}

/** Admin overrides of the award catalog. Read when a game opens and on the admin page, never per answer. */
export function awardsRepo(db: DB) {
  const upsert = db.prepare(
    `INSERT INTO award_overrides (award_id, enabled, emoji, image, name_en, name_es, desc_en, desc_es, updated_at)
     VALUES (@id, @enabled, @emoji, @image, @name_en, @name_es, @desc_en, @desc_es, @at)
     ON CONFLICT(award_id) DO UPDATE SET enabled = excluded.enabled, emoji = excluded.emoji, image = excluded.image,
       name_en = excluded.name_en, name_es = excluded.name_es, desc_en = excluded.desc_en, desc_es = excluded.desc_es,
       updated_at = excluded.updated_at`,
  );

  return {
    /** Every award in catalog order, overrides applied (rows for awards no longer in the catalog are ignored). */
    styles(): AwardStyle[] {
      const rows = new Map((db.prepare('SELECT * FROM award_overrides').all() as Row[]).map((r) => [r.award_id, r]));
      return AWARDS.map((d) => {
        const s = defaultStyle(d);
        const r = rows.get(d.id);
        if (!r) return s;
        return {
          id: d.id,
          enabled: r.enabled === null ? s.enabled : !!r.enabled,
          emoji: r.emoji ?? s.emoji,
          image: r.image,
          name: { en: r.name_en ?? s.name.en, es: r.name_es ?? s.name.es },
          description: { en: r.desc_en ?? s.description.en, es: r.desc_es ?? s.description.es },
        };
      });
    },

    /** Save an admin's edit; anything equal to the default (or empty) is stored as NULL. */
    set(id: string, v: AwardStyleInput): void {
      const d = AWARDS.find((a) => a.id === id)!;
      const own = (value: string, fallback: string) => (value && value !== fallback ? value : null);
      upsert.run({
        id,
        enabled: v.enabled === d.defaultOn ? null : Number(v.enabled),
        emoji: own(v.emoji, d.emoji),
        image: v.image,
        name_en: own(v.name.en, d.name.en),
        name_es: own(v.name.es, d.name.es),
        desc_en: own(v.description.en, d.description.en),
        desc_es: own(v.description.es, d.description.es),
        at: Date.now(),
      });
    },

    reset(id: string): void {
      db.prepare('DELETE FROM award_overrides WHERE award_id = ?').run(id);
    },
  };
}

export type AwardsRepo = ReturnType<typeof awardsRepo>;
