import { useEffect, useState, type CSSProperties } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { SEAT_COLOURS, isSeat, type Light, type SeatLights } from '../../../shared/controllers';
import { lightProps } from '../controllers/lights';
import { useT } from '../i18n';
import { useWakeLock } from '../live/useWakeLock';
import { OPTION_SHAPES } from '../questionTypes';
import { ACK_TIMEOUT_MS, socket } from '../socket';

const DARK: SeatLights = { big: { rgb: null, effect: 'solid' }, small: OPTION_SHAPES.slice(0, 4).map((): Light => ({ rgb: null, effect: 'solid' })) };
/** Asking again after an answer that never came. */
const RETRY_MS = 2000;

/**
 * A phone standing in for a physical controller (/pad/:pin/:seat#key, from the
 * QR code on the big screen): the same five buttons with the same lights. It
 * isn't a player: the presenter page takes its presses as that seat's, so the
 * team keeps its place, colour and score.
 */
export function Pad() {
  const { pin = '', seat: seatParam } = useParams();
  const key = useLocation().hash.slice(1);
  const seat = Number(seatParam);
  const t = useT();
  const [lights, setLights] = useState<SeatLights | null>(null);
  const [linked, setLinked] = useState(false);
  const [gone, setGone] = useState(false);
  useWakeLock();

  useEffect(() => {
    let retry: number | undefined;
    let over = false;
    const stop = () => {
      over = true;
      clearTimeout(retry);
      setLinked(false);
      setGone(true);
    };
    const join = () => {
      clearTimeout(retry);
      if (over) return;
      socket.timeout(ACK_TIMEOUT_MS).emit('pad:join', { pin, seat, key }, (e, r) => {
        if (over) return;
        if (e) retry = window.setTimeout(join, RETRY_MS);
        else if (r.ok) setLinked(true);
        else stop();
      });
    };
    const onShow = (s: { lights?: SeatLights | null; buzz?: number }) => {
      if (s.lights !== undefined) setLights(s.lights);
      if (s.buzz) navigator.vibrate?.(s.buzz);
    };
    const onDrop = () => setLinked(false);
    setGone(false);
    socket.on('connect', join);
    socket.on('disconnect', onDrop);
    socket.on('pad:show', onShow);
    socket.on('pad:gone', stop);
    if (socket.connected) join();
    return () => {
      over = true;
      clearTimeout(retry);
      socket.off('connect', join);
      socket.off('disconnect', onDrop);
      socket.off('pad:show', onShow);
      socket.off('pad:gone', stop);
    };
  }, [pin, seat, key]);

  if (gone || !isSeat(seat)) {
    return (
      <section className="card center pad-gone">
        <h2>{t('phone_gone')}</h2>
        <p>{t('phone_gone_hint')}</p>
      </section>
    );
  }

  const ready = linked && lights !== null;
  const shown = ready ? lights : DARK;
  // On the press, like a real button: not on `click`, which a second thumb or a slip would lose.
  const press = (button: number) => () => {
    if (!ready) return;
    socket.emit('pad:press', { button });
    navigator.vibrate?.(15);
  };
  const button = (n: number, light: Light, label: string, className: string) => {
    const p = lightProps(light);
    // Keyed by its light, so a flash plays each time.
    return (
      <button key={`${n}${light.rgb}${light.effect}`} type="button" {...p} className={`${p.className} ${className}`} onPointerDown={press(n)} onContextMenu={(e) => e.preventDefault()} aria-label={label}>
        {n > 0 && OPTION_SHAPES[n - 1]}
      </button>
    );
  };
  return (
    <main className="phone-pad" style={{ '--seat': `#${SEAT_COLOURS[seat - 1]}` } as CSSProperties}>
      <p className="phone-pad-name">
        🎮 {t(`seat_colour_${seat}`)}
        <span className="hint" role="status">
          {!linked ? t('conn_connecting') : !lights ? t('phone_waiting') : ''}
        </span>
      </p>
      {button(0, shown.big, t('phone_big_button'), 'phone-pad-big')}
      <div className="phone-pad-small">{shown.small.map((l, i) => button(i + 1, l, OPTION_SHAPES[i], 'phone-pad-key'))}</div>
    </main>
  );
}
