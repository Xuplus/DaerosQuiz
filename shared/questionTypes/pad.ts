import type { PublicQuestion } from './common';

// Physical controllers (hardware/CONTROLLERS.md): one big button and four small
// ones. A type that can be answered with them has a `pad` in its module: which
// keys the small buttons stand for (button k = the k-th tile on screen, same
// colour and shape) and how presses build an answer. Types without one can't
// be played with controllers.

/** 0 = the big button, 1–4 = the small ones (▲ ◆ ● ■). */
export type PadButton = 0 | 1 | 2 | 3 | 4;
export const PAD_BUTTONS = 4;

/** What a pad knows about the moment of a press (or of drawing its lights). */
export interface PadContext {
  q: PublicQuestion;
  /** Time since the question opened, on the server's clock (it stops while paused). */
  ms: number;
  /** The question's mini-game seed while it's open (`PublicGameState.playSeed`). */
  seed: string | null;
  /** Buzz in: whose turn it is to answer (this seat's, someone else's, or nobody's yet). */
  turn: 'mine' | 'other' | null;
}

/** A context for pads that don't care about time or turns. */
export const padContext = (q: PublicQuestion, o: Partial<Omit<PadContext, 'q'>> = {}): PadContext => ({ q, ms: 0, seed: null, turn: null, ...o });

/**
 * A pad's own lights (types whose buttons show more than "pick one"): the big
 * button off, in the seat's colour, white "press me", or blinking "your turn";
 * each small one off, in its colour, or white.
 */
export interface PadLook {
  big: 'off' | 'seat' | 'go' | 'turn';
  small: ('off' | 'on' | 'white')[];
}

export interface PadResult<A> {
  picked: string[];
  answer?: A;
  /** Buzz in: this press asks for the turn. */
  buzz?: true;
}

export interface PadDef<A> {
  /** What buttons 1–4 stand for on this question (from button 1 on); null if it doesn't fit four buttons. */
  keys(p: PublicQuestion): string[] | null;
  /** Presses so far (`picked`, keys) and a new press → the new picks, and the answer once it's complete. */
  press(keys: string[], picked: string[], button: PadButton, ctx: PadContext): PadResult<A>;
  /** How to answer, when one press isn't enough (an i18n key, shown on the big screen). */
  help?: string | ((p: PublicQuestion) => string);
  /** The buttons' lights, for types that light them their own way (absent: the usual pick-from-tiles look). */
  look?(keys: string[], picked: string[], ctx: PadContext, answered: boolean): PadLook;
  /** An answer that's due without a press (Echo: time's up). */
  due?(keys: string[], picked: string[], ctx: PadContext): A | undefined;
  /** The lights change as time passes: redraw them on a clock. */
  clocked?: true;
}

const fits = (keys: string[]) => (keys.length >= 1 && keys.length <= PAD_BUTTONS ? keys : null);
export const optionKeys = (p: PublicQuestion) => p.options?.map((o) => o.id) ?? [];
/** Option ids, if there are 1–4 of them. */
export const fitOptions = (p: PublicQuestion) => fits(optionKeys(p));

/** One press answers (true/false, single choice, the wager's stakes). */
export function pickOnePad<A>(toAnswer: (key: string) => A, keysOf: (p: PublicQuestion) => string[] = optionKeys): PadDef<A> {
  return {
    keys: (p) => fits(keysOf(p)),
    press(keys, picked, button) {
      const key = button > 0 ? keys[button - 1] : undefined;
      return key === undefined ? { picked } : { picked: [key], answer: toAnswer(key) };
    },
  };
}

/** Small buttons tick and untick; the big one sends what's ticked (multiple choice). */
export const togglePad: PadDef<string[]> = {
  keys: fitOptions,
  help: 'pad_help_toggle',
  press(keys, picked, button) {
    if (button === 0) return picked.length ? { picked, answer: keys.filter((k) => picked.includes(k)) } : { picked };
    const key = keys[button - 1];
    if (key === undefined) return { picked };
    return { picked: picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key] };
  },
};

/** Press the items in order; the last one fills itself in. The big button starts over (Order it). */
export const sequencePad: PadDef<string[]> = {
  keys: fitOptions,
  help: 'pad_help_sequence',
  press(keys, picked, button) {
    if (button === 0) return { picked: [] };
    const key = keys[button - 1];
    if (key === undefined || picked.includes(key)) return { picked };
    const next = [...picked, key];
    if (next.length < keys.length - 1) return { picked: next };
    const all = [...next, ...keys.filter((k) => !next.includes(k))];
    return { picked: all, answer: all };
  },
};

/**
 * The big button answers, and the moment it's pressed is the answer: the
 * server stamps its own time on it (Stop the clock, Cash out). The small buttons do nothing.
 */
export function bigButtonPad<A>(answer: A, help: string): PadDef<A> {
  return {
    keys: () => [],
    help,
    press: (_keys, picked, button) => (button === 0 ? { picked, answer } : { picked }),
  };
}
