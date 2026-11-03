// REST API types shared by client and server. Validation schemas live in
// shared/schemas; these are the response shapes.
import type { AwardStyle, ShownAward } from './awards';
import type { FeatureId } from './features';
import type { AnswerSummary, PublicQuestion, QuestionType, Solution } from './questionTypes';
import type { GamePhase } from './protocol';
import type { QuizDoc } from './schemas/quiz';
import type { AppSettings, SignupPolicy } from './schemas/settings';

export type Role = 'admin' | 'host';
export type UserStatus = 'pending' | 'active' | 'disabled';

/** A user as the API exposes it (never includes the password hash). */
export interface PublicUser {
  id: number;
  email: string;
  displayName: string;
  role: Role;
  status: UserStatus;
  mustChangePassword: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}

/**
 * Error codes the API returns as `{ ok: false, error }`. The client maps each
 * to an i18n string (`err_<code>`), so add a translation when adding a code.
 */
export type ApiErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'csrf'
  | 'email_taken'
  | 'bad_credentials'
  | 'account_pending'
  | 'account_disabled'
  | 'must_change_password'
  | 'wrong_password'
  | 'last_admin'
  | 'self_action'
  | 'conflict'
  | 'unsupported_media'
  | 'too_large'
  | 'quota_exceeded'
  | 'signup_closed'
  | 'bad_invite'
  | 'feature_restricted'
  | 'preview_public'
  | 'server_error';

export type ApiError = { ok: false; error: ApiErrorCode; issues?: string[] };
export type ApiResult<T> = ({ ok: true } & T) | ApiError;

export type MeResponse = ApiResult<{ user: PublicUser }>;
export type SignupResponse = ApiResult<{ status: UserStatus }>;
export type UsersResponse = ApiResult<{ users: PublicUser[] }>;
export type ResetPasswordResponse = ApiResult<{ tempPassword: string }>;
/** Public: what the sign-up form should ask for (never the invite code itself). */
/** Public: who may sign up, and how long player names are kept (for the privacy page). */
export type SignupPolicyResponse = ApiResult<{ policy: SignupPolicy; nameRetentionDays: number }>;
export type SettingsResponse = ApiResult<{ settings: AppSettings }>;
/** GET/PUT /admin/awards: every award with its current look. */
export type AwardsResponse = ApiResult<{ awards: AwardStyle[] }>;

/** Public quizzes are in every host's library; private ones only for the owner and admins. */
export type QuizVisibility = 'public' | 'private';

/** A row in "My quizzes" / the library. */
export interface QuizSummary {
  id: number;
  title: string;
  description: string;
  language: 'en' | 'es';
  visibility: QuizVisibility;
  ownerId: number;
  ownerName: string;
  questionCount: number;
  /** First question image, used as the card thumbnail. */
  coverImage: string | null;
  updatedAt: number;
  /** Set on soft-deleted quizzes (only the admin list shows those). */
  deletedAt: number | null;
}

export interface QuizFull {
  id: number;
  ownerId: number;
  ownerName: string;
  visibility: QuizVisibility;
  createdAt: number;
  updatedAt: number;
  /** Bumped on every save; sent back with the next save to detect conflicts. */
  revision: number;
  /** Owner or admin. Everyone else gets a read-only view (and can duplicate). */
  canEdit: boolean;
  doc: QuizDoc;
}

export type QuizListResponse = ApiResult<{ quizzes: QuizSummary[] }>;
/** GET /quizzes/features: the features only admins can use right now (shared/features.ts). */
export type FeaturesResponse = ApiResult<{ adminOnly: FeatureId[] }>;
export type QuizResponse = ApiResult<{ quiz: QuizFull }>;
export type SaveQuizResponse = ApiResult<{ revision: number; updatedAt: number }>;
export type MediaUploadResponse = ApiResult<{ ref: string; bytes: number }>;

/** A game running right now (admin "Live games"). */
export interface LiveGameSummary {
  pin: string;
  title: string;
  quizId: number;
  hostId: number;
  hostName: string;
  phase: GamePhase;
  paused: boolean;
  /** 0-based; -1 in the lobby. */
  questionIndex: number;
  questionCount: number;
  players: number;
  connected: number;
  createdAt: number;
  startedAt: number | null;
  lastActivity: number;
}
export type LiveGamesResponse = ApiResult<{ games: LiveGameSummary[] }>;

export interface AuditEntry {
  id: number;
  at: number;
  action: string;
  actorId: number | null;
  /** Null for system actions (e.g. a sign-up) or a deleted account. */
  actorName: string | null;
  targetType: string | null;
  targetId: number | null;
  /** The target's current name (user, quiz title, game title), if it still exists. */
  targetLabel: string | null;
  detail: Record<string, unknown> | null;
}
/** Newest first; pass `before=<last id>` for the next page. */
export type AuditResponse = ApiResult<{ entries: AuditEntry[]; more: boolean }>;

/** A played game in the reports list. */
export interface GameSummary {
  id: number;
  title: string;
  pin: string;
  quizId: number | null;
  hostId: number | null;
  hostName: string | null;
  startedAt: number | null;
  endedAt: number;
  playerCount: number;
  questionCount: number;
  /** Questions that reached the answer reveal (fewer if the game was ended early). */
  questionsPlayed: number;
}
export type GamesResponse = ApiResult<{ games: GameSummary[] }>;

export interface QuestionReport {
  index: number;
  type: QuestionType;
  prompt: string;
  image: string | null;
  points: number;
  timeLimitSec: number;
  played: boolean;
  /** The question as players saw it (options / items, number input). */
  question: PublicQuestion;
  /** What was right, and how the players answered: shaped by the question type, like a live reveal. */
  solution: Solution;
  summary: AnswerSummary;
  answered: number;
  /** Fully correct answers. */
  correct: number;
  /** Partly correct (multi-select with partial credit). */
  partial: number;
  avgResponseMs: number | null;
  avgPoints: number | null;
  /** Wager questions: bets placed (above 0), all in, won, and the points won minus lost. */
  wager: { bets: number; allIn: number; won: number; net: number } | null;
}

export interface PlayerReport {
  rank: number;
  name: string;
  score: number;
  correctCount: number;
  answered: number;
  avgResponseMs: number | null;
  /** Points won minus lost on bets (null = never bet). */
  wagerNet: number | null;
}

export interface GameReport {
  game: GameSummary;
  questions: QuestionReport[];
  players: PlayerReport[];
  /** Awards given at the end (empty for games before phase 9 or ended early). */
  awards: ShownAward[];
}
export type GameReportResponse = ApiResult<{ report: GameReport }>;

/** Header every mutating request must carry (CSRF defence; see PLAN.md §2). */
export const CSRF_HEADER = 'X-DQ';
