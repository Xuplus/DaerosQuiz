import { useEffect, useRef, useState } from 'react';
import { REVEAL_EFFECTS, REVEAL_LIMITS, REVEAL_PATTERNS, defaultReveal, type RevealEffect, type RevealSettings } from '../../../shared/questionTypes';
import { HOLDABLE_EFFECTS, revealHolds } from '../../../shared/reveal';
import { useT } from '../i18n';
import { RevealImage } from '../live/Reveal';

export const REVEAL_ICON: Record<RevealEffect, string> = {
  pixelate: '👾',
  zoom: '🔍',
  blocks: '⬛',
  blur: '🌫️',
  spotlight: '🔦',
  tiles: '🧩',
};

/** Effects that start from a spot the author picks on the picture. */
const FOCUSED: RevealEffect[] = ['zoom', 'spotlight'];
/**
 * Zoom runs 1.5–100×, so its slider is logarithmic (equal steps = equal ratios,
 * the low end stays usable), snapped to ½ below 10× and whole numbers above.
 */
const LOG_ZOOM = { min: Math.log(REVEAL_LIMITS.zoom.min), max: Math.log(REVEAL_LIMITS.zoom.max) };
const snapZoom = (z: number) => {
  const n = z < 10 ? Math.round(z * 2) / 2 : Math.round(z);
  return Math.min(REVEAL_LIMITS.zoom.max, Math.max(REVEAL_LIMITS.zoom.min, n));
};
/** The preview plays at most this long, whatever the time limit. */
const PREVIEW_MS = 8000;

/**
 * Picture reveal settings for a question's image, with a preview that plays
 * the effect over the question's time (or can be scrubbed by hand).
 */
