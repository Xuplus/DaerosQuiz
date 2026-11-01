import { useEffect, useRef } from 'react';

const COLORS = ['#e5484d', '#3e8ef7', '#e2a400', '#30a46c', '#8e4ec6', '#f76b15', '#b46cff'];

/** A one-shot confetti burst over the whole screen (skipped for reduced motion). */
export function Confetti({ delayMs = 0, durationMs = 4500 }: { delayMs?: number; durationMs?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = ref.current!;
    const c = canvas.getContext('2d');
    if (!c) return;
    let raf = 0;
    const start = setTimeout(() => {
      const w = (canvas.width = innerWidth);
      const h = (canvas.height = innerHeight);
      const bits = Array.from({ length: 160 }, () => ({
        x: w / 2 + (Math.random() - 0.5) * w * 0.3,
        y: h * 0.45,
        vx: (Math.random() - 0.5) * 16,
        vy: -Math.random() * 18 - 6,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.3,
        s: 6 + Math.random() * 6,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
      }));
      const t0 = performance.now();
      const frame = (now: number) => {
        c.clearRect(0, 0, w, h);
        for (const b of bits) {
          b.vy += 0.45;
          b.vx *= 0.99;
          b.x += b.vx;
          b.y += b.vy;
          b.r += b.vr;
          c.save();
          c.translate(b.x, b.y);
          c.rotate(b.r);
          c.fillStyle = b.color;
          c.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2);
          c.restore();
        }
        if (now - t0 < durationMs) raf = requestAnimationFrame(frame);
        else c.clearRect(0, 0, w, h);
      };
      raf = requestAnimationFrame(frame);
    }, delayMs);
    return () => {
      clearTimeout(start);
      cancelAnimationFrame(raf);
    };
  }, [delayMs, durationMs]);

  return <canvas ref={ref} className="confetti" aria-hidden />;
}
