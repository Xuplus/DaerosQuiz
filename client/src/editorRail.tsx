import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { useT } from './i18n';

// The editor's question list: games can be folded and, on wide screens, the
// list can be dragged wider. Both are remembered in this browser, never saved
// in the quiz.

const WIDTH_KEY = 'daerosquiz.railWidth';
const foldedKey = (quizId: number) => `daerosquiz.folded.${quizId}`;

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: it just won't be remembered */
  }
}

/** A game's key in the folded list (questions outside any game have no id). */
export const foldKey = (gameId: string | null) => gameId ?? '';

/**
 * Which games are folded. `selected` is the selected question and `game` the
 * one it's in: when either changes, that game unfolds, so a question that was
 * just added, moved or picked is never hidden.
 */
export function useFolded(quizId: number, selected: string | undefined, game: string | null) {
  const [folded, setFolded] = useState<string[]>(() => {
    const v = read(foldedKey(quizId));
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  });
  const set = (next: string[]) => {
    setFolded(next);
    write(foldedKey(quizId), next.length ? next : null);
  };
  const key = foldKey(game);
  const at = `${selected}|${key}`;
  const last = useRef(at);
  useEffect(() => {
    if (last.current === at) return;
    last.current = at;
    if (folded.includes(key)) set(folded.filter((x) => x !== key));
  }, [at]);
  return {
    isFolded: (id: string | null) => folded.includes(foldKey(id)),
    toggle: (id: string | null) => set(folded.includes(foldKey(id)) ? folded.filter((x) => x !== foldKey(id)) : [...folded, foldKey(id)]),
  };
}

const RAIL_MIN = 200;
/** What the question itself always keeps, handle included. Same as in `.editor` (styles.css), which holds the list to it when the window shrinks. */
const QUESTION_MIN = 436;
const STEP = 20;

export function useRailWidth() {
  /** null = never dragged: styles.css picks one that suits the window. */
  const [width, setWidth] = useState<number | null>(() => {
    const v = read(WIDTH_KEY);
    return typeof v === 'number' && v >= RAIL_MIN ? v : null;
  });
  const save = (w: number | null) => write(WIDTH_KEY, w);
  return { width, setWidth, save, style: (width === null ? {} : { '--rail': `${width}px` }) as CSSProperties };
}

/** The line between the list and the question: drag it, use the arrow keys, or double-click to go back to the usual width. */
export function RailHandle({ rail, listRef }: { rail: ReturnType<typeof useRailWidth>; listRef: RefObject<HTMLElement> }) {
  const t = useT();
  const drag = useRef<{ x: number; from: number; width: number | null } | null>(null);
  const max = () => Math.max(RAIL_MIN, (listRef.current?.parentElement?.clientWidth ?? 1100) - QUESTION_MIN);
  const clamp = (w: number) => Math.round(Math.min(max(), Math.max(RAIL_MIN, w)));
  /** The width on screen: a smaller window can hold it below the chosen one. */
  const shown = () => listRef.current?.offsetWidth ?? rail.width ?? RAIL_MIN;
  const setTo = (w: number | null) => {
    rail.setWidth(w);
    rail.save(w);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, from: shown(), width: rail.width };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.clientX === d.x) return;
    d.width = clamp(d.from + e.clientX - d.x);
    rail.setWidth(d.width);
  };
  const onEnd = () => {
    if (drag.current) rail.save(drag.current.width);
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0;
    if (!by) return;
    e.preventDefault();
    setTo(clamp(shown() + by));
  };

  return (
    <div
      className="rail-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('rail_width')}
      aria-valuenow={rail.width ?? undefined}
      aria-valuemin={RAIL_MIN}
      title={t('rail_width_hint')}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onEnd}
      onPointerCancel={onEnd}
      onDoubleClick={() => setTo(null)}
      onKeyDown={onKeyDown}
    />
  );
}
