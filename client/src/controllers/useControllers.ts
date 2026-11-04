import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { MAX_SEATS, seatLights, seatPad, type SeatLights, type SeatPad } from '../../../shared/controllers';
import type { Ack, HostGameState, HostPlayer } from '../../../shared/protocol';
import type { PadButton } from '../../../shared/questionTypes';
import { useT } from '../i18n';
import { socket } from '../socket';
import { simKey } from './keyboard';

// The presenter page answers for the physical controllers' seats
// (hardware/CONTROLLERS.md). A press goes to the seat's picks for the current
// step; once they make an answer (or a bet) it's sent as that seat's. Every seat
// is a normal player on the server, so scoring and timing stay there.
//
// For now the controllers are simulated: the keyboard (keyboard.ts) and the
// on-screen pads (SeatStrip.tsx). The USB master will plug in here later: its
// `P` lines call `press`, and each seat's `lights` become its `L` line.

export interface SeatView {
  seat: number;
  player: HostPlayer | null;
  lights: SeatLights;
}

export interface Controllers {
  on: boolean;
  setOn(on: boolean): void;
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
  /** Seats asked to come online and not seen connected yet (so we ask once). */
  const asked = useRef(new Set<number>());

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
    (seat: number, isOn: boolean) => socket.emit('host:seat', { seat, name: t(`seat_colour_${seat}`), online: isOn }, () => {}),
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

  // Seats already in the game (this page reloaded, or the server restarted) come back online.
  useEffect(() => {
    if (!on || !g) return;
    for (const p of g.players) {
      if (p.seat === null) continue;
      if (p.connected) asked.current.delete(p.seat);
      else if (!asked.current.has(p.seat)) {
        asked.current.add(p.seat);
        online(p.seat, true);
      }
    }
  }, [on, g, online]);

  const press = useCallback(
    (seat: number, button: PadButton) => {
      const game = gRef.current;
      if (!game || !on) return;
      const p = game.players.find((x) => x.seat === seat);
      if (!p || !p.connected) {
        // The big button joins (or wakes a seat that's offline).
        if (button === 0 || p) online(seat, true);
        return;
      }
      const pad = seatPad(game.phase, game.question);
      const s = input(seat, game);
      if (game.paused || !pad || s.sent || p.answered) return;
      const r = pad.press(s.picked, button);
      s.picked = r.picked;
      s.pad = pad;
      if (r.answer !== undefined) {
        s.sent = true;
        const done = (res: Ack) => {
          if (!res.ok && res.error !== 'already_answered') s.sent = false;
          rerender();
        };
        const questionIndex = game.questionIndex;
        if (game.phase === 'wager') socket.emit('host:seatBet', { seat, questionIndex, share: r.answer as number }, done);
        else socket.emit('host:seatAnswer', { seat, questionIndex, answer: r.answer }, done);
      }
      rerender();
    },
    [on, online],
  );

  // The keyboard simulator.
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      const k = simKey(e.code);
      if (!k || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) return;
      e.preventDefault();
      press(k.seat, k.button);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on, press]);

  const pad = g ? seatPad(g.phase, g.question) : null;
  const seats: SeatView[] = Array.from({ length: MAX_SEATS }, (_, i) => {
    const seat = i + 1;
    const player = g?.players.find((p) => p.seat === seat) ?? null;
    const s = g ? input(seat, g) : null;
    const lights = seatLights({
      seat,
      joined: !!player?.connected,
      phase: g?.phase ?? 'lobby',
      paused: g?.paused ?? false,
      pad: g?.phase === 'reveal' ? (s?.pad ?? null) : pad,
      picked: s?.picked ?? [],
      answered: !!player?.answered || !!s?.sent,
      fraction: player?.fraction ?? null,
    });
    return { seat, player, lights };
  });

  return { on, setOn, seats, pad, press };
}
