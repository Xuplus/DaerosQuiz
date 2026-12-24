import { useEffect, useState, type CSSProperties, type MouseEvent } from 'react';
import { LOW_BATTERY_MV } from '../../../shared/controllerSerial';
import { SEAT_COLOURS } from '../../../shared/controllers';
import type { HostGameState } from '../../../shared/protocol';
import { useT } from '../i18n';
import { OPTION_SHAPES, TYPE_ICON } from '../questionTypes';
import { QrCode } from '../live/QrCode';
import { phonePadUrl } from '../live/useHostGame';
import { socket } from '../socket';
import { seatKeys } from './keyboard';
import { SeatNameInput } from './TeamNames';
import { lightProps } from './lights';
import { seatElementId, type Controllers, type SeatView } from './useControllers';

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
  const [managing, setManage] = useState<Manage>(null);
  // Teams are named in the lobby; later, one by one on the control screen.
  const lobby = g.phase === 'lobby';
  const manage = managing === 'names' && !lobby ? null : managing;
  /** The seat whose QR code is up. */
  const [showing, setShowing] = useState<number | null>(null);
  const phone = g.phones.find((p) => p.seat === showing);
  // Scanned: the code has done its job.
  useEffect(() => {
    if (phone?.on) {
      setShowing(null);
      setManage(null);
    }
  }, [phone?.on]);
  const usb = c.source === 'usb';
  // Once someone is in, their buttons send emojis while they wait.
  const react = g.reactions && c.seats.some((s) => s.player?.connected);
  const help = g.phase === 'lobby' ? (react ? 'seat_hint_react' : 'seat_hint_join') : c.pad?.help;
  return (
    <section className="seat-strip" aria-label={t('controllers')}>
      <MasterBar c={c} manage={manage} setManage={setManage} lobby={lobby} />
      {help && <p className="seat-help">{t(help)}</p>}
      <ul>
        {c.seats.map((s) => (
          <li key={s.seat} id={seatElementId(s.seat)} className={`seat ${s.player?.connected ? 'in' : ''}`} style={{ '--seat': `#${SEAT_COLOURS[s.seat - 1]}` } as CSSProperties}>
            <span className="seat-name">
              {s.player?.name ?? g.seatNames[s.seat] ?? t(`seat_colour_${s.seat}`)} <b className="seat-status">{seatStatus(s, c, g, t)}</b>
            </span>
            {manage === 'names' ? <SeatNameInput g={g} seat={s.seat} /> : manage === 'phone' ? <PhoneSeat s={s} show={() => setShowing(s.seat)} /> : usb ? <HardwareSeat s={s} c={c} manage={manage === 'pair'} /> : <SimulatedPad s={s} c={c} />}
          </li>
        ))}
      </ul>
      {phone && !phone.on && <PhoneCode pin={g.pin} seat={phone.seat} name={c.seats[phone.seat - 1]?.player?.name ?? g.seatNames[phone.seat] ?? t(`seat_colour_${phone.seat}`)} code={phone.key} close={() => setShowing(null)} />}
    </section>
  );
}

type T = ReturnType<typeof useT>;
/** What the strip's seats show instead of their pads: pairing buttons, phones to stand in, or their team's name. */
type Manage = 'pair' | 'phone' | 'names' | null;

function seatStatus({ seat, player, hw, showAnswered, phone }: SeatView, c: Controllers, g: HostGameState, t: T): string {
  const mark = phone?.on ? '📱 ' : '';
  if (c.source === 'usb' && !phone?.on) {
    if (c.master.pairing === seat) return t('seat_pairing');
    if (c.master.paired === seat) return t('seat_paired');
    if (c.master.status !== 'ready') return '';
    if (!hw || hw.link === 'empty') return t('seat_empty');
    if (hw.link === 'off') return t('seat_off');
  }
  if (!player) return mark + t('seat_join');
  if (!player.connected) return t('seat_offline');
  // Buzz in: whose turn it is.
  if (g.phase === 'open' && g.buzz?.seat === seat) return `${mark}🔔`;
  if (g.dart) return (g.phase === 'open' && g.dart.step !== 'answer' ? g.dart.bidder : g.dart.target)?.seat === seat ? `${mark}🎯` : mark.trim();
  if (g.bomb) return (g.bomb.next ?? g.bomb.holder).seat === seat ? `${mark}${g.bomb.outcome === 'boom' ? '💥' : '💣'}` : mark.trim();
  return player.answered && showAnswered && (g.phase === 'open' || g.phase === 'wager') ? `${mark}✓` : mark.trim();
}

