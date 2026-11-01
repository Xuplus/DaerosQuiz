import { useEffect, useState, type ReactNode } from 'react';
import { PROTOCOL_VERSION } from '../../shared/protocol';
import { LangContext, detectLang, saveLang, useLang, useT, type Lang } from './i18n';
import { socket } from './socket';

type Conn = 'connecting' | 'ok' | 'offline' | 'stale';

export function App() {
  const [lang, setLangState] = useState<Lang>(detectLang());
  const setLang = (l: Lang) => {
    setLangState(l);
    saveLang(l);
  };
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  return (
    <LangContext.Provider value={{ lang, setLang }}>
      <Shell>
        <Landing />
      </Shell>
    </LangContext.Provider>
  );
}

/** Track the socket and handshake the protocol version on every (re)connect. */
function useConnection(): Conn {
  const [conn, setConn] = useState<Conn>(socket.connected ? 'ok' : 'connecting');
  useEffect(() => {
    const onConnect = () => {
      socket.emit('hello', { protocol: PROTOCOL_VERSION }, (res) => setConn(res.ok ? 'ok' : 'stale'));
    };
    const onDisconnect = () => setConn((c) => (c === 'stale' ? c : 'offline'));
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onDisconnect);
    if (socket.connected) onConnect();
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onDisconnect);
    };
  }, []);
  return conn;
}

// Shared header UX across elnuevos.es games: a flow flex row with the home link
// + title on the left and the language switch on the right.
function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const { lang, setLang } = useLang();
  const conn = useConnection();
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          {/* Back to the elnuevos.es home page. This game lives under its own
              path on the same domain, so the site root is just "/". */}
          <a className="home" href="/" aria-label={t('home')} title={t('home')}>
            🏠
          </a>
          <h1>{t('app_title')}</h1>
        </div>
        <div className="room-meta">
          <div className="lang-switch">
            <button className={lang === 'en' ? 'active' : ''} onClick={() => setLang('en')}>EN</button>
            <button className={lang === 'es' ? 'active' : ''} onClick={() => setLang('es')}>ES</button>
          </div>
        </div>
      </header>

      {conn === 'stale' && (
        <div className="banner error">
          {t('conn_reload')}{' '}
          <button className="link" onClick={() => location.reload()}>
            {t('reload')}
          </button>
        </div>
      )}

      {children}

      <footer className={`conn conn-${conn}`}>
        <span className="dot" /> {t(conn === 'ok' ? 'conn_ok' : conn === 'offline' ? 'conn_offline' : 'conn_connecting')}
      </footer>
    </div>
  );
}

function Landing() {
  const t = useT();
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
        <p className="muted">{t('host_blurb')}</p>
      </section>
    </>
  );
}
