import { useEffect, useRef, type MouseEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { HostGameState } from '../../../shared/protocol';
import { ButtonlessWarning, SeatStrip } from '../controllers/SeatStrip';
import { simKey } from '../controllers/keyboard';
import { useControllers, type Controllers } from '../controllers/useControllers';
import { useT } from '../i18n';
import { Confetti } from '../live/Confetti';
import { Countdown, Leaderboard, PODIUM_WINNER_MS, Podium, QuestionCountdown, QuestionHeader } from '../live/components';
import { livePlay, questionClock } from '../live/clock';
import { hidesClock } from '../../../shared/questionTypes';
import { AnswerBoard, headerShowsImage } from '../live/types';
import { AwardCard, AwardList } from '../live/Awards';
import { QrCode } from '../live/QrCode';
import { ReactionLayer } from '../live/Reactions';
import { WagerBadge, WagerHead } from '../live/Wager';
import { setSoundOn, sfx, startMusic, stopMusic, unlockAudio, useSound } from '../live/sound';
import { joinHost, joinUrl, spacedPin, useHostGame } from '../live/useHostGame';
import { useWakeLock } from '../live/useWakeLock';
import { serverNow, socket } from '../socket';

const PRESENTER_BOARD_SIZE = 5;

const toggleFullscreen = () => {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  else void document.documentElement.requestFullscreen?.().catch(() => {});
};

/**
 * The big screen (projector / TV): question, answers, chart, leaderboard and
 * podium, with sound — and never the correct answer before the reveal. It is
 * an authenticated host screen, so the keyboard can also drive the game for
 * hosts presenting from a single laptop.
 */
export function Present() {
  const { pin = '' } = useParams();
  const t = useT();
  const { g, error } = useHostGame(pin);
  const sound = useSound();
  const pads = useControllers(g, pin);
  useWakeLock();
  usePresenterSounds(g, sound.on && !sound.blocked);

  // Browsers only start audio after a gesture: the first click or key anywhere unlocks it.
  useEffect(() => {
    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, []);

  // Keyboard: Space/→/Enter next, P pause, F full screen, M sound; ↑ / ↓ judge a spoken answer (Buzz in).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !g) return;
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && g.buzz && g.question?.buzz?.judged) {
        e.preventDefault();
        return judge(g, e.key === 'ArrowUp');
      }
      // With simulated controllers, the letter and number keys are theirs (useControllers).
      if (pads.on && pads.source === 'keyboard' && simKey(e.code)) return;
      const k = e.key.toLowerCase();
      if (k === ' ' || k === 'arrowright' || k === 'enter') {
        e.preventDefault();
        if (g.paused || g.phase === 'ended' || (g.phase === 'lobby' && g.playerCount === 0)) return;
        if (g.phase === 'lobby') socket.emit('host:start', () => {});
        else socket.emit('host:next', { phase: g.phase, questionIndex: g.questionIndex }, () => {});
      } else if (k === 'p' && g.phase !== 'lobby' && g.phase !== 'ended') socket.emit('host:pause', { paused: !g.paused });
      else if (k === 'f') toggleFullscreen();
      else if (k === 'm') setSoundOn(!sound.on);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [g, sound.on, pads.on, pads.source]);

  if (error) {
    return (
      <section className="card center present-error">
        <h2>{t(`live_err_${error}`)}</h2>
        <Link className="button" to="/host">
          {t('back_to_quizzes')}
        </Link>
      </section>
    );
  }
  if (!g) return <p className="muted center">{t('loading')}</p>;

  // Header buttons drop focus after a click so Space doesn't press them again.
  const blurAfter = (fn: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    fn();
  };
  const over = g.phase === 'podium' || g.phase === 'awards' || g.phase === 'ended';

  return (
    <div className={`present phase-${g.phase}`}>
      <header className="present-bar">
        <span className="present-title">{g.title || t('untitled')}</span>
        {g.phase !== 'lobby' && !over && (
          <span className="present-join">
            {joinHost()} · {t('live_pin')} <b>{spacedPin(g.pin)}</b>
          </span>
        )}
        <span className="present-tools">
          <span>👥 {g.playerCount}</span>
          {pads.on && g.phase !== 'lobby' && !over && (
            <button className="ghost" onClick={blurAfter(() => socket.emit('host:pause', { paused: !g.paused }))} title={g.paused ? t('live_resume') : t('live_pause')} aria-label={g.paused ? t('live_resume') : t('live_pause')}>
              {g.paused ? '▶' : '⏸'}
            </button>
          )}
          <button className="ghost" onClick={blurAfter(() => pads.setOn(!pads.on))} title={t('controllers_hint')} aria-label={t('controllers')} aria-pressed={pads.on}>
            🎮
          </button>
          <button className="ghost" onClick={blurAfter(() => setSoundOn(!sound.on))} title={t('sound')} aria-label={t('sound')} aria-pressed={sound.on}>
            {sound.on ? '🔊' : '🔇'}
          </button>
          <button className="ghost" onClick={blurAfter(toggleFullscreen)} title={t('fullscreen')} aria-label={t('fullscreen')}>
            ⛶
          </button>
        </span>
      </header>

      {/* Keyed by phase + question (+ award) so each step replays its entry animation. */}
      <main className="present-stage" key={`${g.phase}-${g.questionIndex}-${g.awardIndex}`}>
        <Stage g={g} pads={pads} />
      </main>

      {pads.on && !over && <SeatStrip c={pads} g={g} />}

      <footer className="present-foot">
        {sound.on && sound.blocked ? <span className="present-sound-hint">🔈 {t('present_click_sound')}</span> : <span />}
        <span className="hint">{t(pads.on && pads.source === 'keyboard' ? 'present_keys_seats' : 'present_keys')}</span>
      </footer>

      <ReactionLayer max={60} />

      {g.paused && (
        <div className="present-paused" role="status">
          ⏸ {t('live_paused')}
          {g.restored && <p className="hint">{t('live_restored_host')}</p>}
        </div>
      )}
    </div>
  );
}

