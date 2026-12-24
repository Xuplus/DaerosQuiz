import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { STREAK_FLAME, type LiveErrorCode, type PlayerSelf, type PublicGameState } from '../../../shared/protocol';
import type { Answer } from '../../../shared/questionTypes';
import { mediaUrl } from '../media';
import { LiveReveal } from '../live/Reveal';
import { useT } from '../i18n';
import { CountUp, Countdown, Flame, Leaderboard, Podium, QuestionCountdown, QuestionHeader, QuestionImage, Won } from '../live/components';
import { livePlay, questionClock } from '../live/clock';
import { AnswerInput, LockedAnswer, MyResult, headerShowsImage, lockedTitle, showsCorrect } from '../live/types';
import { BombBanner } from '../live/Bomb';
import { DartBanner } from '../live/partyTypes';
import { AwardCard, AwardList, PersonalCard } from '../live/Awards';
import { ReactionBar, ReactionLayer } from '../live/Reactions';
import { WagerBadge, WagerScreen } from '../live/Wager';
import { useWakeLock } from '../live/useWakeLock';
import { ACK_TIMEOUT_MS, checkSocket, clientId, reconnectSocket, savedPin, serverNow, setSavedPin, socket, syncClock } from '../socket';

/** A step the server takes by itself is this late before the phone asks what happened, and then this often. */
const STALE_AFTER_MS = 2500;
const STALE_RETRY_MS = 5000;
const REJOIN_TIMEOUT_MS = 5000;

