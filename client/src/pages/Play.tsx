import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import type { LiveErrorCode, PlayerSelf, PublicGameState } from '../../../shared/protocol';
import { useT } from '../i18n';
import { ChoiceTile, Countdown, Leaderboard, Podium, QuestionHeader, answerPayload, choicesOf } from '../live/components';
import { clientId, savedPin, setSavedPin, socket, syncClock } from '../socket';

/** Keep the phone screen awake while playing (where supported). */
function useWakeLock(): void {
  useEffect(() => {
    let lock: { release(): Promise<void> } | null = null;
    const request = () => {
      const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
      wl?.request('screen').then((l) => (lock = l)).catch(() => {});
    };
    request();
    const onVisible = () => document.visibilityState === 'visible' && request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release().catch(() => {});
    };
  }, []);
}

/** The player's phone: rejoins on every (re)connect and renders the current phase. */
export function Play() {
  const t = useT();
  const navigate = useNavigate();
  const pin = savedPin();
  const [game, setGame] = useState<PublicGameState | null>(null);
  const [me, setMe] = useState<PlayerSelf | null>(null);
  const [fatal, setFatal] = useState<LiveErrorCode | 'kicked' | null>(null);
  useWakeLock();

  useEffect(() => {
    if (!pin) return;
    const onState = (s: PublicGameState) => {
      syncClock(s.serverNow);
      setGame(s);
    };
    const onKicked = () => {
      setSavedPin(null);
      setFatal('kicked');
    };
    const rejoin = () => {
      socket.emit('player:rejoin', { pin, clientId: clientId() }, (r) => {
        if (r.ok) return;
        if (r.error === 'game_not_found' || r.error === 'not_in_game' || r.error === 'kicked') setSavedPin(null);
        setFatal(r.error);
      });
    };
    socket.on('game:state', onState);
    socket.on('game:you', setMe);
    socket.on('game:kicked', onKicked);
    socket.on('connect', rejoin);
    if (socket.connected) rejoin();
    return () => {
      socket.off('game:state', onState);
      socket.off('game:you', setMe);
      socket.off('game:kicked', onKicked);
      socket.off('connect', rejoin);
    };
  }, [pin]);

  if (!pin && !fatal) return <Navigate to="/" replace />;

  const leave = () => {
    socket.emit('player:leave');
    setSavedPin(null);
    navigate('/');
  };

  if (fatal) {
    return (
      <section className="card center">
        <h2>{t(fatal === 'kicked' ? 'live_kicked' : 'live_game_gone')}</h2>
        <Link className="button primary" to="/">
          {t('back_home')}
        </Link>
      </section>
    );
  }
  if (!game || !me) return <p className="muted center">{t('loading')}</p>;

  return (
    <div className="play">
      <div className="play-bar">
        <span>
          <b>{me.name}</b>
        </span>
        <span className="play-score">{t('n_points', { n: me.score })}</span>
        <button className="link" onClick={leave}>
          {t('leave')}
        </button>
      </div>
      {game.paused && <div className="banner info center">⏸ {t('live_paused')}</div>}
      <PlayerPhase game={game} me={me} />
    </div>
  );
}

function PlayerPhase({ game, me }: { game: PublicGameState; me: PlayerSelf }) {
  const t = useT();
  const q = game.question;

  switch (game.phase) {
    case 'lobby':
      return (
        <section className="card center">
          <h2>{t('live_youre_in', { name: me.name })}</h2>
          <p className="muted">{t('live_wait_start')}</p>
          <p className="big-number">{game.playerCount}</p>
          <p className="muted">{t('live_players_joined')}</p>
        </section>
      );

    case 'intro':
      return (
        <section className="card center">
          {q && <QuestionHeader q={q} index={game.questionIndex} count={game.questionCount} />}
          <p className="muted">{t('live_get_ready')}</p>
          {game.introEndsAt && <Countdown endsAt={game.introEndsAt} totalMs={game.readMs} paused={game.paused} />}
        </section>
      );

    case 'open':
      return q ? <AnswerScreen game={game} me={me} /> : null;

    case 'reveal':
      return <RevealScreen game={game} me={me} />;

    case 'leaderboard':
      return (
        <section className="card center">
          <p className="hint">{t('live_your_rank')}</p>
          <p className="big-number">#{me.rank}</p>
          <p>{t('n_points', { n: me.score })}</p>
          {me.ahead && <p className="muted">{t('live_behind', { gap: me.ahead.gap, name: me.ahead.name })}</p>}
          {game.leaderboard && <Leaderboard entries={game.leaderboard.slice(0, 5)} highlight={me.playerId} />}
        </section>
      );

    case 'podium':
    case 'ended':
      return (
        <section className="card center">
          <h2>{t('live_final')}</h2>
          {game.leaderboard && <Podium entries={game.leaderboard} />}
          <p className="big-number">#{me.rank}</p>
          <p>{t('n_points', { n: me.score })}</p>
          <Link className="button" to="/" onClick={() => setSavedPin(null)}>
            {t('back_home')}
          </Link>
        </section>
      );
  }
}

