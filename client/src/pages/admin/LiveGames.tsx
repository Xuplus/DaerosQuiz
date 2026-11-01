import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { LiveGameSummary } from '../../../../shared/api';
import { api } from '../../api';
import { FormError, fromApi, type FormErr } from '../../forms';
import { useT, type Translate } from '../../i18n';

const REFRESH_MS = 5000;

/** "3 min ago" — rough is fine for "is anyone still playing?". */
export function ago(t: Translate, ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return t('ago_now');
  if (s < 3600) return t('ago_min', { n: Math.floor(s / 60) });
  return t('ago_h', { n: Math.floor(s / 3600) });
}

/** Games running right now, refreshed every few seconds. Admins can take over or end any of them. */
export function AdminLiveGames() {
  const t = useT();
  const [games, setGames] = useState<LiveGameSummary[] | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ games: LiveGameSummary[] }>('GET', '/admin/games/live');
    if (r.ok) setGames(r.games);
    else setErr(fromApi(r));
  }, []);

  useEffect(() => {
    void load();
    const h = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(h);
  }, [load]);

  async function endGame(g: LiveGameSummary) {
    if (!confirm(t('confirm_end_game', { title: g.title || t('untitled'), host: g.hostName }))) return;
    setErr(null);
    const r = await api('POST', `/admin/games/${g.pin}/end`);
    if (!r.ok) setErr(fromApi(r));
    void load();
  }

  return (
    <section className="card">
      <div className="row-between">
        <h2>{t('admin_tab_games')}</h2>
        <span className="hint">{t('auto_refresh')}</span>
      </div>
      <FormError err={err} />
      {games === null ? (
        <p className="muted">{t('loading')}</p>
      ) : games.length === 0 ? (
        <p className="muted">{t('no_live_games')}</p>
      ) : (
        <ul className="user-list">
          {games.map((g) => {
            const over = g.phase === 'podium' || g.phase === 'awards' || g.phase === 'ended';
            return (
              <li key={g.pin}>
                <div className="user-line">
                  <div>
                    <strong>{g.title || t('untitled')}</strong>
                    <div className="hint">
                      {t('live_pin')} {g.pin} · {t('by_owner', { name: g.hostName })} · {t('active_ago', { ago: ago(t, g.lastActivity) })}
                    </div>
                  </div>
                  <div className="tags">
                    {g.paused && <span className="tag status-pending">{t('tag_paused')}</span>}
                    <span className={`tag ${over ? '' : 'status-active'}`}>{t(`phase_${g.phase}`)}</span>
                  </div>
                </div>
                <div className="hint">
                  {g.questionIndex >= 0 && <>{t('question_x_of_y', { x: g.questionIndex + 1, y: g.questionCount })} · </>}
                  {t('players_online', { n: g.connected, total: g.players })}
                </div>
                {!over && (
                  <div className="row-actions">
                    <Link className="button" to={`/host/live/${g.pin}`}>
                      🎮 {t('act_control')}
                    </Link>
                    <Link className="button" to={`/host/present/${g.pin}`} target={`dq-present-${g.pin}`}>
                      📺 {t('live_presenter')}
                    </Link>
                    <button className="ghost" onClick={() => void endGame(g)}>
                      {t('act_end_game')}
                    </button>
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
