import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { COVER_LIMITS, COVER_SHAPES, type Cover, type CoverLayer, type CoverShape } from '../../../shared/questionTypes';
import { drawCover, flattenCover, hitsLayer, layerBounds, loadCoverPicture, moveLayer, r4, spanArea, type Box, type CoverPicture } from '../cover/draw';
import { useT } from '../i18n';
import { mediaUrl, uploadBlob } from '../media';

// Image cover editor: the host paints over part of the question's picture.
// Every change clears the covered copy (`cover.image`); once the host stops
// for a moment the copy is flattened here and uploaded, and only then is the
// question playable again (`cover_unsaved` until then).

type Tool = 'move' | 'brush' | 'box' | 'pixelate' | 'blur' | 'sticker';
const TOOLS: Tool[] = ['box', 'brush', 'pixelate', 'blur', 'sticker', 'move'];
const TOOL_ICON: Record<Tool, string> = { move: '✋', brush: '🖌️', box: '⬛', pixelate: '👾', blur: '🌫️', sticker: '😎' };
const SHAPE_ICON: Record<CoverShape, string> = { rect: '▬', ellipse: '⬬' };
export const COVER_STICKERS = ['🙈', '😎', '🥸', '🤐', '😷', '🎭', '❓', '⭐', '❤️', '🔥', '👻', '🤖', '🐱', '🐶', '🍕', '💩'];
const COLORS = ['#000000', '#ffffff', '#e53935', '#fdd835', '#1e88e5', '#43a047', '#ec407a', '#8e24aa'];
/** Upload the copy once the host has stopped changing the cover for this long. */
const SAVE_AFTER_MS = 1200;
const UNDO_MAX = 50;
/** A tap with an area tool makes a square this big (share of the longer side). */
const TAP_SQUARE = 0.2;
/** How close (CSS px) to the corner handle a press resizes instead of moving. */
const HANDLE_PX = 18;

/** What new layers look like (and what the options show when nothing is selected). */
interface Style {
  color: string;
  width: number;
  shape: CoverShape;
  pixels: number;
  blur: number;
  emoji: string;
  size: number;
  rotate: number;
}
const DEFAULT_STYLE: Style = { color: '#000000', width: 0.04, shape: 'ellipse', pixels: 0.04, blur: 0.03, emoji: '🙈', size: 0.25, rotate: 0 };

function styleOf(l: CoverLayer): Partial<Style> {
  switch (l.kind) {
    case 'brush':
      return { color: l.color, width: l.width };
    case 'box':
      return { color: l.color, shape: l.shape };
    case 'pixelate':
      return { shape: l.shape, pixels: l.size };
    case 'blur':
      return { shape: l.shape, blur: l.radius };
    case 'sticker':
      return { emoji: l.emoji, size: l.size, rotate: l.rotate };
  }
}

/** The layer with the style options that apply to it changed. */
function restyle(l: CoverLayer, s: Partial<Style>): CoverLayer {
  switch (l.kind) {
    case 'brush':
      return { ...l, color: s.color ?? l.color, width: s.width ?? l.width };
    case 'box':
      return { ...l, color: s.color ?? l.color, shape: s.shape ?? l.shape };
    case 'pixelate':
      return { ...l, shape: s.shape ?? l.shape, size: s.pixels ?? l.size };
    case 'blur':
      return { ...l, shape: s.shape ?? l.shape, radius: s.blur ?? l.radius };
    case 'sticker':
      return { ...l, emoji: s.emoji ?? l.emoji, size: s.size ?? l.size, rotate: s.rotate ?? l.rotate };
  }
}

function areaLayer(tool: Tool, b: Box, s: Style): CoverLayer {
  const area = { shape: s.shape, ...b };
  if (tool === 'pixelate') return { kind: 'pixelate', ...area, size: s.pixels };
  if (tool === 'blur') return { kind: 'blur', ...area, radius: s.blur };
  return { kind: 'box', ...area, color: s.color };
}

const brushPoints = (layers: readonly CoverLayer[]) => layers.reduce((n, l) => n + (l.kind === 'brush' ? l.points.length / 2 : 0), 0);
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

type Gesture =
  | { kind: 'brush'; points: number[] }
  | { kind: 'area'; ax: number; ay: number; moved: boolean }
  | { kind: 'move'; index: number; x0: number; y0: number; base: CoverLayer }
  | { kind: 'resize'; index: number; base: CoverLayer };

