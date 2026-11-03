import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PublicUser, QuizSummary } from '../../../../shared/api';
import { api } from '../../api';
import { FormError, fromApi, type FormErr } from '../../forms';
import { useLang, useT } from '../../i18n';

/** Every host's quizzes: open them in the editor, delete, restore, or hand them to another host. */
export function AdminQuizzes() {
  const t = useT();
  const { lang } = useLang();
  const [deleted, setDeleted] = useState(false);
  const [search, setSearch] = useState('');
  const [quizzes, setQuizzes] = useState<QuizSummary[] | null>(null);
  const [hosts, setHosts] = useState<PublicUser[]>([]);
  const [moving, setMoving] = useState<{ id: number; ownerId: number } | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (deleted) params.set('deleted', '1');
    if (search.trim()) params.set('q', search.trim());
    const r = await api<{ quizzes: QuizSummary[] }>('GET', `/admin/quizzes?${params}`);
    if (r.ok) setQuizzes(r.quizzes);
    else setErr(fromApi(r));
  }, [deleted, search]);

  useEffect(() => {
    const h = setTimeout(() => void load(), search ? 250 : 0);
    return () => clearTimeout(h);
  }, [load, search]);

  useEffect(() => {
    void api<{ users: PublicUser[] }>('GET', '/admin/users?status=active').then((r) => r.ok && setHosts(r.users));
  }, []);

  const date = (ms: number) => new Date(ms).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });

  async function act(method: 'POST' | 'DELETE', path: string, body?: unknown) {
    setErr(null);
    const r = await api(method, path, body);
    if (!r.ok) return setErr(fromApi(r));
    setMoving(null);
    void load();
  }

  return (
    <section className="card">
      <div className="row-between">
        <h2>{t('admin_tab_quizzes')}</h2>
        <div className="tabs">
          {[false, true].map((d) => (
            <button
              key={String(d)}
              className={deleted === d ? 'active' : ''}
              onClick={() => {
                setQuizzes(null);
                setDeleted(d);
              }}
            >
              {t(d ? 'tab_deleted' : 'tab_active')}
            </button>
          ))}
        </div>
      </div>
      <input type="search" placeholder={t('search_ph')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <FormError err={err} />

      {quizzes === null ? (
        <p className="muted">{t('loading')}</p>
      ) : quizzes.length === 0 ? (
        <p className="muted">{t(deleted ? 'no_deleted_quizzes' : 'no_quizzes_library')}</p>
      ) : (
        <ul className="user-list">
          {quizzes.map((q) => (
            <li key={q.id}>
              <div className="user-line">
                <div>
                  {q.visibility === 'private' && <span title={t('quiz_private')}>🔒 </span>}
                  {deleted ? <strong>{q.title || t('untitled')}</strong> : <Link to={`/edit/${q.id}`}><strong>{q.title || t('untitled')}</strong></Link>}
                  <div className="hint">
                    {t('by_owner', { name: q.ownerName })} · {q.questionCount === 1 ? t('one_question') : t('n_questions', { n: q.questionCount })} ·{' '}
                    {q.deletedAt ? t('deleted_on', { date: date(q.deletedAt) }) : t('updated', { date: date(q.updatedAt) })}
                  </div>
                </div>
              </div>
              {moving?.id === q.id ? (
                <div className="row-actions">
                  <select value={moving.ownerId} onChange={(e) => setMoving({ id: q.id, ownerId: Number(e.target.value) })} aria-label={t('new_owner')}>
                    {hosts.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.displayName} ({u.email})
                      </option>
                    ))}
                  </select>
                  <button className="primary" disabled={moving.ownerId === q.ownerId} onClick={() => void act('POST', `/admin/quizzes/${q.id}/owner`, { ownerId: moving.ownerId })}>
                    {t('act_transfer_confirm')}
                  </button>
                  <button className="ghost" onClick={() => setMoving(null)}>
                    {t('cancel')}
                  </button>
                </div>
              ) : (
                <div className="row-actions">
                  {deleted ? (
                    <button className="primary" onClick={() => void act('POST', `/admin/quizzes/${q.id}/restore`)}>
                      {t('act_restore')}
                    </button>
                  ) : (
                    <>
                      <Link className="button" to={`/edit/${q.id}`}>
                        {t('act_edit')}
                      </Link>
                      <button onClick={() => setMoving({ id: q.id, ownerId: q.ownerId })}>{t('act_transfer')}</button>
                      <button
                        className="ghost"
                        onClick={() => confirm(t('confirm_delete_quiz', { title: q.title || t('untitled') })) && void act('DELETE', `/quizzes/${q.id}`)}
                      >
                        {t('act_delete')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
