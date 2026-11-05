import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { MAX_SEATS, seatLights, seatPad, type SeatLights, type SeatMoment, type SeatPad } from '../../../shared/controllers';
import { idleLights, lightsCommand, vibrateCommand, type MasterLine } from '../../../shared/controllerSerial';
import type { Ack, HostGameState, HostPlayer } from '../../../shared/protocol';
import type { PadButton } from '../../../shared/questionTypes';
import { useT } from '../i18n';
import { openMs } from '../live/clock';
import { socket } from '../socket';
import { simKey } from './keyboard';
import { useSerialMaster, type MasterSeat, type MasterView } from './serialMaster';

// The presenter page answers for the physical controllers' seats
// (hardware/CONTROLLERS.md). A press goes to the seat's picks for the current
// step; once they make an answer (or a bet) it's sent as that seat's. Every seat
// is a normal player on the server, so scoring and timing stay there.
//
// The presses come from the USB master (serialMaster.ts: its `P` lines), or,
// without one, from the keyboard (keyboard.ts) and the on-screen pads
// (SeatStrip.tsx). Each seat's lights go back to the master as `L` lines.

/** Buzz lengths (ms): a seat joining, a right answer at the reveal, a seat getting the turn (Buzz in). */
const BUZZ_JOIN = 120;
const BUZZ_RIGHT = 250;
const BUZZ_TURN = 180;
/** Seats whose lights follow the clock (mini games) are redrawn this often (ms). */
const CLOCKED_MS = 50;

/** The moment as a seat's pad sees it: the question's clock, the game's seed, whose turn it is. */
const momentOf = (g: HostGameState, seat: number): SeatMoment => ({
  ms: openMs(g),
  seed: g.playSeed,
  turn: g.buzz ? (g.buzz.seat === seat ? 'mine' : 'other') : null,
});

export interface SeatView {
  seat: number;
  player: HostPlayer | null;
  lights: SeatLights;
  /** With a USB master: what it says about this seat's controller. */
  hw: MasterSeat | null;
}

export interface Controllers {
  on: boolean;
  setOn(on: boolean): void;
  /** Where presses come from: the USB master once one is connected, else the keyboard simulator. */
  source: 'usb' | 'keyboard';
  master: MasterView;
  seats: SeatView[];
  /** What the buttons do right now (the open question's or the wager's). */
  pad: SeatPad | null;
  press(seat: number, button: PadButton): void;
}

/** A seat's presses on one step (a wager, or a question from open to reveal). */
interface Input {
  step: string;
  picked: string[];
  /** The pad it pressed with (the reveal shows which buttons). */
  pad: SeatPad | null;
  /** The answer went out (waiting for, or got, the server's ok). */
  sent: boolean;
}

const stepOf = (g: HostGameState) =>
  g.phase === 'wager' ? `w${g.questionIndex}` : g.phase === 'intro' || g.phase === 'open' || g.phase === 'reveal' ? `q${g.questionIndex}` : g.phase;

const storageKey = (pin: string) => `dq_controllers_${pin}`;
function readOn(pin: string): boolean {
  try {
    return sessionStorage.getItem(storageKey(pin)) === '1';
  } catch {
    return false;
  }
}

