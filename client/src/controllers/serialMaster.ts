import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_SEATS } from '../../../shared/controllers';
import {
  HELLO_RETRY_MS,
  MasterReader,
  SEATS_POLL_MS,
  SERIAL_BAUD,
  SERIAL_VERSION,
  pairCommand,
  unpairCommand,
  type MasterLine,
  type SeatLink,
} from '../../../shared/controllerSerial';

// The controllers' USB master (receiver) over Web Serial
// (hardware/CONTROLLERS.md §6–7). This only moves lines: parsing and writing
// them is in shared/controllerSerial.ts, what presses and lights mean is in
// useControllers.

export type MasterStatus =
  /** Not connected (never asked, or disconnected). */
  | 'off'
  | 'opening'
  /** The port is open; asking `HELLO?` until the master answers (opening may reset it). */
  | 'waiting'
  | 'ready'
  /** Unplugged: comes back by itself when it's plugged in again. */
  | 'unplugged'
  /** Couldn't open it (another tab or app holds it). */
  | 'busy'
  /** The master speaks another serial protocol version. */
  | 'old';

export interface MasterSeat {
  link: SeatLink;
  batteryMv: number | null;
  rssi: number | null;
}

export interface MasterView {
  supported: boolean;
  status: MasterStatus;
  /** Seats 1–6 (index 0–5) as the master last reported them; null = not heard of yet. */
  seats: (MasterSeat | null)[];
  /** The seat with a pairing window open. */
  pairing: number | null;
  /** The seat that just paired (shown for a moment). */
  paired: number | null;
  connect(): void;
  disconnect(): void;
  pair(seat: number): void;
  unpair(seat: number): void;
  send(line: string): void;
}

/** The master was connected on this computer before: reconnect it without asking. */
const REMEMBER = 'dq_usb_master';
function remembered(): SerialPortInfo | null {
  try {
    const v = localStorage.getItem(REMEMBER);
    return v ? (JSON.parse(v) as SerialPortInfo) : null;
  } catch {
    return null;
  }
}
function remember(info: SerialPortInfo | null) {
  try {
    if (info) localStorage.setItem(REMEMBER, JSON.stringify(info));
    else localStorage.removeItem(REMEMBER);
  } catch {
    /* not remembered: the next visit asks again */
  }
}
const sameDevice = (a: SerialPortInfo, b: SerialPortInfo) => a.usbVendorId === b.usbVendorId && a.usbProductId === b.usbProductId;

const noSeats = (): (MasterSeat | null)[] => Array.from({ length: MAX_SEATS }, () => null);

/** One open port at a time; React state lives in useSerialMaster. */
class Connection {
  private port: SerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private writing: Promise<unknown> = Promise.resolve();
  private reading: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lines = new MasterReader();
  private encoder = new TextEncoder();
  status: MasterStatus = 'off';

  constructor(
    private onStatus: (s: MasterStatus) => void,
    private onLine: (l: MasterLine) => void,
  ) {}

  private set(status: MasterStatus) {
    this.status = status;
    this.onStatus(status);
  }

  get info(): SerialPortInfo | null {
    return this.port?.getInfo() ?? null;
  }

  async open(port: SerialPort): Promise<void> {
    await this.release();
    this.port = port;
    this.set('opening');
    try {
      await port.open({ baudRate: SERIAL_BAUD });
    } catch {
      this.port = null;
      this.set('busy');
      return;
    }
    // Don't hold the board in reset / boot mode (§7.3).
    await port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
    this.writer = port.writable?.getWriter() ?? null;
    this.lines.reset();
    this.set('waiting');
    this.reading = this.readLoop(port);
    this.send('HELLO?');
    this.every(HELLO_RETRY_MS, () => this.send('HELLO?'));
  }

  private every(ms: number, f: () => void) {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(f, ms);
  }

  private async readLoop(port: SerialPort) {
    const decoder = new TextDecoder();
    while (port.readable && this.port === port) {
      const reader = port.readable.getReader();
      this.reader = reader;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const line of this.lines.push(decoder.decode(value, { stream: true }))) this.handle(line);
        }
      } catch {
        // A framing error keeps the port usable (readable comes back); unplugging doesn't.
      } finally {
        reader.releaseLock();
        this.reader = null;
      }
    }
  }

  private handle(line: MasterLine) {
    if (line.kind === 'hello') {
      if (line.version !== SERIAL_VERSION) {
        if (this.timer) clearInterval(this.timer);
        this.set('old');
        return;
      }
      if (this.status !== 'ready') {
        this.set('ready');
        this.send('SEATS?');
        this.every(SEATS_POLL_MS, () => this.send('SEATS?'));
      }
    }
    if (this.status === 'ready') this.onLine(line);
  }

  send(line: string) {
    const w = this.writer;
    if (!w) return;
    const bytes = this.encoder.encode(`${line}\n`);
    this.writing = this.writing.then(() => w.write(bytes)).catch(() => {});
  }

  /** About to open a port we already know about. */
  expect() {
    if (this.status === 'off') this.set('opening');
  }

  /** …and it isn't there after all. */
  giveUp() {
    if (this.status === 'opening' && !this.port) this.set('off');
  }

  /** The device went away (unplugged). */
  lost() {
    void this.release().then(() => this.set('unplugged'));
  }

  /** Close the port, after the lines already queued (and `last`) are written. */
  async close(last: string[] = []) {
    for (const l of last) this.send(l);
    await Promise.race([this.writing, new Promise((r) => setTimeout(r, 300))]);
    await this.release();
    this.set('off');
  }

  private async release() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const port = this.port;
    this.port = null;
    if (!port) return;
    await this.reader?.cancel().catch(() => {});
    await this.reading?.catch(() => {});
    this.reading = null;
    try {
      this.writer?.releaseLock();
    } catch {
      /* already gone */
    }
    this.writer = null;
    this.writing = Promise.resolve();
    await port.close().catch(() => {});
  }

  isPort(p: SerialPort) {
    return this.port === p;
  }
}

