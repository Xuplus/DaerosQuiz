// Physical controllers (hardware/CONTROLLERS.md): up to MAX_SEATS seats, each a
// player in the game that the presenter page answers for. This file holds what
// the presenter needs to drive them: the seat colours, the wager's buttons and
// what every button should light up as (the same model the master's `L` lines
// carry, so the keyboard simulator shows exactly what the hardware will).
import type { GamePhase } from './protocol';
import { PAD_BUTTONS, boundPad, padContext, type PadButton, type PadContext, type PadLook, type PublicQuestion } from './questionTypes';
import { WAGER_SHARES } from './scoring';

export const MAX_SEATS = 6;
/** Seat 1…6 (hardware/CONTROLLERS.md §5). Pure red and green are left for wrong and right. */
export const SEAT_COLOURS = ['3e8ef7', 'f76b15', '8e4ec6', '12b5cb', 'e93d82', 'e2a400'] as const;
/** Small buttons 1–4 = the answer tiles ▲ ◆ ● ■ (`.opt-0`…`.opt-3` in client/src/styles.css). */
export const BUTTON_COLOURS = ['e5484d', '3e8ef7', 'e2a400', '30a46c'] as const;
export const RIGHT = '30a46c';
export const WRONG = 'e5484d';
export const PARTLY = 'e2a400';
export const WHITE = 'ffffff';

export const isSeat = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_SEATS;
/** A seat's player id within a game (never a valid phone clientId: those can't contain ':'). */
export const seatClientId = (seat: number) => `seat:${seat}`;

export type LightEffect = 'solid' | 'blink' | 'pulse' | 'flash';
/** `rgb` null = off. */
export interface Light {
  rgb: string | null;
  effect: LightEffect;
}
export interface SeatLights {
  big: Light;
  /** Buttons 1–4. */
  small: Light[];
}

const OFF: Light = { rgb: null, effect: 'solid' };
const on = (rgb: string, effect: LightEffect = 'solid'): Light => ({ rgb, effect });

/** What a seat can answer right now: the buttons' keys and what a press does. */
export interface SeatPad {
  keys: string[];
  /** `buzz`: the seat asks for the turn (Buzz in). */
  press(picked: string[], button: PadButton): { picked: string[]; answer?: unknown; buzz?: true };
  /** How to answer, as an i18n key (null: one press does it). */
  help: string | null;
  /** The type's own lights (mini games, turns); absent: lit from the keys. */
  look?: (picked: string[], answered: boolean) => PadLook;
  /** The answer to send now without a press (a mini game whose time is running out). */
  due?: (picked: string[]) => unknown;
  /** Lights and `due` change with the clock: the presenter page redraws the seats often. */
  clocked?: boolean;
}

/** What the pad knows about the moment, besides the question (see PadContext). */
export type SeatMoment = Omit<PadContext, 'q'>;

/** The wager: buttons 1–4 = the stakes 0 / 25 / 50 / 100 %. */
const wagerKeys = WAGER_SHARES.map(String);
const wagerPad: SeatPad = {
  keys: wagerKeys,
  help: 'pad_help_wager',
  press: (picked, b) => (b > 0 ? { picked: [wagerKeys[b - 1]], answer: WAGER_SHARES[b - 1] } : { picked }),
};

/** The pad for the current step of the game: betting, or an open question that fits the buttons. */
export function seatPad(phase: GamePhase, question: PublicQuestion | null, moment?: Partial<SeatMoment>): SeatPad | null {
  if (phase === 'wager') return wagerPad;
  if (phase !== 'open' || !question) return null;
  const pad = boundPad(question);
  if (!pad) return null;
  const ctx = padContext(question, moment);
  const { look, due } = pad;
  return {
    keys: pad.keys,
    help: pad.help,
    press: (picked, b) => pad.press(picked, b, ctx),
    ...(look ? { look: (picked: string[], answered: boolean) => look(picked, ctx, answered) } : {}),
    ...(due ? { due: (picked: string[]) => due(picked, ctx) } : {}),
    ...(pad.clocked ? { clocked: true } : {}),
  };
}

export interface SeatState {
  seat: number;
  /** In the game (pressed the big button to join). */
  joined: boolean;
  phase: GamePhase;
  paused: boolean;
  /** What the buttons do now; at the reveal, the pad the seat answered with (for which buttons it pressed). */
  pad: SeatPad | null;
  /** Keys pressed so far on this step. */
  picked: string[];
  /** Answered (or bet) on this step. */
  answered: boolean;
  /** At the reveal: how right the answer was (null = no answer). */
  fraction: number | null;
}

/** What every button of a seat shows. */
export function seatLights(s: SeatState): SeatLights {
  const colour = SEAT_COLOURS[s.seat - 1] ?? WHITE;
  const small = (f: (i: number) => Light) => Array.from({ length: PAD_BUTTONS }, (_, i) => f(i));
  const pickedAt = (i: number) => !!s.pad && s.picked.includes(s.pad.keys[i]);
  if (!s.joined) return { big: on(WHITE, 'pulse'), small: small(() => OFF) };
  if (s.paused) return { big: on(colour), small: small(() => OFF) };
  if (s.pad?.look && s.phase === 'open') {
    const look = s.pad.look(s.picked, s.answered);
    const big = look.big === 'go' ? on(WHITE, 'pulse') : look.big === 'seat' ? on(colour) : look.big === 'turn' ? on(colour, 'blink') : OFF;
    return { big, small: small((i) => (look.small[i] === 'on' ? on(BUTTON_COLOURS[i]) : look.small[i] === 'white' ? on(WHITE) : OFF)) };
  }
  if (s.pad && (s.phase === 'open' || s.phase === 'wager')) {
    const pad = s.pad;
    if (s.answered) return { big: on(colour, 'flash'), small: small((i) => (pickedAt(i) ? on(BUTTON_COLOURS[i]) : OFF)) };
    // The big button lights up white when pressing it does something (send, start over).
    const big = pad.press(s.picked, 0);
    const acts = big.answer !== undefined || big.picked.length !== s.picked.length;
    return {
      big: acts ? on(WHITE, 'pulse') : on(colour),
      small: small((i) => (i < pad.keys.length ? (pickedAt(i) ? on(WHITE) : on(BUTTON_COLOURS[i])) : OFF)),
    };
  }
  if (s.phase === 'reveal') {
    const big = s.fraction === null ? on(colour) : on(s.fraction === 1 ? RIGHT : s.fraction > 0 ? PARTLY : WRONG, 'flash');
    return { big, small: small((i) => (pickedAt(i) ? on(BUTTON_COLOURS[i]) : OFF)) };
  }
  return { big: on(colour), small: small(() => OFF) };
}
