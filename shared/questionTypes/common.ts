import { z } from 'zod';
import type { PublicDart } from './dart';
import type { PublicBuzz } from './buzz';
import type { PublicPrice } from './price';
import type { PublicCatch } from './catch';
import type { PublicClock } from './clock';
import type { PublicEcho } from './echo';

// Building blocks shared by every question type. See ./index.ts for the registry.

/** Stable id for questions/options, generated client-side (crypto.randomUUID). */
export const itemId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

/**
 * An uploaded image: `<32 hex>.<ext>`, served at `{BASE}/media/<ref>`. The
 * server picks the name and extension (from the file's magic bytes).
 */
export const MEDIA_EXTS = ['jpg', 'png', 'webp', 'gif'] as const;
export const mediaRef = z.string().regex(/^[a-f0-9]{32}\.(jpg|png|webp|gif)$/);

export const TIME_LIMITS = [5, 10, 20, 30, 45, 60, 90, 120, 180, 240] as const;
export const POINT_PRESETS = [0, 50, 100, 500, 1000, 2000] as const;
export const MAX_OPTIONS = 6;
export const MIN_OPTIONS = 2;
/** Wager hint length (shown instead of the prompt while players bet). */
export const WAGER_HINT_MAX = 60;

const frac = z.number().finite().min(0).max(1);
/** A spot on an image, as 0–1 fractions of its width and height. */
export const pointSchema = z.object({ x: frac, y: frac });
export type Point = z.infer<typeof pointSchema>;

/**
 * Picture reveal: the question's image starts hidden and clears up while the
 * question is open ("who is this?"). One setting per effect, all kept, so
 * switching effects back and forth loses nothing. The maths is in shared/reveal.ts.
 */
export const REVEAL_EFFECTS = ['pixelate', 'zoom', 'blocks', 'blur', 'spotlight', 'tiles'] as const;
export type RevealEffect = (typeof REVEAL_EFFECTS)[number];
/** In which order squares (blocks) are uncovered or tiles (tiles) go back to their place. */
export const REVEAL_PATTERNS = ['random', 'spiral', 'center', 'rows', 'columns', 'diagonal'] as const;
export type RevealPattern = (typeof REVEAL_PATTERNS)[number];
export const REVEAL_LIMITS = {
  until: { min: 0.25, max: 1 },
  pixels: { min: 3, max: 48 },
  zoom: { min: 1.5, max: 100 },
  grid: { min: 3, max: 16 },
  tiles: { min: 2, max: 8 },
  blur: { min: 0.005, max: 0.15 },
  radius: { min: 0.02, max: 0.5 },
} as const;
const within = (k: keyof typeof REVEAL_LIMITS) => z.number().min(REVEAL_LIMITS[k].min).max(REVEAL_LIMITS[k].max);
export const revealSchema = z.object({
  effect: z.enum(REVEAL_EFFECTS),
  /** Share of the answer time after which the picture is fully visible. */
  until: within('until'),
  /** Stay at the starting level the whole question (clear only at the reveal); `until` is then unused. Not on blocks (see `revealHolds`). */
  hold: z.boolean().optional(),
  /** Pixelate: pixels across at the start. */
  pixels: within('pixels').int(),
  /** Zoom: magnification at the start. */
  zoom: within('zoom'),
  /** Zoom and spotlight: the spot they start from. */
  focus: pointSchema,
  /** Blocks: squares across. */
  grid: within('grid').int(),
  /** Tiles: tiles across. */
  tiles: within('tiles').int(),
  pattern: z.enum(REVEAL_PATTERNS),
  /** Blur: radius at the start, as a share of the image width. */
  blur: within('blur'),
  /** Spotlight: circle radius at the start, as a share of the image's longer side. */
  radius: within('radius'),
});
export type RevealSettings = z.infer<typeof revealSchema>;

export const defaultReveal = (): RevealSettings => ({
  effect: 'pixelate',
  until: 0.8,
  pixels: 8,
  zoom: 8,
  focus: { x: 0.5, y: 0.5 },
  grid: 8,
  tiles: 4,
  pattern: 'random',
  blur: 0.06,
  radius: 0.08,
});

/**
 * Image cover: the host paints over part of the picture (a face, a name) with
 * brush strokes, boxes, pixelated or blurred areas and stickers. The browser
 * flattens that into its own image (`image`), and until the reveal players get
 * only that copy: the picture itself never leaves the server early. `layers`
 * are kept so the cover can be edited; `of` is the picture it was drawn on (a
 * cover drawn on another picture doesn't apply). The editor clears `image`
 * whenever the layers change and fills it again once the new copy is uploaded,
 * so a set `image` always matches the layers. Positions are 0–1 fractions of
 * the picture's width / height; sizes are shares of its longer side.
 */
