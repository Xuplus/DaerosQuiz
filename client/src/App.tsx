import { Component, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { PROTOCOL_VERSION } from '../../shared/protocol';
import { AuthProvider, useAuth } from './auth';
import { LangContext, detectLang, saveLang, useLang, useT, type Lang } from './i18n';
import { Account } from './pages/Account';
import { Admin } from './pages/Admin';
import { AdminAudit } from './pages/admin/Audit';
import { AdminAwards } from './pages/admin/Awards';
import { AdminLiveGames } from './pages/admin/LiveGames';
import { AdminQuizzes } from './pages/admin/Quizzes';
import { AdminSettings } from './pages/admin/Settings';
import { AdminUsers } from './pages/admin/Users';
import { Editor } from './pages/Editor';
import { HostLive } from './pages/HostLive';
import { Pad } from './pages/Pad';
import { Play } from './pages/Play';
import { Present } from './pages/Present';
import { Privacy } from './pages/Privacy';
import { Report } from './pages/Report';
import { Reports } from './pages/Reports';
import { HostHome } from './pages/HostHome';
import { Landing } from './pages/Landing';
import { Login } from './pages/Login';
import { Signup } from './pages/Signup';
import { socket } from './socket';

type Conn = 'connecting' | 'ok' | 'offline' | 'restarting' | 'stale';

/** Live-game pages hold no unsaved work, so a new version can just reload them. */
const AUTO_RELOAD = /^\/(play|pad\/|host\/live\/|host\/present\/)/;
const RELOAD_KEY = 'daerosquiz.autoReloadAt';

// Client routes live under the game's base path, e.g. /daerosquiz/login.
const BASENAME = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';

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
      <AuthProvider>
        <BrowserRouter basename={BASENAME}>
          <Shell>
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="/login" element={<Login />} />
              <Route path="/signup" element={<Signup />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/account" element={<RequireUser><Account /></RequireUser>} />
              <Route path="/host" element={<RequireUser><HostHome /></RequireUser>} />
              <Route path="/edit/:id" element={<RequireUser><Editor /></RequireUser>} />
              <Route path="/host/live/:pin" element={<RequireUser><HostLive /></RequireUser>} />
              <Route path="/host/present/:pin" element={<RequireUser><Present /></RequireUser>} />
              <Route path="/pad/:pin/:seat" element={<Pad />} />
              <Route path="/play" element={<Play />} />
              <Route path="/reports" element={<RequireUser><Reports /></RequireUser>} />
              <Route path="/reports/:id" element={<RequireUser><Report /></RequireUser>} />
              <Route path="/admin" element={<RequireUser admin><Admin /></RequireUser>}>
                <Route index element={<AdminUsers />} />
                <Route path="quizzes" element={<AdminQuizzes />} />
                <Route path="games" element={<AdminLiveGames />} />
                <Route path="awards" element={<AdminAwards />} />
                <Route path="settings" element={<AdminSettings />} />
                <Route path="audit" element={<AdminAudit />} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Shell>
        </BrowserRouter>
      </AuthProvider>
    </LangContext.Provider>
  );
}

/**
 * Gate a page behind login (and optionally the admin role). A user whose
 * password was reset by an admin is sent to /account until they change it.
 */
function RequireUser({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const { user } = useAuth();
  const t = useT();
  const loc = useLocation();
  if (user === undefined) return <p className="muted center">{t('loading')}</p>;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />;
  if (user.mustChangePassword && loc.pathname !== '/account') return <Navigate to="/account" replace />;
  if (admin && user.role !== 'admin') return <Navigate to="/host" replace />;
  return <>{children}</>;
}

/**
 * Track the socket and handshake the protocol version on every (re)connect.
 * A deploy restarts the server: it says so first ('restarting'), and if the
 * new version speaks another protocol, live-game pages reload themselves.
 */
function useConnection(): Conn {
  const [conn, setConn] = useState<Conn>(socket.connected ? 'ok' : 'connecting');
  useEffect(() => {
    const onConnect = () => {
      socket.emit('hello', { protocol: PROTOCOL_VERSION }, (res) => {
        if (res.ok) return setConn('ok');
        setConn('stale');
        const route = BASENAME === '/' ? location.pathname : location.pathname.slice(BASENAME.length);
        if (AUTO_RELOAD.test(route) && reloadAllowed()) location.reload();
      });
    };
    const onDisconnect = () => setConn((c) => (c === 'stale' || c === 'restarting' ? c : 'offline'));
    const onRestarting = () => setConn('restarting');
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onDisconnect);
    socket.on('srv:restarting', onRestarting);
    if (socket.connected) onConnect();
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onDisconnect);
      socket.off('srv:restarting', onRestarting);
    };
  }, []);
  return conn;
}

