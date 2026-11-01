import { z } from 'zod';

// Shared by the signup/login forms and the REST handlers, so the client shows
// the same validation errors the server would return.

export const PASSWORD_MIN = 10;

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const password = z.string().min(PASSWORD_MIN).max(200);
export const displayName = z.string().trim().min(1).max(40);

// The invite code is only needed (and checked) when the sign-up policy is 'invite'.
export const signupSchema = z.object({ email, displayName, password, inviteCode: z.string().trim().max(40).optional() });
export const loginSchema = z.object({ email, password: z.string().min(1).max(200) });
export const changePasswordSchema = z.object({
  current: z.string().min(1).max(200),
  next: password,
});
export const setRoleSchema = z.object({ role: z.enum(['admin', 'host']) });
// Approve (pending → active), disable, or re-enable an account.
export const setStatusSchema = z.object({ status: z.enum(['active', 'disabled']) });

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** Deleting your own account needs your password again. */
export const deleteAccountSchema = z.object({ password: z.string().min(1).max(200) });
