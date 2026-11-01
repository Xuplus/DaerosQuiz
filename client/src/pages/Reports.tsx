import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { GameSummary } from '../../../shared/api';
import { api } from '../api';
import { useAuth } from '../auth';
import { FormError, fromApi, type FormErr } from '../forms';
import { useLang, useT } from '../i18n';

/** Played games: the host's own, or (admins) everyone's with ?scope=all. */
export function Reports() {
  const t = useT();
  const { lang } = useLang();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const all = user?.role === 'admin' && params.get('scope') === 'all';
  const [search, setSearch] = useState('');
  const [games, setGames] = useState<GameSummary[] | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);

  useEffect(() => {
    let cancelled = false;
    const h = setTimeout(async () => {
      const q = new URLSearchParams();
      if (all) q.set('scope', 'all');
      if (search.trim()) q.set('q', search.trim());
      const r = await api<{ games: GameSummary[] }>('GET', `/games?${q}`);
      if (cancelled) return;
      if (r.ok) setGames(r.games);
      else setErr(fromApi(r));
    }, search ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(h);
    };
  }, [all, search]);

  const when = (ms: number) => new Date(ms).toLocaleString(lang, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  return (
    <section className="card">
      <div className="row-between">
        <h2>{t('reports_title')}</h2>
        {user?.role === 'admin' && (
          <div className="tabs">
            {[false, true].map((a) => (
              <button
                key={String(a)}
                className={all === a ? 'active' : ''}
                onClick={() => {
                  setGames(null);
                  setParams(a ? { scope: 'all' } : {});
                }}
              >
                {t(a ? 'reports_everyone' : 'reports_mine')}
              </button>
            ))}
          </div>
        )}
      </div>
      <input type="search" placeholder={t('search_reports_ph')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <FormError err={err} />
      {games === null ? (
        <p className="muted">{t('loading')}</p>
      ) : games.length === 0 ? (
        <p className="muted">{t(search ? 'no_reports_match' : 'no_reports')}</p>
      ) : (
        <ul className="user-list">
          {games.map((g) => (
            <li key={g.id}>
              <div className="user-line">
                <div>
                  <Link to={`/reports/${g.id}`}>
                    <strong>{g.title || t('untitled')}</strong>
                  </Link>
                  <div className="hint">
                    {when(g.startedAt ?? g.endedAt)}
                    {all && g.hostName && <> · {t('by_owner', { name: g.hostName })}</>}
                  </div>
                </div>
                <div className="tags">
                  <span className="tag">{t('n_players', { n: g.playerCount })}</span>
                  {g.questionsPlayed < g.questionCount && <span className="tag status-pending">{t('ended_early')}</span>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
