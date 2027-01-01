/**
 * The access log: a row each time the superadmin opens the dashboard or one person's details, changes
 * who may use AI, or runs a command that reads someone's Gmail (shared/accessLog.ts). It holds when,
 * what, whose and why, never what was seen. Rows are only ever added, by the code that gives the access,
 * and go after a year. No function edits one, except that deleting an account takes the person out of
 * theirs (account.ts).
 *
 * It does not see everything: a table opened on the Convex dashboard, or another internal function run
 * from the command line, leaves nothing here.
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { REASON_MAX, REASON_MIN, type AccessAction } from "../shared/accessLog";

const HOUR_MS = 3_600_000;
/** How long an opened dashboard or person can be read before it has to be opened, and logged, again. */
const OPEN_MS = HOUR_MS + 5 * 60_000;
const KEEP_MS = 365 * 24 * HOUR_MS;
const PRUNE_BATCH = 500;

export const logAccess = (ctx: MutationCtx, action: AccessAction, userId?: Id<"users">, reason?: string) =>
  ctx.db.insert("accessLog", { action, ...(userId ? { userId } : {}), ...(reason ? { reason } : {}) });

const lastOf = (ctx: QueryCtx | MutationCtx, action: AccessAction, userId?: Id<"users">) =>
  ctx.db.query("accessLog").withIndex("by_user_action", (q) => q.eq("userId", userId).eq("action", action)).order("desc").first();

/** Opening the dashboard, logged at most once an hour. */
export async function openDashboard(ctx: MutationCtx): Promise<void> {
  const last = await lastOf(ctx, "dashboard");
  if (!last || Date.now() - last._creationTime >= HOUR_MS) await logAccess(ctx, "dashboard");
}

/** The dashboard's queries cannot write the log themselves, so they answer only once the visit is in it. */
export async function requireLogged(ctx: QueryCtx, action: "dashboard" | "sessions", userId?: Id<"users">): Promise<void> {
  const last = await lastOf(ctx, action, userId);
  if (!last || Date.now() - last._creationTime >= OPEN_MS) throw new ConvexError("Reload the dashboard: this visit isn’t in the access log yet");
}

export const logGmailRead = internalMutation({
  args: { action: v.union(v.literal("readMail"), v.literal("auditMail"), v.literal("dryRun")), userId: v.id("users"), reason: v.string() },
  handler: async (ctx, { action, userId, reason }) => {
    const why = reason.trim();
    if (why.length < REASON_MIN || why.length > REASON_MAX) throw new ConvexError(`Say why in the reason, in ${REASON_MIN} to ${REASON_MAX} characters. It is kept in the access log.`);
    if (!(await ctx.db.get(userId))) throw new ConvexError("There is no such user");
    await logAccess(ctx, action, userId, why);
  },
});

/** First thing in every command that reads someone's Gmail. Its row is saved before this returns, so a read is logged even when it then fails. */
export async function logBeforeReading(ctx: ActionCtx, action: "readMail" | "auditMail" | "dryRun", userId: Id<"users">, reason: string): Promise<void> {
  await ctx.runMutation(internal.accessLog.logGmailRead, { action, userId, reason });
}

/** Daily cron: rows older than a year. */
export const prune = internalMutation({
  args: { cutoff: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const cutoff = args.cutoff ?? Date.now() - KEEP_MS;
    const old = await ctx.db.query("accessLog").withIndex("by_creation_time", (q) => q.lt("_creationTime", cutoff)).take(PRUNE_BATCH);
    for (const row of old) await ctx.db.delete(row._id);
    if (old.length === PRUNE_BATCH) await ctx.scheduler.runAfter(0, internal.accessLog.prune, { cutoff });
  },
});
