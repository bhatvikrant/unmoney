/**
 * Server side of the op pipeline: load the tables an op needs into a Snapshot, run the shared
 * reducer, then write the difference back (inserts for temporary ids, replaces for changed
 * documents, deletes for missing ones) and report which real id each temporary id received.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { notePhotos } from "./photos";
import { deleteSynced, insertSynced, patchSynced, replaceSynced } from "./changes";
import {
  applyOp, draftScope, emptySnapshot, horizonFor, isTmpId, mergeTxScopes, OP_TABLES, rewriteIds, tmpIdsIn, txScope, type Op, type OpKind, type Snapshot, type Table, type TxScope,
} from "../../shared/ops";

export async function loadTable<T extends Table>(ctx: QueryCtx | MutationCtx, userId: Id<"users">, table: T): Promise<Doc<T>[]> {
  const byUser = (t: "settings" | "accountGroups" | "accounts" | "repeats" | "bookmarks" | "budgets" | "currencies" | "categoryCleanups" | "history" | "drafts") =>
    ctx.db.query(t).withIndex("by_user", (q) => q.eq("userId", userId)).collect();
  let docs: unknown[];
  switch (table) {
    case "categories": {
      const [e, i] = await Promise.all([
        ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId).eq("type", "expense")).collect(),
        ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId).eq("type", "income")).collect(),
      ]);
      docs = [...e, ...i];
      break;
    }
    case "transactions":
      docs = await ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).collect();
      break;
    case "notes":
      docs = await ctx.db.query("notes").withIndex("by_user_date", (q) => q.eq("userId", userId)).collect();
      break;
    default:
      docs = await byUser(table as "settings");
  }
  return docs as Doc<T>[];
}

/** The user's entries an op scope names, read through indexes; never the whole table unless `all`. */
export async function loadTransactions(ctx: QueryCtx | MutationCtx, userId: Id<"users">, scope: TxScope): Promise<Doc<"transactions">[]> {
  if (scope.all) return loadTable(ctx, userId, "transactions");
  const found = new Map<string, Doc<"transactions">>();
  const add = (docs: (Doc<"transactions"> | null)[]) => { for (const d of docs) if (d && d.userId === userId) found.set(d._id, d); };
  const byId = async (ids: string[] | undefined) => {
    const real = (ids ?? []).filter((id) => !isTmpId(id)).map((id) => ctx.db.normalizeId("transactions", id)).filter((id) => id !== null);
    const docs = await Promise.all(real.map((id) => ctx.db.get(id)));
    add(docs);
    return docs;
  };
  const series = async (repeatIds: (string | undefined)[]) => {
    const real = [...new Set(repeatIds)].filter((id): id is string => !!id && !isTmpId(id)).map((id) => ctx.db.normalizeId("repeats", id)).filter((id) => id !== null);
    for (const docs of await Promise.all(real.map((id) => ctx.db.query("transactions").withIndex("by_repeat", (q) => q.eq("repeatId", id)).collect()))) add(docs);
  };
  await byId(scope.ids);
  const members = await byId(scope.seriesOf);
  await series([...members.map((d) => d?.repeatId), ...(scope.repeatIds ?? [])]);
  const accounts = (scope.accountIds ?? []).filter((id) => !isTmpId(id)).map((id) => ctx.db.normalizeId("accounts", id)).filter((id) => id !== null);
  for (const accountId of accounts) {
    const [from, to] = await Promise.all([
      ctx.db.query("transactions").withIndex("by_user_account", (q) => q.eq("userId", userId).eq("accountId", accountId)).collect(),
      ctx.db.query("transactions").withIndex("by_user_to_account", (q) => q.eq("userId", userId).eq("toAccountId", accountId)).collect(),
    ]);
    add(from);
    add(to);
  }
  for (const docs of await Promise.all((scope.sipIds ?? []).map((sipId) => ctx.db.query("transactions").withIndex("by_sip", (q) => q.eq("sipId", sipId)).collect()))) add(docs);
  for (const docs of await Promise.all((scope.dates ?? []).map((date) => ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date)).collect()))) add(docs);
  const byCategory = (categoryId: Id<"categories">) => ctx.db.query("transactions").withIndex("by_user_category", (q) => q.eq("userId", userId).eq("categoryId", categoryId)).collect();
  const categories = new Set<string>();
  for (const cleanupId of scope.cleanupIds ?? []) {
    const id = ctx.db.normalizeId("categoryCleanups", cleanupId);
    const record = id ? await ctx.db.get(id) : null;
    if (!record || record.userId !== userId) continue;
    await byId(record.entries.map((e) => e.id));
    for (const c of record.createdCategoryIds) categories.add(c);
  }
  for (const c of scope.categoryIds ?? []) categories.add(c);
  for (const raw of categories) {
    const id = isTmpId(raw) ? null : ctx.db.normalizeId("categories", raw);
    const cat = id ? await ctx.db.get(id) : null;
    if (!id || !cat || cat.userId !== userId) continue;
    add(await byCategory(id));
    // one that moved in under it may still have entries naming only themselves (shared/filing.ts). Added while iterating: a Set visits them too
    for (const sub of await ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId).eq("type", cat.type)).collect()) if (sub.parentId === id) categories.add(sub._id);
    // an entry filed under a subcategory carries its parent, now or at the time, as categoryId
    add(await ctx.db.query("transactions").withIndex("by_user_subcategory", (q) => q.eq("userId", userId).eq("subcategoryId", id)).collect());
  }
  return [...found.values()];
}

