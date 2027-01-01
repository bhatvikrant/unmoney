/**
 * The UnFuel link: how a fuel fill-up logged in UnFuel (github.com/bhatvikrant/unfuel) becomes an
 * expense here without anyone typing it twice. The two apps share nothing but the user's Google
 * account, so the user makes a link in More › UnFuel and pastes it into UnFuel, whose server then
 * posts each fill-up to POST /unfuel/<token> on the Convex site. Only the hash of the token is kept;
 * one link per user, and making a new one turns the old one off.
 *
 * The link says where the entries go (a payment method and an expense category, picked when it is
 * made), because a post carries an amount and a date and nothing about this ledger. Each fill-up is
 * added through the same reducer the app uses (lib/snapshot.ts runOps), so every device sees it like
 * any other entry. An upkeep entry (a service, insurance, a repair; `kind: "upkeep"`) goes to the link's
 * upkeep category. The first one to arrive picks it (shared/upkeepCategory.ts): Claude reads the user's
 * category names and picks one that fits or names a new one like theirs, for an account with AI on; the
 * rules in that file decide otherwise, or when its answer does not hold up. The user can change it after. UnFuel sends each entry's id as `ref`; a `ref` seen before adds nothing, so a
 * retry on its side cannot make a second entry. A leaked link can only add expenses to that one
 * payment method and category; it reads nothing.
 */
import { v, type Infer } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, httpAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireUser } from "./lib/auth";
import { runOps } from "./lib/snapshot";
import { UPKEEP_AI_MODEL, UPKEEP_OUTPUT_SCHEMA, UPKEEP_SYSTEM_PROMPT, pickUpkeepCategory, upkeepInput, validateUpkeepAnswer, type Cat, type UpkeepPick } from "../shared/upkeepCategory";
import { aiAllowed } from "./lib/auth";
import { recordSpend } from "./lib/aiSpend";
import { callClaude } from "./lib/claude";
import { parseNumber } from "../shared/money";
import { refiled } from "../shared/filing";

/** A fill-up as JSON is a few hundred bytes. */
const MAX_BYTES = 10_000;
const MAX_NOTE = 60;
const MAX_DESCRIPTION = 200;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const target = { accountId: v.id("accounts"), categoryId: v.id("categories"), subcategoryId: v.optional(v.id("categories")) };
type Target = { accountId: Id<"accounts">; categoryId: Id<"categories">; subcategoryId?: Id<"categories"> };

/** A category entries may go to: the user's own, in use, and an expense category (with its own subcategory, if any). */
async function checkCategory(ctx: QueryCtx | MutationCtx, userId: Id<"users">, categoryId: Id<"categories">, subcategoryId?: Id<"categories">) {
  const category = await ctx.db.get(categoryId);
  if (!category || category.userId !== userId || category.deletedAt || category.type !== "expense" || category.parentId) throw new Error("Pick an expense category");
  if (subcategoryId) {
    const sub = await ctx.db.get(subcategoryId);
    if (!sub || sub.userId !== userId || sub.deletedAt || sub.parentId !== categoryId) throw new Error("Pick an expense category");
  }
}

/** The link with its two targets where those categories sit now: one may have moved since it was picked (shared/filing.ts). */
async function placed(ctx: QueryCtx, link: Doc<"unFuelLinks">): Promise<Doc<"unFuelLinks">> {
  const cats = new Map<string, Doc<"categories">>();
  const load = async (id: Id<"categories"> | undefined) => {
    for (let next = id, i = 0; next && !cats.has(next) && i < 10; i++) {
      const c: Doc<"categories"> | null = await ctx.db.get(next);
      if (!c) return;
      cats.set(c._id, c);
      next = c.parentId;
    }
  };
  for (const id of [link.categoryId, link.subcategoryId, link.upkeepCategoryId, link.upkeepSubcategoryId]) await load(id);
  const at = (categoryId?: Id<"categories">, subcategoryId?: Id<"categories">) => refiled({ categoryId, subcategoryId }, (id) => cats.get(id));
  const [fuel, upkeep] = [at(link.categoryId, link.subcategoryId), at(link.upkeepCategoryId, link.upkeepSubcategoryId)];
  return { ...link, categoryId: fuel.categoryId ?? link.categoryId, subcategoryId: fuel.subcategoryId, upkeepCategoryId: upkeep.categoryId, upkeepSubcategoryId: upkeep.subcategoryId };
}

