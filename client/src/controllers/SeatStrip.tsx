import type { CSSProperties } from 'react';
import { SEAT_COLOURS, WHITE, type Light } from '../../../shared/controllers';
import type { HostGameState } from '../../../shared/protocol';
import { useT } from '../i18n';
import { OPTION_SHAPES, TYPE_ICON } from '../questionTypes';
import { socket } from '../socket';
import { seatKeys } from './keyboard';
import type { Controllers } from './useControllers';

const lightProps = (l: Light) => ({
  className: `pad-light fx-${l.rgb ? l.effect : 'off'}${l.rgb === WHITE ? ' lit-white' : ''}`,
  style: (l.rgb ? { '--light': `#${l.rgb}` } : {}) as CSSProperties,
});

/**
 * The six controllers on the big screen: who's in, who has answered, and (while
 * they're simulated) the buttons themselves, lit like the hardware will be and
 * clickable. Nobody's choice is shown in words, only on their own buttons.
 */
export function SeatStrip({ c, g }: { c: Controllers; g: HostGameState }) {
  const t = useT();
  const help = g.phase === 'lobby' ? 'seat_hint_join' : c.pad?.help;
  return (
    <section className="seat-strip" aria-label={t('controllers')}>
      {help && <p className="seat-help">{t(help)}</p>}
      <ul>
        {c.seats.map(({ seat, player, lights }) => {
          const keys = seatKeys(seat);
          const status = !player ? t('seat_join') : !player.connected ? t('seat_offline') : player.answered && (g.phase === 'open' || g.phase === 'wager') ? '✓' : '';
          return (
            <li key={seat} className={`seat ${player?.connected ? 'in' : ''}`} style={{ '--seat': `#${SEAT_COLOURS[seat - 1]}` } as CSSProperties}>
              <span className="seat-name">
                {player?.name ?? t(`seat_colour_${seat}`)} <b className="seat-status">{status}</b>
              </span>
              <div className="pad">
                <button type="button" {...lightProps(lights.big)} className={`${lightProps(lights.big).className} pad-big`} onPointerDown={() => c.press(seat, 0)} aria-label={t('seat_big_button', { key: keys.big })}>
                  {keys.big}
                </button>
                <div className="pad-small">
                  {lights.small.map((l, i) => (
                    <button key={i} type="button" {...lightProps(l)} onPointerDown={() => c.press(seat, (i + 1) as 1 | 2 | 3 | 4)} aria-label={`${OPTION_SHAPES[i]} (${keys.small[i]})`}>
                      <span aria-hidden>{OPTION_SHAPES[i]}</span>
                      <small>{keys.small[i]}</small>
                    </button>
                  ))}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** In the lobby of a game with controllers: the questions seats can't answer, and skipping them. */
export function ButtonlessWarning({ g }: { g: HostGameState }) {
  const t = useT();
  const list = g.buttonless ?? [];
  if (!list.length) return null;
  return (
    <div className="banner info buttonless">
      <p>
        <b>{t('buttonless_title')}</b> {t('buttonless_why')}
      </p>
      <ul>
        {list.map((q) => (
          <li key={q.question}>
            {t('question_n', { n: q.question + 1 })} {TYPE_ICON[q.type as keyof typeof TYPE_ICON] ?? ''} {t(`type_${q.type}`)}
            {q.prompt && <span className="muted"> · {q.prompt}</span>}
          </li>
        ))}
      </ul>
      <button
        className="primary"
        onClick={(e) => {
          e.currentTarget.blur();
          if (confirm(t('buttonless_confirm', { n: list.length }))) socket.emit('host:skip', { questions: list.map((q) => q.question) }, () => {});
        }}
      >
        {t('buttonless_skip', { n: list.length })}
      </button>
    </div>
  );
}
