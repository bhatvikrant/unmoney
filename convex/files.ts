import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, httpAction, internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireUser, type AnyCtx } from "./lib/auth";
import { markUnused, photosIn } from "./lib/photos";
import { LINK_TTL_MS, photoLink, readPhotoLink } from "./lib/photoLinks";

async function ownerOf(ctx: AnyCtx, storageId: Id<"_storage">) {
  return ctx.db.query("fileOwners").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
}

/** Record that `userId` uploaded the file; a file someone else already owns is refused. */
export async function setOwner(ctx: MutationCtx, userId: Id<"users">, storageId: Id<"_storage">) {
  const owner = await ownerOf(ctx, storageId);
  if (owner && owner.userId !== userId) throw new Error("That file belongs to someone else");
  if (!owner) await ctx.db.insert("fileOwners", { userId, storageId });
}

export async function forgetOwner(ctx: MutationCtx, storageId: Id<"_storage">) {
  const owner = await ownerOf(ctx, storageId);
  if (owner) await ctx.db.delete(owner._id);
}

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    return ctx.storage.generateUploadUrl();
  },
});

/** How soon after an upload the uploader must claim it; older owner-less files are not claimable. */
const CLAIM_WINDOW_MS = 60 * 60 * 1000;

/**
 * Called by the app right after an upload, before the file is used anywhere. Only a fresh upload
 * can be claimed, so nobody can take over a file from before owners were recorded (whose id they
 * may know from a backup) and lock its real owner out.
 */
export const claim = mutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const userId = await requireUser(ctx);
    const file = await ctx.db.system.get(storageId);
    if (!file) throw new Error("File not found");
    const owner = await ownerOf(ctx, storageId);
    if (!owner && Date.now() - file._creationTime > CLAIM_WINDOW_MS) throw new Error("That file can no longer be claimed");
    await setOwner(ctx, userId, storageId);
    // no entry has it yet: the one it was attached to unmarks it when saved, and a form closed without saving leaves it to the sweep
    if (!owner) await markUnused(ctx, userId, [storageId], Date.now());
  },
});

/**
 * When uploads began to be recorded with their owner (commit 6710201, 19 Oct 2026, with a day's margin
 * for the deploy). A file newer than this with no owner is an upload nobody claimed, never a photo of
 * someone's entry, so it is served to no one.
 */
const OWNERS_SINCE = Date.parse("2026-10-21T00:00:00Z");

/**
 * Whether the user may see the file. Files uploaded before owners were recorded have no owner until
 * `backfillOwners` has run, and those alone are still served meanwhile.
 */
async function mayRead(ctx: AnyCtx, userId: Id<"users">, id: Id<"_storage">): Promise<boolean> {
  const owner = await ownerOf(ctx, id);
  return owner ? owner.userId === userId : ((await ctx.db.system.get(id))?._creationTime ?? Infinity) < OWNERS_SINCE;
}

/** Of these files, the ones the user may see; none once their account is gone. */
export const readable = internalQuery({
  args: { userId: v.string(), ids: v.array(v.string()) },
  handler: async (ctx, { userId: rawUser, ids }): Promise<Id<"_storage">[]> => {
    const userId = ctx.db.normalizeId("users", rawUser);
    if (!userId || !(await ctx.db.get(userId))) return [];
    const out: Id<"_storage">[] = [];
    for (const raw of ids) {
      const id = ctx.db.system.normalizeId("_storage", raw);
      if (id && (await mayRead(ctx, userId, id))) out.push(id);
    }
    return out;
  },
});

const LINKS_MAX = 200;

/**
 * Links to the signed-in user's photos, good for an hour (lib/photoLinks.ts); null for anyone else's.
 * An action, not a query: a query's answer is cached and kept open, and would outlive the links in it.
 */
export const links = action({
  args: { ids: v.array(v.id("_storage")) },
  handler: async (ctx, { ids }): Promise<Record<string, string | null>> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not signed in");
    if (ids.length > LINKS_MAX) throw new Error("Too many photos at once");
    const mine = new Set<string>(await ctx.runQuery(internal.files.readable, { userId, ids }));
    return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, mine.has(id) ? await photoLink(id, userId) : null] as const)));
  },
});

