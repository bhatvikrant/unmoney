/**
 * Keeps stored entries filed where their category sits (shared/filing.ts). Screens already read them
 * that way, so this changes no figure: it keeps the indexes, and apps not yet updated, right too.
 * Only an entry's two category ids are ever written; nothing is deleted.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { patchSynced } from "./lib/changes";
import { storedAs } from "../shared/filing";

const BATCH = 200;

async function categoriesOf(ctx: MutationCtx, userId: Id<"users">) {
  const cats = await ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId)).collect();
  const byId = new Map<string, Doc<"categories">>(cats.map((c) => [c._id, c]));
  return (id: string) => byId.get(id);
}
type Get = Awaited<ReturnType<typeof categoriesOf>>;

/** Files one document right; says whether it was wrong. With `dryRun` it only says so. */
async function fix(ctx: MutationCtx, d: Doc<"transactions"> | Doc<"repeats"> | Doc<"bookmarks">, get: Get, dryRun = false): Promise<boolean> {
  const was = "template" in d ? d.template : d;
  const now = storedAs(was, get);
  if (now === was) return false;
  if (!dryRun) {
    const ids = { categoryId: now.categoryId, subcategoryId: now.subcategoryId };
    await patchSynced(ctx, d.userId, d._id, "template" in d ? { template: { ...d.template, ...ids } } : ids);
  }
  return true;
}

/** After a category moved (lib/snapshot.ts runOps): its entries, a batch at a time, then the user's repeats and bookmarks. */
export const category = internalMutation({
  args: { userId: v.id("users"), categoryId: v.id("categories"), by: v.optional(v.union(v.literal("main"), v.literal("sub"))), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { userId, categoryId, by = "main", cursor = null }): Promise<void> => {
    const get = await categoriesOf(ctx, userId);
    const page = await (by === "main"
      ? ctx.db.query("transactions").withIndex("by_user_category", (q) => q.eq("userId", userId).eq("categoryId", categoryId))
      : ctx.db.query("transactions").withIndex("by_user_subcategory", (q) => q.eq("userId", userId).eq("subcategoryId", categoryId))
    ).paginate({ cursor, numItems: BATCH });
    for (const t of page.page) await fix(ctx, t, get);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.refile.category, { userId, categoryId, by, cursor: page.continueCursor });
    else if (by === "main") await ctx.scheduler.runAfter(0, internal.refile.category, { userId, categoryId, by: "sub" });
    else for (const table of ["repeats", "bookmarks"] as const) {
      for (const d of await ctx.db.query(table).withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await fix(ctx, d, get);
    }
  },
});

/**
 * Once, for entries left behind by moves made before this existed: every user's, a batch at a time.
 * Counts only, unless called with {"dryRun": false}. Safe to run more than once. Steps in the README.
 */
export const everyone = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()), table: v.optional(v.union(v.literal("transactions"), v.literal("repeats"), v.literal("bookmarks"))),
    cursor: v.optional(v.union(v.string(), v.null())), seen: v.optional(v.number()), wrong: v.optional(v.number()),
  },
  handler: async (ctx, { dryRun = true, table = "transactions", cursor = null, seen = 0, wrong = 0 }): Promise<void> => {
    const page = await ctx.db.query(table).paginate({ cursor, numItems: BATCH });
    const gets = new Map<string, Get>();
    for (const d of page.page) {
      let get = gets.get(d.userId);
      if (!get) gets.set(d.userId, (get = await categoriesOf(ctx, d.userId)));
      seen++;
      if (await fix(ctx, d, get, dryRun)) wrong++;
    }
    const next = !page.isDone ? { table, cursor: page.continueCursor } : table === "transactions" ? { table: "repeats" as const } : table === "repeats" ? { table: "bookmarks" as const } : null;
    if (next) await ctx.scheduler.runAfter(0, internal.refile.everyone, { dryRun, seen, wrong, ...next });
    else console.log(`refile:everyone ${dryRun ? "dry run, nothing written" : "done"}: ${wrong} of ${seen} entries, repeats and bookmarks ${dryRun ? "to re-file" : "re-filed"}`);
  },
});