/** The user's drafts with these ids; all of them when `ids` is null. */
async function loadDrafts(ctx: QueryCtx | MutationCtx, userId: Id<"users">, ids: string[] | null): Promise<Doc<"drafts">[]> {
  if (!ids) return loadTable(ctx, userId, "drafts");
  const real = [...new Set(ids)].filter((id) => !isTmpId(id)).map((id) => ctx.db.normalizeId("drafts", id)).filter((id) => id !== null);
  return (await Promise.all(real.map((id) => ctx.db.get(id)))).filter((d): d is Doc<"drafts"> => d !== null && d.userId === userId);
}

/** The drafts a batch needs (shared/ops.ts draftScope): null, all of them, as soon as one op needs them all. */
function draftsFor(ops: Op[]): string[] | null {
  const scopes = ops.map(draftScope);
  return scopes.some((s) => s === null) ? null : scopes.flatMap((s) => s ?? []);
}

export async function loadSnapshot(ctx: QueryCtx | MutationCtx, userId: Id<"users">, tables: Iterable<Table>, scope: TxScope = { all: true }, drafts: string[] | null = null): Promise<Snapshot> {
  const snap = emptySnapshot();
  await Promise.all([...tables].map(async (t) => {
    (snap as Record<Table, unknown[]>)[t] = t === "transactions" ? await loadTransactions(ctx, userId, scope) : t === "drafts" ? await loadDrafts(ctx, userId, drafts) : await loadTable(ctx, userId, t);
  }));
  return snap;
}

/**
 * The entries a batch needs. An op may name a series by an entry an earlier op in the same batch
 * created; the database cannot say which series that is, so a dry run over the scoped snapshot
 * finds the schedule each such entry belongs to.
 */
async function scopeFor(ctx: MutationCtx, userId: Id<"users">, ops: Op[], tables: Set<Table>): Promise<TxScope> {
  let scope = mergeTxScopes(ops.map(txScope));
  if (!tables.has("transactions") || scope.all) return scope;
  // repeats.catchUp names no entries, yet must not add one a schedule already has for a date (its next date
  // moved back by hand, or a device got there first): load the entries of the schedules that are due.
  const days = ops.flatMap((op) => (op.kind === "repeats.catchUp" && typeof (op.args as { today?: unknown })?.today === "string" ? [(op.args as { today: string }).today] : []));
  if (days.length) {
    const [settings, repeats] = await Promise.all([loadTable(ctx, userId, "settings"), loadTable(ctx, userId, "repeats")]);
    const horizon = days.map((d) => horizonFor(settings[0] ?? null, d)).sort().at(-1)!;
    scope = mergeTxScopes([scope, { repeatIds: repeats.filter((r) => r.active && r.nextDate <= horizon).map((r) => r._id) }]);
  }
  if (!scope.seriesOf?.some(isTmpId)) return scope;
  const wanted = new Set(scope.seriesOf.filter(isTmpId));
  const repeatIds = new Set<string>();
  let snap = await loadSnapshot(ctx, userId, tables, scope, draftsFor(ops));
  for (const op of ops) {
    try { snap = applyOp(snap, op, { userId }).snap; } catch { continue; }
    for (const t of snap.transactions) if (wanted.has(t._id) && t.repeatId) repeatIds.add(t.repeatId);
  }
  return mergeTxScopes([scope, { repeatIds: [...repeatIds] }]);
}

export type OpOutcome = { id: string; status: "applied"; idMap: Record<string, string> } | { id: string; status: "rejected"; error: string };

function stableJSON(v: unknown): string {
  return JSON.stringify(v, (_k, val) => (val && typeof val === "object" && !Array.isArray(val) ? Object.fromEntries(Object.keys(val).sort().map((k) => [k, (val as Record<string, unknown>)[k]])) : val));
}

/**
 * Run ops in order against the user's documents and persist the result. Each op is applied
 * atomically to an in-memory snapshot; one that throws is reported as rejected and leaves no
 * trace, the rest still go through. Returns one outcome per op, in order.
 */
