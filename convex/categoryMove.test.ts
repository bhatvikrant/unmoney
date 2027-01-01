/// <reference types="vite/client" />
/** Moving categories against the real server functions: what the server stores, what the device works out, and the background job between them. */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { filedSnapshot, filer } from "../shared/filing";
import { applyOp, emptySnapshot, TABLES, type Op, type Snapshot } from "../shared/ops";
import { accountsList, budgetStatus, statsByCategory, statsEntries, statsTrend } from "../shared/views";

const modules = import.meta.glob("./**/*.ts");
beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-06-15T10:00:00Z") }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const user = async (email: string) => {
    const userId = await t.run((ctx) => ctx.db.insert("users", { email }));
    const as = t.withIdentity({ subject: `${userId}|session` });
    let n = 0;
    const op = (kind: string, args: unknown): Op => ({ id: `${email}${++n}`, kind, args, at: Date.now() }) as Op;
    const send = async (o: Op) => (await as.mutation(api.sync.apply, { ops: [o] }))[0];
    const apply = async (kind: string, args: unknown) => { const r = await send(op(kind, args)); expect(r).toMatchObject({ status: "applied" }); return Object.values(r.status === "applied" ? r.idMap : {}); };
    await apply("settings.completeOnboarding", { currency: "INR" });
    const snapshot = async (): Promise<Snapshot> => {
      const s = emptySnapshot() as Record<string, unknown>;
      await t.run(async (ctx) => { for (const table of TABLES) s[table] = (await ctx.db.query(table as "transactions").collect()).filter((d) => d.userId === userId); });
      return s as Snapshot;
    };
    const cat = async (name: string, parentId?: string) => (await apply("categories.create", { type: "expense", name, parentId }))[0] as Id<"categories">;
    const account = (await snapshot()).accounts[0]._id;
    /** As an older app left it: stored exactly as given. */
    const raw = (x: Partial<Doc<"transactions">>) => t.run((ctx) => ctx.db.insert("transactions", { userId, type: "expense", date: "2026-03-05", accountId: account, amount: 100, note: "", tags: [], photoIds: [], ...x } as never)) as unknown as Promise<Id<"transactions">>;
    return { userId, as, op, send, apply, snapshot, cat, account, raw };
  };
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { t, user, settle };
}
const stats = (s: Snapshot) => statsByCategory(s, "2026-01-01", "2026-12-31", "expense");
/** What every entry says, but for its category: nothing here may ever change because a category moved. */
const contents = (s: Snapshot) => s.transactions.map(({ rev, categoryId, subcategoryId, ...x }) => { void rev; void categoryId; void subcategoryId; return x; });

test("main categories with entries left behind in their subcategories' old place add up, before any stored entry is repaired and after", async () => {
  const { user, settle, t } = await setup();
  const a = await user("a");
  // made-up amounts: what was filed right, and what the moved categories left behind as main rows
  const groups: Record<string, { right: Record<string, number>; left: Record<string, number>; total: number }> = {
    Travel: { right: { Trains: 1_000 }, left: { Flights: 20_000, Bike: 300_000, Trains: 4_000_000 }, total: 4_321_000 },
    Pets: { right: { Cat: 7, Dog: 60, Fish: 500, Bird: 4_000 }, left: { Cat: 30_000, Dog: 200_000, Fish: 1_000_000, Bird: 80_000_000 }, total: 81_234_567 },
  };
  const ids: Record<string, Id<"categories">> = {};
  for (const [main, g] of Object.entries(groups)) {
    ids[main] = await a.cat(main);
    for (const name of new Set([...Object.keys(g.right), ...Object.keys(g.left)])) ids[name] = await a.cat(name, ids[main]);
    for (const [name, amount] of Object.entries(g.right)) await a.raw({ categoryId: ids[main], subcategoryId: ids[name], amount });
    for (const [name, amount] of Object.entries(g.left)) await a.raw({ categoryId: ids[name], amount });
  }
  const check = (s: Snapshot) => {
    const r = stats(s);
    expect(r.items.map((i) => [i.name, i.amount])).toEqual([["Pets", 81_234_567], ["Travel", 4_321_000]]);
    for (const i of r.items) {
      expect(statsTrend(s, "expense", i.id, [{ key: "2026", from: "2026-01-01", to: "2026-12-31" }])[0].amount).toBe(i.amount);
      expect(i.children.reduce((x, c) => x + c.amount, 0)).toBe(i.amount);
    }
  };
  const before = await a.snapshot();
  check(before);
  check(filedSnapshot(before));
  vi.spyOn(console, "log").mockImplementation(() => {});
  await t.mutation(internal.refile.everyone, { dryRun: false });
  await settle();
  const after = await a.snapshot();
  check(after);
  expect(contents(after)).toEqual(contents(before));
});

