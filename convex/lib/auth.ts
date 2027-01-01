import { getAuthUserId } from "@convex-dev/auth/server";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isSuperadmin } from "../../shared/admin";
import { AI_CONSENT_VERSION, type AiAccess } from "../../shared/aiConsent";

export type AnyCtx = QueryCtx | MutationCtx;

/**
 * The signed-in user, or null. A token outlives its user for up to its expiry, so a user deleted
 * (Delete account) counts as signed out at once: nothing written during the purge is left behind.
 */
export async function currentUserId(ctx: AnyCtx): Promise<Id<"users"> | null> {
  const id = await getAuthUserId(ctx);
  return id && (await ctx.db.get(id)) ? id : null;
}

export async function requireUser(ctx: AnyCtx): Promise<Id<"users">> {
  const id = await currentUserId(ctx);
  if (!id) throw new Error("Not signed in");
  return id;
}

/** The person's last yes to AI, withdrawn or not (convex/aiConsent.ts). */
export const latestConsent = (ctx: AnyCtx, userId: Id<"users">) =>
  ctx.db.query("aiConsents").withIndex("by_user", (q) => q.eq("userId", userId)).order("desc").first();

/**
 * The two halves of using AI. `enabled` is the superadmin's: off for everyone until they turn it on
 * (admin.setAi), and always on for the superadmin. `agreed` is the person's own, the superadmin
 * included: they said yes to the current text and have not taken it back.
 */
export async function aiAccess(ctx: AnyCtx, userId: Id<"users">): Promise<AiAccess> {
  const user = await ctx.db.get(userId);
  if (!user) return { enabled: false, agreed: false };
  const last = await latestConsent(ctx, userId);
  const agreed = !!last && !last.withdrawnAt && last.version === AI_CONSENT_VERSION;
  return { enabled: !!user.aiEnabled || isSuperadmin(user.email), agreed, ...(agreed ? { agreedAt: last.agreedAt } : {}) };
}

/** Whether anything of this user's may be sent to Claude: both halves, or nothing. */
export async function aiAllowed(ctx: AnyCtx, userId: Id<"users">): Promise<boolean> {
  const { enabled, agreed } = await aiAccess(ctx, userId);
  return enabled && agreed;
}