export async function runOps(ctx: MutationCtx, userId: Id<"users">, ops: Op[]): Promise<OpOutcome[]> {
  const tables = new Set<Table>();
  for (const op of ops) for (const t of OP_TABLES[op.kind as OpKind] ?? []) tables.add(t);
  const before = await loadSnapshot(ctx, userId, tables, await scopeFor(ctx, userId, ops, tables), draftsFor(ops));
  let snap = before;
  const outcomes: OpOutcome[] = [];
  const applied: Op[] = [];
  for (const op of ops) {
    try {
      if (!(op.kind in OP_TABLES)) throw new Error(`Unknown op ${op.kind}`);
      snap = applyOp(snap, op, { userId }).snap;
      applied.push(op);
      outcomes.push({ id: op.id, status: "applied", idMap: {} });
    } catch (e) {
      outcomes.push({ id: op.id, status: "rejected", error: e instanceof Error ? e.message : String(e) });
    }
  }
  const idMap = await writeDiff(ctx, userId, before, snap, tables);
  // A category that moved: what is stored under it follows in the background, however much there is (convex/refile.ts).
  const parents = new Map(before.categories.map((c) => [c._id as string, c.parentId]));
  for (const c of snap.categories) {
    if (parents.get(c._id) === c.parentId) continue;
    // one just made has nothing filed under it, unless it was also moved in this batch (all done offline)
    if (!parents.has(c._id) && !applied.some((op) => op.kind === "categories.update" || op.kind === "categories.applyCleanup")) continue;
    await ctx.scheduler.runAfter(0, internal.refile.category, { userId, categoryId: (idMap[c._id] ?? c._id) as Id<"categories"> });
  }
  // A wipe or restore done in chunks named only the entries the device knew; sweep the rest away.
  const sweep = applied.some((op) => (op.kind === "backup.wipeAll" || op.kind === "backup.restore") && (op.args as { entries?: boolean }).entries === false);
  if (sweep) await ctx.scheduler.runAfter(0, internal.sync.sweepEntries, { userId, before: Date.now() });
  for (const o of outcomes) {
    if (o.status !== "applied") continue;
    const prefix = `tmp_${o.id}_`;
    for (const [tmp, real] of Object.entries(idMap)) if (tmp.startsWith(prefix)) o.idMap[tmp] = real;
  }
  return outcomes;
}

/** Left out of what is written and of the comparison: the database's own fields, and the change number the write sets afresh. */
const SYSTEM = new Set(["_id", "_creationTime", "rev"]);

function fields(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) if (!SYSTEM.has(k) && v !== undefined) out[k] = v;
  return out;
}

async function writeDiff(ctx: MutationCtx, userId: Id<"users">, before: Snapshot, after: Snapshot, tables: Set<Table>): Promise<Record<string, string>> {
  const idMap: Record<string, string> = {};
  const inserted: { table: Table; id: string; doc: Record<string, unknown> }[] = [];
  const replaced: { table: Table; id: string; doc: Record<string, unknown> }[] = [];
  const deleted: { table: Table; id: string }[] = [];
  for (const table of tables) {
    const prev = new Map(before[table].map((d) => [d._id as string, d as Record<string, unknown>]));
    const seen = new Set<string>();
    for (const d of after[table] as Record<string, unknown>[]) {
      const id = d._id as string;
      seen.add(id);
      if (isTmpId(id)) inserted.push({ table, id, doc: d });
      else {
        const old = prev.get(id);
        if (!old) continue; // vanished from the server meanwhile; nothing to replace
        if (stableJSON(fields(old)) !== stableJSON(fields(d))) replaced.push({ table, id, doc: d });
      }
    }
    for (const id of prev.keys()) if (!seen.has(id)) deleted.push({ table, id });
  }
  // Inserts in creation order; references to not-yet-inserted temporary ids are patched afterwards.
  inserted.sort((a, b) => a.doc._creationTime as number - (b.doc._creationTime as number));
  const fixups: { table: Table; id: string; doc: Record<string, unknown> }[] = [];
  for (const { table, id, doc } of inserted) {
    const body = fields(doc);
    const refs = tmpIdsIn(body);
    const unresolved = [...refs].some((r) => !(r in idMap));
    const value = rewriteIds(body, idMap) as Record<string, unknown>;
    if (unresolved) for (const [k, v] of Object.entries(value)) if (isTmpId(v)) delete value[k];
    const real = await insertSynced(ctx, userId, table, value);
    idMap[id] = real as string;
    if (unresolved) fixups.push({ table, id: real as string, doc: body });
  }
  for (const { table, id, doc } of fixups) {
    const value = rewriteIds(fields(doc), idMap) as Record<string, unknown>;
    await patchSynced(ctx, userId, id as Id<typeof table>, { ...value, userId });
  }
  for (const { id, doc } of replaced) {
    const value = rewriteIds(fields(doc), idMap) as Record<string, unknown>;
    await replaceSynced(ctx, userId, id as Id<Table>, value);
  }
  for (const { table, id } of deleted) await deleteSynced(ctx, userId, table, id as Id<Table>);
  if (tables.has("transactions")) {
    const touched = new Set([...replaced, ...deleted].filter((x) => x.table === "transactions").map((x) => x.id));
    const now = [...inserted, ...replaced].filter((x) => x.table === "transactions").map((x) => x.doc);
    await notePhotos(ctx, userId, before.transactions.filter((t) => touched.has(t._id)), now);
  }
  return idMap;
}