describe("the device and the server agree", () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8])("after any run of changes, with entries misfiled by an older app among them (run %i)", async (run) => {
    let seed = run * 7919;
    const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
    const { user, settle } = await setup();
    const a = await user("a");
    const other = await user("b");
    const theirs = await other.cat("Theirs");
    await other.raw({ categoryId: theirs, amount: 1 });
    const untouched = JSON.stringify(await other.snapshot());

    const ids = [];
    for (const x of ["A", "B", "C", "D"]) ids.push(await a.cat(x));
    for (const x of ["p", "q", "r"]) ids.push(await a.cat(x, ids[rnd(2)]));
    for (let i = 0; i < 12; i++) await a.raw({ categoryId: ids[rnd(7)], subcategoryId: rnd(2) ? ids[rnd(7)] : undefined, amount: 2 ** i });
    await a.apply("budgets.upsert", { categoryId: ids[rnd(7)], period: "yearly", amount: 5000 });
    await a.apply("budgets.upsert", { period: "yearly", amount: 50_000 });
    let sum = 2 ** 12 - 1;
    let applied = 0;

    for (let step = 0; step < 30; step++) {
      const [x, y] = [ids[rnd(7)], ids[rnd(7)]];
      const pick = (s: Snapshot) => s.transactions[rnd(s.transactions.length)]._id;
      const before = await a.snapshot();
      const entry = { type: "expense", date: "2026-04-01", accountId: a.account, categoryId: x, subcategoryId: rnd(2) ? y : undefined, amount: 1, note: "", tags: [], photoIds: [] };
      const [kind, args]: [string, unknown] = ([
        ["categories.update", { id: x, parentId: y }], ["categories.update", { id: x, parentId: y }], ["categories.update", { id: x, parentId: null }],
        ["categories.remove", { id: x }], ["categories.restore", { id: x }], ["categories.restore", { id: y }],
        ["categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [x], target: { id: y } }] }],
        ["categories.applyCleanup", { steps: [{ kind: "nest", id: x, parent: { id: y } }, { kind: "merge", sourceIds: [y], target: { id: ids[rnd(7)] } }] }],
        ["categories.undoCleanup", { id: before.categoryCleanups[0]?._id ?? "none" }],
        ["transactions.create", entry], ["transactions.update", { ...entry, id: pick(before), amount: undefined }],
        ["transactions.bulkUpdate", { ids: [pick(before), pick(before)], categoryId: x, subcategoryId: rnd(2) ? y : undefined }],
      ] as [string, unknown][])[rnd(12)];
      if (kind === "transactions.update") (args as { amount: number }).amount = before.transactions.find((d) => d._id === (args as { id: string }).id)!.amount;
      const o = a.op(kind, args);
      // what the phone shows at once, from the same starting point
      let local: Snapshot | null = null;
      try { local = applyOp(before, o, { userId: a.userId }).snap; } catch { /* refused on the device */ }
      const r = await a.send(o);
      expect([kind, r.status]).toEqual([kind, local ? "applied" : "rejected"]);
      // sometimes the background job lags behind by several changes
      if (rnd(3)) await settle();
      const now = await a.snapshot();
      if (!local) { expect(contents(now)).toEqual(contents(before)); continue; }
      applied++;
      if (kind === "transactions.create") sum += 1;
      const names = (s: Snapshot) => { const at = filer(s); return s.transactions.map((e) => { const f = at(e); return [e.amount, ...[f.main, f.sub].map((i) => s.categories.find((c) => c._id === i)?.name)]; }); };
      expect(names(now), kind).toEqual(names(local));
      expect(stats(now).total).toBe(sum);
      expect(stats(now).items.map((i) => [i.name, i.amount])).toEqual(stats(local).items.map((i) => [i.name, i.amount]));
      expect(budgetStatus(now, "yearly", "2026")!.total!.spent).toBe(budgetStatus(local, "yearly", "2026")!.total!.spent);
      expect(now.transactions.length).toBe(before.transactions.length + (kind === "transactions.create" ? 1 : 0));
    }
    await settle();
    expect(applied).toBeGreaterThan(8);
    expect(JSON.stringify(await other.snapshot())).toBe(untouched);
  }, 60_000);
});

