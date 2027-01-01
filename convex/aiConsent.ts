/**
 * A person's own yes or no to AI (shared/aiConsent.ts, More › AI). It is only ever theirs to give: both
 * functions act on the signed-in user, and the superadmin's switch (admin.setAi) never touches it. Each
 * yes is a row with its date and the version of the text that was on screen; a no closes the row and
 * keeps it, so there is a record of what was agreed to and when.
 */
import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import { latestConsent, requireUser } from "./lib/auth";
import { AI_CONSENT_VERSION } from "../shared/aiConsent";

/** `version`: the one the page showed. An app left open, or kept offline, since before the text changed shows the old one: not a yes to the new. */
export const agree = mutation({
  args: { version: v.string() },
  handler: async (ctx, { version }) => {
    const userId = await requireUser(ctx);
    if (version !== AI_CONSENT_VERSION) throw new ConvexError("This page has changed. Reload UnMoney and read it again.");
    const last = await latestConsent(ctx, userId);
    if (last && !last.withdrawnAt) {
      if (last.version === version) return;
      await ctx.db.patch(last._id, { withdrawnAt: Date.now() });
    }
    await ctx.db.insert("aiConsents", { userId, version, agreedAt: Date.now() });
  },
});

/** Off from the next thing that would be sent: the gate is read again right before each call (lib/claude.ts). */
export const withdraw = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUser(ctx);
    const last = await latestConsent(ctx, userId);
    if (last && !last.withdrawnAt) await ctx.db.patch(last._id, { withdrawnAt: Date.now() });
  },
});
