import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isNameAllowed } from '../../../shared/names';
import { NAME_MAX, cleanName, isPin, type LiveErrorCode } from '../../../shared/protocol';
import { useAuth } from '../auth';
import { useT } from '../i18n';
import { clientId, savedPin, setSavedPin, socket } from '../socket';

export function Landing() {
  const t = useT();
  const navigate = useNavigate();
  const { user } = useAuth();
  // Invite links look like /daerosquiz/?pin=123456 (shown on the host screen).
  const [pin, setPin] = useState(() => new URLSearchParams(location.search).get('pin')?.replace(/\D/g, '').slice(0, 6) ?? '');
  const [name, setName] = useState('');
  const [error, setError] = useState<LiveErrorCode | 'need_name' | null>(null);
  const [busy, setBusy] = useState(false);
  const current = savedPin();

  const join = async (e: FormEvent) => {
    e.preventDefault();
    if (!isPin(pin)) return setError('game_not_found');
    if (!cleanName(name)) return setError('need_name');
    if (!isNameAllowed(name)) return setError('name_not_allowed');
    setError(null);
    setBusy(true);
    try {
      const r = await socket.timeout(5000).emitWithAck('player:join', { pin, name, clientId: clientId() });
      if (!r.ok) return setError(r.error);
      setSavedPin(pin);
      navigate('/play');
    } catch {
      setError('rate_limited');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {current && (
        <div className="banner info row-between">
          <span>{t('live_return_banner', { pin: current })}</span>
          <Link className="button small primary" to="/play">
            {t('live_return')}
          </Link>
        </div>
      )}
      <form className="card" onSubmit={join} noValidate>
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
          <input maxLength={NAME_MAX} autoComplete="nickname" placeholder={t('your_name_ph')} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <div className="form-error">{t(error === 'need_name' ? 'live_need_name' : `live_err_${error}`)}</div>}
        <button className="primary big" disabled={busy || pin.length !== 6}>
          {t('join')}
        </button>
        <p className="hint center">
          {t('join_privacy')} <Link to="/privacy">{t('privacy_link')}</Link>
        </p>
      </form>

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