/** Pictures a browser only ever draws. Anything else (an SVG or a web page can run scripts) is a download. */
const SHOWN = /^image\/(jpeg|png|webp|gif|avif|heic|heif|bmp)$/;

/** GET /photo/<id>?u&exp&sig. The same "not found" for a bad link, an old one and a photo that is gone or not theirs. */
export const photo = httpAction(async (ctx, req) => {
  // any page may read the answer: what guards it is the link, and no cookie is involved
  const headers = { "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  const missing = () => new Response("Not found", { status: 404, headers: { ...headers, "Cache-Control": "no-store" } });
  const link = await readPhotoLink(req.url);
  if (!link) return missing();
  const [id] = await ctx.runQuery(internal.files.readable, { userId: link.userId, ids: [link.storageId] });
  const file = id ? await ctx.storage.get(id) : null;
  if (!file) return missing();
  const shown = SHOWN.test(file.type);
  return new Response(file, {
    headers: {
      ...headers,
      "Content-Type": shown ? file.type : "application/octet-stream",
      "Content-Disposition": shown ? "inline" : "attachment",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": `private, max-age=${LINK_TTL_MS / 1000}`,
    },
  });
});

/**
 * Gives no links any more. It used to hand out Convex's own, which work for anyone and never stop (see `links`).
 * Kept so a copy of the app from before that shows an empty photo until it updates, rather than failing.
 */
export const urls = query({
  args: { ids: v.array(v.id("_storage")) },
  handler: async (ctx, { ids }): Promise<Record<string, string | null>> => {
    await requireUser(ctx);
    return Object.fromEntries(ids.map((id) => [id, null]));
  },
});

/**
 * Which of these files are the signed-in user's own. A backup restored into the account it came from
 * asks this, so photos that are already here keep their ids instead of being uploaded a second time.
 * Stricter than `links`: a file with no recorded owner is nobody's.
 */
export const owned = query({
  args: { ids: v.array(v.id("_storage")) },
  handler: async (ctx, { ids }) => {
    const userId = await requireUser(ctx);
    const mine: Id<"_storage">[] = [];
    for (const id of ids) if ((await ownerOf(ctx, id))?.userId === userId) mine.push(id);
    return mine;
  },
});

export const remove = mutation({
  args: { id: v.id("_storage") },
  handler: async (ctx, { id }) => {
    const userId = await requireUser(ctx);
    const owner = await ownerOf(ctx, id);
    if (owner?.userId !== userId) throw new Error("Not found");
    await ctx.storage.delete(id);
    await ctx.db.delete(owner._id);
  },
});

/**
 * One-off: record owners for files uploaded before `fileOwners` existed, from the entries and
 * import inbox that reference them. Runs a page at a time and reschedules itself:
 * `npx convex run --prod files:backfillOwners`
 */
export const backfillOwners = internalMutation({
  args: { table: v.optional(v.union(v.literal("transactions"), v.literal("pendingImports"))), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { table = "transactions", cursor = null }) => {
    const res = await ctx.db.query(table).paginate({ numItems: 500, cursor });
    for (const doc of res.page) {
      const ids = "photoIds" in doc ? doc.photoIds : [doc.storageId];
      for (const id of ids) if (!(await ownerOf(ctx, id))) await ctx.db.insert("fileOwners", { userId: doc.userId, storageId: id });
    }
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.files.backfillOwners, { table, cursor: res.continueCursor });
    else if (table === "transactions") await ctx.scheduler.runAfter(0, internal.files.backfillOwners, { table: "pendingImports" });
  },
});

// ---- deleting photos nothing holds any more ----

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How long a photo is kept after its last entry let go of it. Undo and a device's safety copies (kept 7 days,
 * src/lib/safetyCopy.ts) put entries back naming the same photos, and a device may be offline when it does.
 */
export const UNUSED_KEEP_MS = 14 * DAY_MS;
const SWEEP_PAGE = 1000;
const SWEEP_BATCH = 200;

