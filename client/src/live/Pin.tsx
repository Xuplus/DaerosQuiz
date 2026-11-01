import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import type { Point } from '../../../shared/questionTypes';
import { mediaUrl } from '../media';

// The picture of a Pin-on-image question with whatever goes on top of it: the
// target and its circles (SVG), everyone's pins (dots, and a heat map), the
// player's own pin. Positions are 0–1 fractions of the image; distances are
// fractions of its longer side, as the server grades them.

/** The overlay's coordinate box: the longer side is 100 units, so circles stay round. */
const boxOf = (aspect: number) => (aspect >= 1 ? { w: 100, h: 100 / aspect } : { w: 100 * aspect, h: 100 });

export interface Ring {
  at: Point;
  /** Fraction of the image's longer side. */
  r: number;
  kind: 'full' | 'none';
}

export function PinCanvas({
  image,
  aspect,
  target,
  rings = [],
  pins,
  heat,
  mine,
  onPick,
  zoom = 1,
  onAspect,
  children,
}: {
  image: string;
  aspect: number;
  /** The answer's spot (reveal, peek, editor). */
  target?: Point | null;
  rings?: Ring[];
  /** Everyone's pins as dots. */
  pins?: [number, number][];
  /** Draw `pins` as a heat map too. */
  heat?: boolean;
  /** The player's own pin. */
  mine?: Point | null;
  onPick?: (p: Point) => void;
  zoom?: number;
  /** The image's real width / height, once it has loaded (the editor records it). */
  onAspect?: (aspect: number) => void;
  children?: ReactNode;
}) {
  const box = boxOf(aspect);
  const pick = (e: MouseEvent<HTMLDivElement>) => {
    if (!onPick) return;
    const r = e.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    onPick({ x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) });
  };
  const at = (p: Point) => ({ left: `${p.x * 100}%`, top: `${p.y * 100}%` });
  const many = (pins?.length ?? 0) > 40;
  return (
    <div
      className={`pin-canvas ${onPick ? 'pickable' : ''} ${zoom > 1 ? 'zoomed' : ''}`}
      style={{ aspectRatio: String(aspect), ['--aspect' as string]: aspect, width: zoom > 1 ? `${zoom * 100}%` : undefined }}
      onClick={pick}
    >
      <img
        src={mediaUrl(image)}
        alt=""
        draggable={false}
        onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
          if (w && h) onAspect?.(Math.round((w / h) * 1000) / 1000);
        }}
      />
      {heat && pins && pins.length > 0 && <HeatLayer pins={pins} aspect={aspect} />}
      {(rings.length > 0 || target) && (
        <svg className="pin-svg" viewBox={`0 0 ${box.w} ${box.h}`} preserveAspectRatio="none" aria-hidden>
          {rings.map((ring, i) => (
            <circle key={i} className={`pin-ring ${ring.kind}`} cx={ring.at.x * box.w} cy={ring.at.y * box.h} r={ring.r * 100} />
          ))}
        </svg>
      )}
      {pins?.map(([x, y], i) => <span key={i} className={`pin-dot ${many ? 'small' : ''}`} style={at({ x, y })} />)}
      {target && (
        <span className="pin-target" style={at(target)} aria-hidden>
          🎯
        </span>
      )}
      {mine && <span className="pin-mine" style={at(mine)} aria-hidden />}
      {children}
    </div>
  );
}

const HEAT_SIZE = 320;
/** Transparent → blue → green → yellow → red, as alpha builds up. */
const HEAT_STOPS: [number, string][] = [
  [0, 'rgba(0,0,255,0)'],
  [0.25, '#3e8ef7'],
  [0.5, '#30d158'],
  [0.75, '#ffd60a'],
  [1, '#ff453a'],
];

let ramp: Uint8ClampedArray | null = null;
function heatRamp(): Uint8ClampedArray {
  if (ramp) return ramp;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 1;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  for (const [at, color] of HEAT_STOPS) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 1);
  ramp = ctx.getImageData(0, 0, 256, 1).data;
  return ramp;
}

/** A classic heat map: soft blobs add up in the alpha channel, then alpha is coloured. */
function HeatLayer({ pins, aspect }: { pins: [number, number][]; aspect: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const w = aspect >= 1 ? HEAT_SIZE : Math.round(HEAT_SIZE * aspect);
    const h = aspect >= 1 ? Math.round(HEAT_SIZE / aspect) : HEAT_SIZE;
    canvas.width = w;
    canvas.height = h;
    const r = Math.max(w, h) * 0.07;
    // Fewer pins → stronger blobs, so a handful still shows; many pins saturate where they crowd.
    const strength = Math.min(0.6, Math.max(0.12, 3 / pins.length));
    for (const [x, y] of pins) {
      const g = ctx.createRadialGradient(x * w, y * h, 0, x * w, y * h, r);
      g.addColorStop(0, `rgba(0,0,0,${strength})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x * w - r, y * h - r, 2 * r, 2 * r);
    }
    const img = ctx.getImageData(0, 0, w, h);
    const px = img.data;
    const colors = heatRamp();
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3];
      if (!a) continue;
      px[i] = colors[a * 4];
      px[i + 1] = colors[a * 4 + 1];
      px[i + 2] = colors[a * 4 + 2];
      px[i + 3] = Math.min(220, a * 1.4);
    }
    ctx.putImageData(img, 0, 0);
  }, [pins, aspect]);
  return <canvas ref={ref} className="pin-heat" aria-hidden />;
}
