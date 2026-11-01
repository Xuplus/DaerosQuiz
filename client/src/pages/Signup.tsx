import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import type { UserStatus } from '../../../shared/api';
import { PASSWORD_MIN, signupSchema } from '../../../shared/schemas/auth';
import type { SignupPolicy } from '../../../shared/schemas/settings';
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
  const [inviteCode, setInviteCode] = useState('');
  const [policy, setPolicy] = useState<SignupPolicy | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<UserStatus | null>(null);

  useEffect(() => {
    // If this fails the form still shows; the server enforces the policy anyway.
    void api<{ policy: SignupPolicy }>('GET', '/auth/signup-policy').then((r) => setPolicy(r.ok ? r.policy : 'approval'));
  }, []);

  if (user) return <Navigate to="/host" replace />;

  if (done) {
    return (
      <section className="card">
        <h2>{t('signup_done_title')}</h2>
        <p>{t(done === 'active' ? 'signup_done_active' : 'signup_done')}</p>
        <Link to="/login">{t(done === 'active' ? 'nav_login' : 'back_to_login')}</Link>
      </section>
    );
  }

  if (policy === 'closed') {
    return (
      <section className="card">
        <h2>{t('signup_title')}</h2>
        <p>{t('signup_closed')}</p>
        <Link to="/login">{t('back_to_login')}</Link>
      </section>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = check(signupSchema, { email, displayName, password, inviteCode: policy === 'invite' ? inviteCode : undefined });
    if ('err' in v) return setErr(v.err);
    setErr(null);
    setBusy(true);
    const r = await api<{ status: UserStatus }>('POST', '/auth/signup', v.data);
    setBusy(false);
    if (!r.ok) return setErr(fromApi(r));
    setDone(r.status);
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
      {policy === 'invite' && (
        <label>
          {t('invite_code')}
          <input autoComplete="off" maxLength={40} value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} />
          <span className="hint">{t('invite_code_hint')}</span>
        </label>
      )}
      <FormError err={err} />
      <p className="hint">
        {t('signup_privacy')} <Link to="/privacy">{t('privacy_link')}</Link>
      </p>
      <button className="primary" disabled={busy}>
        {t('signup_submit')}
      </button>
      <p className="muted">
        {t('have_account')} <Link to="/login">{t('nav_login')}</Link>
      </p>
    </form>
  );
}
