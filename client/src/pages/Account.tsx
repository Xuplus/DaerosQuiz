import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { PublicUser } from '../../../shared/api';
import { PASSWORD_MIN, changePasswordSchema, deleteAccountSchema } from '../../../shared/schemas/auth';
import { api } from '../api';
import { useAuth } from '../auth';
import { FormError, check, fromApi, type FormErr } from '../forms';
import { useT } from '../i18n';

export function Account() {
  const t = useT();
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [err, setErr] = useState<FormErr | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  const forced = user.mustChangePassword;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const v = check(changePasswordSchema, { current, next });
    if ('err' in v) return setErr(v.err);
    if (next !== repeat) return setErr({ key: 'pw_mismatch' });
    setErr(null);
    setBusy(true);
    const r = await api<{ user: PublicUser }>('POST', '/auth/password', v.data);
    setBusy(false);
    if (!r.ok) return setErr(fromApi(r));
    setCurrent('');
    setNext('');
    setRepeat('');
    setUser(r.user);
    if (forced) navigate('/host', { replace: true });
    else setSaved(true);
  };

  return (
    <>
      {!forced && (
        <section className="card">
          <h2>{t('account_title')}</h2>
          <p>
            <strong>{user.displayName}</strong> · {user.email}
          </p>
          <p className="muted">{t(`role_${user.role}`)}</p>
        </section>
      )}
      <form className="card" onSubmit={submit} noValidate>
        <h2>{t('change_pw_title')}</h2>
        {forced && <div className="banner info">{t('must_change_pw')}</div>}
        {/* Hidden username helps password managers save the new password against the right account. */}
        <input type="email" autoComplete="username" value={user.email} readOnly hidden />
        <label>
          {t('current_password')}
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label>
          {t('new_password')}
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          <span className="hint">{t('password_hint', { n: PASSWORD_MIN })}</span>
        </label>
        <label>
          {t('repeat_password')}
          <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        </label>
        <FormError err={err} />
        {saved && <p className="ok-text">{t('pw_changed')}</p>}
        <button className="primary" disabled={busy}>
          {t('save')}
        </button>
      </form>
      {!forced && <DeleteAccount />}
    </>
  );
}

/** Self-service account deletion: password again, then a last confirm. */
function DeleteAccount() {
  const t = useT();
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<FormErr | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = check(deleteAccountSchema, { password });
    if ('err' in v) return setErr(v.err);
    if (!confirm(t('delete_account_confirm'))) return;
    setErr(null);
    setBusy(true);
    const r = await api('DELETE', '/auth/account', v.data);
    setBusy(false);
    if (!r.ok) return setErr(fromApi(r));
    setUser(null);
    navigate('/', { replace: true });
  };

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>{t('delete_account_title')}</h2>
      <p className="muted">
        {t('delete_account_body')} <Link to="/privacy">{t('privacy_link')}</Link>
      </p>
      <label>
        {t('current_password')}
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <FormError err={err} />
      <button className="danger" disabled={busy || !password}>
        {t('delete_account_button')}
      </button>
    </form>
  );
}
