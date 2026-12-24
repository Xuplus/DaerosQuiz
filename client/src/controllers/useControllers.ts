import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { MAX_SEATS, seatLights, seatPad, type SeatLights, type SeatMoment, type SeatPad, type SeatState } from '../../../shared/controllers';
import { idleLights, lightsCommand, vibrateCommand, type MasterLine } from '../../../shared/controllerSerial';
import type { Ack, HostGameState, HostPlayer, SeatPhone } from '../../../shared/protocol';
import { isQuiet, type PadButton } from '../../../shared/questionTypes';
import { useT } from '../i18n';
import { HEARTBEAT_MS, fuseMs } from '../live/Bomb';
import { popEmoji } from '../live/Reactions';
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
// (SeatStrip.tsx), and from phones standing in for a controller (`host:padPress`,
// pages/Pad.tsx). Each seat's lights go back to the master as `L` lines, and to its phone.

/** Buzz lengths (ms): a seat joining, a right answer at the reveal, a seat getting the turn (Buzz in). */
const BUZZ_JOIN = 120;
const BUZZ_RIGHT = 250;
const BUZZ_TURN = 180;
/** The bomb went off in this seat's hands. */
const BUZZ_BOOM = 900;
/** One of its heartbeats, before that. */
const BUZZ_BEAT = 60;
/** What each button (big, then ▲ ◆ ● ■) says while waiting in the lobby. */
const LOBBY_EMOJIS: Record<PadButton, string> = { 0: '🎉', 1: '😂', 2: '🔥', 3: '😮', 4: '👏' };
/** The seat's place in the strip on this page (SeatStrip.tsx): its emojis rise from there. */
export const seatElementId = (seat: number) => `seat-${seat}`;
/** Seats whose lights follow the clock (mini games) are redrawn this often (ms). */
const CLOCKED_MS = 50;

/** The seat whose move it is on a dart question (while betting: the one leading). */
const dartSeat = (g: HostGameState) => (g.dart?.step === 'answer' ? g.dart.target : g.dart?.bidder)?.seat ?? null;

/** The moment as a seat's pad sees it: the question's clock, the game's seed, whose turn it is. */
const momentOf = (g: HostGameState, seat: number): SeatMoment => ({
  ms: openMs(g),
  seed: g.playSeed,
  // The dart: whoever leads the betting, picks or answers. The bomb: whoever holds it, all question long.
  turn: g.dart ? (dartSeat(g) === seat ? 'mine' : 'other') : g.bomb ? (g.bomb.holder.seat === seat ? 'mine' : 'other') : g.buzz ? (g.buzz.seat === seat ? 'mine' : 'other') : null,
});