/** Where the entries go must be the user's own payment method, in use, and a category checkCategory allows. */
async function checkTarget(ctx: QueryCtx | MutationCtx, userId: Id<"users">, t: Target) {
  const account = await ctx.db.get(t.accountId);
  if (!account || account.userId !== userId || account.deletedAt) throw new Error("Pick a payment method");
  await checkCategory(ctx, userId, t.categoryId, t.subcategoryId);
}

/** Makes a fresh UnFuel link for the signed-in user and returns it. The token is shown only now. */
export const createLink = action({
  args: target,
  handler: async (ctx, args): Promise<{ url: string; createdAt: number }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Not signed in");
    const token = newToken();
    const createdAt = Date.now();
    await ctx.runMutation(internal.unFuel.storeLink, { userId, tokenHash: await sha256(token), createdAt, ...args });
    return { url: `${process.env.CONVEX_SITE_URL}/unfuel/${token}`, createdAt };
  },
});

export const storeLink = internalMutation({
  args: { userId: v.id("users"), tokenHash: v.string(), createdAt: v.number(), ...target },
  handler: async (ctx, { userId, tokenHash, createdAt, ...where }) => {
    // an action's token outlives a deleted account: no link for one that is gone
    if (!(await ctx.db.get(userId))) throw new Error("Not signed in");
    await checkTarget(ctx, userId, where);
    const old = await ctx.db.query("unFuelLinks").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const o of old) await ctx.db.delete(o._id);
    // a new link keeps where upkeep goes: it is picked only once there is a link
    const upkeep = old[0] ? { upkeepCategoryId: old[0].upkeepCategoryId, upkeepSubcategoryId: old[0].upkeepSubcategoryId } : {};
    await ctx.db.insert("unFuelLinks", { userId, tokenHash, createdAt, ...where, ...upkeep, received: 0 });
  },
});

/** The current link: when it was made, where its entries go, and how many have come through. Null if there is none. */
export const linkStatus = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    let link = await ctx.db.query("unFuelLinks").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (!link) return null;
    link = await placed(ctx, link);
    return {
      createdAt: link.createdAt, accountId: link.accountId, categoryId: link.categoryId, subcategoryId: link.subcategoryId,
      upkeepCategoryId: link.upkeepCategoryId, upkeepSubcategoryId: link.upkeepSubcategoryId, received: link.received, lastReceivedAt: link.lastReceivedAt,
    };
  },
});

/** Change where the link's entries go, without making a new link (UnFuel keeps the one it has). */
export const setTarget = mutation({
  args: target,
  handler: async (ctx, where) => {
    const userId = await requireUser(ctx);
    const link = await ctx.db.query("unFuelLinks").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (!link) throw new Error("Make a link first");
    await checkTarget(ctx, userId, where);
    await ctx.db.patch(link._id, { accountId: where.accountId, categoryId: where.categoryId, subcategoryId: where.subcategoryId });
  },
});

/** Where upkeep entries go. No category: where fill-ups go. */
export const setUpkeepTarget = mutation({
  args: { categoryId: v.optional(v.id("categories")), subcategoryId: v.optional(v.id("categories")) },
  handler: async (ctx, { categoryId, subcategoryId }) => {
    const userId = await requireUser(ctx);
    const link = await ctx.db.query("unFuelLinks").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (!link) throw new Error("Make a link first");
    if (categoryId) await checkCategory(ctx, userId, categoryId, subcategoryId);
    await ctx.db.patch(link._id, { upkeepCategoryId: categoryId, upkeepSubcategoryId: categoryId ? subcategoryId : undefined });
  },
});

export const revokeLink = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUser(ctx);
    const links = await ctx.db.query("unFuelLinks").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const l of links) await ctx.db.delete(l._id);
  },
});

