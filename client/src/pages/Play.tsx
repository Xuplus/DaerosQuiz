import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { STREAK_FLAME, type LiveErrorCode, type PlayerSelf, type PublicGameState } from '../../../shared/protocol';
import { useT } from '../i18n';
import { ChoiceTile, CountUp, Countdown, Flame, Leaderboard, Podium, QuestionHeader, answerPayload, choicesOf } from '../live/components';
import { AwardCard, AwardList, PersonalCard } from '../live/Awards';
import { ReactionBar, ReactionLayer } from '../live/Reactions';
import { WagerBadge, WagerScreen } from '../live/Wager';
import { useWakeLock } from '../live/useWakeLock';
import { clientId, savedPin, setSavedPin, socket, syncClock } from '../socket';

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
      {game.paused && <div className="banner info center">⏸ {t(game.restored ? 'live_restored' : 'live_paused')}</div>}
      <PlayerPhase game={game} me={me} />
      {game.reactions && <ReactionBar />}
      <ReactionLayer max={14} />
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

    case 'wager':
      return game.wager ? <WagerScreen game={game} me={me} /> : null;

    case 'intro':
      return (
        <section className="card center">
          {q && <QuestionHeader q={q} index={game.questionIndex} count={game.questionCount} />}
          <p className="muted">{t('live_get_ready')}</p>
          {game.wager && <WagerBadge w={game.wager} me={me} />}
          {me.comeback && <p className="comeback">💪 {t('live_comeback_on')}</p>}
          {game.introEndsAt && <Countdown endsAt={game.introEndsAt} totalMs={game.readMs} pausedAt={game.pausedAt} />}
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
          {game.leaderboard && <Leaderboard entries={game.leaderboard.slice(0, 5)} highlight={me.playerId} animate />}
        </section>
      );

    case 'podium':
    case 'awards':
    case 'ended':
      return <FinalScreen game={game} me={me} />;
  }
}

/** Podium, then each award as the big screen shows it, with the player's own card throughout. */
function FinalScreen({ game, me }: { game: PublicGameState; me: PlayerSelf }) {
  const t = useT();
  const awards = game.awards ?? [];
  const current = game.phase === 'awards' ? awards[game.awardIndex] : undefined;
  return (
    <section className="card center final-screen">
      <h2>{t('live_final')}</h2>
      {game.phase === 'podium' && game.leaderboard && <Podium entries={game.leaderboard} />}
      {current && (
        <div className="award-now" key={current.id}>
          <p className="hint">{t('award_n_of', { n: game.awardIndex + 1, total: game.awardCount })}</p>
          <AwardCard award={current} mine={current.playerId === me.playerId} />
        </div>
      )}
      {me.card ? <PersonalCard me={me} card={me.card} awards={awards} /> : <p className="big-number">#{me.rank}</p>}
      {game.phase === 'ended' && awards.length > 0 && (
        <>
          <h3>{t('awards_title')}</h3>
          <AwardList awards={awards} highlight={me.playerId} />
        </>
      )}
      <Link className="button" to="/" onClick={() => setSavedPin(null)}>
        {t('back_home')}
      </Link>
    </section>
  );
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
        {game.wager && <WagerBadge w={game.wager} me={me} />}
        <p className="muted">{t('live_answered_count', { n: game.answeredCount, total: game.playerCount })}</p>
      </section>
    );
  }

  const multi = q.type === 'multi';
  return (
    <section className="card answer-screen">
      <QuestionHeader q={q} index={game.questionIndex} count={game.questionCount} />
      {game.closesAt && game.openedAt && <Countdown endsAt={game.closesAt} totalMs={game.closesAt - game.openedAt} pausedAt={game.pausedAt} />}
      {me.comeback && <p className="comeback center">💪 {t('live_comeback_on')}</p>}
      {game.wager && <WagerBadge w={game.wager} me={me} />}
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
  // A buzz you can feel without looking (Android; iOS has no vibration API).
  useEffect(() => {
    navigator.vibrate?.(verdict === 'right' ? 80 : verdict === 'partial' ? [50, 60, 50] : [30, 50, 30, 50, 30]);
  }, [game.questionIndex]);
  const correct = q && game.reveal ? choicesOf(q, { trueLabel: t('true'), falseLabel: t('false') }).filter((c) => game.reveal!.correct.includes(c.key)) : [];
  return (
    <section className={`card center verdict verdict-${verdict}`}>
      <h2 className="verdict-title">{t(`live_verdict_${verdict}`)}</h2>
      {r && r.points > 0 && (
        <p className="big-number">
          +<CountUp from={0} to={r.points} />
        </p>
      )}
      {r && r.streak > 1 && <p className="streak">{r.streak >= STREAK_FLAME ? <Flame streak={r.streak} text={t('live_streak', { n: r.streak })} /> : t('live_streak', { n: r.streak })}</p>}
      {r && r.comebackBonus > 0 && <p className="comeback">💪 {t('live_comeback_won', { n: r.comebackBonus })}</p>}
      {r?.wager && (
        <p className={`wager-result ${r.wager.delta > 0 ? 'won' : 'lost'}`}>
          🎲 {r.wager.delta > 0 ? t('wager_won', { n: r.wager.delta }) : t('wager_lost', { n: -r.wager.delta })}
        </p>
      )}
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