test("merging a main category takes along misfiled entries of a subcategory folded into its namesake", async () => {
  const { user, settle } = await setup();
  const a = await user("a");
  const [from, to] = [await a.cat("From"), await a.cat("To")];
  const [twinA, twinB] = [await a.cat("Twin", from), await a.cat("Twin", to)];
  const entry = await a.raw({ categoryId: twinA });
  await a.apply("categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [from], target: { id: to } }] });
  await settle();
  expect((await a.snapshot()).transactions.find((x) => x._id === entry)).toMatchObject({ categoryId: to, subcategoryId: twinB });
  // and its undo puts it back under the one it named
  const s = await a.snapshot();
  await a.apply("categories.undoCleanup", { id: s.categoryCleanups[0]._id });
  const back = await a.snapshot();
  expect(filer(back)(back.transactions[0])).toEqual({ main: from, sub: twinA });
});

describe("the background job", () => {
  test("a category moved again while the first move is still being filed ends where it was last put", async () => {
    const { t, user, settle } = await setup();
    const a = await user("a");
    const [x, p, q] = [await a.cat("X"), await a.cat("P"), await a.cat("Q")];
    await t.run(async (ctx) => { for (let i = 0; i < 700; i++) await ctx.db.insert("transactions", { userId: a.userId, type: "expense", date: "2026-03-05", accountId: a.account, categoryId: x, amount: 1, note: "", tags: [], photoIds: [] }); });
    const before = contents(await a.snapshot());
    await a.apply("categories.update", { id: x, parentId: p });
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
    await a.apply("categories.update", { id: x, parentId: q });
    await a.apply("categories.update", { id: x, parentId: null });
    await a.apply("categories.update", { id: x, parentId: q });
    await settle();
    const s = await a.snapshot();
    expect(new Set(s.transactions.map((e) => `${e.categoryId}|${e.subcategoryId}`))).toEqual(new Set([`${q}|${x}`]));
    expect(contents(s)).toEqual(before);
  }, 60_000);

  test("every entry it writes reaches the user's other devices, and it writes none that was right", async () => {
    const { user, settle } = await setup();
    const a = await user("a");
    const [x, p] = [await a.cat("X"), await a.cat("P")];
    const [mine, others] = [await a.raw({ categoryId: x }), await a.raw({ categoryId: p })];
    await a.apply("categories.update", { id: x, parentId: p });
    const before = await a.snapshot();
    await settle();
    const after = await a.snapshot();
    const rev = (s: Snapshot, id: string) => (s.transactions.find((e) => e._id === id) as { rev?: number }).rev ?? 0;
    expect(rev(after, mine)).toBeGreaterThan(rev(before, mine));
    expect(rev(after, others)).toBe(rev(before, others));
  });

  test("a category made, used and moved offline, then synced in one go, is stored where it ended", async () => {
    const { user, settle } = await setup();
    const a = await user("a");
    const p = await a.cat("P");
    const ops = [a.op("categories.create", { type: "expense", name: "X" })];
    const made = applyOp(await a.snapshot(), ops[0], { userId: a.userId }).result as string;
    ops.push(a.op("transactions.create", { type: "expense", date: "2026-04-01", accountId: a.account, categoryId: made, amount: 5, note: "", tags: [], photoIds: [] }), a.op("categories.update", { id: made, parentId: p }));
    for (const r of await a.as.mutation(api.sync.apply, { ops })) expect(r.status).toBe("applied");
    await settle();
    const s = await a.snapshot();
    expect(s.transactions[0]).toMatchObject({ categoryId: p, subcategoryId: s.categories.find((c) => c.name === "X")!._id });
  });

  test("a new subcategory, a rename, a reorder or a move to where it already is starts no job", async () => {
    const { t, user, settle } = await setup();
    const a = await user("a");
    const p = await a.cat("P");
    const x = await a.cat("X", p);
    await settle();
    const jobs = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("refile")).length);
    const had = await jobs();
    await a.apply("categories.update", { id: x, name: "Y", parentId: p });
    await a.apply("categories.update", { id: x, name: "Z" });
    expect([had, await jobs()]).toEqual([0, 0]);
  });

  test("an account deleted meanwhile leaves it nothing to do", async () => {
    const { t, user, settle } = await setup();
    const a = await user("a");
    const [x, p] = [await a.cat("X"), await a.cat("P")];
    await a.raw({ categoryId: x });
    await a.apply("categories.update", { id: x, parentId: p });
    await t.run(async (ctx) => { for (const table of ["transactions", "categories"] as const) for (const d of await ctx.db.query(table).collect()) await ctx.db.delete(d._id); await ctx.db.delete(a.userId); });
    await settle();
    expect((await a.snapshot()).transactions).toEqual([]);
  });
});

