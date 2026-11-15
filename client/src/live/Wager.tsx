import { useState } from 'react';
import { WAGER_MS, type LiveErrorCode, type PlayerSelf, type PublicGameState, type WagerInfo } from '../../../shared/protocol';
import { WAGER_SHARES, wagerStake } from '../../../shared/scoring';
import { useT } from '../i18n';
import { ACK_TIMEOUT_MS, checkSocket, socket } from '../socket';
import { Countdown } from './components';

/** "🎲 Wager!" with the hint, the rules and the betting countdown: phone, presenter and host. */
export function WagerHead({ game, w }: { game: PublicGameState; w: WagerInfo }) {
  const t = useT();
  return (
    <div className="wager-head">
      <p className="hint">{t('question_x_of_y', { x: game.questionIndex + 1, y: game.questionCount })}</p>
      <h2>🎲 {t('wager_title')}</h2>
      {w.hint && <p className="wager-hint">{w.hint}</p>}
      <p className="muted">{t('wager_rules', { n: w.points })}</p>
      {w.endsAt && <Countdown endsAt={w.endsAt} totalMs={WAGER_MS} pausedAt={game.pausedAt} />}
    </div>
  );
}

/**
 * The player's bet: four buttons with what each stakes, then "You bet 500".
 * Not picking in time means no bet, so "Nothing" is the one shown as the
 * default; none of them looks selected before a tap (a tap is final).
 */
export function WagerScreen({ game, me }: { game: PublicGameState; me: PlayerSelf }) {
  const t = useT();
  const w = game.wager!;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<LiveErrorCode | 'offline' | null>(null);
  const place = (share: number) => {
    setSending(true);
    socket.timeout(ACK_TIMEOUT_MS).emit('player:bet', { questionIndex: game.questionIndex, share }, (err, r) => {
      setSending(false);
      // No answer from the server: the buttons come back and the socket is checked.
      if (err) checkSocket();
      setError(err ? 'offline' : r.ok ? null : r.error);
    });
  };
  return (
    <section className="card center wager-screen">
      <WagerHead game={game} w={w} />
      {me.bet ? (
        <>
          <p className="big-number">{me.bet.amount > 0 ? t('wager_you_bet', { n: me.bet.amount }) : t('wager_no_bet')}</p>
          <p className="muted">{t('wager_decided', { n: w.decided, total: game.playerCount })}</p>
        </>
      ) : (
        <>
          <p>{t('wager_pick')}</p>
          <p className="hint">{t('wager_final')}</p>
          {me.score < w.points && <p className="hint">{t('wager_house', { n: w.points })}</p>}
          <div className="wager-buttons">
            {WAGER_SHARES.map((share) => (
              <button key={share} className={share === 0 ? 'wager-default' : ''} disabled={sending || game.paused} onClick={() => place(share)}>
                <span className="wager-share">{share === 0 ? t('wager_none') : share === 100 ? `🔥 ${t('wager_all_in')}` : `${share}%`}</span>
                <span className="wager-amount">{share === 0 ? t('wager_default') : t('n_points', { n: wagerStake(me.score, w.points, share) })}</span>
              </button>
            ))}
          </div>
          {error && <p className="field-error">{t(`live_err_${error}`)}</p>}
        </>
      )}
    </section>
  );
}

/**
 * One line while the bet is on. With `me` (phone): what I have at stake.
 * Without (big screens): only counts, "3 went all in" (bets stay private).
 */
export function WagerBadge({ w, me }: { w: WagerInfo; me?: PlayerSelf }) {
  const t = useT();
  if (me) return me.bet && me.bet.amount > 0 ? <p className="wager-badge">🎲 {t('wager_at_stake', { n: me.bet.amount })}</p> : <p className="muted">🎲 {t('wager_no_bet')}</p>;
  return <p className="wager-badge">🎲 {w.won !== null ? t('wager_won_n', { n: w.won, allIn: w.allIn }) : t('wager_all_in_n', { n: w.allIn })}</p>;
}
