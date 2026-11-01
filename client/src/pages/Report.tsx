import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { GameReport, QuestionReport } from '../../../shared/api';
import { api } from '../api';
import { FormError, fromApi, type FormErr } from '../forms';
import { useLang, useT } from '../i18n';
import { AwardList } from '../live/Awards';
import { mediaUrl } from '../media';

const pct = (n: number, of: number) => (of ? Math.round((100 * n) / of) : 0);

/** One played game: summary, final standings, per-question results, CSV downloads. */
export function Report() {
  const t = useT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const { id } = useParams();
  const [report, setReport] = useState<GameReport | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);

  useEffect(() => {
    void api<{ report: GameReport }>('GET', `/games/${id}`).then((r) => (r.ok ? setReport(r.report) : setErr(fromApi(r))));
  }, [id]);

  if (!report) {
    return (
      <section className="card">
        <FormError err={err} />
        {!err && <p className="muted">{t('loading')}</p>}
        <Link to="/reports">← {t('reports_title')}</Link>
      </section>
    );
  }

  const { game, questions, players, awards } = report;
  const anyBets = players.some((p) => p.wagerNet !== null);
  const secs = (ms: number | null) => (ms === null ? '—' : `${(ms / 1000).toLocaleString(lang, { maximumFractionDigits: 1 })} s`);
  const when = new Date(game.startedAt ?? game.endedAt).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const minutes = game.startedAt ? Math.max(1, Math.round((game.endedAt - game.startedAt) / 60_000)) : null;
  const played = questions.filter((q) => q.played);
  const answered = played.reduce((n, q) => n + q.answered, 0);
  const correct = played.reduce((n, q) => n + q.correct, 0);
  // Hardest: lowest share of fully correct answers among questions someone answered.
  const hardest = played.filter((q) => q.answered > 0).sort((a, b) => a.correct / a.answered - b.correct / b.answered)[0];
  // Spreadsheets in Spanish expect ';' between columns.
  const csv = (kind: string) => `${import.meta.env.BASE_URL}api/games/${game.id}/csv?kind=${kind}&lang=${lang}&sep=${lang === 'es' ? 'semicolon' : 'comma'}`;

  const remove = async () => {
    if (!confirm(t('confirm_delete_report', { title: game.title || t('untitled') }))) return;
    const r = await api('DELETE', `/games/${game.id}`);
    if (r.ok) navigate('/reports', { replace: true });
    else setErr(fromApi(r));
  };

  return (
    <div className="report">
      <section className="card">
        <Link to="/reports" className="hint">
          ← {t('reports_title')}
        </Link>
        <div className="row-between">
          <h2>{game.title || t('untitled')}</h2>
          <div className="row-actions">
            {game.quizId !== null && (
              <Link className="button" to={`/edit/${game.quizId}`}>
                {t('act_open_quiz')}
              </Link>
            )}
            <button className="ghost" onClick={() => void remove()}>
              {t('act_delete')}
            </button>
          </div>
        </div>
        <p className="hint">
          {when}
          {minutes !== null && <> · {t('n_minutes', { n: minutes })}</>}
          {game.hostName && <> · {t('by_owner', { name: game.hostName })}</>} · PIN {game.pin}
        </p>
        <FormError err={err} />

        <div className="stat-grid">
          <div className="stat">
            <span className="stat-num">{game.playerCount}</span>
            <span className="hint">{t('stat_players')}</span>
          </div>
          <div className="stat">
            <span className="stat-num">
              {game.questionsPlayed}/{game.questionCount}
            </span>
            <span className="hint">{t('stat_questions')}</span>
          </div>
          <div className="stat">
            <span className="stat-num">{answered ? `${pct(correct, answered)}%` : '—'}</span>
            <span className="hint">{t('stat_correct')}</span>
          </div>
          <div className="stat">
            <span className="stat-num">{hardest ? `#${hardest.index + 1}` : '—'}</span>
            <span className="hint">{hardest ? t('stat_hardest_pct', { pct: pct(hardest.correct, hardest.answered) }) : t('stat_hardest')}</span>
          </div>
        </div>

        <div className="row-actions">
          <span className="hint">{t('csv_download')}</span>
          <a className="button" href={csv('players')} download>
            ⬇ {t('csv_players')}
          </a>
          <a className="button" href={csv('questions')} download>
            ⬇ {t('csv_questions')}
          </a>
          <a className="button" href={csv('answers')} download>
            ⬇ {t('csv_answers')}
          </a>
        </div>
      </section>

      <section className="card">
        <h3>{t('report_standings')}</h3>
        {players.length === 0 ? (
          <p className="muted">{t('report_no_players')}</p>
        ) : (
          <div className="table-wrap">
            <table className="report-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t('col_player')}</th>
                  <th className="num">{t('col_score')}</th>
                  <th className="num">{t('col_correct')}</th>
                  <th className="num">{t('col_avg_time')}</th>
                  {anyBets && <th className="num">🎲 {t('col_bets')}</th>}
                </tr>
              </thead>
              <tbody>
                {players.map((p) => (
                  <tr key={p.rank}>
                    <td>{p.rank <= 3 ? ['🥇', '🥈', '🥉'][p.rank - 1] : p.rank}</td>
                    <td className="name">{p.name || <span className="muted">{t('name_forgotten', { n: p.rank })}</span>}</td>
                    <td className="num">{p.score.toLocaleString(lang)}</td>
                    <td className="num">
                      {p.correctCount}/{game.questionsPlayed}
                    </td>
                    <td className="num">{secs(p.avgResponseMs)}</td>
                    {anyBets && <td className="num">{p.wagerNet === null ? '—' : `${p.wagerNet > 0 ? '+' : ''}${p.wagerNet.toLocaleString(lang)}`}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {awards.length > 0 && (
        <section className="card">
          <h3>{t('awards_title')}</h3>
          <AwardList awards={awards} />
        </section>
      )}

      <section className="card">
        <h3>{t('report_questions')}</h3>
        <ol className="report-questions">
          {questions.map((q) => (
            <QuestionResult key={q.index} q={q} hardest={q === hardest} secs={secs} />
          ))}
        </ol>
      </section>
    </div>
  );
}

function QuestionResult({ q, hardest, secs }: { q: QuestionReport; hardest: boolean; secs: (ms: number | null) => string }) {
  const t = useT();
  const label = (o: QuestionReport['options'][number]) => (q.type === 'true_false' ? t(o.key) : o.text || (o.image ? '🖼' : '—'));
  return (
    <li className={q.played ? '' : 'not-played'}>
      <div className="row-between">
        <strong>
          {q.index + 1}. {q.prompt || '—'}
        </strong>
        {hardest && <span className="tag status-pending">{t('tag_hardest')}</span>}
      </div>
      {q.image && <img className="report-thumb" src={mediaUrl(q.image)} alt="" loading="lazy" />}
      {!q.played ? (
        <p className="hint">{t('report_not_played')}</p>
      ) : (
        <>
          <p className="hint">
            {t('report_q_stats', { pct: pct(q.correct, q.answered), n: q.correct, of: q.answered })}
            {q.partial > 0 && <> · {t('report_partial', { n: q.partial })}</>} · {t('report_avg_time', { s: secs(q.avgResponseMs) })}
            {q.avgPoints !== null && <> · {t('report_avg_points', { n: q.avgPoints })}</>}
          </p>
          {q.wager && <p className="hint">🎲 {t('report_wager', { ...q.wager, net: `${q.wager.net > 0 ? '+' : ''}${q.wager.net}` })}</p>}
          <ul className="report-options">
            {q.options.map((o) => (
              <li key={o.key} className={o.correct ? 'correct' : ''}>
                <span className="opt-label">
                  {o.correct ? '✓ ' : ''}
                  {label(o)}
                </span>
                <span className="opt-bar">
                  <span style={{ width: `${pct(o.picks, q.answered)}%` }} />
                </span>
                <span className="opt-count">{o.picks}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </li>
  );
}