/**
 * A page that throws while drawing would leave the whole screen blank (React
 * takes everything down). Live-game pages hold nothing unsaved and rejoin by
 * themselves, so they just reload; other pages say so and offer to.
 */
class CrashGuard extends Component<{ path: string; live: boolean; message: string; reload: string; children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };

  static getDerivedStateFromError() {
    return { crashed: true };
  }

  // Moving to another page leaves the crashed one behind.
  componentDidUpdate(prev: { path: string }) {
    if (this.state.crashed && prev.path !== this.props.path) this.setState({ crashed: false });
  }

  componentDidCatch(error: unknown) {
    console.error('Page crashed:', error);
    if (this.props.live && reloadAllowed()) location.reload();
  }

  render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <section className="card center">
        <p>{this.props.message}</p>
        <button className="primary" onClick={() => location.reload()}>
          {this.props.reload}
        </button>
      </section>
    );
  }
}

/** At most one automatic reload a minute, in case the new page still doesn't match. */
function reloadAllowed(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0;
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

// Shared header UX across elnuevos.es games: a flow flex row with the home link
// + title on the left and the controls (account nav, language) on the right.
function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const { lang, setLang } = useLang();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const conn = useConnection();
  const path = useLocation().pathname;
  // Authoring pages use the full width; player-facing pages stay phone-sized.
  const wide = /^\/(host|edit|admin|reports)/.test(path);
  // The library and the editor also use the space of big monitors.
  const full = /^\/(host\/?$|edit\/)/.test(path);
  const staleBanner =
    conn === 'stale' ? (
      <div className="banner error">
        {t('conn_reload')}{' '}
        <button className="link" onClick={() => location.reload()}>
          {t('reload')}
        </button>
      </div>
    ) : (
      conn === 'restarting' && <div className="banner info center">⏳ {t('conn_restarting')}</div>
    );
  const guarded = (
    <CrashGuard path={path} live={AUTO_RELOAD.test(path)} message={t('page_crashed')} reload={t('reload')}>
      {children}
    </CrashGuard>
  );
  // The presenter view, and a phone standing in for a controller, are the whole screen: no header or footer.
  if (/^\/(host\/present|pad)\//.test(path)) {
    return (
      <div className="app bare">
        {staleBanner}
        {guarded}
      </div>
    );
  }
  return (
    <div className={`app ${wide ? 'wide' : ''} ${full ? 'full' : ''}`}>
      <header className="topbar">
        <div className="brand">
          {/* Back to the elnuevos.es home page. This game lives under its own
              path on the same domain, so the site root is just "/". */}
          <a className="home" href="/" aria-label={t('home')} title={t('home')}>
            🏠
          </a>
          <h1>
            <Link to="/">{t('app_title')}</Link>
          </h1>
        </div>
        <div className="room-meta">
          {user ? (
            <nav className="usernav">
              <Link to="/host">{t('nav_my_quizzes')}</Link>
              <Link to="/reports">{t('nav_reports')}</Link>
              {user.role === 'admin' && <Link to="/admin">{t('nav_admin')}</Link>}
              <Link to="/account" title={user.email}>{user.displayName}</Link>
              <button className="link" onClick={() => void logout().then(() => navigate('/'))}>
                {t('nav_logout')}
              </button>
            </nav>
          ) : (
            user === null && <Link to="/login">{t('nav_login')}</Link>
          )}
          <div className="lang-switch">
            <button className={lang === 'en' ? 'active' : ''} onClick={() => setLang('en')}>EN</button>
            <button className={lang === 'es' ? 'active' : ''} onClick={() => setLang('es')}>ES</button>
          </div>
        </div>
      </header>

      {staleBanner}

      {guarded}

      <footer className={`conn conn-${conn}`}>
        <span className="dot" /> {t(conn === 'ok' ? 'conn_ok' : conn === 'offline' || conn === 'restarting' ? 'conn_offline' : 'conn_connecting')}
      </footer>
    </div>
  );
}
