import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { useT } from '../i18n';

export function Landing() {
  const t = useT();
  const { user } = useAuth();
  // Invite links look like /daerosquiz/?pin=123456 (QR code on the presenter screen).
  const [pin, setPin] = useState(() => new URLSearchParams(location.search).get('pin')?.replace(/\D/g, '').slice(0, 6) ?? '');
  const [name, setName] = useState('');

  return (
    <>
      <section className="card">
        <h2>{t('join_title')}</h2>
        <label>
          {t('game_pin')}
          <input
            className="pin"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            placeholder={t('game_pin_ph')}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
          />
        </label>
        <label>
          {t('your_name')}
          <input maxLength={24} placeholder={t('your_name_ph')} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="primary" disabled>
          {t('join')}
        </button>
        <p className="muted">{t('coming_soon')}</p>
      </section>

      <section className="card">
        <h2>{t('host_title')}</h2>
        {user ? (
          <>
            <p className="muted">{t('host_blurb_in', { name: user.displayName })}</p>
            <Link className="button" to="/host">
              {t('go_my_quizzes')}
            </Link>
          </>
        ) : (
          <>
            <p className="muted">{t('host_blurb')}</p>
            <div className="row-actions">
              <Link className="button primary" to="/login">
                {t('nav_login')}
              </Link>
              <Link className="button" to="/signup">
                {t('signup_cta')}
              </Link>
            </div>
          </>
        )}
      </section>
    </>
  );
}