export function RevealEditor({
  image,
  reveal,
  timeLimitSec,
  preview = false,
  onChange,
}: {
  image: string;
  reveal: RevealSettings | null | undefined;
  timeLimitSec: number;
  /** Admins-only for now: marked 🧪. */
  preview?: boolean;
  onChange: (r: RevealSettings | null) => void;
}) {
  const t = useT();
  // Turning it off and on again brings back the same settings.
  const last = useRef<RevealSettings | null>(reveal ?? null);
  if (reveal) last.current = reveal;
  // Preview position in seconds of question time.
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const t0 = performance.now() - (at / timeLimitSec) * Math.min(PREVIEW_MS, timeLimitSec * 1000);
    let raf = 0;
    const tick = (now: number) => {
      const k = (now - t0) / Math.min(PREVIEW_MS, timeLimitSec * 1000);
      setAt(Math.min(timeLimitSec, k * timeLimitSec));
      if (k < 1) raf = requestAnimationFrame(tick);
      else setPlaying(false);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // `at` is only where a run starts, not a dependency.
  }, [playing, timeLimitSec]);

  if (!reveal) {
    return (
      <label className="check">
        <input type="checkbox" checked={false} onChange={() => onChange(last.current ?? defaultReveal())} />
        🔍 {t('reveal_toggle')}
        {preview && ' 🧪'}
      </label>
    );
  }

  const set = (patch: Partial<RevealSettings>) => onChange({ ...reveal, ...patch });
  const held = revealHolds(reveal);
  // Held: the level the whole question shows ("Stays at…" instead of "Starts at…").
  const lvl = (key: string) => (held ? `${key}_hold` : key);
  const progress = held ? 0 : Math.min(1, at / (timeLimitSec * reveal.until));
  const focused = FOCUSED.includes(reveal.effect);
  const range = (k: keyof typeof REVEAL_LIMITS, value: number, step: number, scale = 1, onSet?: (n: number) => void) => (
    <input
      type="range"
      min={REVEAL_LIMITS[k].min * scale}
      max={REVEAL_LIMITS[k].max * scale}
      step={step}
      value={value * scale}
      onChange={(e) => (onSet ?? ((n: number) => set({ [k]: n } as Partial<RevealSettings>)))(Number(e.target.value) / scale)}
    />
  );
  const patternSelect = (
    <label>
      {t(reveal.effect === 'tiles' ? 'reveal_pattern_tiles' : 'reveal_pattern')}
      <select value={reveal.pattern} onChange={(e) => set({ pattern: e.target.value as RevealSettings['pattern'] })}>
        {REVEAL_PATTERNS.map((p) => (
          <option key={p} value={p}>
            {t(`reveal_pattern_${p}`)}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <fieldset className="answers reveal-editor">
      <legend>
        <label className="check">
          <input type="checkbox" checked onChange={() => onChange(null)} />
          🔍 {t('reveal_toggle')}
          {preview && ' 🧪'}
        </label>
      </legend>
      <div className="reveal-effects" role="radiogroup" aria-label={t('reveal_effect')}>
        {REVEAL_EFFECTS.map((e) => (
          <button key={e} type="button" role="radio" aria-checked={reveal.effect === e} className={reveal.effect === e ? 'active' : ''} onClick={() => set({ effect: e })}>
            {REVEAL_ICON[e]} {t(`reveal_${e}`)}
          </button>
        ))}
      </div>
      <p className="hint">{t(held ? `reveal_${reveal.effect}_hold_hint` : `reveal_${reveal.effect}_hint`)}</p>
      {HOLDABLE_EFFECTS.includes(reveal.effect) && (
        <label className="check">
          <input type="checkbox" checked={held} onChange={(e) => set({ hold: e.target.checked })} />
          {t('reveal_hold')}
        </label>
      )}

      <div className="field-row">
        {reveal.effect === 'pixelate' && (
          <label>
            {t(lvl('reveal_pixels'), { n: reveal.pixels })}
            {range('pixels', reveal.pixels, 1)}
          </label>
        )}
        {reveal.effect === 'zoom' && (
          <label>
            {t(lvl('reveal_zoom_n'), { n: reveal.zoom })}
            <input
              type="range"
              min={LOG_ZOOM.min}
              max={LOG_ZOOM.max}
              step={0.005}
              value={Math.log(reveal.zoom)}
              onChange={(e) => set({ zoom: snapZoom(Math.exp(Number(e.target.value))) })}
            />
          </label>
        )}
        {reveal.effect === 'blocks' && (
          <>
            <label>
              {t('reveal_grid', { n: reveal.grid })}
              {range('grid', reveal.grid, 1)}
            </label>
            {patternSelect}
          </>
        )}
        {reveal.effect === 'tiles' && (
          <>
            <label>
              {t('reveal_tiles_n', { n: reveal.tiles })}
              {range('tiles', reveal.tiles, 1)}
            </label>
            {!held && patternSelect}
          </>
        )}
        {reveal.effect === 'blur' && (
          <label>
            {t(lvl('reveal_blur_n'), { n: Math.round(reveal.blur * 1000) / 10 })}
            {range('blur', reveal.blur, 0.5, 100)}
          </label>
        )}
        {reveal.effect === 'spotlight' && (
          <label>
            {t(lvl('reveal_radius'), { n: Math.round(reveal.radius * 100) })}
            {range('radius', reveal.radius, 1, 100)}
          </label>
        )}
        {!held && (
          <label>
            {t('reveal_until', { n: Math.round(reveal.until * 100), s: Math.round(reveal.until * timeLimitSec) })}
            {range('until', reveal.until, 5, 100)}
          </label>
        )}
      </div>

      <div className="reveal-editor-preview">
        {focused && <p className="hint">{t(lvl('reveal_focus_hint'))}</p>}
        <RevealImage
          image={image}
          reveal={reveal}
          progress={progress}
          onPick={focused ? (focus) => set({ focus }) : undefined}
          marker={focused ? reveal.focus : null}
        />
        {!held && (
          <div className="reveal-preview">
            <button
              type="button"
              className="small"
              onClick={() => {
                if (!playing && at >= timeLimitSec) setAt(0);
                setPlaying(!playing);
              }}
            >
              {playing ? `⏸ ${t('reveal_pause')}` : `▶ ${t('reveal_play')}`}
            </button>
            <input
              type="range"
              min={0}
              max={timeLimitSec}
              step={0.1}
              value={at}
              aria-label={t('reveal_preview')}
              onChange={(e) => {
                setPlaying(false);
                setAt(Number(e.target.value));
              }}
            />
            <span className="hint">{t('reveal_at', { s: Math.round(at), total: timeLimitSec })}</span>
          </div>
        )}
      </div>
    </fieldset>
  );
}
