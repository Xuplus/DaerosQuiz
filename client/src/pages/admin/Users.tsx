import { useCallback, useEffect, useState } from 'react';
import type { PublicUser, UserStatus } from '../../../../shared/api';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { FormError, fromApi, type FormErr } from '../../forms';
import { useLang, useT } from '../../i18n';

type Tab = UserStatus | 'all';
const TABS: Tab[] = ['pending', 'active', 'disabled', 'all'];

export function AdminUsers() {
  const t = useT();
  const { lang } = useLang();
  const { user: me } = useAuth();
  const [tab, setTab] = useState<Tab>('pending');
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<PublicUser[] | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);
  const [temp, setTemp] = useState<{ name: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('status', tab);
    if (search.trim()) params.set('q', search.trim());
    const r = await api<{ users: PublicUser[] }>('GET', `/admin/users?${params}`);
    if (r.ok) setUsers(r.users);
    else setErr(fromApi(r));
  }, [tab, search]);

  // Debounced while typing.
  useEffect(() => {
    const h = setTimeout(() => void load(), search ? 250 : 0);
    return () => clearTimeout(h);
  }, [load, search]);

  const date = (ms: number) => new Date(ms).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });

  async function act(u: PublicUser, path: string, body?: unknown, confirmKey?: string) {
    if (confirmKey && !confirm(t(confirmKey, { name: u.displayName }))) return;
    setErr(null);
    const r = await api<{ tempPassword?: string }>('POST', `/admin/users/${u.id}/${path}`, body);
    if (!r.ok) return setErr(fromApi(r));
    if (r.tempPassword) {
      setCopied(false);
      setTemp({ name: u.displayName, password: r.tempPassword });
    }
    void load();
  }

  return (
    <section className="card">
      <h2>{t('admin_title')}</h2>
      <div className="tabs">
        {TABS.map((k) => (
          <button
            key={k}
            className={tab === k ? 'active' : ''}
            onClick={() => {
              setUsers(null);
              setTab(k);
            }}
          >
            {t(`tab_${k}`)}
          </button>
        ))}
      </div>

      <input type="search" placeholder={t('search_users_ph')} value={search} onChange={(e) => setSearch(e.target.value)} />

      <FormError err={err} />

      {temp && (
        <div className="temp-pw" role="status">
          <strong>{t('temp_pw_title', { name: temp.name })}</strong>
          <code>{temp.password}</code>
          <p className="hint">{t('temp_pw_body')}</p>
          <div className="row-actions">
            <button
              onClick={() => {
                void navigator.clipboard?.writeText(temp.password).then(() => setCopied(true));
              }}
            >
              {copied ? t('copied') : t('copy')}
            </button>
            <button className="ghost" onClick={() => setTemp(null)}>
              {t('close')}
            </button>
          </div>
        </div>
      )}

      {users === null ? (
        <p className="muted">{t('loading')}</p>
      ) : users.length === 0 ? (
        <p className="muted">{t('no_users')}</p>
      ) : (
        <ul className="user-list">
          {users.map((u) => {
            const self = u.id === me?.id;
            return (
              <li key={u.id}>
                <div className="user-line">
                  <div>
                    <strong>{u.displayName}</strong> {self && <span className="tag">{t('you')}</span>}
                    <div className="hint">{u.email}</div>
                  </div>
                  <div className="tags">
                    <span className={`tag role-${u.role}`}>{t(`role_${u.role}`)}</span>
                    <span className={`tag status-${u.status}`}>{t(`status_${u.status}`)}</span>
                  </div>
                </div>
                <div className="hint">
                  {t('joined', { date: date(u.createdAt) })} ·{' '}
                  {u.lastLoginAt ? t('last_login', { date: date(u.lastLoginAt) }) : t('never_logged_in')}
                </div>
                {!self && (
                  <div className="row-actions">
                    {u.status === 'pending' && (
                      <button className="primary" onClick={() => void act(u, 'status', { status: 'active' })}>
                        {t('act_approve')}
                      </button>
                    )}
                    {u.status === 'active' && (
                      <button onClick={() => void act(u, 'status', { status: 'disabled' }, 'confirm_disable')}>{t('act_disable')}</button>
                    )}
                    {u.status === 'disabled' && (
                      <button onClick={() => void act(u, 'status', { status: 'active' })}>{t('act_enable')}</button>
                    )}
                    {u.role === 'host' ? (
                      <button onClick={() => void act(u, 'role', { role: 'admin' }, 'confirm_make_admin')}>{t('act_make_admin')}</button>
                    ) : (
                      <button onClick={() => void act(u, 'role', { role: 'host' })}>{t('act_make_host')}</button>
                    )}
                    <button onClick={() => void act(u, 'reset-password', undefined, 'confirm_reset_pw')}>{t('act_reset_pw')}</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