test("the one-off repair covers every user, mixed damage, repeats and bookmarks, and never a label it could not show", async () => {
  const { t, user, settle } = await setup();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const people = [];
  for (const email of ["a", "b", "c"]) {
    const u = await user(email);
    const [x, p] = [await u.cat("X"), await u.cat("P")];
    const [gone, out] = [await u.cat("Gone", x), await u.cat("Out", p)];
    await u.apply("categories.remove", { id: gone });
    for (let i = 0; i < 90; i++) await u.raw({ categoryId: x, amount: 1 + i, note: `n${i}`, tags: ["t"], description: "d" });
    const kept = await u.raw({ categoryId: x, subcategoryId: gone });
    await u.raw({ categoryId: p, subcategoryId: out });
    await u.raw({ categoryId: p });
    await u.raw({ type: "transfer", toAccountId: u.account, categoryId: undefined });
    await u.raw({ type: "income", categoryId: undefined });
    const template = { type: "expense" as const, accountId: u.account, categoryId: x, amount: 9, note: "keep me", tags: ["t"] };
    await t.run(async (ctx) => {
      await ctx.db.insert("bookmarks", { userId: u.userId, order: 0, template });
      await ctx.db.insert("repeats", { userId: u.userId, kind: "repeat", frequency: "monthly", startDate: "2026-01-01", nextDate: "2026-07-01", active: true, template } as never);
      // as the old app did it: the category alone
      await ctx.db.patch(x, { parentId: p });
      await ctx.db.patch(out, { parentId: undefined });
    });
    people.push({ ...u, x, p, out, gone, kept });
  }
  const before = await Promise.all(people.map((u) => u.snapshot()));
  const repair = async (args: { dryRun?: boolean }) => { await t.mutation(internal.refile.everyone, args); await settle(); return log.mock.calls.at(-1)![0] as string; };

  expect(await repair({})).toMatch(/nothing written: 279 of \d+/); // per person: 90 left behind, 1 moved out, a bookmark and a repeat
  expect(await Promise.all(people.map((u) => u.snapshot()))).toEqual(before);
  expect(await repair({ dryRun: false })).toMatch(/done: 279 of \d+/);
  for (const [i, u] of people.entries()) {
    const s = await u.snapshot();
    expect(contents(s)).toEqual(contents(before[i]));
    expect(stats(s)).toEqual(stats(before[i]));
    expect(s.transactions.filter((e) => e.categoryId === u.p && e.subcategoryId === u.x)).toHaveLength(90);
    expect(s.transactions.find((e) => e._id === u.kept)).toMatchObject({ categoryId: u.x, subcategoryId: u.gone });
    for (const d of [s.bookmarks[0], s.repeats[0]]) expect(d.template).toEqual({ ...before[i].bookmarks[0].template, categoryId: u.p, subcategoryId: u.x });
    for (const table of TABLES) expect(s[table].length, table).toBe(before[i][table].length);
    for (const table of ["categories", "budgets", "accounts", "settings"] as const) expect(s[table]).toEqual(before[i][table]);
  }
  expect(await repair({ dryRun: false })).toMatch(/done: 0 of/);
}, 60_000);

