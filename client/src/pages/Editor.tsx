import { Fragment, useEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { QuizFull, QuizVisibility } from '../../../shared/api';
import { sectionAt, sectionsOf, type GameSection } from '../../../shared/games';
import { featuresOf, typeFeature } from '../../../shared/features';
import { EXPORT_FORMAT, GAME_TITLE_MAX, MAX_GAMES, MAX_QUESTIONS, START_POINTS_MAX, type QuizDoc, type QuizExport, type QuizSettings } from '../../../shared/schemas/quiz';
import { playIssues, type Question } from '../../../shared/questionTypes';
import { api } from '../api';
import { RailHandle, useFolded, useRailWidth } from '../editorRail';
import { refreshFeatures, useFeatureGate } from '../features';
import { GAME_KINDS, GAME_TYPE, addGame, canAddGame, editGame, joinGame, moveGame, moveQuestion, questionLike, setQuestions as withQuestions, splitGame, type GameKind } from '../games';
import { FormError, fromApi, type FormErr } from '../forms';
import { useT } from '../i18n';
import { useStartGame } from '../live/useStartGame';
import { mediaUrl } from '../media';
import { TYPE_ICON, cloneQuestion } from '../questionTypes';
import { QuestionEditor } from '../questionTypes/editors';
import { useAutosave, type SaveState } from '../useAutosave';

/** Loads the quiz, then hands off to the editor (keyed so a reload starts fresh). */
export function Editor() {
  const { id } = useParams();
  const t = useT();
  const [quiz, setQuiz] = useState<QuizFull | null>(null);
  const [err, setErr] = useState<FormErr | null>(null);
  const [loadKey, setLoadKey] = useState(0);

  useEffect(() => {
    setQuiz(null);
    void api<{ quiz: QuizFull }>('GET', `/quizzes/${id}`).then((r) => (r.ok ? setQuiz(r.quiz) : setErr(fromApi(r))));
  }, [id, loadKey]);

  if (err) return <section className="card"><FormError err={err} /><Link to="/host">{t('back_to_quizzes')}</Link></section>;
  if (!quiz) return <p className="muted center">{t('loading')}</p>;
  return <QuizEditor key={`${quiz.id}-${loadKey}`} quiz={quiz} onReload={() => setLoadKey((k) => k + 1)} />;
}

function QuizEditor({ quiz, onReload }: { quiz: QuizFull; onReload: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const [doc, setDoc] = useState<QuizDoc>(quiz.doc);
  const [selected, setSelected] = useState(0);
  const [err, setErr] = useState<FormErr | null>(null);
  const [visibility, setVisibility] = useState<QuizVisibility>(quiz.visibility);
  const gate = useFeatureGate(visibility === 'public');
  const save = useAutosave(quiz.id, quiz.revision);
  const start = useStartGame();
  const first = useRef(true);
  const dragFrom = useRef<number | null>(null);

  // Every edit schedules an autosave (except the initial load).
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (quiz.canEdit) save.schedule(doc);
    // Only `doc` changes should trigger a save.
  }, [doc]);

  const questions = doc.questions;
  const current = questions[Math.min(selected, questions.length - 1)];
  const issueCount = questions.filter((q) => playIssues(q).length > 0).length;

  const setQuestions = (qs: Question[]) => setDoc((d) => withQuestions(d, qs));
  const setSettings = (patch: Partial<QuizSettings>) => setDoc((d) => ({ ...d, settings: { ...d.settings, ...patch } }));
  const replace = (i: number, q: Question) => setQuestions(questions.map((x, j) => (j === i ? q : x)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= questions.length || from === to) return;
    const moved = moveQuestion(doc, from, to);
    setDoc(moved.doc);
    setSelected(moved.at);
  };
  const sections = sectionsOf(doc);
  const game = sectionAt(doc, selected);
  const folded = useFolded(quiz.id, current?.id, game?.id ?? null);
  const rail = useRailWidth();
  const railRef = useRef<HTMLElement>(null);
  const gameTitles = (kind: GameKind) => {
    const n = (sections.length || (questions.length ? 1 : 0)) + 1;
    return { first: t('game_n', { n: 1 }), game: kind === 'blank' ? t('game_n', { n }) : t(`game_kind_${kind}`) };
  };
  const createGame = (kind: GameKind) => {
    setDoc(addGame(doc, kind, gameTitles(kind)));
    setSelected(questions.length);
  };
  const shiftGame = (s: GameSection, by: -1 | 1) => {
    const other = sections[sections.findIndex((x) => x.from === s.from) + by];
    if (!other) return;
    setDoc(moveGame(doc, s, by));
    setSelected(selected + by * (other.to - other.from + 1));
  };
  // An admin changed which features are held back since this page loaded: catch up.
  useEffect(() => {
    if (save.error === 'feature_restricted' || save.error === 'preview_public') refreshFeatures();
  }, [save.error]);

  const changeVisibility = async (next: QuizVisibility) => {
    setErr(null);
    const r = await api<{ quiz: QuizFull }>('PUT', `/quizzes/${quiz.id}/visibility`, { visibility: next });
    if (r.ok) setVisibility(r.quiz.visibility);
    else setErr(fromApi(r));
  };
  const add = () => {
    // New questions inherit the current one's type (if it may be used here) and timing/points.
    const type = current && gate.state(typeFeature(current.type)) !== 'off' ? current.type : 'single';
    const q = questionLike(current, type, doc.language);
    const at = current ? selected + 1 : 0;
    setQuestions([...questions.slice(0, at), q, ...questions.slice(at)]);
    setSelected(at);
  };
  const duplicate = (i: number) => {
    setQuestions([...questions.slice(0, i + 1), cloneQuestion(questions[i]), ...questions.slice(i + 1)]);
    setSelected(i + 1);
  };
  const remove = (i: number) => {
    if (!confirm(t('confirm_delete_question', { n: i + 1 }))) return;
    setQuestions(questions.filter((_, j) => j !== i));
    setSelected(Math.max(0, Math.min(i, questions.length - 2)));
  };

  const exportJson = () => {
    const data: QuizExport = { format: EXPORT_FORMAT, version: 1, quiz: doc };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(doc.title || 'quiz').replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}.daerosquiz.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const duplicateQuiz = async () => {
    const r = await api<{ quiz: QuizFull }>('POST', `/quizzes/${quiz.id}/duplicate`);
    if (r.ok) navigate(`/edit/${r.quiz.id}`);
    else setErr(fromApi(r));
  };

  const onDrop = (e: DragEvent, to: number) => {
    e.preventDefault();
    if (dragFrom.current !== null) move(dragFrom.current, to);
    dragFrom.current = null;
  };

  return (
    <div className="editor-page">
      <div className="editor-head card">
        <div className="row-between">
          <Link to="/host">{t('back_to_quizzes')}</Link>
          <div className="row-actions">
            {quiz.canEdit && <SaveBadge state={save.state} onRetry={() => void save.retry()} onReload={onReload} />}
            <button
              className="primary"
              disabled={start.busy || questions.length === 0 || issueCount > 0 || save.state === 'saving' || save.state === 'dirty'}
              title={issueCount ? t('quiz_n_issues', { n: issueCount }) : undefined}
              onClick={() => void start.play(quiz.id)}
            >
              ▶ {t('act_play')}
            </button>
            <button onClick={exportJson}>{t('export_json')}</button>
            <button onClick={() => void duplicateQuiz()}>{t('act_duplicate')}</button>
          </div>
        </div>
        {!quiz.canEdit && <div className="banner info">{t('read_only')}</div>}
        <FormError err={err} />
        {save.state === 'error' && (save.error === 'feature_restricted' || save.error === 'preview_public') && <FormError err={{ code: save.error ?? undefined, fields: save.issues ?? undefined }} />}
        {start.error && <div className="form-error">{start.error}</div>}
        {/* A disabled fieldset makes the whole editor read-only for non-owners. */}
        <fieldset className="plain" disabled={!quiz.canEdit}>
          <input
            className="title-input"
            maxLength={120}
            placeholder={t('quiz_title_ph')}
            value={doc.title}
            onChange={(e) => setDoc((d) => ({ ...d, title: e.target.value }))}
          />
          <input
            maxLength={500}
            placeholder={t('quiz_description_ph')}
            value={doc.description}
            onChange={(e) => setDoc((d) => ({ ...d, description: e.target.value }))}
          />
          {quiz.canEdit && (
          <label className="check">
            <input type="checkbox" checked={visibility === 'private'} onChange={(e) => void changeVisibility(e.target.checked ? 'private' : 'public')} />
            🔒 {t('quiz_private')}
            <span className="hint"> — {t('quiz_private_hint')}</span>
          </label>
          )}
          <SettingsPanel doc={doc} setDoc={setDoc} setSettings={setSettings} />
        </fieldset>
        <p className={`hint ${questions.length && !issueCount ? 'ok-text' : ''}`}>
          {questions.length === 0 ? t('quiz_needs_questions') : issueCount ? t('quiz_n_issues', { n: issueCount }) : `✓ ${t('quiz_ready')}`}
        </p>
      </div>

      <div className="editor" style={rail.style}>
        <aside className="rail card" ref={railRef}>
          <h3>{t('questions')}</h3>
          <ol className="rail-list">
            {questions.map((q, i) => {
              const bad = playIssues(q).length > 0;
              const section = sections.find((s) => i >= s.from && i <= s.to);
              const opens = section?.from === i ? section : undefined;
              const hidden = !!section && folded.isFolded(section.id);
              return (
                <Fragment key={q.id}>
                {opens && (
                  <li className={`rail-game ${hidden && opens.from === game?.from ? 'active' : ''}`} onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop(e, i)}>
                    <button aria-expanded={!hidden} title={t(hidden ? 'game_unfold' : 'game_fold')} onClick={() => folded.toggle(opens.id)}>
                      <span className="rail-chevron" aria-hidden>▾</span>
                      <span className="rail-game-title">🎮 {opens.title || t('game_untitled')}</span>
                      {hidden && questions.slice(opens.from, opens.to + 1).some((x) => playIssues(x).length > 0) && <span className="rail-warn">⚠</span>}
                      <span className="rail-count">{opens.to - opens.from + 1}</span>
                    </button>
                  </li>
                )}
                {!hidden && <li
                  className={`${i === selected ? 'active' : ''} ${bad ? 'bad' : ''}`}
                  draggable={quiz.canEdit}
                  onDragStart={() => (dragFrom.current = i)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => onDrop(e, i)}
                  onClick={() => setSelected(i)}
                >
                  <span className="rail-num">{i + 1}</span>
                  <span className="rail-icon">{TYPE_ICON[q.type]}</span>
                  {q.image && <img className="rail-thumb" src={mediaUrl(q.image)} alt="" />}
                  {q.type === 'buzz' && q.letter && <b>{q.letter}</b>}
                  <span className="rail-text">{q.prompt || '…'}</span>
                  {bad && <span className="rail-warn">⚠</span>}
                </li>}
                </Fragment>
              );
            })}
          </ol>
          {questions.length === 0 && <p className="muted">{t('no_questions')}</p>}
          {quiz.canEdit && questions.length < MAX_QUESTIONS && (
            <button className="primary" onClick={add}>
              {t('add_question')}
            </button>
          )}
          {quiz.canEdit && sections.length < MAX_GAMES && (
            <details className="add-game">
              <summary>🎮 {t('game_add')}</summary>
              <p className="hint">{t('game_add_hint')}</p>
              {GAME_KINDS.map((kind) => {
                const type = GAME_TYPE[kind];
                const held = !!type && gate.state(typeFeature(type)) === 'off';
                if (held && !gate.visible(typeFeature(type))) return null;
                return (
                  <button key={kind} disabled={held || !canAddGame(doc, kind)} title={held ? t('feature_off_public', { feature: t(`type_${type}`) }) : t(`game_kind_${kind}_hint`)} onClick={() => createGame(kind)}>
                    {t(`game_kind_${kind}`)}
                  </button>
                );
              })}
            </details>
          )}
        </aside>
        <RailHandle rail={rail} listRef={railRef} />

        {current && (
          <section className="card">
            <fieldset className="plain" disabled={!quiz.canEdit}>
              {game && game.id !== null && (
                <div className="game-panel">
                  <label>
                    🎮 {t('game_title')}
                    <input maxLength={GAME_TITLE_MAX} placeholder={t('game_untitled')} value={game.title} onChange={(e) => setDoc(editGame(doc, game.id!, { title: e.target.value }))} />
                  </label>
                  <label>
                    {t('game_read')}
                    <select value={game.readSeconds ?? ''} onChange={(e) => setDoc(editGame(doc, game.id!, { readSeconds: e.target.value === '' ? null : Number(e.target.value) }))}>
                      <option value="">{t('game_read_default', { n: doc.settings.readSeconds })}</option>
                      {[...new Set([0, 2, 3, 5, 8, 10, 15, 20, 30, ...(game.readSeconds === null ? [] : [game.readSeconds])])].sort((a, b) => a - b).map((n) => (
                        <option key={n} value={n}>
                          {t('seconds', { n })}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="row-actions">
                    <button onClick={() => shiftGame(game, -1)} disabled={game.from === 0}>↑ {t('game_earlier')}</button>
                    <button onClick={() => shiftGame(game, 1)} disabled={game.to === questions.length - 1}>↓ {t('game_later')}</button>
                    <button className="ghost" disabled={game.from === 0 && sections.length > 1} onClick={() => setDoc(joinGame(doc, game))}>{t(sections.length === 1 ? 'game_remove' : 'game_join')}</button>
                  </div>
                </div>
              )}
              <div className="row-actions question-tools">
                <button onClick={() => move(selected, selected - 1)} disabled={selected === 0} title={t('move_up')} aria-label={t('move_up')}>↑</button>
                <button onClick={() => move(selected, selected + 1)} disabled={selected === questions.length - 1} title={t('move_down')} aria-label={t('move_down')}>↓</button>
                <button
                  onClick={() => duplicate(selected)}
                  disabled={questions.length >= MAX_QUESTIONS || featuresOf(current).some((f) => gate.state(f) === 'off')}
                  title={t('duplicate_question')}
                >⧉ {t('act_duplicate')}</button>
                {selected > (game?.from ?? 0) && sections.length < MAX_GAMES && (
                  <button onClick={() => setDoc(splitGame(doc, selected, gameTitles('blank')))}>🎮 {t('game_split')}</button>
                )}
                {/* Only the questions it would play have to be ready. */}
                <button
                  onClick={() => void start.play(quiz.id, selected)}
                  disabled={start.busy || save.state !== 'saved' || questions.slice(selected).some((q) => playIssues(q).length > 0)}
                  title={t('test_from_hint')}
                >🧪 {t('test_from')}</button>
                <button className="ghost" onClick={() => remove(selected)} title={t('delete_question')}>🗑 {t('act_delete')}</button>
              </div>
              <QuestionEditor
                key={current.id}
                q={current}
                index={selected}
                speedWeight={doc.settings.speedWeight}
                gate={gate}
                onChange={(q) => replace(selected, q)}
              />
            </fieldset>
          </section>
        )}
      </div>
    </div>
  );
}

function SaveBadge({ state, onRetry, onReload }: { state: SaveState; onRetry: () => void; onReload: () => void }) {
  const t = useT();
  return (
    <span className={`save-badge save-${state}`} role="status">
      {t(`save_${state}`)}{' '}
      {state === 'error' && <button className="link" onClick={onRetry}>{t('retry')}</button>}
      {state === 'conflict' && <button className="link" onClick={onReload}>{t('reload_quiz')}</button>}
    </span>
  );
}

function SettingsPanel({
  doc,
  setDoc,
  setSettings,
}: {
  doc: QuizDoc;
  setDoc: (fn: (d: QuizDoc) => QuizDoc) => void;
  setSettings: (patch: Partial<QuizSettings>) => void;
}) {
  const t = useT();
  const s = doc.settings;
  const games = sectionsOf(doc).length > 0;
  const check = (key: 'positionBonus' | 'streakBonus' | 'comebackBonus' | 'autoAdvance' | 'shuffleOptions' | 'lockLobbyOnStart', label: string) => (
    <label className="check">
      <input type="checkbox" checked={s[key]} onChange={(e) => setSettings({ [key]: e.target.checked })} />
      {t(label)}
    </label>
  );
  return (
    <details className="settings">
      <summary>{t('settings')}</summary>
      <div className="settings-grid">
        <label>
          {t('set_language')}
          <select value={doc.language} onChange={(e) => setDoc((d) => ({ ...d, language: e.target.value as 'en' | 'es' }))}>
            <option value="en">{t('lang_en')}</option>
            <option value="es">{t('lang_es')}</option>
          </select>
        </label>
        <label>
          {t('set_speed_weight')}
          <select value={s.speedWeight} onChange={(e) => setSettings({ speedWeight: Number(e.target.value) })}>
            {[0, 0.25, 0.5, 0.75, 1].map((w) => (
              <option key={w} value={w}>
                {t(`speed_${w * 100}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('set_read')}
          <select value={s.readSeconds} onChange={(e) => setSettings({ readSeconds: Number(e.target.value) })}>
            {[0, 2, 3, 5, 8].map((n) => (
              <option key={n} value={n}>
                {t('seconds', { n })}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('set_board_every')}
          <select value={s.leaderboardEvery} disabled={games} title={games ? t('game_scores_hint') : undefined} onChange={(e) => setSettings({ leaderboardEvery: Number(e.target.value) })}>
            {[1, 2, 3, 5].map((n) => (
              <option key={n} value={n}>
                {t('board_every_n', { n })}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('set_start_points')}
          <input
            type="number"
            min={0}
            max={START_POINTS_MAX}
            step={50}
            value={s.startPoints}
            onChange={(e) => setSettings({ startPoints: Math.min(START_POINTS_MAX, Math.max(0, Math.round(Number(e.target.value) || 0))) })}
          />
        </label>
      </div>
      {games && <p className="hint">🎮 {t('game_scores_hint')}</p>}
      {games && check('positionBonus', 'set_position_bonus')}
      {check('streakBonus', 'set_streak')}
      {check('comebackBonus', 'set_comeback')}
      {check('shuffleOptions', 'set_shuffle')}
      {check('autoAdvance', 'set_auto')}
      {check('lockLobbyOnStart', 'set_lock')}
    </details>
  );
}
