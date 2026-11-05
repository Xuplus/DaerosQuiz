import { useState, type CSSProperties, type MouseEvent } from 'react';
import { LOW_BATTERY_MV } from '../../../shared/controllerSerial';
import { SEAT_COLOURS, WHITE, type Light } from '../../../shared/controllers';
import type { HostGameState } from '../../../shared/protocol';
import { useT } from '../i18n';
import { OPTION_SHAPES, TYPE_ICON } from '../questionTypes';
import { socket } from '../socket';
import { seatKeys } from './keyboard';
import type { Controllers, SeatView } from './useControllers';

const lightProps = (l: Light) => ({
  className: `pad-light fx-${l.rgb ? l.effect : 'off'}${l.rgb === WHITE ? ' lit-white' : ''}`,
  style: (l.rgb ? { '--light': `#${l.rgb}` } : {}) as CSSProperties,
});

/** Buttons here drop focus after a click, so Space (next) doesn't press them again. */
const blurAfter = (fn: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
  e.currentTarget.blur();
  fn();
};

/**
 * The six controllers on the big screen: who's in and who has answered. While
 * they're simulated, the pads themselves too, lit like the hardware and
 * clickable. With real controllers only the status shows: each choice stays on
 * its own controller's buttons.
 */
export function SeatStrip({ c, g }: { c: Controllers; g: HostGameState }) {
  const t = useT();
  const [manage, setManage] = useState(false);
  const usb = c.source === 'usb';
  const help = g.phase === 'lobby' ? 'seat_hint_join' : c.pad?.help;
  return (
    <section className="seat-strip" aria-label={t('controllers')}>
      <MasterBar c={c} manage={manage} setManage={setManage} />
      {help && <p className="seat-help">{t(help)}</p>}
      <ul>
        {c.seats.map((s) => (
          <li key={s.seat} className={`seat ${s.player?.connected ? 'in' : ''}`} style={{ '--seat': `#${SEAT_COLOURS[s.seat - 1]}` } as CSSProperties}>
            <span className="seat-name">
              {s.player?.name ?? t(`seat_colour_${s.seat}`)} <b className="seat-status">{seatStatus(s, c, g, t)}</b>
            </span>
            {usb ? <HardwareSeat s={s} c={c} manage={manage} /> : <SimulatedPad s={s} c={c} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

type T = ReturnType<typeof useT>;

function seatStatus({ seat, player, hw }: SeatView, c: Controllers, g: HostGameState, t: T): string {
  if (c.source === 'usb') {
    if (c.master.pairing === seat) return t('seat_pairing');
    if (c.master.paired === seat) return t('seat_paired');
    if (c.master.status !== 'ready') return '';
    if (!hw || hw.link === 'empty') return t('seat_empty');
    if (hw.link === 'off') return t('seat_off');
  }
  if (!player) return t('seat_join');
  if (!player.connected) return t('seat_offline');
  // Buzz in: whose turn it is.
  if (g.phase === 'open' && g.buzz?.seat === seat) return '🔔';
  return player.answered && (g.phase === 'open' || g.phase === 'wager') ? '✓' : '';
}

/** The simulator: the controller drawn on screen, clickable, with its keyboard keys. */
function SimulatedPad({ s, c }: { s: SeatView; c: Controllers }) {
  const t = useT();
  const keys = seatKeys(s.seat);
  const big = lightProps(s.lights.big);
  return (
    <div className="pad">
      <button type="button" {...big} className={`${big.className} pad-big`} onPointerDown={() => c.press(s.seat, 0)} aria-label={t('seat_big_button', { key: keys.big })}>
        {keys.big}
      </button>
      <div className="pad-small">
        {s.lights.small.map((l, i) => (
          <button key={i} type="button" {...lightProps(l)} onPointerDown={() => c.press(s.seat, (i + 1) as 1 | 2 | 3 | 4)} aria-label={`${OPTION_SHAPES[i]} (${keys.small[i]})`}>
            <span aria-hidden>{OPTION_SHAPES[i]}</span>
            <small>{keys.small[i]}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A real controller: its big button's light (never the small ones: they'd give its choice away), battery, pairing. */
function HardwareSeat({ s, c, manage }: { s: SeatView; c: Controllers; manage: boolean }) {
  const t = useT();
  const hw = s.hw;
  // A controller that's off (or not paired) shows nothing, whatever its seat would.
  const big = lightProps(hw?.link === 'on' ? s.lights.big : { rgb: null, effect: 'solid' });
  const low = hw?.link === 'on' && hw.batteryMv !== null && hw.batteryMv < LOW_BATTERY_MV;
  const name = t(`seat_colour_${s.seat}`);
  if (manage && c.master.status === 'ready') {
    return (
      <div className="seat-manage">
        <button className="small" onClick={blurAfter(() => c.master.pair(s.seat))} disabled={c.master.pairing !== null}>
          {t('seat_pair')}
        </button>
        {hw && hw.link !== 'empty' && (
          <button
            className="small ghost"
            onClick={blurAfter(() => {
              if (confirm(t('seat_unpair_confirm', { seat: name }))) c.master.unpair(s.seat);
            })}
          >
            {t('seat_unpair')}
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="pad">
      <span {...big} className={`${big.className} pad-big`} aria-hidden />
      {low && (
        <span className="seat-battery" title={t('seat_battery_low')} aria-label={t('seat_battery_low')}>
          🪫
        </span>
      )}
    </div>
  );
}

/** Where the presses come from, and the USB receiver's state and controls. */
function MasterBar({ c, manage, setManage }: { c: Controllers; manage: boolean; setManage: (v: boolean) => void }) {
  const t = useT();
  const m = c.master;
  if (c.source === 'keyboard') {
    return (
      <p className="seat-bar">
        <span className="muted">⌨ {t('usb_keyboard')}</span>
        {m.supported ? (
          <button className="small" onClick={blurAfter(m.connect)}>
            🔌 {t('usb_connect')}
          </button>
        ) : (
          <span className="muted">{t('usb_unsupported')}</span>
        )}
      </p>
    );
  }
  const on = m.seats.filter((s) => s?.link === 'on').length;
  return (
    <p className="seat-bar">
      <span className={m.status === 'ready' ? '' : 'seat-bar-warn'}>🔌 {t(`usb_status_${m.status}`, { n: on })}</span>
      {m.status === 'ready' && (
        <button className="small ghost" onClick={blurAfter(() => setManage(!manage))} aria-pressed={manage}>
          {manage ? t('usb_manage_done') : t('usb_manage')}
        </button>
      )}
      {/* Controllers off too: their seats go offline rather than waiting on keys nobody presses. */}
      <button
        className="small ghost"
        onClick={blurAfter(() => {
          m.disconnect();
          c.setOn(false);
        })}
      >
        {t('usb_disconnect')}
      </button>
    </p>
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
