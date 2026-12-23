import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Steps of the search for the size that fits (each halves the error). */
const STEPS = 7;
/** Smaller than this can't be read anyway. */
const MIN_ZOOM = 0.1;

/**
 * Shrinks its content until it fits the height of the parent, so the big screen
 * never scrolls, whatever the question holds. The styles do the real layout
 * (sizes in `cqh`, a share of the stage's height); this catches what's left:
 * long texts, many answers, a small window. Never makes anything bigger.
 *
 * It uses `zoom`, not a transform: the content is laid out again at the smaller
 * size, so it still fills the width. The outer box isn't zoomed, and its height
 * doesn't move with the content's entry animations, so that's what is measured.
 */
export function Fit({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const zoomed = inner.current;
    const room = el?.parentElement;
    if (!el || !zoomed || !room) return;
    const fits = (zoom: number) => {
      zoomed.style.zoom = String(zoom);
      return el.offsetHeight <= room.clientHeight;
    };
    const fit = () => {
      if (fits(1)) return;
      let lo = MIN_ZOOM;
      let hi = 1;
      for (let i = 0; i < STEPS; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      fits(lo);
    };
    fit();
    // The window, a picture that has just loaded, a player joining, the controllers' strip opening…
    const ro = new ResizeObserver(fit);
    ro.observe(room);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="fit" ref={box}>
      <div ref={inner} className="fit-in">
        {children}
      </div>
    </div>
  );
}
