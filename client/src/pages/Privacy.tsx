import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useT } from '../i18n';

/** What the site stores and for how long. Linked from the join form, sign-up and account pages. */
export function Privacy() {
  const t = useT();
  const [days, setDays] = useState<number | null>(null);

  useEffect(() => {
    void api<{ nameRetentionDays: number }>('GET', '/auth/signup-policy').then((r) => r.ok && setDays(r.nameRetentionDays));
  }, []);

  return (
    <section className="card privacy">
      <h2>{t('privacy_title')}</h2>
      <p>{t('privacy_intro')}</p>

      <h3>{t('privacy_players_h')}</h3>
      <ul>
        <li>{t('privacy_players_name')}</li>
        {days !== null && <li>{days > 0 ? t('privacy_players_purge', { n: days }) : t('privacy_players_keep')}</li>}
        <li>{t('privacy_players_device')}</li>
      </ul>

      <h3>{t('privacy_hosts_h')}</h3>
      <ul>
        <li>{t('privacy_hosts_account')}</li>
        <li>{t('privacy_hosts_quizzes')}</li>
        <li>{t('privacy_hosts_cookie')}</li>
        <li>{t('privacy_hosts_admin')}</li>
      </ul>

      <h3>{t('privacy_delete_h')}</h3>
      <ul>
        <li>
          {t('privacy_delete_account')} <Link to="/account">{t('privacy_account_link')}</Link>
        </li>
        <li>{t('privacy_delete_report')}</li>
        <li>{t('privacy_backups')}</li>
      </ul>

      <p className="muted">{t('privacy_contact')}</p>
    </section>
  );
}
