import { useEffect, useState } from 'react';
import { AWARDS, AWARD_DESC_MAX, AWARD_NAME_MAX, type AwardDef, type AwardStyle } from '../../../../shared/awards';
import { api } from '../../api';
import { FormError, fromApi, type FormErr } from '../../forms';
import { ImagePicker } from '../../ImagePicker';
import { useLang, useT } from '../../i18n';
import { mediaUrl } from '../../media';

/**
 * The end-of-game awards: switch each one on or off, rename it (EN/ES),
 * change its description, emoji or image. Empty fields fall back to the
 * defaults. Games already open keep the awards they started with.
 */
export function AdminAwards() {
  const t = useT();
  const [styles, setStyles] = useState<AwardStyle[] | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);

  useEffect(() => {
    void api<{ awards: AwardStyle[] }>('GET', '/admin/awards').then((r) => (r.ok ? setStyles(r.awards) : setErr(fromApi(r))));
  }, []);

  if (!styles) {
    return (
      <section className="card">
        <FormError err={err} />
        {!err && <p className="muted">{t('loading')}</p>}
      </section>
    );
  }

  const byId = new Map(styles.map((s) => [s.id, s]));
  return (
    <section className="card">
      <h2>{t('admin_tab_awards')}</h2>
      <p className="hint">{t('awards_admin_hint')}</p>
      <FormError err={err} />
      <ul className="award-admin">
        {AWARDS.map((d) => {
          const s = byId.get(d.id);
          return s && <AwardRow key={d.id} def={d} saved={s} onSaved={setStyles} />;
        })}
      </ul>
    </section>
  );
}

function AwardRow({ def, saved, onSaved }: { def: AwardDef; saved: AwardStyle; onSaved: (all: AwardStyle[]) => void }) {
  const t = useT();
  const { lang } = useLang();
  const [s, setS] = useState(saved);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<FormErr | null>(null);
  useEffect(() => setS(saved), [saved]);
  const dirty = JSON.stringify(s) !== JSON.stringify(saved);

  const send = async (method: 'PUT' | 'DELETE', next = s) => {
    setBusy(true);
    setErr(null);
    const body = method === 'PUT' ? { enabled: next.enabled, emoji: next.emoji, image: next.image, name: next.name, description: next.description } : undefined;
    const r = await api<{ awards: AwardStyle[] }>(method, `/admin/awards/${def.id}`, body);
    setBusy(false);
    if (r.ok) onSaved(r.awards);
    else setErr(fromApi(r));
  };
  // The on/off switch saves at once (with any edits made so far).
  const toggle = (enabled: boolean) => {
    const next = { ...s, enabled };
    setS(next);
    void send('PUT', next);
  };
  const text = (field: 'name' | 'description', l: 'en' | 'es', max: number) => (
    <label>
      {t(field === 'name' ? 'award_f_name' : 'award_f_desc', { lang: l.toUpperCase() })}
      <input
        value={s[field][l]}
        maxLength={max}
        placeholder={def[field][l]}
        onChange={(e) => setS({ ...s, [field]: { ...s[field], [l]: e.target.value } })}
      />
    </label>
  );
  const custom =
    saved.enabled !== def.defaultOn ||
    saved.emoji !== def.emoji ||
    saved.image !== null ||
    (['en', 'es'] as const).some((l) => saved.name[l] !== def.name[l] || saved.description[l] !== def.description[l]);

  return (
    <li className={saved.enabled ? '' : 'off'}>
      <div className="award-admin-row">
        <span className="award-art small" aria-hidden>
          {saved.image ? <img src={mediaUrl(saved.image)} alt="" /> : saved.emoji}
        </span>
        <span className="grow">
          <strong>{saved.name[lang] || def.name[lang]}</strong>
          {def.star && <span className="tag">★</span>}
          {def.negative && <span className="tag status-pending">{t('award_teasing')}</span>}
          {custom && <span className="tag">{t('award_customised')}</span>}
          <br />
          <span className="hint">{saved.description[lang] || def.description[lang]}</span>
        </span>
        <label className="check small">
          <input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => toggle(e.target.checked)} />
          {t('award_on')}
        </label>
        <button type="button" className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('award_done') : t('act_edit')}
        </button>
      </div>
      {open && (
        <div className="award-admin-edit">
          <div className="award-admin-look">
            <label>
              {t('award_f_emoji')}
              <input className="emoji-input" value={s.emoji} maxLength={16} placeholder={def.emoji} onChange={(e) => setS({ ...s, emoji: e.target.value })} />
            </label>
            <div>
              <span>{t('award_f_image')}</span>
              <ImagePicker compact value={s.image} onChange={(image) => setS({ ...s, image })} />
            </div>
          </div>
          <div className="settings-grid">
            {text('name', 'en', AWARD_NAME_MAX)}
            {text('name', 'es', AWARD_NAME_MAX)}
            {text('description', 'en', AWARD_DESC_MAX)}
            {text('description', 'es', AWARD_DESC_MAX)}
          </div>
          <p className="hint">{t('award_rule', { rule: def.description[lang] })}</p>
          <FormError err={err} />
          <div className="row-actions">
            <button type="button" className="primary" disabled={busy || !dirty} onClick={() => void send('PUT')}>
              {t('save')}
            </button>
            {custom && (
              <button type="button" className="ghost" disabled={busy} onClick={() => void send('DELETE')}>
                {t('award_reset')}
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
