/**
 * Calls `tick` on every animation frame, and keeps calling it from a timer when
 * the browser holds frames back. iOS Safari does (Low Power Mode, a hot phone,
 * a page it thinks is idle): with `requestAnimationFrame` alone a count-up stays
 * at its first number and a picture reveal never clears up. Returns `stop`.
 */
export function frameLoop(tick: () => void, fallbackMs = 100): () => void {
  let raf = 0;
  let last = performance.now();
  const run = () => {
    last = performance.now();
    tick();
  };
  const frame = () => {
    raf = requestAnimationFrame(frame);
    run();
  };
  raf = requestAnimationFrame(frame);
  // Hidden pages get no frames on purpose: nothing to draw until they're back.
  const timer = setInterval(() => {
    if (!document.hidden && performance.now() - last >= fallbackMs) run();
  }, fallbackMs);
  return () => {
    cancelAnimationFrame(raf);
    clearInterval(timer);
  };
}