function AnswerScreen({ game, me }: { game: PublicGameState; me: PlayerSelf }) {
  const t = useT();
  const q = game.question!;
  const [picked, setPicked] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<LiveErrorCode | null>(null);
  const choices = choicesOf(q, { trueLabel: t('true'), falseLabel: t('false') }, me.optionOrder);

  // New question → clear local selection.
  useEffect(() => {
    setPicked([]);
    setError(null);
  }, [game.questionIndex]);

  const send = (keys: string[]) => {
    setSending(true);
    socket.emit('player:answer', { questionIndex: game.questionIndex, answer: answerPayload(q, keys) }, (r) => {
      setSending(false);
      if (!r.ok) setError(r.error);
    });
  };

  if (me.myAnswer) {
    return (
      <section className="card center">
        <h2>{t('live_locked_in')}</h2>
        <div className="tiles small">
          {choices.filter((c) => me.myAnswer!.includes(c.key)).map((c) => (
            <ChoiceTile key={c.key} choice={c} selected />
          ))}
        </div>
        <p className="muted">{t('live_answered_count', { n: game.answeredCount, total: game.playerCount })}</p>
      </section>
    );
  }

  const multi = q.type === 'multi';
  return (
    <section className="card answer-screen">
      <QuestionHeader q={q} index={game.questionIndex} count={game.questionCount} />
      {game.closesAt && game.openedAt && <Countdown endsAt={game.closesAt} totalMs={game.closesAt - game.openedAt} paused={game.paused} />}
      {multi && <p className="hint center">{t('multi_hint')}</p>}
      <div className={`tiles ${choices.some((c) => c.image) ? 'has-images' : ''}`}>
        {choices.map((c) => (
          <ChoiceTile
            key={c.key}
            choice={c}
            selected={picked.includes(c.key)}
            disabled={sending || game.paused}
            onClick={() => (multi ? setPicked((p) => (p.includes(c.key) ? p.filter((k) => k !== c.key) : [...p, c.key])) : send([c.key]))}
          />
        ))}
      </div>
      {multi && (
        <button className="primary big" disabled={!picked.length || sending || game.paused} onClick={() => send(picked)}>
          {t('live_submit')}
        </button>
      )}
      {error && <p className="field-error center">{t(`live_err_${error}`)}</p>}
    </section>
  );
}

function RevealScreen({ game, me }: { game: PublicGameState; me: PlayerSelf }) {
  const t = useT();
  const r = me.lastResult;
  const q = game.question;
  const verdict = !r?.answered ? 'none' : r.fraction === 1 ? 'right' : r.fraction > 0 ? 'partial' : 'wrong';
  const correct = q && game.reveal ? choicesOf(q, { trueLabel: t('true'), falseLabel: t('false') }).filter((c) => game.reveal!.correct.includes(c.key)) : [];
  return (
    <section className={`card center verdict verdict-${verdict}`}>
      <h2 className="verdict-title">{t(`live_verdict_${verdict}`)}</h2>
      {r && r.points > 0 && <p className="big-number">+{r.points}</p>}
      {r && r.streak > 1 && <p>🔥 {t('live_streak', { n: r.streak })}</p>}
      <p className="hint">{t('live_correct_was')}</p>
      <div className="tiles small">
        {correct.map((c) => (
          <ChoiceTile key={c.key} choice={c} correct />
        ))}
      </div>
      {game.reveal?.explanation && <p className="explanation">💡 {game.reveal.explanation}</p>}
      <p className="muted">{t('n_points', { n: me.score })}</p>
    </section>
  );
}