/**
 * The USB master while `enabled` (controllers on): reconnects one that was used
 * on this computer before, follows it being unplugged and plugged back in, and
 * sends `last` (lights to leave on) when it lets go.
 */
export function useSerialMaster(enabled: boolean, onLine: (l: MasterLine) => void, last: () => string[]): MasterView {
  const serial = typeof navigator !== 'undefined' ? navigator.serial : undefined;
  const [status, setStatus] = useState<MasterStatus>('off');
  const [seats, setSeats] = useState(noSeats);
  const [pairing, setPairing] = useState<number | null>(null);
  const [paired, setPaired] = useState<number | null>(null);
  const onLineRef = useRef(onLine);
  onLineRef.current = onLine;
  const lastRef = useRef(last);
  lastRef.current = last;
  /** The device to reconnect when it's plugged back in. */
  const device = useRef<SerialPortInfo | null>(null);

  const conn = useRef<Connection | null>(null);
  if (!conn.current) {
    conn.current = new Connection(
      (s) => {
        setStatus(s);
        if (s !== 'ready') {
          setSeats(noSeats());
          setPairing(null);
        }
      },
      (l) => {
        // A press proves its controller is on, even before the next SEAT line says so.
        if (l.kind === 'press') setSeats((all) => all.map((x, i) => (i === l.seat - 1 && x?.link !== 'on' ? { link: 'on', batteryMv: x?.batteryMv ?? null, rssi: x?.rssi ?? null } : x)));
        else if (l.kind === 'seat') setSeats((all) => all.map((x, i) => (i === l.seat - 1 ? { link: l.link, batteryMv: l.batteryMv, rssi: l.rssi } : x)));
        else if (l.kind === 'pairing') setPairing(l.seat);
        else if (l.kind === 'pairing_off') setPairing(null);
        else if (l.kind === 'paired') {
          setPairing(null);
          setPaired(l.seat);
          conn.current?.send('SEATS?');
        }
        onLineRef.current(l);
      },
    );
  }
  const c = conn.current;

  const openPort = useCallback(
    async (port: SerialPort) => {
      device.current = port.getInfo();
      await c.open(port);
      if (c.status === 'waiting') remember(device.current);
    },
    [c],
  );

  // Reconnect a master used here before (no prompt: getPorts only returns ports already allowed).
  useEffect(() => {
    if (!enabled || !serial) return;
    const known = remembered();
    if (known && c.status === 'off') {
      // Already 'opening': the keyboard simulator mustn't grab the seats meanwhile.
      c.expect();
      void serial.getPorts().then((ports) => {
        const port = ports.find((p) => sameDevice(p.getInfo(), known));
        if (c.status !== 'opening') return;
        if (port) void openPort(port);
        else c.giveUp();
      });
    }
    const onDisconnect = (e: SerialConnectionEvent) => {
      if (c.isPort(e.target)) c.lost();
    };
    const onConnect = (e: SerialConnectionEvent) => {
      if (c.status === 'unplugged' && device.current && sameDevice(e.target.getInfo(), device.current)) void openPort(e.target);
    };
    serial.addEventListener('disconnect', onDisconnect);
    serial.addEventListener('connect', onConnect);
    return () => {
      serial.removeEventListener('disconnect', onDisconnect);
      serial.removeEventListener('connect', onConnect);
      void c.close(lastRef.current());
    };
  }, [enabled, serial, c, openPort]);

  useEffect(() => {
    if (paired === null) return;
    const id = setTimeout(() => setPaired(null), 4000);
    return () => clearTimeout(id);
  }, [paired]);

  return {
    supported: !!serial,
    status,
    seats,
    pairing,
    paired,
    connect: () => {
      if (!serial) return;
      // Must run straight from the click (the browser asks which port).
      serial
        .requestPort()
        .then(openPort)
        .catch(() => {
          /* the person closed the chooser */
        });
    },
    disconnect: () => {
      remember(null);
      device.current = null;
      void c.close(lastRef.current());
    },
    pair: (seat) => c.send(pairCommand(seat)),
    unpair: (seat) => {
      c.send(unpairCommand(seat));
      c.send('SEATS?');
    },
    send: (line) => c.send(line),
  };
}