/** Part of a large delete (lib/photos.ts notePhotos). An entry put back meanwhile is found by the sweep. */
export const markGone = internalMutation({
  args: { userId: v.id("users"), ids: v.array(v.string()), at: v.number() },
  handler: (ctx, { userId, ids, at }) => markUnused(ctx, userId, ids, at),
});

/** Daily cron: look at the photos let go of long enough ago, each user's together. */
export const sweepUnused = internalMutation({
  args: { cutoff: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const cutoff = args.cutoff ?? Date.now() - UNUSED_KEEP_MS;
    const res = await ctx.db.query("fileOwners").withIndex("by_unused", (q) => q.gt("unusedSince", 0).lte("unusedSince", cutoff)).paginate({ numItems: SWEEP_BATCH, cursor: args.cursor ?? null });
    const byUser = new Map<Id<"users">, Id<"_storage">[]>();
    for (const o of res.page) byUser.set(o.userId, [...(byUser.get(o.userId) ?? []), o.storageId]);
    for (const [userId, ids] of byUser) await ctx.scheduler.runAfter(0, internal.files.sweepUser, { userId, ids, cutoff });
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.files.sweepUnused, { cutoff, cursor: res.continueCursor });
  },
});

/**
 * Read all the user's entries, a page at a time, for these photos. One an entry names is kept and unmarked;
 * the rest are deleted after the last page, if still marked: an entry saved with one meanwhile unmarked it.
 */
export const sweepUser = internalMutation({
  args: { userId: v.id("users"), ids: v.array(v.id("_storage")), cutoff: v.number(), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { userId, ids, cutoff, cursor = null }) => {
    const res = await ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).paginate({ numItems: SWEEP_PAGE, cursor });
    const held = photosIn(res.page);
    // the import inbox's files have owners too; they are marked only by recheckAll
    if (cursor === null) for (const p of await ctx.db.query("pendingImports").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) held.add(p.storageId);
    const left: Id<"_storage">[] = [];
    for (const id of ids) {
      if (!held.has(id)) { left.push(id); continue; }
      const owner = await ownerOf(ctx, id);
      if (owner) await ctx.db.patch(owner._id, { unusedSince: undefined });
    }
    if (!left.length) return;
    if (!res.isDone) { await ctx.scheduler.runAfter(0, internal.files.sweepUser, { userId, ids: left, cutoff, cursor: res.continueCursor }); return; }
    for (const id of left) {
      const owner = await ownerOf(ctx, id);
      if (!owner || owner.userId !== userId || owner.unusedSince === undefined || owner.unusedSince > cutoff) continue;
      if (await ctx.db.system.get(id)) await ctx.storage.delete(id);
      await ctx.db.delete(owner._id);
    }
  },
});

/**
 * Daily cron: delete uploads that were never claimed (the app closed between the two), which no one can see.
 * Looks a week back, or from `since`. Never at files from before owners were recorded: those may be someone's.
 */
export const sweepUnclaimed = internalMutation({
  args: { since: v.optional(v.number()), before: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const before = args.before ?? Date.now() - DAY_MS;
    const since = Math.max(OWNERS_SINCE, args.since ?? before - 7 * DAY_MS);
    const res = await ctx.db.system.query("_storage").withIndex("by_creation_time", (q) => q.gte("_creationTime", since).lt("_creationTime", before)).paginate({ numItems: 500, cursor: args.cursor ?? null });
    for (const f of res.page) if (!(await ownerOf(ctx, f._id))) await ctx.storage.delete(f._id);
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.files.sweepUnclaimed, { since, before, cursor: res.continueCursor });
  },
});

/**
 * One-off, for photos let go of before marks existed: mark every file, so the sweep looks for each in its
 * owner's entries in UNUSED_KEEP_MS and deletes the ones not there. `npx convex run --prod files:recheckAll`
 */
export const recheckAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor = null }) => {
    const res = await ctx.db.query("fileOwners").paginate({ numItems: 500, cursor });
    for (const o of res.page) if (o.unusedSince === undefined) await ctx.db.patch(o._id, { unusedSince: Date.now() });
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.files.recheckAll, { cursor: res.continueCursor });
    else await ctx.scheduler.runAfter(0, internal.files.sweepUnclaimed, { since: OWNERS_SINCE });
  },
});