export interface SeatView {
  seat: number;
  player: HostPlayer | null;
  lights: SeatLights;
  /** The lights as the big screen draws them: a quiet type's look the same once answered (they'd say who locked in). */
  shown: SeatLights;
  /** Whether the big screen may say that this seat has answered. */
  showAnswered: boolean;
  /** With a USB master: what it says about this seat's controller. */
  hw: MasterSeat | null;
  /** The phone standing in for this seat's controller, if there is one. */
  phone: SeatPhone | null;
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

/** The dart's steps have their own presses; every new highest bet starts them afresh, so teams can bet again. */
const dartStepOf = (g: HostGameState) => (!g.dart ? '' : g.dart.step === 'bet' ? `:bet:${g.dart.top}` : `:${g.dart.step}`);

const stepOf = (g: HostGameState) =>
  g.phase === 'wager' ? `w${g.questionIndex}` : g.phase === 'intro' || g.phase === 'open' || g.phase === 'reveal' ? `q${g.questionIndex}${dartStepOf(g)}` : g.phase;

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
  /** What each seat's phone was last told to light (cleared on a new connection: the server may have forgotten). */
  const phoneLit = useRef(new Map<number, string>());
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
  const phoneOf = (seat: number, game = gRef.current) => game?.phones.find((p) => p.seat === seat) ?? null;
  /** Make a seat's controller buzz, and its phone. */
  const vibrate = (seat: number, ms: number) => {
    if (masterRef.current.status === 'ready') masterRef.current.send(vibrateCommand(seat, ms));
    if (phoneOf(seat)?.on) socket.emit('host:phoneShow', { seat, buzz: ms });
  };
  /** A seat that can play right now: a phone stands in, or its controller is on (or simulated). */
  const available = (seat: number) => phoneOf(seat)?.on || (usb ? ready && master.seats[seat - 1]?.link === 'on' : true);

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
    // Its phones stop working too: say so on them.
    if (!v) for (const p of gRef.current?.phones ?? []) socket.emit('host:phoneShow', { seat: p.seat, lights: null });
    phoneLit.current.clear();
    asked.current.clear();
  };

  // Phones' presses are the seat's, like the master's.
  useEffect(() => {
    const onPress = (e: { seat: number; button: number }) => pressRef.current(e.seat, e.button as PadButton);
    const onConnect = () => phoneLit.current.clear();
    socket.on('host:padPress', onPress);
    socket.on('connect', onConnect);
    return () => {
      socket.off('host:padPress', onPress);
      socket.off('connect', onConnect);
    };
  }, []);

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
            if (ok) vibrate(seat, BUZZ_JOIN);
          });
        return;
      }
      // Waiting for the game to start: the buttons are for fun. Only on this screen, so nothing goes to the server.
      if (game.phase === 'lobby') {
        if (game.reactions) popEmoji(LOBBY_EMOJIS[button], document.getElementById(seatElementId(seat)));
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
    const quiet = g?.phase === 'open' && !!g.question && isQuiet(g.question.type);
    const state: SeatState = {
      seat,
      joined: !!player?.connected,
      phase: g?.phase ?? 'lobby',
      paused: g?.paused ?? false,
      pad: g?.phase === 'reveal' ? (s?.pad ?? null) : own,
      picked: s?.picked ?? [],
      answered: !!player?.answered || !!s?.sent,
      fraction: player?.fraction ?? null,
    };
    const lights = seatLights(state);
    const shown = quiet ? seatLights({ ...state, answered: false }) : lights;
    return { seat, player, lights, shown, showAnswered: !quiet, hw: usb ? master.seats[i] : null, phone: g ? phoneOf(seat, g) : null };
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

  // The lights and buzzes, to the master and the phones: only what changed.
  useEffect(() => {
    if (!on || !g) return;
    for (const { seat, player, lights, hw, phone } of seats) {
      if (phone) {
        const now = `${phone.key}${JSON.stringify(lights)}`;
        if (phoneLit.current.get(seat) !== now) {
          phoneLit.current.set(seat, now);
          socket.emit('host:phoneShow', { seat, lights });
        }
      }
      const wired = ready && hw?.link === 'on';
      if (!wired && !phone?.on) continue;
      const line = wired ? lightsCommand(seat, lights, lit.current.get(seat) ?? null) : null;
      if (line) {
        master.send(line);
        lit.current.set(seat, lights);
      }
      const key = `${stepOf(g)}:${seat}`;
      if (g.phase === 'reveal' && player?.fraction === 1 && !buzzed.current.has(key)) {
        buzzed.current.add(key);
        vibrate(seat, BUZZ_RIGHT);
      }
      // Buzz in: the seat that got the turn feels it; so does whoever gets the bomb, or is holding it when it goes off.
      const boom = g.bomb?.outcome === 'boom' && g.bomb.holder.seat === seat;
      const holds = !!g.bomb && !g.bomb.outcome && g.bomb.holder.seat === seat;
      const turn = g.buzz?.seat === seat ? `${key}:turn:${g.buzz.at}` : boom ? `${key}:boom` : holds || (g.phase === 'open' && g.dart && g.dart.step !== 'bet' && dartSeat(g) === seat) ? `${key}:mine` : null;
      if (turn && !buzzed.current.has(turn)) {
        buzzed.current.add(turn);
        vibrate(seat, boom ? BUZZ_BOOM : BUZZ_TURN);
      }
    }
  });

  // The spark is inside the bomb: its heartbeat, in the hands of whoever holds it.
  const bomb = on ? (g?.bomb ?? null) : null;
  const bombEnds = bomb?.fuse.endsAt ?? null;
  const bombSeat = bomb?.holder.seat ?? null;
  useEffect(() => {
    if (!bomb || bombEnds === null || bombSeat === null) return;
    const h = setInterval(() => fuseMs(bomb) <= 0 && vibrate(bombSeat, BUZZ_BEAT), HEARTBEAT_MS);
    return () => clearInterval(h);
  }, [bombEnds, bombSeat]);

  return { on, setOn, source: usb ? 'usb' : 'keyboard', master, seats, pad, press };
}
