/**
 * Which stored photos are still wanted. An entry names its photos, but nothing in the database can be asked
 * "which entry has this photo?" without reading the ledger, so a photo is marked (fileOwners.unusedSince)
 * when an entry lets go of it and unmarked when one takes it up. A mark is only a reason to look: before
 * anything is deleted, files.sweepUnused reads the user's entries and keeps whatever one still names.
 */
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";

/** Every photo named anywhere in a value: an entry's own, and those of the entries it was merged from (unmerge puts them back). */
export function photosIn(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) photosIn(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "photoIds" && Array.isArray(v)) for (const id of v) out.add(id as string);
      else photosIn(v, out);
    }
  }
  return out;
}

/** Photos marked within the same mutation; more than this (a ledger wiped) goes to mutations of its own, to stay inside Convex's limits. */
const MARK_NOW = 100;
const MARK_CHUNK = 500;
/** Unmarking past this is left to the sweep, which finds the entry and unmarks the photo itself. */
const UNMARK_MAX = 4000;

/** Mark these photos of the user's as let go of, or with no time as held again. */
export async function markUnused(ctx: MutationCtx, userId: Id<"users">, ids: string[], at: number | undefined): Promise<void> {
  for (const raw of ids) {
    const storageId = ctx.db.system.normalizeId("_storage", raw);
    const owner = storageId && (await ctx.db.query("fileOwners").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique());
    if (owner && owner.userId === userId && owner.unusedSince !== at) await ctx.db.patch(owner._id, { unusedSince: at });
  }
}

/** After a write to the user's entries: `before` and `after` are the entries it touched, as they were and as they are. */
export async function notePhotos(ctx: MutationCtx, userId: Id<"users">, before: unknown[], after: unknown[]): Promise<void> {
  const held = photosIn(after);
  const gone = [...photosIn(before)].filter((id) => !held.has(id));
  const at = Date.now();
  if (gone.length <= MARK_NOW) await markUnused(ctx, userId, gone, at);
  else for (let i = 0; i < gone.length; i += MARK_CHUNK) await ctx.scheduler.runAfter(0, internal.files.markGone, { userId, ids: gone.slice(i, i + MARK_CHUNK), at });
  if (!held.size) return;
  if (held.size <= MARK_NOW) return markUnused(ctx, userId, [...held], undefined);
  const marked = await ctx.db.query("fileOwners").withIndex("by_user_unused", (q) => q.eq("userId", userId).gt("unusedSince", 0)).take(UNMARK_MAX);
  for (const o of marked) if (held.has(o.storageId)) await ctx.db.patch(o._id, { unusedSince: undefined });
}