/** The cover setting for a question's picture: a checkbox, and the painter once it's on. */
export function CoverEditor({
  image,
  cover,
  preview = false,
  onChange,
}: {
  image: string;
  cover: Cover | null | undefined;
  /** Admins-only for now: marked 🧪. */
  preview?: boolean;
  onChange: (c: Cover | null) => void;
}) {
  const t = useT();
  // Turning it off and on again brings back the same layers.
  const last = useRef<CoverLayer[]>(cover?.layers ?? []);
  if (cover) last.current = cover.layers;
  const toggle = (on: boolean) => (
    <label className="check">
      <input type="checkbox" checked={on} onChange={() => onChange(on ? null : { image: null, of: image, layers: last.current })} />
      🙈 {t('cover_toggle')}
      {preview && ' 🧪'}
    </label>
  );
  if (!cover) return toggle(false);
  return (
    <fieldset className="answers cover-editor">
      <legend>{toggle(true)}</legend>
      <CoverPainter image={image} cover={cover} onChange={onChange} />
    </fieldset>
  );
}

function CoverPainter({ image, cover, onChange }: { image: string; cover: Cover; onChange: (c: Cover) => void }) {
  const t = useT();
  const [pic, setPic] = useState<CoverPicture | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [tool, setTool] = useState<Tool>('box');
  const [style, setStyle] = useState<Style>(DEFAULT_STYLE);
  const [sel, setSel] = useState<number | null>(null);
  /** The layers while a gesture is under way (committed when it ends). */
  const [draft, setDraft] = useState<CoverLayer[] | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const gesture = useRef<Gesture | null>(null);
  const undo = useRef<CoverLayer[][]>([]);
  /** Repeated changes of one option (a slider being dragged) make one undo step. */
  const coalesce = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ cover, image, onChange, mounted: true });
  latest.current = { cover, image, onChange, mounted: true };
  useEffect(
    () => () => {
      latest.current.mounted = false;
    },
    [],
  );

  useEffect(() => {
    let live = true;
    setPic(null);
    setLoadError(false);
    loadCoverPicture(image, mediaUrl(image)).then(
      (p) => live && setPic(p),
      () => live && setLoadError(true),
    );
    return () => {
      live = false;
    };
  }, [image]);

  const layers = cover.layers;
  const shown = draft ?? layers;
  useEffect(() => {
    if (pic && canvasRef.current) drawCover(canvasRef.current, pic, shown);
  }, [pic, shown]);

  // Flatten and upload the copy once the host pauses.
  const ready = cover.image !== null && cover.of === image;
  const key = JSON.stringify(layers);
  useEffect(() => {
    if (ready || !pic || pic.src !== image || !layers.length) return;
    setSaveError(null);
    const h = setTimeout(async () => {
      let r: Awaited<ReturnType<typeof uploadBlob>>;
      try {
        r = await uploadBlob(await flattenCover(pic, layers));
      } catch {
        r = { ok: false, error: 'unsupported_media' };
      }
      const now = latest.current;
      if (!now.mounted) return;
      if (!r.ok) return setSaveError(r.error);
      // Changed meanwhile: the next upload has it.
      if (now.image !== image || JSON.stringify(now.cover.layers) !== key) return;
      now.onChange({ ...now.cover, image: r.ref, of: image });
    }, SAVE_AFTER_MS);
    return () => clearTimeout(h);
  }, [ready, pic, image, key]);

  function commit(next: CoverLayer[], coalesceKey: string | null = null) {
    if (coalesceKey === null || coalesceKey !== coalesce.current) {
      undo.current = [...undo.current.slice(-(UNDO_MAX - 1)), layers];
      setUndoCount(undo.current.length);
    }
    coalesce.current = coalesceKey;
    onChange({ ...cover, image: null, of: image, layers: next });
  }
  const undoLast = () => {
    const prev = undo.current.pop();
    setUndoCount(undo.current.length);
    if (!prev) return;
    coalesce.current = null;
    setSel(null);
    onChange({ ...cover, image: null, of: image, layers: prev });
  };
  const remove = (i: number) => {
    commit(layers.filter((_, j) => j !== i));
    setSel(null);
  };

  const selected = sel !== null && sel < shown.length ? shown[sel] : null;
  const full = layers.length >= COVER_LIMITS.layers;
  // The options show the selected layer's style, or what the next layer will look like.
  const view: Style = selected ? { ...style, ...styleOf(selected) } : style;
  const kind = selected?.kind ?? (tool === 'move' ? null : tool);
  const setOpt = (patch: Partial<Style>) => {
    setStyle((s) => ({ ...s, ...patch }));
    if (selected && sel !== null) commit(layers.map((l, i) => (i === sel ? restyle(l, patch) : l)), `${sel}:${Object.keys(patch)[0]}`);
  };

  const at = (e: PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1), r };
  };

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!pic || e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.parentElement?.focus();
    const { x, y, r } = at(e);
    coalesce.current = null;
    if (tool === 'move') {
      if (selected && sel !== null && selected.kind !== 'brush') {
        const b = layerBounds(selected, pic);
        if (Math.hypot(x * r.width - (b.x + b.w) * r.width, y * r.height - (b.y + b.h) * r.height) <= HANDLE_PX) {
          gesture.current = { kind: 'resize', index: sel, base: selected };
          return;
        }
      }
      const slack = (8 * pic.w) / r.width;
      let hit: number | null = null;
      for (let i = layers.length - 1; i >= 0 && hit === null; i--) if (hitsLayer(layers[i], pic, x, y, slack)) hit = i;
      setSel(hit);
      if (hit !== null) gesture.current = { kind: 'move', index: hit, x0: x, y0: y, base: layers[hit] };
      return;
    }
    setSel(null);
    if (full) return;
    if (tool === 'sticker') {
      commit([...layers, { kind: 'sticker', emoji: style.emoji, x: r4(x), y: r4(y), size: style.size, rotate: style.rotate }]);
      setSel(layers.length);
    } else if (tool === 'brush') {
      if (brushPoints(layers) >= COVER_LIMITS.points) return;
      const points = [r4(x), r4(y)];
      gesture.current = { kind: 'brush', points };
      setDraft([...layers, { kind: 'brush', color: style.color, width: style.width, points }]);
    } else {
      gesture.current = { kind: 'area', ax: x, ay: y, moved: false };
    }
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || !pic) return;
    const { x, y, r } = at(e);
    if (g.kind === 'brush') {
      const n = g.points.length;
      const step = Math.max(2, style.width * pic.side * 0.2);
      if (Math.hypot((x - g.points[n - 2]) * pic.w, (y - g.points[n - 1]) * pic.h) < step) return;
      if (brushPoints(layers) + n / 2 >= COVER_LIMITS.points) return;
      g.points = [...g.points, r4(x), r4(y)];
      setDraft([...layers, { kind: 'brush', color: style.color, width: style.width, points: g.points }]);
    } else if (g.kind === 'area') {
      if (!g.moved && Math.hypot((x - g.ax) * r.width, (y - g.ay) * r.height) < 5) return;
      g.moved = true;
      setDraft([...layers, areaLayer(tool, spanArea(g.ax, g.ay, x, y), style)]);
    } else if (g.kind === 'move') {
      const next = moveLayer(g.base, x - g.x0, y - g.y0);
      setDraft(layers.map((l, i) => (i === g.index ? next : l)));
    } else {
      const b = g.base;
      let next: CoverLayer;
      if (b.kind === 'sticker') {
        const size = (2 * Math.max(Math.abs(x - b.x) * pic.w, Math.abs(y - b.y) * pic.h)) / pic.side;
        next = { ...b, size: r4(clamp(size, COVER_LIMITS.sticker.min, COVER_LIMITS.sticker.max)) };
      } else if (b.kind !== 'brush') {
        next = { ...b, w: r4(clamp(x - b.x, 0.01, 1 - b.x)), h: r4(clamp(y - b.y, 0.01, 1 - b.y)) };
      } else return;
      setDraft(layers.map((l, i) => (i === g.index ? next : l)));
    }
  }

  function up() {
    const g = gesture.current;
    gesture.current = null;
    if (!g || !pic) return setDraft(null);
    if (g.kind === 'brush') {
      commit([...layers, { kind: 'brush', color: style.color, width: style.width, points: g.points }]);
    } else if (g.kind === 'area') {
      let b: Box;
      if (draft && g.moved) {
        b = layerBounds(draft[draft.length - 1], pic);
      } else {
        // A tap: a square around the spot.
        const w = Math.min(1, (TAP_SQUARE * pic.side) / pic.w);
        const h = Math.min(1, (TAP_SQUARE * pic.side) / pic.h);
        b = { x: r4(clamp(g.ax - w / 2, 0, 1 - w)), y: r4(clamp(g.ay - h / 2, 0, 1 - h)), w: r4(w), h: r4(h) };
      }
      if (b.w >= 0.01 && b.h >= 0.01) {
        commit([...layers, areaLayer(tool, b, style)]);
        setSel(layers.length);
      }
    } else if (draft) {
      commit(draft);
    }
    setDraft(null);
  }

  function cancel() {
    gesture.current = null;
    setDraft(null);
  }

  function key_(e: KeyboardEvent) {
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel !== null && !gesture.current) {
      e.preventDefault();
      remove(sel);
    } else if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      undoLast();
    } else if (e.key === 'Escape') {
      setSel(null);
    }
  }

  const bounds = selected && pic ? layerBounds(selected, pic) : null;
  const pct = (n: number) => Math.round(n * 1000) / 10;
  const range = (k: 'width' | 'pixels' | 'blur' | 'size', limit: { min: number; max: number }, label: string) => (
    <label>
      {t(label, { n: pct(view[k]) })}
      <input type="range" min={limit.min * 100} max={limit.max * 100} step={0.1} value={view[k] * 100} onChange={(e) => setOpt({ [k]: r4(Number(e.target.value) / 100) })} />
    </label>
  );
  const colors = (
    <div className="cover-colors" role="radiogroup" aria-label={t('cover_color')}>
      {COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={view.color === c} aria-label={c} className={view.color === c ? 'active' : ''} style={{ background: c }} onClick={() => setOpt({ color: c })} />
      ))}
      <input type="color" aria-label={t('cover_color')} value={view.color} onChange={(e) => setOpt({ color: e.target.value })} />
    </div>
  );
  const shapes = (
    <div className="cover-shapes" role="radiogroup" aria-label={t('cover_shape')}>
      {COVER_SHAPES.map((s) => (
        <button key={s} type="button" role="radio" aria-checked={view.shape === s} className={view.shape === s ? 'active' : ''} onClick={() => setOpt({ shape: s })}>
          {SHAPE_ICON[s]} {t(`cover_shape_${s}`)}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <p className="hint">{t('cover_hint')}</p>
      <div className="cover-tools" role="radiogroup" aria-label={t('cover_tools')}>
        {TOOLS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={tool === k}
            className={tool === k ? 'active' : ''}
            onClick={() => {
              setTool(k);
              if (k !== 'move') setSel(null);
            }}
          >
            {TOOL_ICON[k]} {t(`cover_tool_${k}`)}
          </button>
        ))}
      </div>

      <p className="hint">{full ? t('cover_full') : t(selected ? 'cover_hint_selected' : `cover_hint_${tool}`)}</p>

      <div className="cover-stage" tabIndex={0} onKeyDown={key_} aria-label={t('cover_stage')}>
        {!pic && <p className="hint">{loadError ? t('cover_load_error') : '…'}</p>}
        <div
          className={`cover-canvas tool-${tool}`}
          style={{ '--aspect': pic ? pic.w / pic.h : 1.5, display: pic ? undefined : 'none' } as CSSProperties}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={cancel}
        >
          <canvas ref={canvasRef} />
          {bounds && (
            <div className="cover-sel" style={{ left: `${bounds.x * 100}%`, top: `${bounds.y * 100}%`, width: `${bounds.w * 100}%`, height: `${bounds.h * 100}%` }}>
              {selected?.kind !== 'brush' && tool === 'move' && <span className="cover-handle" />}
            </div>
          )}
        </div>
      </div>

      <div className="cover-actions">
        <button type="button" className="small" disabled={!undoCount} onClick={undoLast}>
          ↶ {t('cover_undo')}
        </button>
        <button type="button" className="small" disabled={sel === null} onClick={() => sel !== null && remove(sel)}>
          🗑 {t('cover_delete')}
        </button>
        <button
          type="button"
          className="small"
          disabled={!layers.length}
          onClick={() => {
            commit([]);
            setSel(null);
          }}
        >
          {t('cover_clear')}
        </button>
        <span className="hint cover-status">
          {!layers.length ? t('cover_empty') : saveError ? `⚠ ${t(`err_${saveError}`)}` : ready ? `✓ ${t('cover_saved')}` : t('cover_saving')}
        </span>
      </div>

      {/* Below the picture, so the picture doesn't jump as the options change with the tool. */}
      <div className="cover-options">
        {(kind === 'brush' || kind === 'box') && colors}
        {(kind === 'box' || kind === 'pixelate' || kind === 'blur') && shapes}
        {kind === 'sticker' && (
          <div className="cover-stickers" role="radiogroup" aria-label={t('cover_tool_sticker')}>
            {COVER_STICKERS.map((s) => (
              <button key={s} type="button" role="radio" aria-checked={view.emoji === s} className={view.emoji === s ? 'active' : ''} onClick={() => setOpt({ emoji: s })}>
                {s}
              </button>
            ))}
          </div>
        )}
        <div className="field-row">
          {kind === 'brush' && range('width', COVER_LIMITS.brush, 'cover_width')}
          {kind === 'pixelate' && range('pixels', COVER_LIMITS.pixels, 'cover_pixels')}
          {kind === 'blur' && range('blur', COVER_LIMITS.blur, 'cover_blur')}
          {kind === 'sticker' && range('size', COVER_LIMITS.sticker, 'cover_size')}
          {kind === 'sticker' && (
            <label>
              {t('cover_rotate', { n: view.rotate })}
              <input type="range" min={-180} max={180} step={5} value={view.rotate} onChange={(e) => setOpt({ rotate: Number(e.target.value) })} />
            </label>
          )}
        </div>
      </div>
    </>
  );
}
