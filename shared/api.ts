// REST API types shared by client and server. Validation schemas live in
// shared/schemas; these are the response shapes.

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
  | 'server_error';

export type ApiError = { ok: false; error: ApiErrorCode; issues?: string[] };
export type ApiResult<T> = ({ ok: true } & T) | ApiError;

export type MeResponse = ApiResult<{ user: PublicUser }>;
export type SignupResponse = ApiResult<{ status: UserStatus }>;
export type UsersResponse = ApiResult<{ users: PublicUser[] }>;
export type ResetPasswordResponse = ApiResult<{ tempPassword: string }>;

/** Header every mutating request must carry (CSRF defence; see PLAN.md §2). */
export const CSRF_HEADER = 'X-DQ';
