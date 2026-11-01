// REST API types shared by client and server. Validation schemas live in
// shared/schemas; these are the response shapes.
import type { QuizDoc } from './schemas/quiz';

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
  | 'self_action'
  | 'conflict'
  | 'unsupported_media'
  | 'too_large'
  | 'quota_exceeded'
  | 'server_error';

export type ApiError = { ok: false; error: ApiErrorCode; issues?: string[] };
export type ApiResult<T> = ({ ok: true } & T) | ApiError;

export type MeResponse = ApiResult<{ user: PublicUser }>;
export type SignupResponse = ApiResult<{ status: UserStatus }>;
export type UsersResponse = ApiResult<{ users: PublicUser[] }>;
export type ResetPasswordResponse = ApiResult<{ tempPassword: string }>;

/** A row in "My quizzes" / the library. */
export interface QuizSummary {
  id: number;
  title: string;
  description: string;
  language: 'en' | 'es';
  ownerId: number;
  ownerName: string;
  questionCount: number;
  /** First question image, used as the card thumbnail. */
  coverImage: string | null;
  updatedAt: number;
}

export interface QuizFull {
  id: number;
  ownerId: number;
  ownerName: string;
  createdAt: number;
  updatedAt: number;
  /** Bumped on every save; sent back with the next save to detect conflicts. */
  revision: number;
  /** Owner or admin. Everyone else gets a read-only view (and can duplicate). */
  canEdit: boolean;
  doc: QuizDoc;
}

export type QuizListResponse = ApiResult<{ quizzes: QuizSummary[] }>;
export type QuizResponse = ApiResult<{ quiz: QuizFull }>;
export type SaveQuizResponse = ApiResult<{ revision: number; updatedAt: number }>;
export type MediaUploadResponse = ApiResult<{ ref: string; bytes: number }>;

/** Header every mutating request must carry (CSRF defence; see PLAN.md §2). */
export const CSRF_HEADER = 'X-DQ';