/** The player's phone: rejoins on every (re)connect and renders the current phase. */
export function Play() {
  const t = useT();
  const navigate = useNavigate();
  const pin = savedPin();
  const [game, setGame] = useState<PublicGameState | null>(null);
  const [me, setMe] = useState<PlayerSelf | null>(null);
  const [fatal, setFatal] = useState<LiveErrorCode | 'kicked' | null>(null);
  const resync = useRef(() => {});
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
    // Also how a phone that fell behind asks for the game as it is now.
    const rejoin = () => {
      socket.timeout(REJOIN_TIMEOUT_MS).emit('player:rejoin', { pin, clientId: clientId() }, (err, r) => {
        // No answer: the socket is dead, however it looks. A new one rejoins.
        if (err) return reconnectSocket();
        if (r.ok) return;
        if (r.error === 'game_not_found' || r.error === 'not_in_game' || r.error === 'kicked') setSavedPin(null);
        setFatal(r.error);
      });
    };
    resync.current = rejoin;
    socket.on('game:state', onState);
    socket.on('game:you', setMe);
    socket.on('game:kicked', onKicked);
    socket.on('connect', rejoin);
    if (socket.connected) rejoin();
    return () => {
      resync.current = () => {};
      socket.off('game:state', onState);
      socket.off('game:you', setMe);
      socket.off('game:kicked', onKicked);
      socket.off('connect', rejoin);
    };
  }, [pin]);

  // The server moves on by itself when the reading time, the answer time or
  // the betting time runs out. If this phone hasn't heard a few seconds later,
  // it missed it (it was locked, or its connection died quietly): ask again
  // rather than sit on an old screen until the player reloads the page.
  const due = !game || game.paused ? null : game.phase === 'intro' ? game.introEndsAt : game.phase === 'open' ? game.closesAt : game.phase === 'wager' ? (game.wager?.endsAt ?? null) : null;
  useEffect(() => {
    if (due === null) return;
    let h = 0;
    const late = () => {
      resync.current();
      h = window.setTimeout(late, STALE_RETRY_MS);
    };
    h = window.setTimeout(late, Math.max(0, due - serverNow()) + STALE_AFTER_MS);
    return () => clearTimeout(h);
  }, [due, game?.phase, game?.questionIndex]);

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
        <span className="play-score">{game.scoresHidden && '🙈 '}{t('n_points', { n: me.score })}</span>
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
          {q && <QuestionHeader q={q} index={game.questionIndex} count={game.questionCount} game={game.game} clock={game} />}
          {game.bomb && q ? <BombBanner bomb={game.bomb} points={q.points} me={me.playerId} /> : <p className="muted">{t('live_get_ready')}</p>}
          {game.wager && <WagerBadge w={game.wager} me={me} />}
          {me.comeback && <p className="comeback">💪 {t('live_comeback_on')}</p>}
          {game.introEndsAt && <Countdown endsAt={game.introEndsAt} totalMs={game.readMs} pausedAt={game.pausedAt} />}
        </section>
      );

    case 'open':
      return q ? <AnswerScreen game={game} me={me} /> : null;

    case 'reveal':
      return game.dart ? <DartReveal game={game} me={me} /> : game.bomb ? <BombReveal game={game} me={me} /> : <RevealScreen game={game} me={me} />;

    case 'leaderboard':
      return (
        <section className="card center">
          <p className="hint">{t('live_your_rank')}</p>
          <p className="big-number">#{me.rank}</p>
          <p>{t('n_points', { n: me.score })}</p>
          {me.ahead && <p className="muted">{t('live_behind', { gap: me.ahead.gap, name: me.ahead.name })}</p>}
          {game.leaderboard && <Leaderboard entries={game.leaderboard.slice(0, 5)} highlight={me.playerId} animate />}
          {game.nextGame && <p className="next-game">{t('game_up_next', { game: game.nextGame })}</p>}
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
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<LiveErrorCode | 'offline' | null>(null);

  // New question → clear the last error.
  useEffect(() => setError(null), [game.questionIndex]);

  // No answer from the server: the buttons come back (they'd stay off for good) and the socket is checked.
  const lost = () => {
    setSending(false);
    setError('offline');
    checkSocket();
  };
  const send = (answer: Answer) => {
    setError(null);
    setSending(true);
    socket.timeout(ACK_TIMEOUT_MS).emit('player:answer', { questionIndex: game.questionIndex, answer }, (err, r) => {
      if (err) return lost();
      setSending(false);
      if (!r.ok) setError(r.error);
    });
  };
  // Buzz in: ask for the turn ("too late" just means someone else was first).
  const buzzIn = () => {
    setError(null);
    setSending(true);
    socket.timeout(ACK_TIMEOUT_MS).emit('player:buzz', { questionIndex: game.questionIndex }, (err, r) => {
      if (err) return lost();
      setSending(false);
      if (!r.ok && r.error !== 'too_late') setError(r.error);
    });
  };
  const clock = questionClock(game);

  // A view of me from the previous question says nothing about this one (yet).
  const fresh = me.questionIndex === game.questionIndex;
  const order = fresh ? me.optionOrder : null;
  if (fresh && me.myAnswer !== null) {
    return (
      <section className="card center">
        <h2>{t(lockedTitle(q))}</h2>
        <LockedAnswer q={q} answer={me.myAnswer} order={order} />
        {/* Answered already: the picture keeps clearing up, to see if it was right. */}
        {q.reveal && q.image && <LiveReveal image={q.image} reveal={q.reveal} clock={clock} />}
        {game.wager && <WagerBadge w={game.wager} me={me} />}
        <p className="muted">{t('live_answered_count', { n: game.answeredCount, total: game.playerCount })}</p>
      </section>
    );
  }

  return (
    <section className="card answer-screen">
      <QuestionHeader q={q} index={game.questionIndex} count={game.questionCount} game={game.game} image={headerShowsImage(q)} clock={clock} />
      <QuestionCountdown g={game} />
      {me.comeback && <p className="comeback center">💪 {t('live_comeback_on')}</p>}
      {game.wager && <WagerBadge w={game.wager} me={me} />}
      {/* Keyed by question so a half-made answer never carries over. */}
      <AnswerInput key={game.questionIndex} q={q} order={order} disabled={sending || game.paused} send={send} live={{ ...livePlay(game), me: me.playerId, buzzIn }} />
      {error && <p className="field-error center">{t(`live_err_${error}`)}</p>}
    </section>
  );
}

