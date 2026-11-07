import type { CoverArea, CoverLayer } from '../../../shared/questionTypes';

// Image cover: draws a picture with its cover layers on a canvas. The editor
// draws with it as the host paints, and the same drawing is flattened into the
// covered copy that players get (see shared/questionTypes/common.ts). Pixelated
// and blurred areas show the picture itself (not the layers under them).

export const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
/** The copy is never bigger than an uploaded picture. */
const MAX_SIDE = 1600;

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return [c, c.getContext('2d')!];
}

let filterOk: boolean | null = null;
/** Whether canvas `filter` works here (not in older Safari). */
function canFilter(): boolean {
  if (filterOk === null) {
    const [, ctx] = canvas(1, 1);
    ctx.filter = 'blur(2px)';
    filterOk = ctx.filter === 'blur(2px)';
  }
  return filterOk;
}

/**
 * A loaded picture, at the size the cover is drawn at, with its pixelated and
 * blurred versions kept per setting (so dragging an area stays smooth).
 */
export class CoverPicture {
  readonly w: number;
  readonly h: number;
  /** The longer side: sizes are shares of it. */
  readonly side: number;
  private versions = new Map<string, HTMLCanvasElement>();

  constructor(
    readonly src: string,
    readonly img: HTMLImageElement,
  ) {
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    this.w = Math.max(1, Math.round(img.naturalWidth * scale));
    this.h = Math.max(1, Math.round(img.naturalHeight * scale));
    this.side = Math.max(this.w, this.h);
  }

  private version(key: string, make: () => HTMLCanvasElement): HTMLCanvasElement {
    let v = this.versions.get(key);
    if (!v) this.versions.set(key, (v = make()));
    return v;
  }

  pixelated(size: number): HTMLCanvasElement {
    return this.version(`p${size}`, () => {
      const block = Math.max(1, size * this.side);
      const [small, s] = canvas(this.w / block, this.h / block);
      s.imageSmoothingQuality = 'high';
      s.drawImage(this.img, 0, 0, small.width, small.height);
      const [big, b] = canvas(this.w, this.h);
      b.imageSmoothingEnabled = false;
      b.drawImage(small, 0, 0, this.w, this.h);
      return big;
    });
  }

  blurred(radius: number): HTMLCanvasElement {
    return this.version(`b${radius}`, () => {
      const px = radius * this.side;
      const [out, o] = canvas(this.w, this.h);
      // The sharp picture underneath, so the blur doesn't fade out at the edges.
      o.drawImage(this.img, 0, 0, this.w, this.h);
      if (canFilter()) {
        o.filter = `blur(${px}px)`;
        o.drawImage(this.img, 0, 0, this.w, this.h);
        return out;
      }
      // No canvas filter: shrink and grow back smoothly, in two steps.
      const k = Math.max(1, px / 1.5);
      const [small, s] = canvas(this.w / k, this.h / k);
      s.imageSmoothingQuality = 'high';
      s.drawImage(this.img, 0, 0, small.width, small.height);
      const [mid, m] = canvas(small.width * 3, small.height * 3);
      m.imageSmoothingQuality = 'high';
      m.drawImage(small, 0, 0, mid.width, mid.height);
      o.imageSmoothingQuality = 'high';
      o.drawImage(mid, 0, 0, this.w, this.h);
      return out;
    });
  }
}

export function loadCoverPicture(src: string, url: string): Promise<CoverPicture> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(new CoverPicture(src, img));
    img.onerror = reject;
    img.src = url;
  });
}

function areaPath(ctx: CanvasRenderingContext2D, l: CoverArea, w: number, h: number) {
  ctx.beginPath();
  if (l.shape === 'rect') ctx.rect(l.x * w, l.y * h, l.w * w, l.h * h);
  else ctx.ellipse((l.x + l.w / 2) * w, (l.y + l.h / 2) * h, (l.w * w) / 2, (l.h * h) / 2, 0, 0, Math.PI * 2);
}