export function useControllers(g: HostGameState | null, pin: string): Controllers {
  const t = useT();
  const [on, setOnState] = useState(() => readOn(pin));
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const inputs = useRef(new Map<number, Input>());
  const gRef = useRef(g);
  gRef.current = g;
  /** The online state last asked for per seat (so it's asked once per change). */
  const asked = useRef(new Map<number, boolean>());
  /** What each seat's controller was last told to light (cleared when it drops off). */
  const lit = useRef(new Map<number, SeatLights>());
  /** Seats already buzzed for this step's result. */
  const buzzed = useRef(new Set<string>());
  const pressRef = useRef<(seat: number, button: PadButton) => void>(() => {});

  const master = useSerialMaster(
    on,
    (l: MasterLine) => {
      if (l.kind === 'press') pressRef.current(l.seat, l.button);
      if (l.kind === 'seat' && l.link !== 'on') lit.current.delete(l.seat);
    },
    // Letting go of the master: leave its seats in their idle look.
    () => {
      const lines = [...lit.current.keys()].map((seat) => lightsCommand(seat, idleLights(seat))!);
      lit.current.clear();
      return lines;
    },
  );
  const masterRef = useRef(master);
  masterRef.current = master;
  const usb = master.status !== 'off';
  const ready = master.status === 'ready';
  if (!ready) lit.current.clear();
  /** A seat that can play right now: its controller is on (or simulated). */
  const available = (seat: number) => (usb ? ready && master.seats[seat - 1]?.link === 'on' : true);

  const input = (seat: number, game: HostGameState): Input => {
    const step = stepOf(game);
    let s = inputs.current.get(seat);
    if (!s || s.step !== step) {
      s = { step, picked: [], pad: null, sent: false };
      inputs.current.set(seat, s);
    }
    return s;
  };

  const online = useCallback(
    (seat: number, isOn: boolean, then?: (ok: boolean) => void) =>
      socket.emit('host:seat', { seat, name: t(`seat_colour_${seat}`), online: isOn }, (r) => then?.(r.ok)),
    [t],
  );

  const setOn = (v: boolean) => {
    setOnState(v);
    try {
      sessionStorage.setItem(storageKey(pin), v ? '1' : '0');
    } catch {
      /* private mode: just not remembered */
    }
    // Switching off unplugs every seat, so nobody waits for them.
    if (!v) for (const p of gRef.current?.players ?? []) if (p.seat !== null && p.connected) online(p.seat, false);
    asked.current.clear();
  };

  // Seats follow their controllers: back online when it's on again (or this page
  // reloaded, or the server restarted), offline when it's switched off or out of range.
  useEffect(() => {
    if (!on || !g) return;
    for (const p of g.players) {
      if (p.seat === null) continue;
      const want = available(p.seat);
      if (p.connected === want) asked.current.delete(p.seat);
      else if (asked.current.get(p.seat) !== want) {
        asked.current.set(p.seat, want);
        online(p.seat, want);
      }
    }
  });

  const press = useCallback(
    (seat: number, button: PadButton) => {
      const game = gRef.current;
      if (!game || !on) return;
      const p = game.players.find((x) => x.seat === seat);
      if (!p || !p.connected) {
        // The big button joins (or wakes a seat that's offline).
        if (button === 0 || p)
          online(seat, true, (ok) => {
            if (ok && masterRef.current.status === 'ready') masterRef.current.send(vibrateCommand(seat, BUZZ_JOIN));
          });
        return;
      }
      const pad = seatPad(game.phase, game.question, momentOf(game, seat));
      const s = input(seat, game);
      if (game.paused || !pad || s.sent || p.answered) return;
      const r = pad.press(s.picked, button);
      s.picked = r.picked;
      s.pad = pad;
      // Buzz in: the server decides who was first (the turn shows in the next state).
      if (r.buzz) socket.emit('host:seatBuzz', { seat, questionIndex: game.questionIndex }, () => rerender());
      if (r.answer !== undefined) send(seat, game, s, r.answer);
      rerender();
    },
    [on, online],
  );

  /** A seat's answer (or bet) for this step: sent once, again only if the server didn't take it. */
  function send(seat: number, game: HostGameState, s: Input, answer: unknown) {
    s.sent = true;
    const done = (res: Ack) => {
      if (!res.ok && res.error !== 'already_answered' && res.error !== 'too_late') s.sent = false;
      rerender();
    };
    const questionIndex = game.questionIndex;
    if (game.phase === 'wager') socket.emit('host:seatBet', { seat, questionIndex, share: answer as number }, done);
    else socket.emit('host:seatAnswer', { seat, questionIndex, answer }, done);
  }
  pressRef.current = press;

  // The keyboard simulator (while no USB master is connected).
  useEffect(() => {
    if (!on || usb) return;
    const onKey = (e: KeyboardEvent) => {
      const k = simKey(e.code);
      if (!k || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) return;
      e.preventDefault();
      press(k.seat, k.button);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on, usb, press]);

  const pad = g ? seatPad(g.phase, g.question) : null;
  const seatPads = new Map<number, SeatPad | null>();
  const seats: SeatView[] = Array.from({ length: MAX_SEATS }, (_, i) => {
    const seat = i + 1;
    const player = g?.players.find((p) => p.seat === seat) ?? null;
    const s = g ? input(seat, g) : null;
    // Pads that depend on the moment (mini games, turns) are bound per seat.
    const own = g && pad && (pad.clocked || pad.look) ? seatPad(g.phase, g.question, momentOf(g, seat)) : pad;
    seatPads.set(seat, own);
    const lights = seatLights({
      seat,
      joined: !!player?.connected,
      phase: g?.phase ?? 'lobby',
      paused: g?.paused ?? false,
      pad: g?.phase === 'reveal' ? (s?.pad ?? null) : own,
      picked: s?.picked ?? [],
      answered: !!player?.answered || !!s?.sent,
      fraction: player?.fraction ?? null,
    });
    return { seat, player, lights, hw: usb ? master.seats[i] : null };
  });

  // Mini games played on a seat's buttons: redraw on the clock, and send the answer when it's due.
  const clocked = !!pad?.clocked && g?.phase === 'open' && !g.paused;
  useEffect(() => {
    if (!on || !clocked) return;
    const h = setInterval(rerender, CLOCKED_MS);
    return () => clearInterval(h);
  }, [on, clocked]);
  useEffect(() => {
    if (!on || !g || g.phase !== 'open' || g.paused) return;
    for (const { seat, player } of seats) {
      const own = seatPads.get(seat);
      const s = input(seat, g);
      if (!own?.due || !player?.connected || player.answered || s.sent) continue;
      const answer = own.due(s.picked);
      if (answer !== undefined) send(seat, g, s, answer);
    }
  });

  // The master's lights and buzzes: only what changed, only to controllers that are on.
  useEffect(() => {
    if (!on || !ready || !g) return;
    for (const { seat, player, lights, hw } of seats) {
      if (hw?.link !== 'on') continue;
      const line = lightsCommand(seat, lights, lit.current.get(seat) ?? null);
      if (line) {
        master.send(line);
        lit.current.set(seat, lights);
      }
      const key = `${stepOf(g)}:${seat}`;
      if (g.phase === 'reveal' && player?.fraction === 1 && !buzzed.current.has(key)) {
        buzzed.current.add(key);
        master.send(vibrateCommand(seat, BUZZ_RIGHT));
      }
      // Buzz in: the seat that got the turn feels it.
      const turn = g.buzz?.seat === seat ? `${key}:turn:${g.buzz.at}` : null;
      if (turn && !buzzed.current.has(turn)) {
        buzzed.current.add(turn);
        master.send(vibrateCommand(seat, BUZZ_TURN));
      }
    }
  });

  return { on, setOn, source: usb ? 'usb' : 'keyboard', master, seats, pad, press };
}