export const COVER_LIMITS = {
  layers: 60,
  /** Brush points over all strokes (each point is two numbers). */
  points: 2000,
  brush: { min: 0.004, max: 0.25 },
  pixels: { min: 0.01, max: 0.2 },
  blur: { min: 0.004, max: 0.1 },
  sticker: { min: 0.03, max: 1 },
} as const;
export const COVER_SHAPES = ['rect', 'ellipse'] as const;
export type CoverShape = (typeof COVER_SHAPES)[number];
const coverSize = (k: 'brush' | 'pixels' | 'blur' | 'sticker') => z.number().min(COVER_LIMITS[k].min).max(COVER_LIMITS[k].max);
const coverColor = z.string().regex(/^#[0-9a-f]{6}$/i);
/** A rectangle (or the ellipse inside it): top-left corner and size. */
const coverArea = { shape: z.enum(COVER_SHAPES), x: frac, y: frac, w: frac, h: frac };
export const coverLayerSchema = z.discriminatedUnion('kind', [
  /** A freehand stroke: `points` is x, y, x, y… */
  z.object({ kind: z.literal('brush'), color: coverColor, width: coverSize('brush'), points: z.array(frac).min(2).max(COVER_LIMITS.points * 2) }),
  z.object({ kind: z.literal('box'), ...coverArea, color: coverColor }),
  /** `size`: one big pixel's side. */
  z.object({ kind: z.literal('pixelate'), ...coverArea, size: coverSize('pixels') }),
  z.object({ kind: z.literal('blur'), ...coverArea, radius: coverSize('blur') }),
  /** An emoji centred on x, y; `size` is its height, `rotate` in degrees. */
  z.object({ kind: z.literal('sticker'), emoji: z.string().min(1).max(16), x: frac, y: frac, size: coverSize('sticker'), rotate: z.number().min(-180).max(180) }),
]);
export type CoverLayer = z.infer<typeof coverLayerSchema>;
export type CoverArea = Extract<CoverLayer, { shape: CoverShape }>;
export const coverSchema = z.object({
  image: mediaRef.nullable(),
  of: mediaRef.nullable(),
  layers: z
    .array(coverLayerSchema)
    .max(COVER_LIMITS.layers)
    .refine((ls) => ls.every((l) => l.kind !== 'brush' || l.points.length % 2 === 0), 'odd brush points')
    .refine((ls) => ls.reduce((n, l) => n + (l.kind === 'brush' ? l.points.length / 2 : 0), 0) <= COVER_LIMITS.points, 'too many brush points'),
});
export type Cover = z.infer<typeof coverSchema>;

/**
 * Fields every question has. The schema is the *draft* shape — what autosave
 * accepts while the host is still typing (empty prompt, no correct answer…).
 * Whether a question is ready to play is checked separately by `playIssues`.
 */
export const baseFields = {
  id: itemId,
  prompt: z.string().max(300),
  image: mediaRef.nullable(),
  timeLimitSec: z.number().int().min(5).max(240),
  /** 0 = unscored warm-up question. */
  points: z.number().int().min(0).max(2000),
  speedBonus: z.boolean(),
  /** The speed bonus goes down in steps: 10 % less each second, down to half (instead of evenly over the time limit). */
  speedSteps: z.boolean().optional(),
  /** The game within the quiz it belongs to (an id in `settings.games`). */
  game: itemId.optional(),
  /** Optional note shown at reveal. */
  explanation: z.string().max(300),
  /** Wager question: players bet part of their score before it opens. Optional (older questions lack it). */
  wager: z.boolean().optional(),
  /** Shown while players bet, instead of the prompt (e.g. "History"). */
  hint: z.string().max(WAGER_HINT_MAX).optional(),
  /** Picture reveal (needs an image; ignored by types whose image is the answer area). */
  reveal: revealSchema.nullable().optional(),
  /** Image cover (needs an image; ignored by types whose image is the answer area). Replaces the picture reveal when both are set. */
  cover: coverSchema.nullable().optional(),
};

/** A wager only makes sense when the question is worth points. */
export const isWager = (q: { wager?: boolean; points: number }) => q.wager === true && q.points > 0;

export const optionSchema = z.object({
  id: itemId,
  text: z.string().max(120),
  image: mediaRef.nullable(),
  correct: z.boolean(),
});
export type Option = z.infer<typeof optionSchema>;

export const optionsSchema = z.array(optionSchema).min(MIN_OPTIONS).max(MAX_OPTIONS);

/** A choice, or an item to put in order, as players see it. */
export interface PublicOption {
  id: string;
  text: string;
  image: string | null;
}

/** How a number question takes its answer (public: nothing here gives the answer away). */
export interface PublicNumberInput {
  unit: string;
  /** Decimal places a player may type (0 = whole numbers). */
  decimals: number;
  /** A slider between these instead of the keypad. */
  slider: { min: number; max: number } | null;
}

/**
 * What players see of a question: never which answer is right. `options` is
 * absent for types with fixed answers (true/false) and for numbers; for Order
 * it holds the items, scrambled. Answers (`options`, `match`) are hidden during the intro.
 */
export interface PublicQuestion {
  type: string;
  prompt: string;
  image: string | null;
  timeLimitSec: number;
  points: number;
  options?: PublicOption[];
  number?: PublicNumberInput;
  /** Match pairs: both columns, each scrambled on its own. */
  match?: { left: PublicOption[]; right: PublicOption[] };
  /** Pin on image: the image's width / height (the image is the question's own). */
  pin?: { aspect: number };
  /** Coin catch: the game's settings (it's played from `PublicGameState.playSeed`). */
  catch?: PublicCatch;
  /** Stop the clock: the target and how long the clock stays visible. */
  clock?: PublicClock;
  /** Echo: the game's settings (the sequence comes from `PublicGameState.playSeed`). */
  echo?: PublicEcho;
  /** Buzz in: how a turn is answered (options are absent when the host judges). */
  buzz?: PublicBuzz;
  /** Poisonous dart, in a live game: the step being played (absent: the options are). */
  dart?: PublicDart;
  /** The price is right: how far the counter climbs. */
  price?: PublicPrice;
  /**
   * Picture reveal: how the image clears up. Every screen (phones included)
   * gets the picture and draws the effect over it (LiveReveal).
   */
  reveal?: RevealSettings;
  /**
   * Image cover: the covered copy of the picture. Until the reveal `image` is
   * this copy too (the picture itself stays on the server); at the reveal
   * `image` is the picture and screens wipe the cover off it.
   */
  cover?: string;
}

export function publicBase(q: { type: string; prompt: string; image: string | null; timeLimitSec: number; points: number }): PublicQuestion {
  return { type: q.type, prompt: q.prompt, image: q.image, timeLimitSec: q.timeLimitSec, points: q.points };
}

export const publicOptions = (options: { id: string; text: string; image: string | null }[]): PublicOption[] => options.map(({ id, text, image }) => ({ id, text, image }));

/** Why a question can't be played yet. `option` is a 0-based option (or item) index. */
export interface PlayIssue {
  code:
    | 'no_prompt'
    | 'empty_option'
    | 'need_one_correct'
    | 'need_correct'
    | 'empty_item'
    | 'need_number'
    | 'bad_distance'
    | 'bad_slider'
    | 'number_out_of_range'
    | 'empty_left'
    | 'empty_right'
    | 'need_image'
    | 'need_target'
    | 'bad_game_time'
    | 'bad_goal'
    | 'bad_shown'
    | 'bad_clock_time'
    | 'bad_echo_time'
    | 'bad_price_max'
    | 'need_answer_text'
    | 'cover_empty'
    | 'cover_unsaved';
  option?: number;
}

/** One player's answer, as a type's `summarize` gets it. */
export interface AnswerEntry<A> {
  name: string;
  answer: A;
  fraction: number;
  responseMs: number;
  /** What points are worth for this player, in % (live games with a position bonus). */
  pct?: number;
}

/** Labels a type may need to put an answer into words (CSV exports). */
export interface AnswerLabels {
  trueLabel: string;
  falseLabel: string;
}

/** A random number generator in [0, 1) that always gives the same numbers for the same seed. */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    // mulberry32
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic shuffle: the same seed always gives the same order. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const rand = seededRandom(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function commonIssues(q: { prompt: string; image: string | null }): PlayIssue[] {
  return q.prompt.trim() || q.image ? [] : [{ code: 'no_prompt' }];
}

export function emptyOptionIssues(options: { text: string; image: string | null }[], code: 'empty_option' | 'empty_item' | 'empty_left' | 'empty_right' = 'empty_option'): PlayIssue[] {
  return options.flatMap((o, i) => (o.text.trim() || o.image ? [] : [{ code, option: i }]));
}