test("an entry added offline to a category deleted on another device syncs and stays, next to the rest of that batch", async () => {
  const { user, settle } = await setup();
  const a = await user("a");
  const [x, p] = [await a.cat("X"), await a.cat("P")];
  const entry = (categoryId: string, amount: number) => ({ type: "expense", date: "2026-04-01", accountId: a.account, categoryId, amount, note: "", tags: [], photoIds: [] });
  const ops = [a.op("transactions.create", entry(x, 5)), a.op("transactions.create", entry(p, 6))]; // queued offline
  await a.apply("categories.remove", { id: x });
  for (const r of await a.as.mutation(api.sync.apply, { ops })) expect(r).toMatchObject({ status: "applied" });
  await settle();
  const s = await a.snapshot();
  expect(s.transactions.map((e) => [e.categoryId, e.amount])).toEqual([[x, 5], [p, 6]]);
  expect(stats(s).total).toBe(11);
});

test("an entry, a transfer and a card payment made offline with a payment method deleted on another device sync and stay", async () => {
  const { user, settle } = await setup();
  const a = await user("a");
  const x = await a.cat("X");
  const make = async (name: string, over: object = {}) => {
    await a.apply("accounts.create", { name, kind: "bank", initialBalance: 0, includeInTotals: true, hidden: false, transferAsExpense: false, ...over });
    return (await a.snapshot()).accounts.find((acc) => acc.name === name)!._id;
  };
  const [gone, bank] = [await make("Gone"), await make("Stays")];
  const card = await make("Plastic", { kind: "card", billingAccountId: bank, settlementDay: 1, paymentDay: 15 });
  const entry = (over: object) => ({ type: "expense", date: "2026-04-01", accountId: gone, categoryId: x, amount: 5, note: "", tags: [], photoIds: [], ...over });
  const ops = [a.op("transactions.create", entry({})), a.op("transactions.create", entry({ type: "transfer", categoryId: undefined, accountId: bank, toAccountId: gone, amount: 6 })), a.op("accounts.payCard", { id: card, amount: 7, date: "2026-04-02", fromAccountId: gone })];
  await a.apply("accounts.remove", { id: gone });
  for (const r of await a.as.mutation(api.sync.apply, { ops })) expect(r).toMatchObject({ status: "applied" });
  await settle();
  expect((await a.snapshot()).transactions.map((e) => [e.amount, e.accountId, e.toAccountId])).toEqual([[5, gone, undefined], [6, bank, gone], [7, gone, card]]);
});

/**
 * Two devices, each working offline on its own copy and syncing now and then, while categories are moved,
 * deleted and restored and payment methods deleted and restored on either. What a device let its user save
 * must be there in the end, with every figure agreeing: this is what "no entry is ever lost" means.
 */
