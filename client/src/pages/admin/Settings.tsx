import { useEffect, useState, type FormEvent } from 'react';
import { FEATURES, FEATURE_ACCESS, featureAccessOf } from '../../../../shared/features';
import { PLAYER_CAP, SIGNUP_POLICIES, appSettingsSchema, type AppSettings } from '../../../../shared/schemas/settings';
import { api } from '../../api';
import { featureLabel, refreshFeatures } from '../../features';
import { TYPE_ICON } from '../../questionTypes';
import { FormError, check, fromApi, type FormErr } from '../../forms';
import { useT } from '../../i18n';

/** Readable and easy to dictate: no 0/O or 1/l/I. */
function newInviteCode(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => chars[b % chars.length]).join('');
}

export function AdminSettings() {
  const t = useT();
  const [s, setS] = useState<AppSettings | null>(null);
  const [saved, setSaved] = useState<AppSettings | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<{ settings: AppSettings }>('GET', '/admin/settings').then((r) => {
      if (!r.ok) return setErr(fromApi(r));
      setS(r.settings);
      setSaved(r.settings);
    });
  }, []);

  if (!s) {
    return (
      <section className="card">
        <FormError err={err} />
        {!err && <p className="muted">{t('loading')}</p>}
      </section>
    );
  }

  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setS({ ...s, [k]: v });
  const dirty = JSON.stringify(s) !== JSON.stringify(saved);
  const signupUrl = `${location.origin}${import.meta.env.BASE_URL}signup`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = check(appSettingsSchema, s);
    if ('err' in v) return setErr(v.err);
    setErr(null);
    setBusy(true);
    const r = await api<{ settings: AppSettings }>('PUT', '/admin/settings', v.data);
    setBusy(false);
    if (!r.ok) return setErr(fromApi(r));
    setS(r.settings);
    setSaved(r.settings);
    refreshFeatures();
  };
  const access = featureAccessOf(s.featureAccess);

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>{t('admin_tab_settings')}</h2>

      <fieldset className="plain">
        <h3>{t('set_signup')}</h3>
        {SIGNUP_POLICIES.map((p) => (
          <label key={p} className="check radio-card">
            <input type="radio" name="signupPolicy" checked={s.signupPolicy === p} onChange={() => set('signupPolicy', p)} />
            <span>
              <strong>{t(`policy_${p}`)}</strong>
              <span className="hint"> — {t(`policy_${p}_hint`)}</span>
            </span>
          </label>
        ))}
        {s.signupPolicy === 'invite' && (
          <label>
            {t('set_invite_code')}
            <div className="row-actions">
              <input className="grow" value={s.inviteCode} maxLength={40} onChange={(e) => set('inviteCode', e.target.value)} />
              <button type="button" onClick={() => set('inviteCode', newInviteCode())}>
                {t('act_generate')}
              </button>
            </div>
            <span className="hint">{t('set_invite_hint', { url: signupUrl })}</span>
          </label>
        )}
      </fieldset>

      <fieldset className="plain">
        <h3>{t('set_limits')}</h3>
        <div className="settings-grid">
          <label>
            {t('set_max_players')}
            <input type="number" min={2} max={PLAYER_CAP} value={s.maxPlayersPerGame} onChange={(e) => set('maxPlayersPerGame', Number(e.target.value))} />
            <span className="hint">{t('set_max_players_hint', { n: PLAYER_CAP })}</span>
          </label>
          <label>
            {t('set_max_games')}
            <input type="number" min={1} max={20} value={s.maxGamesPerHost} onChange={(e) => set('maxGamesPerHost', Number(e.target.value))} />
            <span className="hint">{t('set_max_games_hint')}</span>
          </label>
        </div>
        <p className="hint">{t('set_limits_hint')}</p>
      </fieldset>

      <fieldset className="plain">
        <h3>{t('set_privacy')}</h3>
        <div className="settings-grid">
          <label>
            {t('set_retention')}
            <input type="number" min={0} max={3650} value={s.nameRetentionDays} onChange={(e) => set('nameRetentionDays', Number(e.target.value))} />
            <span className="hint">{t('set_retention_hint')}</span>
          </label>
        </div>
      </fieldset>

      <fieldset className="plain">
        <h3>{t('set_features')}</h3>
        <p className="hint">{t('set_features_hint')}</p>
        <div className="feature-list">
          {FEATURES.map((f) => (
            <label key={f.id} className="feature-row">
              <span>
                {f.type ? TYPE_ICON[f.type] : f.id === 'reveal' ? '🔍' : '🎲'} {featureLabel(t, f.id)}
                {f.default === 'admins' && <span className="hint"> · 🧪 {t('feature_new')}</span>}
              </span>
              <select value={access[f.id]} onChange={(e) => set('featureAccess', { ...s.featureAccess, [f.id]: e.target.value as (typeof FEATURE_ACCESS)[number] })}>
                {FEATURE_ACCESS.map((a) => (
                  <option key={a} value={a}>
                    {t(`access_${a}`)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </fieldset>

      <FormError err={err} />
      <div className="row-actions">
        <button className="primary" disabled={busy || !dirty}>
          {t('save')}
        </button>
        {!dirty && saved && <span className="save-badge">{t('settings_saved')}</span>}
      </div>
    </form>
  );
}
