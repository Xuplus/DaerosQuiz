import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { loginSchema } from '../../../shared/schemas/auth';
import { useAuth } from '../auth';
import { FormError, check, fromApi, type FormErr } from '../forms';
import { useT } from '../i18n';

/** Only follow same-app relative paths after login (no open redirects). */
function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/host';
}

export function Login() {
  const t = useT();
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<FormErr | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={safeNext(params.get('next'))} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = check(loginSchema, { email, password });
    if ('err' in v) return setErr(v.err);
    setErr(null);
    setBusy(true);
    const r = await login(v.data);
    setBusy(false);
    if (!r.ok) return setErr(fromApi(r));
    navigate(r.user.mustChangePassword ? '/account' : safeNext(params.get('next')), { replace: true });
  };

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>{t('login_title')}</h2>
      <label>
        {t('email')}
        <input type="email" autoComplete="username" placeholder={t('email_ph')} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        {t('password')}
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <FormError err={err} />
      <button className="primary" disabled={busy}>
        {t('login_submit')}
      </button>
      <p className="muted">
        {t('no_account')} <Link to="/signup">{t('signup_cta')}</Link>
      </p>
    </form>
  );
}
