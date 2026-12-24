import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { HostGameState, LiveErrorCode } from '../../../shared/protocol';
import { isQuiet } from '../../../shared/questionTypes';
import { SEAT_COLOURS } from '../../../shared/controllers';
import { ButtonlessWarning } from '../controllers/SeatStrip';
import { TeamNames } from '../controllers/TeamNames';
import { useT } from '../i18n';
import { Countdown, Leaderboard, Letters, Podium, QuestionCountdown, QuestionHeader } from '../live/components';
import { livePlay, questionClock } from '../live/clock';
import { AnswerBoard, headerShowsImage } from '../live/types';
import { AwardCard } from '../live/Awards';
import { QrCode } from '../live/QrCode';
import { BombBanner } from '../live/partyTypes';
import { WagerBadge, WagerHead } from '../live/Wager';
import { joinHost, joinUrl, spacedPin, useHostGame } from '../live/useHostGame';
import { socket } from '../socket';

/**
 * The host's control screen. The game runs on the server; this page is just a
 * remote control, so it can be closed and re-opened (or opened on another
 * device) without affecting the game. The big screen is the separate
 * presenter view (Present.tsx).
 */
export function HostLive() {
  const { pin = '' } = useParams();
  const t = useT();
  const { g, error } = useHostGame(pin);
  const [actionError, setActionError] = useState<LiveErrorCode | null>(null);
  const [copied, setCopied] = useState(false);

  if (error) {
    return (
      <section className="card center">
        <h2>{t(`live_err_${error}`)}</h2>
        <Link className="button" to="/host">
          {t('back_to_quizzes')}
        </Link>
      </section>
    );
  }
  if (!g) return <p className="muted center">{t('loading')}</p>;

  // wrong_phase = the game moved on before the press arrived; the screen already shows where it is.
  const ack = (r: { ok: boolean; error?: LiveErrorCode }) => setActionError(r.ok || r.error === 'wrong_phase' ? null : (r.error ?? null));
  const nextLabel = (): string => {
    switch (g.phase) {
      case 'lobby':
        return t('live_start');
      case 'wager':
        return t('live_close_bets');
      case 'intro':
        return t('live_show_answers');
      case 'open':
        if (g.dart) return t(`dart_next_${g.dart.step}`);
        return t(g.bomb ? 'bomb_skip' : g.question?.buzz?.aloud ? 'game_skip_letter' : 'live_stop_reveal');
      case 'reveal': {
        const last = g.questionIndex >= g.questionCount - 1;
        if (last) return t('live_final_results');
        if (g.game && g.game.question === g.game.questions - 1) return t('game_show_scores');
        return t(g.bomb?.outcome === 'boom' ? 'bomb_new_fuse' : 'live_next');
      }
      case 'leaderboard':
        return g.nextGame ? t('game_start_next', { game: g.nextGame }) : t('live_next_question');
      case 'podium':
        return g.awardCount ? t('live_show_awards') : t('live_close_game');
      case 'awards':
        return g.awardIndex >= g.awardCount - 1 ? t('live_close_game') : t('live_next_award');
      default:
        return '';
    }
  };
  const over = g.phase === 'podium' || g.phase === 'awards' || g.phase === 'ended';
  const copyLink = () => {
    void navigator.clipboard?.writeText(joinUrl(g.pin)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="host-live">
      <div className="card host-bar">
        <div>
          <div className="hint">{g.title || t('untitled')}</div>
          <button className="pin-big" onClick={copyLink} title={t('copy_join_link')}>
            {t('live_pin')} <b>{spacedPin(g.pin)}</b> <span className="hint">{copied ? t('copied') : '🔗'}</span>
          </button>
        </div>
        <div className="row-actions">
          <span className="hint">👥 {g.playerCount}</span>
          {g.phase !== 'ended' && (
            <Link className="button" to={`/host/present/${g.pin}`} target={`dq-present-${g.pin}`} title={t('live_presenter_hint')}>
              📺 {t('live_presenter')}
            </Link>
          )}
          {g.phase !== 'ended' && (
            <label className="check small" title={t('live_reactions_hint')}>
              <input type="checkbox" checked={g.reactionsOn} onChange={(e) => socket.emit('host:reactions', { on: e.target.checked })} />
              😂 {t('live_reactions')}
            </label>
          )}
          {!over && (
            <>
              <label className="check small">
                <input type="checkbox" checked={g.locked} onChange={(e) => socket.emit('host:lock', { locked: e.target.checked })} />
                🔒 {t('live_lock')}
              </label>
              {g.phase !== 'lobby' && (
                <button onClick={() => socket.emit('host:pause', { paused: !g.paused })}>{g.paused ? `▶ ${t('live_resume')}` : `⏸ ${t('live_pause')}`}</button>
              )}
              <button
                className="ghost"
                onClick={() => {
                  if (confirm(t('live_confirm_end'))) socket.emit('host:end');
                }}
              >
                {t('live_end')}
              </button>
            </>
          )}
        </div>
      </div>

      {g.restored && <div className="banner info">⏸ {t('live_restored_host')}</div>}

      <div className="host-grid">
        <section className="card host-main">
          <HostStage g={g} ack={ack} />
          {actionError && <p className="field-error">{t(`live_err_${actionError}`)}</p>}
          {g.phase === 'ended' ? (
            <div className="row-actions">
              <Link className="button primary big" to="/host">
                {t('back_to_quizzes')}
              </Link>
              {g.questionIndex >= 0 && (
                <Link className="button big" to="/reports">
                  📊 {t('see_reports')}
                </Link>
              )}
            </div>
          ) : (
            <button
              className="primary big"
              disabled={g.paused || (g.phase === 'lobby' && g.playerCount === 0)}
              onClick={() => (g.phase === 'lobby' ? socket.emit('host:start', ack) : socket.emit('host:next', { phase: g.phase, questionIndex: g.questionIndex, step: g.dart?.step }, ack))}
            >
              {nextLabel()} →
            </button>
          )}
          {/* Enough of this game: its other questions are left out. (The bomb: only after a bang, it moves on by itself.) */}
          {g.phase === 'reveal' && g.game && g.game.question < g.game.questions - 1 && (!g.bomb || g.bomb.outcome === 'boom') && (
            <button
              className="ghost"
              disabled={g.paused}
              onClick={() => {
                if (confirm(t('game_finish_confirm', { n: g.game!.questions - 1 - g.game!.question }))) socket.emit('host:finishGame', { questionIndex: g.questionIndex }, ack);
              }}
            >
              🏁 {t('game_finish')}
            </button>
          )}
        </section>

        <aside className="card host-players">
          <h3>
            {t('live_players')} ({g.playerCount}/{g.maxPlayers})
          </h3>
          {g.scoresHidden && <p className="hint">🙈 {t('game_scores_hidden')}</p>}
          <ul className="player-list">
            {g.players.map((p) => (
              <li key={p.id} className={p.connected ? '' : 'offline'}>
                <span className={`dot ${p.connected ? 'on' : ''}`} />
                {/* A team's name says nothing about which controller is theirs: its colour does. */}
                <span className="pl-name" style={p.seat === null ? undefined : { color: `#${SEAT_COLOURS[p.seat - 1]}` }}>
                  {p.seat !== null && <span title={t('controllers')}>🎮 </span>}
                  {p.name}
                </span>
                {(g.phase === 'wager' || (g.phase === 'open' && !g.bomb && !g.dart && !(g.question && isQuiet(g.question.type)))) && <span className="pl-ans">{p.answered ? '✓' : '…'}</span>}
                {g.phase !== 'lobby' && !g.scoresHidden && <span className="pl-score">{p.score}</span>}
                {!over && (
                  <button
                    className="ghost icon small"
                    title={t('live_rename')}
                    aria-label={t('live_rename')}
                    onClick={() => {
                      const name = prompt(t('live_rename_prompt', { name: p.name }), p.name)?.trim();
                      if (name && name !== p.name) socket.emit('host:rename', { playerId: p.id, name }, ack);
                    }}
                  >
                    ✎
                  </button>
                )}
                {!over && (
                  <button
                    className="ghost icon small"
                    title={t('live_kick')}
                    aria-label={t('live_kick')}
                    onClick={() => {
                      if (confirm(t('live_confirm_kick', { name: p.name }))) socket.emit('host:kick', { playerId: p.id });
                    }}
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}

function HostStage({ g, ack }: { g: HostGameState; ack: (r: { ok: boolean; error?: LiveErrorCode }) => void }) {
  const t = useT();
  const q = g.question;
  // Hidden by default, in case this screen is the one on the projector.
  const [peek, setPeek] = useState(false);

  if (g.phase === 'lobby') {
    return (
      <div className="center lobby-stage">
        <div className="lobby-join">
          <div>
            <p>{t('live_join_at')}</p>
            <p className="join-url">{joinHost()}</p>
            <p className="hint">{t('live_with_pin')}</p>
            <p className="pin-huge">{spacedPin(g.pin)}</p>
          </div>
          <QrCode className="lobby-qr" text={joinUrl(g.pin)} label={t('qr_alt')} />
        </div>
        {g.playerCount === 0 && <p className="muted">{t('live_waiting_players')}</p>}
        <TeamNames g={g} />
        {g.players.some((p) => p.seat !== null) && <ButtonlessWarning g={g} />}
      </div>
    );
  }

  if (g.phase === 'wager' && g.wager) {
    return (
      <div className="center">
        <WagerHead game={g} w={g.wager} />
        <p className="hint">{t('wager_decided', { n: g.wager.decided, total: g.playerCount })}</p>
        <WagerBadge w={g.wager} />
      </div>
    );
  }

  if ((g.phase === 'intro' || g.phase === 'open' || g.phase === 'reveal') && q) {
    const reveal = g.phase === 'reveal';
    return (
      <div>
        <Letters game={g.game} />
        {/* Read out by the host: only this screen has the question. */}
        {g.readPrompt && (
          <div className="read-out">
            <span className="hint">📖 {t('buzz_read_out')}</span>
            <p>{g.readPrompt}</p>
          </div>
        )}
        {/* Covered like on the big screen (this one may be projected); peeking shows it. */}
        <QuestionHeader
          q={peek && g.peekImage ? { ...q, image: g.peekImage, cover: undefined } : q}
          index={g.questionIndex}
          count={g.questionCount}
          game={g.game}
          image={headerShowsImage(q)}
          clock={questionClock(g)}
          clear={peek}
        />
        {g.wager && <WagerBadge w={g.wager} />}
        {g.phase === 'intro' && g.introEndsAt && <Countdown endsAt={g.introEndsAt} totalMs={g.readMs} pausedAt={g.pausedAt} />}
        {g.phase === 'intro' && g.bomb && <BombBanner bomb={g.bomb} points={q.points} />}
        <QuestionCountdown g={g} />
        <div className="row-between">
          <span className="hint">{g.phase !== 'intro' && !g.bomb && !g.dart && t('live_answered_count', { n: g.answeredCount, total: g.playerCount })}</span>
          {!reveal && (
            <button className="ghost small" onClick={() => setPeek((p) => !p)}>
              {peek ? t('live_hide_answer') : t('live_peek_answer')}
            </button>
          )}
        </div>
        <AnswerBoard
          q={q}
          reveal={reveal ? g.reveal : null}
          peek={peek ? g.solution : null}
          variant="host"
          live={{
            ...livePlay(g),
            // Buzz in, judged: the right answer only while peeking (this screen may be projected too).
            judge: {
              onJudge: (right) => socket.emit('host:judge', { questionIndex: g.questionIndex, right }, ack),
              answer: peek && g.solution?.kind === 'buzz' ? g.solution.answer : undefined,
            },
          }}
        />
        {reveal && g.reveal?.explanation && <p className="explanation">💡 {g.reveal.explanation}</p>}
      </div>
    );
  }

  if (g.phase === 'leaderboard') {
    return (
      <div>
        <h2>{t('live_leaderboard')}</h2>
        <Leaderboard entries={g.leaderboard ?? []} />
      </div>
    );
  }

  const award = g.phase === 'awards' ? g.awards?.[g.awardIndex] : undefined;
  return (
    <div className="center">
      <h2>{t('live_final')}</h2>
      {award && (
        <>
          <p className="hint">{t('award_n_of', { n: g.awardIndex + 1, total: g.awardCount })}</p>
          <AwardCard award={award} />
        </>
      )}
      {g.phase === 'podium' && g.awardCount > 0 && <p className="hint">{t('live_awards_next', { n: g.awardCount })}</p>}
      <Podium entries={g.leaderboard ?? []} />
      <Leaderboard entries={(g.leaderboard ?? []).slice(3)} />
    </div>
  );
}