/** The simulator: the controller drawn on screen, clickable, with its keyboard keys. */
function SimulatedPad({ s, c }: { s: SeatView; c: Controllers }) {
  const t = useT();
  const keys = seatKeys(s.seat);
  const big = lightProps(s.shown.big);
  return (
    <div className="pad">
      <button type="button" {...big} className={`${big.className} pad-big`} onPointerDown={() => c.press(s.seat, 0)} aria-label={t('seat_big_button', { key: keys.big })}>
        {keys.big}
      </button>
      <div className="pad-small">
        {s.shown.small.map((l, i) => (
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
  const big = lightProps(hw?.link === 'on' || s.phone?.on ? s.shown.big : { rgb: null, effect: 'solid' });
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

/** Letting a phone stand in for this seat's controller, or stopping it. */
function PhoneSeat({ s, show }: { s: SeatView; show: () => void }) {
  const t = useT();
  const set = (on: boolean) => socket.emit('host:phone', { seat: s.seat, on }, (r) => r.ok && on && show());
  return (
    <div className="seat-manage">
      <button className="small" onClick={blurAfter(() => (s.phone && !s.phone.on ? show() : set(true)))}>
        📱 {t(s.phone?.on ? 'phone_other' : 'phone_use')}
      </button>
      {s.phone && (
        <button className="small ghost" onClick={blurAfter(() => set(false))}>
          {t('phone_stop')}
        </button>
      )}
    </div>
  );
}

/** The QR code a phone scans to become a seat's controller. */
function PhoneCode({ pin, seat, name, code, close }: { pin: string; seat: number; name: string; code: string; close: () => void }) {
  const t = useT();
  return (
    <div className="phone-code" role="dialog" aria-label={t('phone_scan', { seat: name })} style={{ '--seat': `#${SEAT_COLOURS[seat - 1]}` } as CSSProperties}>
      <h2>📱 {t('phone_scan', { seat: name })}</h2>
      <QrCode text={phonePadUrl(pin, seat, code)} label={t('qr_alt')} />
      <p className="hint">{t('phone_scan_hint')}</p>
      <button onClick={blurAfter(close)}>{t('phone_close')}</button>
    </div>
  );
}

/** Where the presses come from, and the USB receiver's state and controls. */
function MasterBar({ c, manage, setManage, lobby }: { c: Controllers; manage: Manage; setManage: (v: Manage) => void; lobby: boolean }) {
  const t = useT();
  const m = c.master;
  const phones = (
    <button className="small ghost" onClick={blurAfter(() => setManage(manage === 'phone' ? null : 'phone'))} aria-pressed={manage === 'phone'}>
      📱 {t(manage === 'phone' ? 'usb_manage_done' : 'phone_manage')}
    </button>
  );
  const names = lobby && (
    <button className="small ghost" onClick={blurAfter(() => setManage(manage === 'names' ? null : 'names'))} aria-pressed={manage === 'names'}>
      ✎ {t(manage === 'names' ? 'usb_manage_done' : 'team_names')}
    </button>
  );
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
        {names}
        {phones}
      </p>
    );
  }
  const on = m.seats.filter((s) => s?.link === 'on').length;
  return (
    <p className="seat-bar">
      <span className={m.status === 'ready' ? '' : 'seat-bar-warn'}>🔌 {t(`usb_status_${m.status}`, { n: on })}</span>
      {m.status === 'ready' && (
        <button className="small ghost" onClick={blurAfter(() => setManage(manage === 'pair' ? null : 'pair'))} aria-pressed={manage === 'pair'}>
          {manage === 'pair' ? t('usb_manage_done') : t('usb_manage')}
        </button>
      )}
      {names}
      {phones}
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
