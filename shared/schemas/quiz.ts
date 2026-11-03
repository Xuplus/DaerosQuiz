import { z } from 'zod';
import { questionSchema } from '../questionTypes';

export const MAX_QUESTIONS = 100;

export const quizSettingsSchema = z.object({
  /** 0–1. See shared/scoring.ts. */
  speedWeight: z.number().min(0).max(1),
  /** +10% of a question's points per consecutive correct answer, capped at +50%. */
  streakBonus: z.boolean(),
  /** +25% of a question's points for players below the median score when it opens (from question 2). */
  comebackBonus: z.boolean().default(false),
  /** Seconds the question is shown before options unlock (reading isn't timed). */
  readSeconds: z.number().int().min(0).max(10),
  /** Move on from reveal/leaderboard without the host pressing Next. */
  autoAdvance: z.boolean(),
  /** Shuffle option order per player (colour/shape stay with the option). */
  shuffleOptions: z.boolean(),
  /** Refuse new players once the game has started. */
  lockLobbyOnStart: z.boolean(),
  /** Show the leaderboard after every N questions. */
  leaderboardEvery: z.number().int().min(1).max(10),
});
export type QuizSettings = z.infer<typeof quizSettingsSchema>;

export const DEFAULT_SETTINGS: QuizSettings = {
  speedWeight: 0.5,
  streakBonus: false,
  comebackBonus: false,
  readSeconds: 3,
  autoAdvance: false,
  shuffleOptions: true,
  lockLobbyOnStart: false,
  leaderboardEvery: 1,
};

/**
 * The editable quiz document. Draft-tolerant (empty title/prompt allowed) so
 * autosave never fights the host mid-typing; playability is checked with
 * playIssues() per question.
 */
export const quizDocSchema = z.object({
  title: z.string().trim().max(120),
  description: z.string().trim().max(500),
  language: z.enum(['en', 'es']),
  settings: quizSettingsSchema,
  questions: z
    .array(questionSchema)
    .max(MAX_QUESTIONS)
    .refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length, 'duplicate question ids'),
});
export type QuizDoc = z.infer<typeof quizDocSchema>;

export const saveQuizSchema = z.object({
  doc: quizDocSchema,
  /** Revision the client last saw; a mismatch means another tab/device saved first. */
  revision: z.number().int().min(0),
});

export const quizVisibilitySchema = z.object({ visibility: z.enum(['public', 'private']) });

export const createQuizSchema = z.object({
  title: z.string().trim().max(120).optional(),
  language: z.enum(['en', 'es']).optional(),
});

/** JSON export/import envelope. */
export const EXPORT_FORMAT = 'daerosquiz';
export const quizExportSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(1),
  quiz: quizDocSchema,
});
export type QuizExport = z.infer<typeof quizExportSchema>;