/** The bomb's reveal: where it goes, for everyone (only one of them answered). */
function BombReveal({ game, me }: { game: PublicGameState; me: PlayerSelf }) {
  const t = useT();
  const b = game.bomb!;
  const q = game.question!;
  const boom = b.outcome === 'boom' && b.holder.playerId === me.playerId;
  const mine = b.next?.playerId === me.playerId;
  useEffect(() => {
    if (boom) navigator.vibrate?.(600);
    else if (mine) navigator.vibrate?.([80, 60, 80]);
  }, [game.questionIndex]);
  return (
    <section className="card center">
      <BombBanner bomb={b} points={q.points} me={me.playerId} />
      {game.reveal && <MyResult q={q} solution={game.reveal.solution} summary={game.reveal.summary} answer={null} />}
      {game.reveal?.explanation && <p className="explanation">💡 {game.reveal.explanation}</p>}
      {game.scoresHidden && <p className="muted">🙈 {t('game_scores_hidden')}</p>}
    </section>
  );
}

/** The dart's reveal: who won the bet, for everyone. */
function DartReveal({ game, me }: { game: PublicGameState; me: PlayerSelf }) {
  const t = useT();
  const d = game.dart!;
  const mine = d.target?.playerId === me.playerId || d.bidder?.playerId === me.playerId;
  // What it did to my score (a bet is settled apart from the points).
  const r = mine ? me.lastResult : null;
  const change = r ? r.points + (r.wager?.delta ?? 0) : 0;
  useEffect(() => {
    if (mine) navigator.vibrate?.(change > 0 ? 80 : [30, 50, 30, 50, 30]);
  }, [game.questionIndex]);
  return (
    <section className="card center">
      <DartBanner dart={d} me={me.playerId} sum={change <= 0} />
      {change !== 0 && <p className={`big-number ${change < 0 ? 'lost' : ''}`}>{change > 0 ? <Won base={r?.bonus?.base ?? change} pct={r?.bonus?.pct} /> : `−${-change}`}</p>}
      {game.reveal && <MyResult q={game.question!} solution={game.reveal.solution} summary={game.reveal.summary} answer={null} />}
      {game.reveal?.explanation && <p className="explanation">💡 {game.reveal.explanation}</p>}
      {game.scoresHidden && <p className="muted">🙈 {t('game_scores_hidden')}</p>}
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
  return (
    <section className={`card center verdict verdict-${verdict}`}>
      <h2 className="verdict-title">{t(`live_verdict_${verdict}`)}</h2>
      {r && r.points > 0 && (
        <p className="big-number">
          <Won base={r.bonus?.base ?? r.points} pct={r.bonus?.pct} count />
        </p>
      )}
      {/* A wrong buzz can cost points. */}
      {r && r.points < 0 && <p className="big-number lost">−{-r.points}</p>}
      {r && r.streak > 1 && <p className="streak">{r.streak >= STREAK_FLAME ? <Flame streak={r.streak} text={t('live_streak', { n: r.streak })} /> : t('live_streak', { n: r.streak })}</p>}
      {r && r.comebackBonus > 0 && <p className="comeback">💪 {t('live_comeback_won', { n: r.comebackBonus })}</p>}
      {r?.wager && (
        <p className={`wager-result ${r.wager.delta > 0 ? 'won' : 'lost'}`}>
          🎲 {r.wager.delta > 0 ? t('wager_won', { n: r.wager.delta }) : t('wager_lost', { n: -r.wager.delta })}
        </p>
      )}
      {/* A picture reveal: the whole picture, clear. */}
      {q?.reveal && q.image && <img className="live-image" src={mediaUrl(q.image)} alt="" />}
      {/* A covered picture: the cover comes off. */}
      {q?.cover && <QuestionImage q={q} />}
      {/* A mini game has no right answer to show: just how mine went. */}
      {q && showsCorrect(q) && <p className="hint">{t('live_correct_was')}</p>}
      {q && game.reveal && <MyResult q={q} solution={game.reveal.solution} summary={game.reveal.summary} answer={me.questionIndex === game.questionIndex ? me.myAnswer : null} />}
      {game.reveal?.explanation && <p className="explanation">💡 {game.reveal.explanation}</p>}
      <p className="muted">{game.scoresHidden ? `🙈 ${t('game_scores_hidden')}` : t('n_points', { n: me.score })}</p>
    </section>
  );
}
