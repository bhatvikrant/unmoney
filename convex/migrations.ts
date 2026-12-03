/**
 * One-off data migrations. Run on a deployment with e.g. `npx convex run migrations:accountKinds`.
 * Each is safe to run more than once.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { patchSynced } from "./lib/changes";
import { arrivalTime } from "../shared/gmail/mail";

const BATCH = 200;

/**
 * Payment methods used to take their type from their group. Copies each group's kind onto every
 * account in it that has no kind yet (an account without a group, or whose group has no kind,
 * becomes "other"), a batch at a time, rescheduling itself until every account is done. The app
 * does the same for the signed-in user on load (the "accounts.adoptKinds" op), so this only
 * speeds things up for people who have not opened it since.
 */
export const accountKinds = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), updated: v.optional(v.number()) },
  handler: async (ctx, { cursor, updated = 0 }): Promise<number> => {
    const page = await ctx.db.query("accounts").paginate({ cursor: cursor ?? null, numItems: BATCH });
    const groups = new Map<Id<"accountGroups">, Doc<"accountGroups"> | null>();
    for (const a of page.page) {
      if (a.kind) continue;
      let group: Doc<"accountGroups"> | null = null;
      if (a.groupId) {
        if (!groups.has(a.groupId)) groups.set(a.groupId, await ctx.db.get(a.groupId));
        group = groups.get(a.groupId) ?? null;
      }
      await patchSynced(ctx, a.userId, a._id, { kind: group?.kind ?? "other" });
      updated++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.migrations.accountKinds, { cursor: page.continueCursor, updated });
    else console.log(`migrations:accountKinds done, ${updated} accounts updated`);
    return updated;
  },
});

/**
 * The unfuelLinks table was renamed unFuelLinks. Copies each link to the new table and deletes the
 * old row, a batch at a time, rescheduling itself until the old table is empty. Until it has run, a
 * link made before the rename shows as off here and answers UnFuel "no longer works"; UnFuel keeps
 * the fill-up and its button to send it again. A user who made a new link in between keeps that
 * one: one link per user, and the newer turned the older off.
 */
export const unFuelLinks = internalMutation({
  args: { moved: v.optional(v.number()) },
  handler: async (ctx, { moved = 0 }): Promise<number> => {
    const old = await ctx.db.query("unfuelLinks").take(BATCH);
    for (const { _id, _creationTime, ...link } of old) {
      const newer = await ctx.db.query("unFuelLinks").withIndex("by_user", (q) => q.eq("userId", link.userId)).first();
      if (!newer) { await ctx.db.insert("unFuelLinks", link); moved++; }
      await ctx.db.delete(_id);
    }
    if (old.length === BATCH) await ctx.scheduler.runAfter(0, internal.migrations.unFuelLinks, { moved });
    else console.log(`migrations:unFuelLinks done, ${moved} links moved`);
    return moved;
  },
});

/**
 * Entries saved from Gmail drafts had a time only when the mail's text stated one. Gives the rest the
 * time their mail arrived (shared/gmail/mail.ts arrivalTime), and the drafts still waiting too, a batch
 * at a time, rescheduling itself until every draft is done. An entry of the user's own that a draft was
 * linked to is left alone. Run before a saved draft is 90 days old: sync.pruneDrafts removes it then,
 * and with it when the mail arrived.
 */
export const gmailTimes = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), updated: v.optional(v.number()) },
  handler: async (ctx, { cursor, updated = 0 }): Promise<number> => {
    const page = await ctx.db.query("drafts").paginate({ cursor: cursor ?? null, numItems: BATCH });
    for (const d of page.page) {
      if (d.status === "open") {
        const time = d.proposal.time ? undefined : arrivalTime(d.proposal.date, d.receivedAt);
        if (time) { await patchSynced(ctx, d.userId, d._id, { proposal: { ...d.proposal, time } }); updated++; }
        continue;
      }
      const t = d.transactionId ? await ctx.db.get(d.transactionId) : null;
      if (!t || t.time || t.source?.messageId !== d.messageId || t.merged?.draftId === d._id) continue;
      const time = arrivalTime(t.date, d.receivedAt);
      if (time) { await patchSynced(ctx, t.userId, t._id, { time }); updated++; }
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.migrations.gmailTimes, { cursor: page.continueCursor, updated });
    else console.log(`migrations:gmailTimes done, ${updated} entries and drafts updated`);
    return updated;
  },
});
