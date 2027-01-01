/**
 * Delete my account: every document, stored file and sign-in record of the user, removed in
 * scheduled batches so even a large ledger stays within Convex's per-function limits.
 */
import { v } from "convex/values";
import { internalAction, internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireUser } from "./lib/auth";
import { deletePerson, reportServerError } from "./lib/posthog";

const BATCH = 500;

async function deleteFile(ctx: MutationCtx, id: Id<"_storage">) {
  try {
    await ctx.storage.delete(id);
  } catch {
    // already gone
  }
}

type Doc = { _id: string; storageId?: Id<"_storage"> };

/** Each step: up to BATCH of the user's documents, what else to remove with each (`also`), or what to do rather than delete it (`instead`, which must take it out of `take`). */
const STEPS: { name: string; take: (ctx: MutationCtx, userId: Id<"users">) => Promise<Doc[]>; also?: (ctx: MutationCtx, doc: Doc) => Promise<void>; instead?: (ctx: MutationCtx, doc: Doc) => Promise<void> }[] = [
  // photos go with fileOwners below: an entry's photoIds may name someone else's file (a backup
  // restored from another account), so only files this user owns are deleted
  { name: "transactions", take: (ctx, u) => ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "notes", take: (ctx, u) => ctx.db.query("notes").withIndex("by_user_date", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "categories", take: (ctx, u) => ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "syncOps", take: (ctx, u) => ctx.db.query("syncOps").withIndex("by_user_op", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "tombstones", take: (ctx, u) => ctx.db.query("tombstones").withIndex("by_user_rev", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "recapInsights", take: (ctx, u) => ctx.db.query("recapInsights").withIndex("by_user_key", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "gmailSeen", take: (ctx, u) => ctx.db.query("gmailSeen").withIndex("by_user_message", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "pendingImports", take: (ctx, u) => ctx.db.query("pendingImports").withIndex("by_user", (q) => q.eq("userId", u)).take(BATCH),
    also: async (ctx, d) => { if (d.storageId) await deleteFile(ctx, d.storageId); } },
  { name: "fileOwners", take: (ctx, u) => ctx.db.query("fileOwners").withIndex("by_user", (q) => q.eq("userId", u)).take(BATCH),
    also: async (ctx, d) => { if (d.storageId) await deleteFile(ctx, d.storageId); } },
  // "unfuelLinks" is unFuelLinks under its old name: listed until migrations:unFuelLinks has emptied it and the table is gone
  ...(["settings", "accountGroups", "accounts", "repeats", "bookmarks", "budgets", "currencies", "importLinks", "unFuelLinks", "unfuelLinks", "categoryCleanups", "history", "gmailConnections", "gmailMemory", "gmailPending", "drafts", "aiUsage", "syncState"] as const).map((t) => ({
    name: t, take: (ctx: MutationCtx, u: Id<"users">) => ctx.db.query(t).withIndex("by_user", (q) => q.eq("userId", u)).take(BATCH),
  })),
  // that the superadmin looked at something stays on record; whose it was does not, nor the reason, which might name them
  { name: "accessLog", take: (ctx, u) => ctx.db.query("accessLog").withIndex("by_user_action", (q) => q.eq("userId", u)).take(BATCH),
    instead: (ctx, d) => ctx.db.patch(d._id as Id<"accessLog">, { userId: undefined, reason: undefined, accountDeleted: true }) },
  { name: "aiConsents", take: (ctx, u) => ctx.db.query("aiConsents").withIndex("by_user", (q) => q.eq("userId", u)).take(BATCH) },
  // usage counts (convex/usage.ts) and what the superadmin dashboard counted of this user
  { name: "usageSessions", take: (ctx, u) => ctx.db.query("usageSessions").withIndex("by_user_started", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "usageDaily", take: (ctx, u) => ctx.db.query("usageDaily").withIndex("by_user_day", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "usageDevices", take: (ctx, u) => ctx.db.query("usageDevices").withIndex("by_user_device", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "aiDaily", take: (ctx, u) => ctx.db.query("aiDaily").withIndex("by_user_day", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "adminStats", take: (ctx, u) => ctx.db.query("adminStats").withIndex("by_user", (q) => q.eq("userId", u)).take(BATCH) },
  { name: "authAccounts", take: (ctx, u) => ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", u)).take(BATCH),
    also: async (ctx, d) => {
      for (const c of await ctx.db.query("authVerificationCodes").withIndex("accountId", (q) => q.eq("accountId", d._id as Id<"authAccounts">)).collect()) await ctx.db.delete(c._id);
    } },
  { name: "authSessions", take: (ctx, u) => ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", u)).take(BATCH),
    also: async (ctx, d) => {
      for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", d._id as Id<"authSessions">)).collect()) await ctx.db.delete(t._id);
    } },
];

const HOUR_MS = 60 * 60 * 1000;
const FORGET_TRIES = 6;

export const deleteMyAccount = mutation({
  args: { confirm: v.literal("DELETE") },
  handler: async (ctx) => {
    const userId = await requireUser(ctx);
    // the Gmail grant is revoked at Google before its row goes
    const gmail = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (gmail) await ctx.scheduler.runAfter(0, internal.gmail.revokeForUser, { refreshTokenEnc: gmail.refreshTokenEnc, iv: gmail.iv });
    // gone at once: from now every call with this user's token is refused (lib/auth currentUserId)
    await ctx.db.delete(userId);
    await ctx.scheduler.runAfter(0, internal.account.purge, { userId, step: 0 });
    // PostHog deletes only what it has by then: again a day later for what another device still sent
    for (const wait of [HOUR_MS, 25 * HOUR_MS]) await ctx.scheduler.runAfter(wait, internal.account.forgetInPostHog, { userId, tries: 0 });
  },
});

export const purge = internalMutation({
  args: { userId: v.id("users"), step: v.number() },
  handler: async (ctx, { userId, step }) => {
    if (step >= STEPS.length) {
      if (await ctx.db.get(userId)) await ctx.db.delete(userId);
      return;
    }
    const { take, also, instead } = STEPS[step];
    const docs = await take(ctx, userId);
    for (const d of docs) {
      if (instead) { await instead(ctx, d); continue; }
      if (also) await also(ctx, d);
      await ctx.db.delete(d._id as Id<"transactions">);
    }
    await ctx.scheduler.runAfter(0, internal.account.purge, { userId, step: docs.length === BATCH ? step : step + 1 });
  },
});

/** The usage reports of a deleted account, at PostHog. Tried again for over a day when it does not answer. */
export const forgetInPostHog = internalAction({
  args: { userId: v.string(), tries: v.number() },
  handler: async (ctx, { userId, tries }) => {
    try {
      if (!(await deletePerson(userId)) && process.env.POSTHOG_KEY) console.warn("PostHog data of a deleted account was not deleted: POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID are not set");
    } catch (e) {
      if (tries + 1 < FORGET_TRIES) await ctx.scheduler.runAfter(HOUR_MS * 2 ** tries, internal.account.forgetInPostHog, { userId, tries: tries + 1 });
      else { console.error("Gave up deleting a deleted account's PostHog data", userId, e); await reportServerError("account.forgetInPostHog", e); }
    }
  },
});
