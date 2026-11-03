import { z } from 'zod';
import { FEATURE_ACCESS } from '../features';

// Site-wide settings an admin changes from the Settings page. Stored per key
// in app_settings; any key never saved falls back to its default here.

/** Hard cap on players per game, whatever the setting (the load test covers 200). */
export const PLAYER_CAP = 200;
export const INVITE_CODE_MIN = 6;

/**
 * approval: anyone can sign up; an admin approves each account.
 * invite: signing up needs the invite code, and the account is active at once.
 * closed: no new sign-ups.
 */
export const SIGNUP_POLICIES = ['approval', 'invite', 'closed'] as const;
export type SignupPolicy = (typeof SIGNUP_POLICIES)[number];

export const appSettingsSchema = z
  .object({
    signupPolicy: z.enum(SIGNUP_POLICIES),
    inviteCode: z.string().trim().max(40),
    maxPlayersPerGame: z.int().min(2).max(PLAYER_CAP),
    maxGamesPerHost: z.int().min(1).max(20),
    /** Player names in past games are forgotten after this many days; 0 = keep them. */
    nameRetentionDays: z.int().min(0).max(3650),
    /** Who can use each feature (shared/features.ts); a feature not listed gets its default. */
    featureAccess: z.record(z.string().max(40), z.enum(FEATURE_ACCESS)),
  })
  .refine((s) => s.signupPolicy !== 'invite' || s.inviteCode.length >= INVITE_CODE_MIN, { path: ['inviteCode'] });

export type AppSettings = z.infer<typeof appSettingsSchema>;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  signupPolicy: 'approval',
  inviteCode: '',
  maxPlayersPerGame: PLAYER_CAP,
  maxGamesPerHost: 3,
  nameRetentionDays: 90,
  featureAccess: {},
};

export const transferQuizSchema = z.object({ ownerId: z.int().positive() });
