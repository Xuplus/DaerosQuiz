import type { PadButton } from '../../../shared/questionTypes';

// The keyboard stands in for the controllers until the hardware exists: one
// row of five keys per seat, the four small buttons (▲ ◆ ● ■) then the big one.
// Physical key positions (KeyboardEvent.code), so it's the same on any layout.
const ROWS = [
  ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'],
  ['Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'],
  ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT'],
  ['KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP'],
  ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG'],
  ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB'],
];

const BY_CODE = new Map<string, { seat: number; button: PadButton }>(
  ROWS.flatMap((row, i) => row.map((code, j) => [code, { seat: i + 1, button: (j === 4 ? 0 : j + 1) as PadButton }] as const)),
);

/** The seat and button a key stands for, if any. */
export const simKey = (code: string) => BY_CODE.get(code);

const label = (code: string) => code.replace(/^(Digit|Key)/, '');
/** A seat's keys, as printed on the keyboard: small buttons, then the big one. */
export const seatKeys = (seat: number) => {
  const row = ROWS[seat - 1] ?? [];
  return { small: row.slice(0, 4).map(label), big: label(row[4] ?? '') };
};
