import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { QuizFull, QuizSummary } from '../../../shared/api';
import { quizExportSchema } from '../../../shared/schemas/quiz';
import { api } from '../api';
import { useAuth } from '../auth';
import { FormError, fromApi, type FormErr } from '../forms';
import { useLang, useT } from '../i18n';
import { useStartGame } from '../live/useStartGame';
import { mediaUrl } from '../media';

type Scope = 'mine' | 'library';

export function HostHome() {
  const t = useT();
  const { lang } = useLang();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const scope: Scope = params.get('scope') === 'library' ? 'library' : 'mine';
  const [search, setSearch] = useState('');
  const [quizzes, setQuizzes] = useState<QuizSummary[] | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const game = useStartGame();

  // Debounced search.
  useEffect(() => {
    let cancelled = false;
    const h = setTimeout(async () => {
      const q = search.trim() ? `&q=${encodeURIComponent(search.trim())}` : '';
      const r = await api<{ quizzes: QuizSummary[] }>('GET', `/quizzes?scope=${scope}${q}`);
      if (cancelled) return;
      if (r.ok) setQuizzes(r.quizzes);
      else setErr(fromApi(r));
    }, search ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(h);
    };
  }, [scope, search]);

  const openNew = async (path: string, body?: unknown) => {
    setErr(null);
    const r = await api<{ quiz: QuizFull }>('POST', path, body);
    if (r.ok) navigate(`/edit/${r.quiz.id}`);
    else setErr(fromApi(r));
  };

  const onImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      return setErr({ key: 'import_bad_file' });
    }
    if (!quizExportSchema.safeParse(data).success) return setErr({ key: 'import_bad_file' });
    await openNew('/quizzes/import', data);
  };

  const remove = async (q: QuizSummary) => {
    if (!confirm(t('confirm_delete_quiz', { title: q.title || t('untitled') }))) return;
    const r = await api('DELETE', `/quizzes/${q.id}`);
    if (r.ok) setQuizzes((qs) => qs?.filter((x) => x.id !== q.id) ?? null);
    else setErr(fromApi(r));
  };

  const date = (ms: number) => new Date(ms).toLocaleDateString(lang, { day: 'numeric', month: 'short' });

  return (
    <section className="card">
      <div className="row-between">
        <div className="tabs">
          {(['mine', 'library'] as const).map((s) => (
            <button
              key={s}
              className={scope === s ? 'active' : ''}
              onClick={() => {
                setQuizzes(null);
                setParams(s === 'library' ? { scope: s } : {});
              }}
            >
              {t(`tab_${s}`)}
            </button>
          ))}
        </div>
        <div className="row-actions">
          <button className="primary" onClick={() => void openNew('/quizzes', { language: lang })}>
            {t('new_quiz')}
          </button>
          <button onClick={() => fileRef.current?.click()}>{t('import_json')}</button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void onImport(e)} />
        </div>
      </div>

      <input type="search" placeholder={t('search_ph')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <FormError err={err} />
      {game.error && <div className="form-error">{game.error}</div>}

      {quizzes === null ? (
        <p className="muted">{t('loading')}</p>
      ) : quizzes.length === 0 ? (
        <p className="muted">{t(scope === 'mine' && !search ? 'no_quizzes_mine' : 'no_quizzes_library')}</p>
      ) : (
        <ul className="quiz-grid">
          {quizzes.map((q) => {
            const mine = q.ownerId === user?.id;
            const editable = mine || user?.role === 'admin';
            return (
              <li key={q.id} className="quiz-card">
                <Link to={`/edit/${q.id}`} className="quiz-cover">
                  {q.coverImage ? <img src={mediaUrl(q.coverImage)} alt="" loading="lazy" /> : <span>🧠</span>}
                </Link>
                <div className="quiz-body">
                  <Link to={`/edit/${q.id}`} className="quiz-title">
                    {q.visibility === 'private' && <span title={t('quiz_private')}>🔒 </span>}
                    {q.title || t('untitled')}
                  </Link>
                  <div className="hint">
                    {q.questionCount === 1 ? t('one_question') : t('n_questions', { n: q.questionCount })}
                    {!mine && <> · {t('by_owner', { name: q.ownerName })}</>} · {t('updated', { date: date(q.updatedAt) })}
                  </div>
                  <div className="row-actions">
                    <button className="primary" disabled={game.busy || q.questionCount === 0} onClick={() => void game.play(q.id)}>
                      ▶ {t('act_play')}
                    </button>
                    <Link className="button small" to={`/edit/${q.id}`}>
                      {t(editable ? 'act_edit' : 'act_open')}
                    </Link>
                    <button onClick={() => void openNew(`/quizzes/${q.id}/duplicate`)}>{t('act_duplicate')}</button>
                    {editable && (
                      <button className="ghost" onClick={() => void remove(q)}>
                        {t('act_delete')}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