export const linkForToken = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const link = await ctx.db.query("unFuelLinks").withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash)).unique();
    return link?._id ?? null;
  },
});

type Added = { ok: true; again: boolean; transactionId?: string } | { ok: false; status: number; error: string };

/** The one transaction an op made, out of its idMap (the op may have made nothing else, but it is checked by table). */
const transactionOf = (ctx: MutationCtx, idMap: Record<string, string> | undefined) => Object.values(idMap ?? {}).find((id) => ctx.db.normalizeId("transactions", id) !== null);

/** The upkeep category the link has, alive, or null when an upkeep entry must pick one. */
async function upkeepTargetOf(ctx: QueryCtx, link: Doc<"unFuelLinks">) {
  const picked = link.upkeepCategoryId ? await ctx.db.get(link.upkeepCategoryId) : null;
  return picked && !picked.deletedAt ? { categoryId: picked._id, subcategoryId: link.upkeepSubcategoryId } : null;
}

/** What Claude needs to pick an upkeep category, or null when none is to be picked (one is, AI is off, the entry would be refused anyway). */
export const upkeepContext = internalQuery({
  args: { linkId: v.id("unFuelLinks"), currency: v.string() },
  handler: async (ctx, { linkId, currency }) => {
    let link = await ctx.db.get(linkId);
    if (link) link = await placed(ctx, link);
    if (!link || (await upkeepTargetOf(ctx, link)) || !(await aiAllowed(ctx, link.userId))) return null;
    const settings = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", link.userId)).first();
    if (settings?.mainCurrency !== currency) return null;
    const cats = await ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", link.userId).eq("type", "expense")).collect();
    return { userId: link.userId, cats: cats as Cat[], fuel: { categoryId: link.categoryId as string, subcategoryId: link.subcategoryId as string | undefined } };
  },
});

/** Claude's pick of an upkeep category, checked against the user's own; null when it cannot be had (then the rules decide). */
async function askUpkeepCategory(ctx: ActionCtx, linkId: Id<"unFuelLinks">, currency: string): Promise<UpkeepPick | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const job = await ctx.runQuery(internal.unFuel.upkeepContext, { linkId, currency });
  if (!job) return null;
  const { input, ids } = upkeepInput(job.cats, job.fuel);
  try {
    const res = await callClaude(ctx, job.userId, {
      model: UPKEEP_AI_MODEL,
      max_tokens: 1000,
      output_config: { effort: "low", format: { type: "json_schema", schema: UPKEEP_OUTPUT_SCHEMA as unknown as Record<string, unknown> } },
      system: UPKEEP_SYSTEM_PROMPT,
      messages: [{ role: "user", content: JSON.stringify(input) }],
    }, 20_000);
    await recordSpend(ctx, job.userId, "upkeep", res);
    if (res.stop_reason !== "end_turn") return null;
    const text = res.content.find((b) => b.type === "text");
    const pick = validateUpkeepAnswer(JSON.parse(text && text.type === "text" ? text.text : "{}"), job.cats, ids);
    console.log("upkeep-ai", { userId: job.userId, pick: pick ? ("create" in pick ? "create" : "use") : "none", input: res.usage.input_tokens, output: res.usage.output_tokens });
    return pick;
  } catch (e) {
    console.error("upkeep-ai failed", e instanceof Error ? e.message : e);
    return null;
  }
}

const pickArg = v.union(
  v.object({ categoryId: v.id("categories"), subcategoryId: v.optional(v.id("categories")) }),
  v.object({ create: v.object({ name: v.string(), parentId: v.optional(v.id("categories")) }) }),
);

/**
 * One fill-up from UnFuel, added as an expense. Idempotent by `ref`: the op's id is made from it and
 * recorded in syncOps like any op a device sends, so the same fill-up posted again adds nothing.
 * A refusal is not recorded: once the user has fixed what was wrong (a deleted payment method), the
 * same fill-up can go through.
 */
