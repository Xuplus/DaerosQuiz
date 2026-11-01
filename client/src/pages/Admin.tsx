import { NavLink, Outlet } from 'react-router-dom';
import { useT } from '../i18n';

const TABS: [path: string, key: string][] = [
  ['', 'admin_tab_users'],
  ['quizzes', 'admin_tab_quizzes'],
  ['games', 'admin_tab_games'],
  ['awards', 'admin_tab_awards'],
  ['settings', 'admin_tab_settings'],
  ['audit', 'admin_tab_audit'],
];

/** Admin pages share one tab bar; each tab is its own route under /admin. */
export function Admin() {
  const t = useT();
  return (
    <>
      <nav className="tabs admin-tabs">
        {TABS.map(([path, key]) => (
          <NavLink key={path} to={path ? `/admin/${path}` : '/admin'} end className={({ isActive }) => (isActive ? 'active' : '')}>
            {t(key)}
          </NavLink>
        ))}
        <NavLink to="/reports?scope=all">{t('admin_tab_reports')}</NavLink>
      </nav>
      <Outlet />
    </>
  );
}
