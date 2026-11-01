import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { PASSWORD_MIN, signupSchema } from '../../../shared/schemas/auth';
import { api } from '../api';
import { useAuth } from '../auth';
import { FormError, check, fromApi, type FormErr } from '../forms';
import { useT } from '../i18n';

export function Signup() {
  const t = useT();
  const { user } = useAuth();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<FormErr | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  if (user) return <Navigate to="/host" replace />;

  if (done) {
    return (
      <section className="card">
        <h2>{t('signup_done_title')}</h2>
        <p>{t('signup_done')}</p>
        <Link to="/login">{t('back_to_login')}</Link>
      </section>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = check(signupSchema, { email, displayName, password });
    if ('err' in v) return setErr(v.err);
    setErr(null);
    setBusy(true);
    const r = await api('POST', '/auth/signup', v.data);
    setBusy(false);
    if (!r.ok) return setErr(fromApi(r));
    setDone(true);
  };

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>{t('signup_title')}</h2>
      <label>
        {t('email')}
        <input type="email" autoComplete="email" placeholder={t('email_ph')} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        {t('display_name')}
        <input autoComplete="nickname" maxLength={40} placeholder={t('display_name_ph')} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      </label>
      <label>
        {t('password')}
        <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <span className="hint">{t('password_hint', { n: PASSWORD_MIN })}</span>
      </label>
      <FormError err={err} />
      <button className="primary" disabled={busy}>
        {t('signup_submit')}
      </button>
      <p className="muted">
        {t('have_account')} <Link to="/login">{t('nav_login')}</Link>
      </p>
    </form>
  );
}