function drawLayer(ctx: CanvasRenderingContext2D, pic: CoverPicture, l: CoverLayer) {
  const { w, h, side } = pic;
  ctx.save();
  switch (l.kind) {
    case 'brush': {
      const width = l.width * side;
      ctx.fillStyle = ctx.strokeStyle = l.color;
      if (l.points.length === 2) {
        ctx.beginPath();
        ctx.arc(l.points[0] * w, l.points[1] * h, width / 2, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(l.points[0] * w, l.points[1] * h);
      for (let i = 2; i < l.points.length; i += 2) ctx.lineTo(l.points[i] * w, l.points[i + 1] * h);
      ctx.stroke();
      break;
    }
    case 'box':
      areaPath(ctx, l, w, h);
      ctx.fillStyle = l.color;
      ctx.fill();
      break;
    case 'pixelate':
      areaPath(ctx, l, w, h);
      ctx.clip();
      ctx.drawImage(pic.pixelated(l.size), 0, 0);
      break;
    case 'blur':
      areaPath(ctx, l, w, h);
      ctx.clip();
      ctx.drawImage(pic.blurred(l.radius), 0, 0);
      break;
    case 'sticker':
      ctx.translate(l.x * w, l.y * h);
      ctx.rotate((l.rotate * Math.PI) / 180);
      ctx.font = `${Math.round(l.size * side)}px ${EMOJI_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(l.emoji, 0, 0);
      break;
  }
  ctx.restore();
}

/** The picture and its layers, on a canvas of the picture's size. */
export function drawCover(target: HTMLCanvasElement, pic: CoverPicture, layers: readonly CoverLayer[]) {
  if (target.width !== pic.w) target.width = pic.w;
  if (target.height !== pic.h) target.height = pic.h;
  const ctx = target.getContext('2d')!;
  ctx.clearRect(0, 0, pic.w, pic.h);
  ctx.drawImage(pic.img, 0, 0, pic.w, pic.h);
  for (const l of layers) drawLayer(ctx, pic, l);
}

/** The covered copy as an image file: WebP (JPEG where the browser can't encode WebP). */
export async function flattenCover(pic: CoverPicture, layers: readonly CoverLayer[]): Promise<Blob> {
  const [c] = canvas(pic.w, pic.h);
  drawCover(c, pic, layers);
  const encode = (type: string) => new Promise<Blob | null>((resolve) => c.toBlob(resolve, type, 0.85));
  const webp = await encode('image/webp');
  if (webp && webp.type === 'image/webp') return webp;
  const jpeg = await encode('image/jpeg');
  if (!jpeg) throw new Error('encode failed');
  return jpeg;
}

// ------------------------------------------------------------------ geometry (fractions of the picture)

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a layer is, roughly: what the editor outlines and hit-tests. */
export function layerBounds(l: CoverLayer, pic: CoverPicture): Box {
  switch (l.kind) {
    case 'brush': {
      const xs = l.points.filter((_, i) => i % 2 === 0);
      const ys = l.points.filter((_, i) => i % 2 === 1);
      const rx = (l.width * pic.side) / 2 / pic.w;
      const ry = (l.width * pic.side) / 2 / pic.h;
      const x = Math.min(...xs) - rx;
      const y = Math.min(...ys) - ry;
      return { x, y, w: Math.max(...xs) + rx - x, h: Math.max(...ys) + ry - y };
    }
    case 'sticker': {
      const rx = (l.size * pic.side) / 2 / pic.w;
      const ry = (l.size * pic.side) / 2 / pic.h;
      return { x: l.x - rx, y: l.y - ry, w: rx * 2, h: ry * 2 };
    }
    default:
      return { x: l.x, y: l.y, w: l.w, h: l.h };
  }
}

/** Whether the spot (fractions) is on the layer; `slack` in picture pixels. */
export function hitsLayer(l: CoverLayer, pic: CoverPicture, x: number, y: number, slack = 6): boolean {
  const px = x * pic.w;
  const py = y * pic.h;
  if (l.kind === 'brush') {
    const r = (l.width * pic.side) / 2 + slack;
    for (let i = 0; i < l.points.length; i += 2) {
      const ax = l.points[i] * pic.w;
      const ay = l.points[i + 1] * pic.h;
      const bx = (l.points[i + 2] ?? l.points[i]) * pic.w;
      const by = (l.points[i + 3] ?? l.points[i + 1]) * pic.h;
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0;
      if ((px - ax - t * (bx - ax)) ** 2 + (py - ay - t * (by - ay)) ** 2 <= r * r) return true;
    }
    return false;
  }
  const b = layerBounds(l, pic);
  if (l.kind !== 'sticker' && l.shape === 'ellipse') {
    const cx = (b.x + b.w / 2) * pic.w;
    const cy = (b.y + b.h / 2) * pic.h;
    const rx = (b.w * pic.w) / 2 + slack;
    const ry = (b.h * pic.h) / 2 + slack;
    return ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1;
  }
  return px >= b.x * pic.w - slack && px <= (b.x + b.w) * pic.w + slack && py >= b.y * pic.h - slack && py <= (b.y + b.h) * pic.h + slack;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** Four decimals: plenty for a picture ≤1600 px, and a small document. */
export const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** The layer moved by dx, dy (fractions), kept on the picture. */
export function moveLayer(l: CoverLayer, dx: number, dy: number): CoverLayer {
  if (l.kind === 'brush') {
    const xs = l.points.filter((_, i) => i % 2 === 0);
    const ys = l.points.filter((_, i) => i % 2 === 1);
    const mx = Math.min(Math.max(dx, -Math.min(...xs)), 1 - Math.max(...xs));
    const my = Math.min(Math.max(dy, -Math.min(...ys)), 1 - Math.max(...ys));
    return { ...l, points: l.points.map((p, i) => r4(clamp01(p + (i % 2 === 0 ? mx : my)))) };
  }
  if (l.kind === 'sticker') return { ...l, x: r4(clamp01(l.x + dx)), y: r4(clamp01(l.y + dy)) };
  return { ...l, x: r4(Math.min(Math.max(0, l.x + dx), 1 - l.w)), y: r4(Math.min(Math.max(0, l.y + dy), 1 - l.h)) };
}

/** The area spanned by two corners (fractions), kept on the picture. */
export function spanArea(ax: number, ay: number, bx: number, by: number): Box {
  const x = clamp01(Math.min(ax, bx));
  const y = clamp01(Math.min(ay, by));
  return { x: r4(x), y: r4(y), w: r4(clamp01(Math.max(ax, bx)) - x), h: r4(clamp01(Math.max(ay, by)) - y) };
}