describe("two devices working offline", () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("nothing either one saved is lost, whatever the other deleted or moved meanwhile (run %i)", async (run) => {
    let seed = run * 104_729;
    const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
    const { user, settle } = await setup();
    const u = await user("a");
    const cats: Id<"categories">[] = [];
    for (const x of ["A", "B", "C"]) cats.push(await u.cat(x));
    for (const x of ["p", "q", "r"]) cats.push(await u.cat(x, cats[rnd(3)]));
    const method = { kind: "bank", initialBalance: 0, includeInTotals: true, hidden: false, transferAsExpense: false };
    const banks: Id<"accounts">[] = [];
    for (const name of ["One", "Two", "Three", "Pays"]) banks.push((await u.apply("accounts.create", { ...method, name }))[0] as Id<"accounts">);
    // billed to one that is never deleted, as the app asks for
    const card = (await u.apply("accounts.create", { ...method, name: "Plastic", kind: "card", billingAccountId: banks[3], settlementDay: 1, paymentDay: 15 }))[0] as Id<"accounts">;

    const start = await u.snapshot();
    const devices = [0, 1].map(() => ({ view: start, queue: [] as Op[] }));
    const saved = new Map<string, { amount: number; from: string; to?: string; type: string }>();
    let late = 0;
    const sync = async (d: (typeof devices)[number]) => {
      const now = await u.snapshot();
      for (const o of d.queue) {
        const args = o.args as { accountId?: string; fromAccountId?: string; categoryId?: string };
        const gone = now.accounts.some((a) => a.deletedAt && (a._id === args.accountId || a._id === args.fromAccountId)) || now.categories.some((c) => c.deletedAt && c._id === args.categoryId);
        const isEntry = o.kind.startsWith("transactions.") || o.kind === "accounts.payCard";
        if (isEntry && gone) late++;
        const r = await u.send(o);
        // a move or a restore the other device made impossible may be refused; an entry never
        if (isEntry) expect([o.kind, r]).toEqual([o.kind, expect.objectContaining({ status: "applied" })]);
      }
      d.queue = [];
      d.view = await u.snapshot();
    };

    for (let step = 0; step < 60; step++) {
      const w = rnd(2);
      const d = devices[w];
      const [cat, other] = [cats[rnd(6)], cats[rnd(6)]];
      // the form offers only what this device believes is there
      const live = d.view.categories.filter((c) => cats.includes(c._id) && !c.deletedAt);
      const open = d.view.accounts.filter((a) => banks.includes(a._id) && !a.deletedAt);
      const c = live[rnd(live.length)];
      const [from, to] = [open[rnd(open.length)], open[rnd(open.length)]];
      const note = `d${w}s${step}`;
      const entry = { type: "expense", date: "2026-04-01", accountId: from._id, categoryId: c?.parentId ?? c?._id, subcategoryId: c?.parentId ? c._id : undefined, amount: step + 1, note, tags: [], photoIds: [] };
      // entries this device made itself, so the two never edit the same one
      const mine = d.view.transactions.filter((x) => x.type === "expense" && x.note.startsWith(`d${w}`) && start.accounts.some((a) => a._id === x.accountId));
      const edit = mine[rnd(mine.length || 1)];
      const today: [string, unknown][] = [
        ...(c ? [["transactions.create", entry], ["transactions.create", entry], ["transactions.create", entry]] as [string, unknown][] : []),
        ...(c && edit && !edit._id.startsWith("local") ? [["transactions.update", { ...entry, id: edit._id, note: edit.note }]] as [string, unknown][] : []),
        ...(from._id !== to._id ? [["transactions.create", { ...entry, type: "transfer", categoryId: undefined, subcategoryId: undefined, toAccountId: to._id }]] as [string, unknown][] : []),
        ["accounts.payCard", { id: card, amount: step + 1, date: "2026-04-02", fromAccountId: from._id }],
        ["categories.update", { id: cat, parentId: rnd(2) ? other : null }], ["categories.update", { id: cat, parentId: rnd(2) ? other : null }],
        ["categories.remove", { id: cat }], ["categories.restore", { id: other }],
        ["accounts.remove", { id: banks[rnd(3)] }], ["accounts.restore", { id: banks[rnd(3)] }],
      ];
      const [kind, args] = today[rnd(today.length)];
      const o = { ...u.op(kind, args), id: `${note}-${kind}` } as Op;
      // an edit of an entry the server has not given an id yet is the store's business (src/lib/replay.ts), not this test's
      if (kind === "transactions.update" && !(await u.snapshot()).transactions.some((x) => x._id === edit._id)) continue;
      try { d.view = applyOp(d.view, o, { userId: u.userId }).snap; } catch { continue; } // refused on the spot: the user was told
      d.queue.push(o);
      if (kind === "transactions.create") { const a = args as typeof entry & { toAccountId?: string }; saved.set(note, { amount: a.amount, from: a.accountId, to: a.toAccountId, type: a.type }); }
      if (kind === "transactions.update") saved.set(edit.note, { amount: entry.amount, from: entry.accountId, type: "expense" });
      if (kind === "accounts.payCard") saved.set(`card${step + 1}`, { amount: step + 1, from: from._id, to: card, type: "transfer" });
      if (rnd(8) === 0) await sync(d);
    }
    for (const d of devices) await sync(d);
    await settle();

    const end = await u.snapshot();
    const key = (x: Doc<"transactions">) => (x.note === "Plastic payment" ? `card${x.amount}` : x.note);
    expect(Object.fromEntries(end.transactions.map((x) => [key(x), [x.amount, x.accountId, x.toAccountId, x.type]]))).toEqual(Object.fromEntries([...saved].map(([k, x]) => [k, [x.amount, x.from, x.to, x.type]])));
    expect(end.transactions).toHaveLength(saved.size);

    // every figure agrees, deleted categories included
    const spent = [...saved.values()].filter((x) => x.type === "expense").reduce((s, x) => s + x.amount, 0);
    const r = stats(filedSnapshot(end));
    expect([r.total, r.items.reduce((s, i) => s + i.amount, 0)]).toEqual([spent, spent]);
    for (const i of r.items) {
      expect(statsTrend(filedSnapshot(end), "expense", i.id, [{ key: "2026", from: "2026-01-01", to: "2026-12-31" }])[0].amount).toBe(i.amount);
      expect(statsEntries(filedSnapshot(end), "2026-01-01", "2026-12-31", "expense").filter((e) => e.bucket === i.id).reduce((s, e) => s + e.amount, 0)).toBe(i.amount);
    }
    // and once every method is back, each balance is what was saved on it
    for (const id of banks) if (end.accounts.find((a) => a._id === id)!.deletedAt) await u.apply("accounts.restore", { id });
    const rows = accountsList(await u.snapshot(), "2026-12-31").accounts;
    for (const id of [...banks, card]) expect(rows.find((a) => a._id === id)!.balance).toBe([...saved.values()].reduce((s, x) => s + (x.to === id ? x.amount : 0) - (x.from === id ? x.amount : 0), 0));
    lateTotal += late;
  });
  let lateTotal = 0;
  // without these the runs above would prove nothing
  test("the runs did save entries on things already deleted", () => { expect(lateTotal).toBeGreaterThan(20); });
});

