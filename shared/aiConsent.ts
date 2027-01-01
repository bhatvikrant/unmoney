/**
 * What a person agrees to when they let UnMoney use AI (src/pages/settings/AiSettings.tsx, which shows
 * the text; convex/aiConsent.ts, which keeps the record). Change the version whenever that page comes
 * to describe something more being sent, or sent to someone else: an agreement to an older version no
 * longer counts, so AI stops for everyone until they have read the new text and agreed to it.
 */
export const AI_CONSENT_VERSION = "2027-01-01";

/**
 * Both must be true for AI to work on an account (convex/lib/auth.ts aiAccess).
 * `enabled`: the superadmin enabled AI for it. `agreed`: its owner agreed to the current version.
 */
export type AiAccess = { enabled: boolean; agreed: boolean; agreedAt?: number };

/** Said when AI is asked for and either half is missing. */
export const AI_OFF_MESSAGE = "AI isn't turned on for your account. More › AI says why.";