export const addEntry = internalMutation({
  args: {
    linkId: v.id("unFuelLinks"), ref: v.string(), amount: v.string(), currency: v.string(), date: v.string(), time: v.optional(v.string()),
    note: v.string(), description: v.optional(v.string()), upkeep: v.optional(v.boolean()),
    /** Claude's pick of an upkeep category (askUpkeepCategory), checked again here: the categories may have changed since. */
    pick: v.optional(pickArg),
  },
  handler: async (ctx, a): Promise<Added> => {
    let link = await ctx.db.get(a.linkId);
    if (!link || !(await ctx.db.get(link.userId))) return { ok: false, status: 401, error: "This link no longer works." };
    link = await placed(ctx, link);
    const userId = link.userId;
    const opId = `unfuel_${a.ref}`;
    const prev = await ctx.db.query("syncOps").withIndex("by_user_op", (q) => q.eq("userId", userId).eq("opId", opId)).unique();
    if (prev?.status === "applied") return { ok: true, again: true, transactionId: transactionOf(ctx, prev.idMap) };

    const settings = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (!settings) return { ok: false, status: 422, error: "Finish setting up UnMoney first." };
    // an amount in another currency would need a rate nobody gave: refused, not guessed
    if (a.currency !== settings.mainCurrency) return { ok: false, status: 422, error: `This ${a.upkeep ? "entry" : "fill-up"} is in ${a.currency} and your UnMoney is in ${settings.mainCurrency}.` };
    const major = parseNumber(a.amount);
    const amount = major === null ? 0 : Math.round(major * 10 ** settings.decimals);
    if (amount <= 0) return { ok: false, status: 400, error: "That amount does not look right." };
    let where = { categoryId: link.categoryId, subcategoryId: link.subcategoryId };
    if (a.upkeep) {
      const picked = await upkeepTargetOf(ctx, link);
      if (picked) where = picked;
      else {
        // none picked yet, or the one picked was deleted: Claude's pick if it still holds, else the rules, over the user's own categories
        const cats = await ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId).eq("type", "expense")).collect();
        const holds = async (p: UpkeepPick) => {
          try {
            if ("create" in p) { if (p.create.parentId) await checkCategory(ctx, userId, p.create.parentId as Id<"categories">); }
            else await checkCategory(ctx, userId, p.categoryId as Id<"categories">, p.subcategoryId as Id<"categories"> | undefined);
            return true;
          } catch { return false; }
        };
        const pick = a.pick && (await holds(a.pick)) ? a.pick : pickUpkeepCategory(cats as Cat[], { categoryId: link.categoryId, subcategoryId: link.subcategoryId });
        if ("create" in pick) {
          const id = `unfuel_category_${a.ref}`;
          const [made] = await runOps(ctx, userId, [{ id, kind: "categories.create", at: Date.now(), args: { type: "expense", name: pick.create.name, parentId: pick.create.parentId as Id<"categories"> | undefined } }]);
          // the op inserts the one category
          const newId = made.status === "applied" ? (Object.values(made.idMap)[0] as Id<"categories"> | undefined) : undefined;
          if (!newId) return { ok: false, status: 422, error: `UnMoney could not make a category for it${made.status === "rejected" ? `: ${made.error}` : ""}. Pick one under More › UnFuel.` };
          where = pick.create.parentId ? { categoryId: pick.create.parentId as Id<"categories">, subcategoryId: newId } : { categoryId: newId, subcategoryId: undefined };
        } else where = { categoryId: pick.categoryId as Id<"categories">, subcategoryId: pick.subcategoryId as Id<"categories"> | undefined };
        await ctx.db.patch(link._id, { upkeepCategoryId: where.categoryId, upkeepSubcategoryId: where.subcategoryId });
      }
    }

    // an entry made in the app is kept in a payment method or category deleted meanwhile (ops.ts validateTx); one from here can be sent again once another is picked
    if ((await ctx.db.get(link.accountId))?.deletedAt) return { ok: false, status: 422, error: "UnMoney could not add it: That payment method has been deleted. Check where UnFuel's entries go, under More › UnFuel." };
    for (const id of [where.categoryId, where.subcategoryId]) {
      if (id && (await ctx.db.get(id))?.deletedAt) return { ok: false, status: 422, error: "UnMoney could not add it: That category has been deleted. Check where UnFuel's entries go, under More › UnFuel." };
    }
    const [outcome] = await runOps(ctx, userId, [{
      id: opId, kind: "transactions.create", at: Date.now(),
      args: {
        type: "expense", date: a.date, time: a.time, accountId: link.accountId, ...where,
        amount, note: a.note, description: a.description, tags: [], photoIds: [],
      },
    }]);
    // the payment method the link names is gone: said in words, for UnFuel to show
    if (outcome.status === "rejected") return { ok: false, status: 422, error: `UnMoney could not add it: ${outcome.error}. Check where UnFuel's entries go, under More › UnFuel.` };
    await ctx.db.insert("syncOps", { userId, opId, kind: "transactions.create", status: "applied", idMap: outcome.idMap });
    await ctx.db.patch(link._id, { received: link.received + 1, lastReceivedAt: Date.now() });
    return { ok: true, again: false, transactionId: transactionOf(ctx, outcome.idMap) };
  },
});

