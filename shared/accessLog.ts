/**
 * The record of when the superadmin looks at, or changes something for, other people (convex/accessLog.ts;
 * the Access log tab of the dashboard). An action is added here and nowhere else.
 */
export const ACCESS_ACTIONS = {
  dashboard: "Opened the dashboard",
  sessions: "Opened a person’s details",
  aiOn: "Enabled AI",
  aiOff: "Disabled AI",
  readMail: "Read one Gmail message",
  auditMail: "Searched Gmail messages",
  dryRun: "Tried a Gmail check",
} as const;
export type AccessAction = keyof typeof ACCESS_ACTIONS;

/** What the Gmail commands need in writing before they fetch anything. */
export const REASON_MIN = 15;
export const REASON_MAX = 500;
