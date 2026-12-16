// The serial protocol between the laptop and the controllers' USB master
// (hardware/CONTROLLERS.md §6): reading its lines and writing ours. Pure, so the
// presenter's Web Serial code (client/src/controllers/serialMaster.ts) only
// moves bytes, and the tests can check every line.
import { MAX_SEATS, SEAT_COLOURS, type Light, type SeatLights } from './controllers';
import type { PadButton } from './questionTypes';

export const SERIAL_BAUD = 115200;
/** The serial protocol version this app speaks (`HELLO DQM <version> …`). */
export const SERIAL_VERSION = 1;
/** Ask `HELLO?` this often until the master answers (opening the port may reset it). */
export const HELLO_RETRY_MS = 1000;
/** `SEATS?` this often: the seats' state, and the app's keep-alive (the master gives up after 15 s). */
export const SEATS_POLL_MS = 5000;
/** A controller's 3 AA batteries are low below this, about 1.17 V each (it double-blinks red itself too). Same in controller.ino. */
export const LOW_BATTERY_MV = 3500;
/** Lines longer than this are noise (a reset's garbage), never a command. */
const MAX_LINE = 200;

export type SeatLink = 'on' | 'off' | 'empty';

export type MasterLine =
  | { kind: 'hello'; version: number; fw: string; channel: number; mac: string }
  | { kind: 'seat'; seat: number; link: SeatLink; batteryMv: number | null; fw: string | null; rssi: number | null }
  | { kind: 'press' | 'release'; seat: number; button: PadButton }
  | { kind: 'pairing'; seat: number }
  | { kind: 'paired'; seat: number; mac: string }
  | { kind: 'pairing_off' }
  | { kind: 'ok'; command: string }
  | { kind: 'err'; code: string }
  | { kind: 'end' };

const seatOf = (s: string | undefined) => {
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= MAX_SEATS && s === String(n) ? n : null;
};
const intOr = (s: string | undefined) => {
  const n = Number(s);
  return s !== undefined && s !== '' && Number.isInteger(n) ? n : null;
};
const buttonOf = (s: string | undefined): PadButton | null => (s === 'B' ? 0 : s === '1' || s === '2' || s === '3' || s === '4' ? (Number(s) as PadButton) : null);

/** One line from the master (no `\n`), or null if it isn't one we know (comments, noise). */
export function parseMasterLine(raw: string): MasterLine | null {
  const line = raw.trim();
  if (!line || line.startsWith('#') || line.length > MAX_LINE) return null;
  const [cmd, ...f] = line.split(' ');
  switch (cmd) {
    case 'HELLO': {
      const version = intOr(f[1]);
      const channel = intOr(f[3]);
      if (f[0] !== 'DQM' || version === null) return null;
      return { kind: 'hello', version, fw: f[2] ?? '', channel: channel ?? 0, mac: f[4] ?? '' };
    }
    case 'SEAT': {
      const seat = seatOf(f[0]);
      const link = f[1] === 'ON' ? 'on' : f[1] === 'OFF' ? 'off' : f[1] === 'EMPTY' ? 'empty' : null;
      if (seat === null || link === null) return null;
      return link === 'on'
        ? { kind: 'seat', seat, link, batteryMv: intOr(f[2]) || null /* 0: no battery reading (on USB) */, fw: f[3] ?? null, rssi: intOr(f[4]) }
        : { kind: 'seat', seat, link, batteryMv: null, fw: null, rssi: null };
    }
    case 'P':
    case 'R': {
      const seat = seatOf(f[0]);
      const button = buttonOf(f[1]);
      if (seat === null || button === null || f.length !== 2) return null;
      return { kind: cmd === 'P' ? 'press' : 'release', seat, button };
    }
    case 'PAIRING': {
      if (f[0] === 'OFF') return { kind: 'pairing_off' };
      const seat = seatOf(f[0]);
      return seat === null ? null : { kind: 'pairing', seat };
    }
    case 'PAIRED': {
      const seat = seatOf(f[0]);
      return seat === null ? null : { kind: 'paired', seat, mac: f[1] ?? '' };
    }
    case 'OK':
      return { kind: 'ok', command: f.join(' ') };
    case 'ERR':
      return { kind: 'err', code: f[0] ?? '' };
    case 'END':
      return f.length ? null : { kind: 'end' };
    default:
      return null;
  }
}

/**
 * Bytes in, lines out. Everything before the first `HELLO` is dropped (the
 * board's boot noise when opening the port resets it), and so is a line that
 * runs past MAX_LINE without an end.
 */
export class MasterReader {
  private buffer = '';
  private started = false;

  push(text: string): MasterLine[] {
    this.buffer += text;
    const parts = this.buffer.split('\n');
    this.buffer = parts.pop() ?? '';
    if (this.buffer.length > MAX_LINE) this.buffer = '';
    const out: MasterLine[] = [];
    for (const part of parts) {
      const line = parseMasterLine(part);
      if (!line) continue;
      if (line.kind === 'hello') this.started = true;
      if (this.started) out.push(line);
    }
    return out;
  }

  /** The port was reopened: wait for a new HELLO. */
  reset() {
    this.buffer = '';
    this.started = false;
  }
}

// ------------------------------------------------------------------ commands

const EFFECT_SUFFIX = { solid: '', blink: ':b', pulse: ':p', flash: ':f' } as const;

/** One group of an `L` line: `0` (off) or `RRGGBB[:b|:p|:f]`. */
export const lightField = (l: Light) => (l.rgb ? `${l.rgb.toLowerCase()}${EFFECT_SUFFIX[l.effect]}` : '0');

const sameLight = (a: Light | undefined, b: Light) => !!a && (a.rgb ?? null) === (b.rgb ?? null) && (b.rgb === null || a.effect === b.effect);

/**
 * The `L` line that takes a seat from `before` (what it was last sent, if
 * anything) to `lights`, with `-` for groups that stay; null if nothing changes.
 * (So a flash runs once, when a group turns into it, not on every update.)
 */
export function lightsCommand(seat: number | '*', lights: SeatLights, before: SeatLights | null = null): string | null {
  const groups = [lights.big, ...lights.small];
  const prev = before ? [before.big, ...before.small] : [];
  const fields = groups.map((l, i) => (before && sameLight(prev[i], l) ? '-' : lightField(l)));
  return fields.every((f) => f === '-') ? null : `L ${seat} ${fields.join(' ')}`;
}

/** What the master shows by itself when no app drives a seat: the seat colour at 25 %, small buttons off. */
export function idleLights(seat: number): SeatLights {
  const rgb = SEAT_COLOURS[seat - 1] ?? 'ffffff';
  const dim = [0, 2, 4].map((i) => Math.round(parseInt(rgb.slice(i, i + 2), 16) / 4).toString(16).padStart(2, '0')).join('');
  const off: Light = { rgb: null, effect: 'solid' };
  return { big: { rgb: dim, effect: 'solid' }, small: [off, off, off, off] };
}

export const vibrateCommand = (seat: number | '*', ms: number) => `V ${seat} ${Math.max(1, Math.min(1000, Math.round(ms)))}`;
export const pairCommand = (seat: number) => `PAIR ${seat}`;
export const unpairCommand = (seat: number) => `UNPAIR ${seat}`;
