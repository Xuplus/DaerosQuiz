import { z } from 'zod';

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
export const POINT_PRESETS = [0, 500, 1000, 2000] as const;
export const MAX_OPTIONS = 6;
export const MIN_OPTIONS = 2;
/** Wager hint length (shown instead of the prompt while players bet). */
export const WAGER_HINT_MAX = 60;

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
  /** Optional note shown at reveal. */
  explanation: z.string().max(300),
  /** Wager question: players bet part of their score before it opens. Optional (older questions lack it). */
  wager: z.boolean().optional(),
  /** Shown while players bet, instead of the prompt (e.g. "History"). */
  hint: z.string().max(WAGER_HINT_MAX).optional(),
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

/**
 * What players see of a question: never which answer is right. `options` is
 * absent for types with fixed answers (true/false).
 */
export interface PublicQuestion {
  type: string;
  prompt: string;
  image: string | null;
  timeLimitSec: number;
  points: number;
  options?: { id: string; text: string; image: string | null }[];
}

export function publicBase(q: { type: string; prompt: string; image: string | null; timeLimitSec: number; points: number }): PublicQuestion {
  return { type: q.type, prompt: q.prompt, image: q.image, timeLimitSec: q.timeLimitSec, points: q.points };
}

export const publicOptions = (options: Option[]) => options.map(({ id, text, image }) => ({ id, text, image }));

/** Why a question can't be played yet. `option` is a 0-based option index. */
export interface PlayIssue {
  code: 'no_prompt' | 'empty_option' | 'need_one_correct' | 'need_correct';
  option?: number;
}

export function commonIssues(q: { prompt: string; image: string | null }): PlayIssue[] {
  return q.prompt.trim() || q.image ? [] : [{ code: 'no_prompt' }];
}

export function emptyOptionIssues(options: Option[]): PlayIssue[] {
  return options.flatMap((o, i) => (o.text.trim() || o.image ? [] : [{ code: 'empty_option' as const, option: i }]));
}