const text = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } });
const cut = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");
/** "2026-02-31" parses to March: a date that does not print back the same is not a date. */
function isRealDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

/**
 * POST /unfuel/<token>, from UnFuel's server. The body is JSON:
 * `{ v: 1, source: "unfuel", ref, amount: "1000.00", currency: "INR", date: "YYYY-MM-DD", time: "HH:mm" | null, note, description, kind?: "upkeep" }`.
 * The reply is plain text, one sentence UnFuel can show: 200 added (or already there, with `X-UnMoney-Url`
 * saying where the entry is in the app, for UnFuel to link to), 400 a body that
 * is not a fill-up, 401 a link that no longer works, 422 a fill-up this ledger cannot take.
 */
export const receive = httpAction(async (ctx, req) => {
  const token = new URL(req.url).pathname.split("/").filter(Boolean)[1] ?? "";
  const linkId = token ? await ctx.runQuery(internal.unFuel.linkForToken, { tokenHash: await sha256(token) }) : null;
  if (!linkId) return text("This UnMoney link no longer works. In UnMoney, open More › UnFuel and copy a new link.", 401);

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return text("That is too much for one fill-up.", 413);
  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BYTES) return text("That is too much for one fill-up.", 413);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return text("That is not a fill-up.", 400);
  }
  const ref = typeof body.ref === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.ref) ? body.ref : "";
  const amount = typeof body.amount === "string" && /^\d{1,12}(\.\d{1,3})?$/.test(body.amount) ? body.amount : "";
  const currency = typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency) ? body.currency : "";
  const date = typeof body.date === "string" && isRealDate(body.date) ? body.date : "";
  const time = typeof body.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(body.time) ? body.time : undefined;
  if (body.v !== 1 || body.source !== "unfuel" || !ref || !amount || !currency || !date) return text("That is not a fill-up.", 400);

  const upkeep = body.kind === "upkeep";
  const pick = upkeep ? await askUpkeepCategory(ctx, linkId, currency) : null;
  const added: Added = await ctx.runMutation(internal.unFuel.addEntry, {
    linkId, ref, amount, currency, date, time, note: cut(body.note, MAX_NOTE) || "Fuel", description: cut(body.description, MAX_DESCRIPTION) || undefined, upkeep,
    // the ids are the user's own, as validateUpkeepAnswer took them from their categories
    pick: (pick ?? undefined) as Infer<typeof pickArg> | undefined,
  });
  if (!added.ok) return text(added.error, added.status);
  // where the entry is in the app, for UnFuel to link to; the same answer for one that was already in
  const at = added.transactionId && process.env.SITE_URL ? { "X-UnMoney-Url": `${process.env.SITE_URL.replace(/\/$/, "")}/t/${added.transactionId}` } : undefined;
  return text(added.again ? "Already in UnMoney." : "Added to UnMoney.", 200, at);
});
