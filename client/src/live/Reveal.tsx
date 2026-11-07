import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import type { Point, RevealSettings } from '../../../shared/questionTypes';
import {
  blurAt,
  cellOrder,
  cellsDone,
  gridRows,
  pixelRows,
  pixelsAt,
  revealHolds,
  revealProgress,
  spotlightAt,
  tileLayout,
  zoomAt,
  zoomViewToImage,
  type RevealClock,
} from '../../../shared/reveal';
import { mediaUrl } from '../media';
import { serverNow } from '../socket';

// Picture reveal: the question's image, hidden by an effect that clears up as
// `progress` goes from 0 to 1. The maths is shared (shared/reveal.ts); this file
// only draws it. Used by the big screen, the host screen and the editor preview.

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Progress of a live question's reveal, following the server clock (in steps of a second for reduced motion). */
export function useRevealProgress(clock: RevealClock, until: number, clear: boolean, hold = false): number {
  const [now, setNow] = useState(serverNow);
  const running = !clear && !hold && clock.phase === 'open' && clock.pausedAt === null;
  useEffect(() => {
    if (!running) return;
    setNow(serverNow());
    if (reducedMotion()) {
      const h = setInterval(() => setNow(serverNow()), 1000);
      return () => clearInterval(h);
    }
    let raf = 0;
    const tick = () => {
      setNow(serverNow());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running]);
  return clear ? 1 : revealProgress(clock, until, now, hold);
}

/** A live question's picture: hidden during the intro, clearing up while open (or held at its start), clear at the reveal (or on `clear`). */
export function LiveReveal({ image, reveal, clock, clear = false }: { image: string; reveal: RevealSettings; clock: RevealClock; clear?: boolean }) {
  const progress = useRevealProgress(clock, reveal.until, clear, revealHolds(reveal));
  return <RevealImage image={image} reveal={reveal} progress={progress} />;
}

/** The rendered box's size in CSS pixels. */
function useBoxSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, ...size };
}

export function RevealImage({
  image,
  reveal,
  progress,
  onPick,
  marker,
}: {
  image: string;
  reveal: RevealSettings;
  progress: number;
  /** Editor: a tap picks a spot on the image (the zoomed view is mapped back to the picture). */
  onPick?: (p: Point) => void;
  /** Editor: mark this spot (the focus). */
  marker?: Point | null;
}) {
  const box = useBoxSize();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  // Start from the picture's own shape once it loads; a wide box until then.
  const aspect = img ? img.naturalWidth / img.naturalHeight || 16 / 9 : 16 / 9;
  const src = mediaUrl(image);
  const p = Math.min(1, Math.max(0, progress));
  const { effect } = reveal;
  const clear = p >= 1;
  const zoom = effect === 'zoom' ? zoomAt(reveal, p) : null;

  const pick = (e: MouseEvent<HTMLDivElement>) => {
    if (!onPick) return;
    const r = e.currentTarget.getBoundingClientRect();
    const view = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    onPick(zoom ? zoomViewToImage(zoom, view) : { x: Math.min(1, Math.max(0, view.x)), y: Math.min(1, Math.max(0, view.y)) });
  };

  let imgStyle: CSSProperties | undefined;
  if (zoom && !clear) {
    imgStyle = { transform: `scale(${zoom.scale}) translate(${-zoom.left * 100}%, ${-zoom.top * 100}%)` };
  } else if (effect === 'blur' && !clear && box.w) {
    const px = blurAt(reveal, p) * box.w;
    // A little bigger than the box, so the blur doesn't fade the edges to black.
    imgStyle = { filter: `blur(${px.toFixed(1)}px)`, transform: `scale(${1 + (3 * px) / box.w})` };
  }
  // Effects drawn over or instead of the picture keep it out of sight until they've drawn.
  const hideImg = !clear && (effect === 'pixelate' || effect === 'tiles' || !img || (effect === 'blur' && !box.w));

  // Where the editor's focus marker sits in the (possibly zoomed) view.
  const markAt = marker && (zoom ? { x: (marker.x - zoom.left) * zoom.scale, y: (marker.y - zoom.top) * zoom.scale } : marker);

  return (
    <div
      ref={box.ref}
      className={`reveal reveal-${effect} ${clear ? 'clear' : ''} ${onPick ? 'pickable' : ''}`}
      style={{ aspectRatio: String(aspect), ['--aspect' as string]: aspect }}
      onClick={pick}
    >
      <img
        src={src}
        alt=""
        draggable={false}
        style={{ ...imgStyle, visibility: hideImg ? 'hidden' : undefined }}
        onLoad={(e) => setImg(e.currentTarget)}
      />
      {img && !clear && effect === 'pixelate' && <Pixelated img={img} pixels={pixelsAt(reveal, p)} w={box.w} h={box.h} aspect={aspect} />}
      {img && !clear && effect === 'blocks' && <Blocks reveal={reveal} p={p} aspect={aspect} seed={image} />}
      {img && !clear && effect === 'tiles' && <Tiles src={src} reveal={reveal} p={p} aspect={aspect} seed={image} />}
      {img && !clear && effect === 'spotlight' && <Spotlight reveal={reveal} p={p} aspect={aspect} />}
      {!img && <div className="reveal-cover" />}
      {markAt && markAt.x >= 0 && markAt.x <= 1 && markAt.y >= 0 && markAt.y <= 1 && (
        <span className="reveal-marker" style={{ left: `${markAt.x * 100}%`, top: `${markAt.y * 100}%` }} aria-hidden />
      )}
    </div>
  );
}

