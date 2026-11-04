import type { PublicQuestion } from './common';

// Physical controllers (hardware/CONTROLLERS.md): one big button and four small
// ones. A type that can be answered with them has a `pad` in its module: which
// keys the small buttons stand for (button k = the k-th tile on screen, same
// colour and shape) and how presses build an answer. Types without one can't
// be played with controllers.

/** 0 = the big button, 1–4 = the small ones (▲ ◆ ● ■). */
export type PadButton = 0 | 1 | 2 | 3 | 4;
export const PAD_BUTTONS = 4;

export interface PadDef<A> {
  /** What buttons 1–4 stand for on this question (from button 1 on); null if it doesn't fit four buttons. */
  keys(p: PublicQuestion): string[] | null;
  /** Presses so far (`picked`, keys) and a new press → the new picks, and the answer once it's complete. */
  press(keys: string[], picked: string[], button: PadButton): { picked: string[]; answer?: A };
  /** How to answer, when one press isn't enough (an i18n key, shown on the big screen). */
  help?: string;
}

const fits = (keys: string[]) => (keys.length >= 1 && keys.length <= PAD_BUTTONS ? keys : null);
const optionKeys = (p: PublicQuestion) => p.options?.map((o) => o.id) ?? [];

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
  keys: (p) => fits(optionKeys(p)),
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
  keys: (p) => fits(optionKeys(p)),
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