test("entries made offline with a payment method merged away or deleted for good on another device sync and stay", async () => {
  const { t, user } = await setup();
  const u = await user("a");
  const method = { kind: "bank", initialBalance: 0, includeInTotals: true, hidden: false, transferAsExpense: false };
  const make = async (name: string) => (await u.apply("accounts.create", { ...method, name }))[0] as Id<"accounts">;
  const [merged, kept, gone] = [await make("Merged"), await make("Kept"), await make("Gone")];
  const food = await u.cat("Snacks");
  const entry = (accountId: string, note: string) => u.op("transactions.create", { type: "expense", date: "2026-05-01", accountId, categoryId: food, amount: 100, note, tags: [], photoIds: [] });
  await u.send(entry(gone, "old"));
  await u.apply("accounts.merge", { sourceIds: [merged], targetId: kept });
  await u.apply("accounts.remove", { id: gone });
  await u.apply("accounts.permanentlyDelete", { id: gone });
  const late = [entry(merged, "on merged"), entry(gone, "on gone"), entry(kept, "on kept")];
  for (let i = 0; i < 2; i++) expect((await u.as.mutation(api.sync.apply, { ops: late })).map((r) => r.status)).toEqual(["applied", "applied", "applied"]); // the retry adds nothing
  const s = await u.snapshot();
  expect(s.transactions.map((x) => [x.note, x.accountId])).toEqual([["on merged", kept], ["on gone", gone], ["on kept", kept]]);
  expect(s.accounts.find((a) => a._id === gone)).toMatchObject({ name: "Gone", deletedAt: expect.any(Number) });
  expect(s.accounts.find((a) => a._id === gone)).not.toHaveProperty("purgedAt");
  // a method made and merged away in one offline batch never had an id to remember
  const made = u.op("accounts.create", { ...method, name: "Brief" });
  const r = await u.as.mutation(api.sync.apply, { ops: [made, u.op("accounts.merge", { sourceIds: [`tmp_${made.id}_1`], targetId: kept })] });
  expect(r.map((x) => x.status)).toEqual(["applied", "applied"]);
  expect((await u.snapshot()).accounts.find((a) => a._id === kept)!.mergedIds).toEqual([merged]);
  void t;
});