/** Buzz in, judged: the spoken answer was right or wrong. */
const judge = (g: HostGameState, right: boolean) => socket.emit('host:judge', { questionIndex: g.questionIndex, right }, () => {});

function Stage({ g, pads }: { g: HostGameState; pads: Controllers }) {
  const t = useT();
  const q = g.question;

  if (g.phase === 'lobby') {
    // Newest players first, so fresh names pop in where everyone is looking.
    const players = [...g.players].reverse();
    return (
      <div className="present-lobby">
        <div className="present-join-box">
          <div className="present-join-text">
            <p>{t('live_join_at')}</p>
            <p className="join-url">{joinHost()}</p>
            <p className="hint">{t('live_with_pin')}</p>
            <p className="pin-huge">{spacedPin(g.pin)}</p>
          </div>
          <figure className="present-qr">
            <QrCode text={joinUrl(g.pin)} label={t('qr_alt')} />
            <figcaption className="hint">{t('live_scan_to_join')}</figcaption>
          </figure>
        </div>
        {(pads.on || g.players.some((p) => p.seat !== null)) && <ButtonlessWarning g={g} />}
        {players.length ? (
          <ul className="name-chips">
            {players.map((p) => (
              <li key={p.id}>
                {p.seat !== null && '🎮 '}
                {p.name}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted center">{t('live_waiting_players')}</p>
        )}
      </div>
    );
  }

  if (g.phase === 'wager' && g.wager) {
    return (
      <div className="present-wager">
        <WagerHead game={g} w={g.wager} />
        <p className="present-answered">{t('wager_decided', { n: g.wager.decided, total: g.playerCount })}</p>
        <WagerBadge w={g.wager} />
      </div>
    );
  }

  if ((g.phase === 'intro' || g.phase === 'open' || g.phase === 'reveal') && q) {
    const reveal = g.phase === 'reveal';
    return (
      <div className="present-question">
        <QuestionHeader q={q} index={g.questionIndex} count={g.questionCount} image={g.phase === 'intro' || headerShowsImage(q)} clock={questionClock(g)} />
        {g.wager && <WagerBadge w={g.wager} />}
        {g.phase === 'intro' && g.introEndsAt && <Countdown endsAt={g.introEndsAt} totalMs={g.readMs} pausedAt={g.pausedAt} />}
        <QuestionCountdown g={g} />
        {g.phase !== 'intro' && (
          <>
            {/* Host state carries the solution: the big screen only ever shows it through the reveal. */}
            {/* Never what's right: the presenter's judge buttons carry no answer. */}
            <AnswerBoard q={q} reveal={reveal ? g.reveal : null} peek={null} variant="present" live={{ ...livePlay(g), judge: { onJudge: (right) => judge(g, right), keys: true } }} />
            <p className="present-answered">{t('live_answered_count', { n: reveal ? (g.reveal?.answered ?? 0) : g.answeredCount, total: g.playerCount })}</p>
          </>
        )}
        {reveal && g.reveal?.explanation && <p className="explanation">💡 {g.reveal.explanation}</p>}
      </div>
    );
  }

  if (g.phase === 'leaderboard') {
    return (
      <div className="present-board">
        <h2>{t('live_leaderboard')}</h2>
        <Leaderboard entries={(g.leaderboard ?? []).slice(0, PRESENTER_BOARD_SIZE)} animate />
      </div>
    );
  }

  const award = g.phase === 'awards' ? g.awards?.[g.awardIndex] : undefined;
  if (award) {
    return (
      <div className="present-award">
        <p className="hint">{t('award_n_of', { n: g.awardIndex + 1, total: g.awardCount })}</p>
        <AwardCard award={award} />
      </div>
    );
  }

  // Podium (staged reveal + confetti), then "ended" shows the same results at rest.
  const board = g.leaderboard ?? [];
  const staged = g.phase === 'podium';
  return (
    <div className="present-podium">
      <h2>{g.phase === 'ended' ? t('present_thanks') : t('live_final')}</h2>
      <Podium entries={board} staged={staged} />
      {board.length > 3 && (
        <div className={`after-podium ${staged ? 'staged' : ''}`}>
          <Leaderboard entries={board.slice(3)} />
        </div>
      )}
      {g.phase === 'ended' && g.awards && g.awards.length > 0 && (
        <div className="present-award-list">
          <AwardList awards={g.awards} />
        </div>
      )}
      {staged && <Confetti delayMs={PODIUM_WINNER_MS} />}
    </div>
  );
}

/** Sounds for each step of the game, the lobby music and the last-seconds ticks. */
function usePresenterSounds(g: HostGameState | null, audible: boolean): void {
  const prev = useRef<{ phase: string; q: number; award: number; players: number; buzz: number | null } | null>(null);
  const fanfare = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!g) return;
    const p = prev.current;
    prev.current = { phase: g.phase, q: g.questionIndex, award: g.awardIndex, players: g.playerCount, buzz: g.buzz?.at ?? null };
    if (!p) return; // nothing plays for the state we arrive in
    if (g.phase === 'lobby' && g.playerCount > p.players) sfx.join();
    // Buzz in: someone buzzed; a turn ended and the question goes on (it was wrong).
    if (g.buzz && g.buzz.at !== p.buzz) sfx.buzz();
    else if (!g.buzz && p.buzz !== null && g.phase === 'open' && p.q === g.questionIndex) sfx.wrong();
    if (p.phase === g.phase && p.q === g.questionIndex && p.award === g.awardIndex) return;
    if (g.phase === 'wager' || g.phase === 'intro') sfx.question();
    else if (g.phase === 'open') sfx.open();
    else if (g.phase === 'reveal') sfx.reveal();
    else if (g.phase === 'leaderboard') sfx.leaderboard();
    else if (g.phase === 'podium') fanfare.current = window.setTimeout(sfx.fanfare, PODIUM_WINNER_MS);
    else if (g.phase === 'awards') sfx.reveal();
  }, [g]);
  useEffect(() => () => clearTimeout(fanfare.current), []);

  const lobby = g?.phase === 'lobby';
  useEffect(() => {
    if (lobby && audible) startMusic();
    else stopMusic();
    return stopMusic;
  }, [lobby, audible]);

  // No ticks when the countdown is hidden (they'd give the time away) or stopped (a Buzz in turn).
  const ticking = g?.phase === 'open' && !g.paused && g.question && !hidesClock(g.question.type) ? g.closesAt : null;
  useEffect(() => {
    if (!ticking) return;
    let last = Infinity;
    const h = setInterval(() => {
      const s = Math.ceil((ticking - serverNow()) / 1000);
      if (s !== last && s >= 1 && s <= 5) sfx.tick(s === 1);
      last = s;
    }, 100);
    return () => clearInterval(h);
  }, [ticking]);
}