/** Draws the picture at `pixels` across, each pixel a flat square, scaled up without smoothing. */
function Pixelated({ img, pixels, w, h, aspect }: { img: HTMLImageElement; pixels: number | null; w: number; h: number; aspect: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    if (pixels === null) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return;
    }
    const cols = pixels;
    const rows = pixelRows(cols, aspect);
    const small = downscale(img, cols, rows);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
  }, [img, pixels, w, h, aspect]);
  return <canvas ref={ref} className="reveal-layer" aria-hidden />;
}

/**
 * The picture shrunk to cols × rows. Halving step by step averages every
 * source pixel (one big jump would sample a few and flicker between levels).
 */
function downscale(img: HTMLImageElement, cols: number, rows: number): HTMLCanvasElement {
  let src: CanvasImageSource = img;
  let [w, h] = [img.naturalWidth, img.naturalHeight];
  const step = (nw: number, nh: number) => {
    const c = document.createElement('canvas');
    c.width = nw;
    c.height = nh;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, nw, nh);
    src = c;
    [w, h] = [nw, nh];
    return c;
  };
  while (w / 2 > cols * 2 && h / 2 > rows * 2) step(Math.ceil(w / 2), Math.ceil(h / 2));
  return step(cols, rows);
}

/** Squares that cover the picture and are taken away one by one, in the pattern's order. */
function Blocks({ reveal, p, aspect, seed }: { reveal: RevealSettings; p: number; aspect: number; seed: string }) {
  const cols = reveal.grid;
  const rows = gridRows(cols, aspect);
  const rank = useMemo(() => {
    const r = new Array<number>(cols * rows);
    cellOrder(cols, rows, reveal.pattern, seed).forEach((cell, i) => (r[cell] = i));
    return r;
  }, [cols, rows, reveal.pattern, seed]);
  const done = cellsDone(cols * rows, p);
  return (
    <div className="reveal-layer reveal-blocks-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }} aria-hidden>
      {rank.map((r, i) => (
        <span key={i} className={r < done ? 'off' : ''} />
      ))}
    </div>
  );
}

/** The picture cut into tiles, shuffled; tiles slide back to their place one by one. */
function Tiles({ src, reveal, p, aspect, seed }: { src: string; reveal: RevealSettings; p: number; aspect: number; seed: string }) {
  const cols = reveal.tiles;
  const rows = gridRows(cols, aspect);
  const order = useMemo(() => cellOrder(cols, rows, reveal.pattern, seed), [cols, rows, reveal.pattern, seed]);
  const done = cellsDone(cols * rows, p);
  const at = useMemo(() => tileLayout(order, done, seed), [order, done, seed]);
  const home = useMemo(() => new Set(order.slice(0, done)), [order, done]);
  const pos = (n: number, count: number) => (count > 1 ? (n / (count - 1)) * 100 : 0);
  return (
    <div className="reveal-layer" aria-hidden>
      {at.map((cell, tile) => (
        <span
          key={tile}
          className={`reveal-tile ${home.has(tile) ? 'home' : ''}`}
          style={{
            width: `${100 / cols}%`,
            height: `${100 / rows}%`,
            left: `${((cell % cols) * 100) / cols}%`,
            top: `${(Math.floor(cell / cols) * 100) / rows}%`,
            backgroundImage: `url("${src}")`,
            backgroundSize: `${cols * 100}% ${rows * 100}%`,
            backgroundPosition: `${pos(tile % cols, cols)}% ${pos(Math.floor(tile / cols), rows)}%`,
          }}
        />
      ))}
    </div>
  );
}

/** Darkness everywhere but a soft circle around the focus that grows until it uncovers everything. */
function Spotlight({ reveal, p, aspect }: { reveal: RevealSettings; p: number; aspect: number }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const r = spotlightAt(reveal, p, aspect);
  if (r === null) return null;
  // Longer side = 100 units, as in Pin.tsx, so the circle stays round.
  const [w, h] = aspect >= 1 ? [100, 100 / aspect] : [100 * aspect, 100];
  // The gradient's soft edge starts at 75% of the radius: scale up so the clear part is `r`.
  const soft = (r * 100) / 0.75;
  return (
    <svg className="reveal-layer" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <defs>
        <radialGradient id={`g${id}`}>
          <stop offset="0.75" stopColor="#000" />
          <stop offset="1" stopColor="#fff" />
        </radialGradient>
        <mask id={`m${id}`}>
          <rect width={w} height={h} fill="#fff" />
          <circle cx={reveal.focus.x * w} cy={reveal.focus.y * h} r={soft} fill={`url(#g${id})`} />
        </mask>
      </defs>
      <rect width={w} height={h} fill="#000" mask={`url(#m${id})`} />
    </svg>
  );
}
