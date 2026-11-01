import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { HostGameState, LiveErrorCode } from '../../../shared/protocol';
import { useT } from '../i18n';
import { ChoiceTile, Countdown, Leaderboard, Podium, QuestionHeader, choicesOf } from '../live/components';
import { socket, syncClock } from '../socket';

/** Join link players can open directly (the landing page reads ?pin=). */
const joinUrl = (pin: string) => `${location.origin}${import.meta.env.BASE_URL}?pin=${pin}`;
const spacedPin = (pin: string) => `${pin.slice(0, 3)} ${pin.slice(3)}`;

/**
 * The host's control screen. The game runs on the server; this page is just a
 * remote control, so it can be closed and re-opened (or opened on another
 * device) without affecting the game.
 */
export function HostLive() {
  const { pin = '' } = useParams();
  const t = useT();
  const [g, setG] = useState<HostGameState | null>(null);
  const [error, setError] = useState<LiveErrorCode | null>(null);
  const [actionError, setActionError] = useState<LiveErrorCode | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onState = (s: HostGameState) => {
      syncClock(s.serverNow);
      setG(s);
    };
    const attach = () => socket.emit('host:attach', { pin }, (r) => !r.ok && setError(r.error));
    socket.on('host:state', onState);
    socket.on('connect', attach);
    if (socket.connected) attach();
    return () => {
      socket.off('host:state', onState);
      socket.off('connect', attach);
    };
  }, [pin]);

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

  const ack = (r: { ok: boolean; error?: LiveErrorCode }) => setActionError(r.ok ? null : (r.error ?? null));
  const nextLabel = (): string => {
    switch (g.phase) {
      case 'lobby':
        return t('live_start');
      case 'intro':
        return t('live_show_answers');
      case 'open':
        return t('live_stop_reveal');
      case 'reveal': {
        const last = g.questionIndex >= g.questionCount - 1;
        return last ? t('live_final_results') : t('live_next');
      }
      case 'leaderboard':
        return t('live_next_question');
      case 'podium':
        return t('live_close_game');
      default:
        return '';
    }
  };
  const over = g.phase === 'podium' || g.phase === 'ended';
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

      <div className="host-grid">
        <section className="card host-main">
          <HostStage g={g} />
          {actionError && <p className="field-error">{t(`live_err_${actionError}`)}</p>}
          {g.phase === 'ended' ? (
            <Link className="button primary big" to="/host">
              {t('back_to_quizzes')}
            </Link>
          ) : (
            <button
              className="primary big"
              disabled={g.paused || (g.phase === 'lobby' && g.playerCount === 0)}
              onClick={() => socket.emit(g.phase === 'lobby' ? 'host:start' : 'host:next', ack)}
            >
              {nextLabel()} →
            </button>
          )}
        </section>

        <aside className="card host-players">
          <h3>
            {t('live_players')} ({g.playerCount}/{g.maxPlayers})
          </h3>
          <ul className="player-list">
            {g.players.map((p) => (
              <li key={p.id} className={p.connected ? '' : 'offline'}>
                <span className={`dot ${p.connected ? 'on' : ''}`} />
                <span className="pl-name">{p.name}</span>
                {g.phase === 'open' && <span className="pl-ans">{p.answered ? '✓' : '…'}</span>}
                {g.phase !== 'lobby' && <span className="pl-score">{p.score}</span>}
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

function HostStage({ g }: { g: HostGameState }) {
  const t = useT();
  const q = g.question;
  // Hidden by default: this screen may be on a projector until the presenter view exists.
  const [peek, setPeek] = useState(false);
  const labels = { trueLabel: t('true'), falseLabel: t('false') };

  if (g.phase === 'lobby') {
    return (
      <div className="center lobby-stage">
        <p>{t('live_join_at')}</p>
        <p className="join-url">{joinUrl(g.pin).replace(/^https?:\/\//, '').replace(/\?pin=.*/, '')}</p>
        <p className="hint">{t('live_with_pin')}</p>
        <p className="pin-huge">{spacedPin(g.pin)}</p>
        {g.playerCount === 0 && <p className="muted">{t('live_waiting_players')}</p>}
      </div>
    );
  }

  if ((g.phase === 'intro' || g.phase === 'open' || g.phase === 'reveal') && q) {
    const choices = choicesOf(q, labels);
    const reveal = g.phase === 'reveal';
    return (
      <div>
        <QuestionHeader q={q} index={g.questionIndex} count={g.questionCount} />
        {g.phase === 'intro' && g.introEndsAt && <Countdown endsAt={g.introEndsAt} totalMs={g.readMs} paused={g.paused} />}
        {g.phase === 'open' && g.closesAt && g.openedAt && <Countdown endsAt={g.closesAt} totalMs={g.closesAt - g.openedAt} paused={g.paused} />}
        <div className="row-between">
          <span className="hint">{g.phase !== 'intro' && t('live_answered_count', { n: g.answeredCount, total: g.playerCount })}</span>
          {!reveal && (
            <button className="ghost small" onClick={() => setPeek((p) => !p)}>
              {peek ? t('live_hide_answer') : t('live_peek_answer')}
            </button>
          )}
        </div>
        <div className={`tiles ${choices.some((c) => c.image) ? 'has-images' : ''}`}>
          {choices.map((c) => (
            <ChoiceTile
              key={c.key}
              choice={c}
              // Counts appear only at reveal so a projected screen doesn't sway players.
              correct={reveal ? g.reveal?.correct.includes(c.key) : peek && g.correctKeys.includes(c.key)}
              dim={reveal && !g.reveal?.correct.includes(c.key)}
              count={reveal ? (g.reveal?.counts[c.key] ?? 0) : undefined}
              total={reveal ? Math.max(1, g.reveal?.answered ?? 0) : undefined}
            />
          ))}
        </div>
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

  return (
    <div className="center">
      <h2>{t('live_final')}</h2>
      <Podium entries={g.leaderboard ?? []} />
      <Leaderboard entries={(g.leaderboard ?? []).slice(3)} />
    </div>
  );
}
