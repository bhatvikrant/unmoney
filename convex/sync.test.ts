/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Op } from "../shared/ops";

const modules = import.meta.glob("./**/*.ts");

/** A signed-in user who finished onboarding, with Convex's real per-transaction limits enforced. */
async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com" }));
  const as = t.withIdentity({ subject: `${userId}|session` });
  let n = 0;
  const apply = async (kind: Op["kind"], args: unknown) => {
    const [r] = await as.mutation(api.sync.apply, { ops: [{ id: `op${++n}`, kind, args, at: Date.now() }] });
    return r;
  };
  await apply("settings.completeOnboarding", { currency: "USD" });
  const accounts = (await as.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[];
  const categories = (await as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[];
  const food = categories.find((c) => c.type === "expense" && c.name === "Food")!;
  const tx = (extra: Partial<Doc<"transactions">> = {}) => ({
    userId, type: "expense" as const, date: "2026-01-15", accountId: accounts[0]._id, categoryId: food._id, amount: 100, note: "", tags: [], photoIds: [], ...extra,
  });
  /** Insert entries directly, in chunks that stay under the per-transaction write limit. */
  const seed = async (count: number, make: (i: number) => Partial<Doc<"transactions">> = () => ({})) => {
    for (let start = 0; start < count; start += 10_000) {
      await t.run(async (ctx) => {
        for (let i = start; i < Math.min(count, start + 10_000); i++) await ctx.db.insert("transactions", tx(make(i)));
      });
    }
  };
  const all = () => t.run((ctx) => ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).collect());
  return { t, as, apply, userId, accounts, food, tx, seed, all };
}

const BIG = 33_000; // past Convex's 32,000-documents-read limit per function

describe("a ledger past Convex's read limit", () => {
  test("adding, editing and deleting an entry still sync", async () => {
    const { t, userId, apply, accounts, food, seed } = await setup();
    await seed(BIG, (i) => ({ date: `20${10 + (i % 16)}-0${1 + (i % 9)}-1${i % 10}` }));
    const created = await apply("transactions.create", { type: "expense", date: "2026-10-18", accountId: accounts[0]._id, categoryId: food._id, amount: 4200, note: "Lunch", tags: [], photoIds: [] });
    expect(created.status).toBe("applied");
    const id = Object.values(created.status === "applied" ? created.idMap : {})[0] as Id<"transactions">;
    expect((await apply("transactions.update", { id, type: "expense", date: "2026-10-18", accountId: accounts[0]._id, categoryId: food._id, amount: 5000, note: "Lunch", tags: [], photoIds: [] })).status).toBe("applied");
    expect((await apply("transactions.copy", { id, useToday: false })).status).toBe("applied");
    expect((await apply("transactions.remove", { id })).status).toBe("applied");
    // only the copy is left on that day
    const day = await t.run((ctx) => ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", "2026-10-18")).collect());
    expect(day.map((d) => d.amount)).toEqual([5000]);
  }, 120_000);

  test("the paginated subscription reads it a page at a time", async () => {
    const { as, seed } = await setup();
    await seed(BIG);
    let cursor: string | null = null;
    let total = 0;
    for (;;) {
      const res: { page: unknown[]; isDone: boolean; continueCursor: string } = await as.query(api.sync.transactionsPage, { paginationOpts: { numItems: 2000, cursor } });
      total += res.page.length;
      if (res.isDone) break;
      cursor = res.continueCursor;
    }
    expect(total).toBe(BIG);
  }, 120_000);

  test("the old whole-table query fails there, which is why the client moved off it", async () => {
    const { as, seed } = await setup();
    await seed(BIG);
    await expect(as.query(api.sync.table, { table: "transactions" })).rejects.toThrow();
  }, 120_000);

  test("an import that skips duplicates reads only the days it imports", async () => {
    const { apply, seed } = await setup();
    await seed(BIG, (i) => ({ date: `2015-01-${String(1 + (i % 28)).padStart(2, "0")}` }));
    await seed(1, () => ({ date: "2026-03-04", amount: 1250, note: "Coffee" }));
    const r = await apply("transactions.importRows", {
      rows: [
        { date: "2026-03-04", account: "Cash", category: "Food", amount: "12.50", type: "Expense", note: "Coffee" },
        { date: "2026-03-05", account: "Cash", category: "Food", amount: "3", type: "Expense", note: "Tea" },
      ],
      skipDuplicates: true,
    });
    expect(r.status).toBe("applied");
  }, 120_000);
});

describe("devices follow what changed, not whole tables", () => {
  const create = (accountId: Id<"accounts">, categoryId: Id<"categories">, note: string) =>
    ({ type: "expense", date: "2026-10-18", accountId, categoryId, amount: 4200, note, tags: [], photoIds: [] });

  test("a save sends only what it wrote, a delete sends its id, and nothing changed sends nothing", async () => {
    const { as, apply, accounts, food, seed } = await setup();
    await seed(500);
    const start = (await as.query(api.sync.head))!;
    expect(await as.query(api.sync.changes, { since: start })).toEqual({ rev: start, docs: {}, deleted: [] });

    const created = await apply("transactions.create", create(accounts[0]._id, food._id, "Lunch"));
    if (created.status !== "applied") throw new Error("not applied");
    const id = Object.values(created.idMap)[0];
    // the outcome says how far a device must have followed to have the save
    expect(created.rev).toBe(start + 1);
    const after = await as.query(api.sync.changes, { since: start });
    if (!after || after.reset) throw new Error("expected changes");
    expect(after.rev).toBe(start + 1);
    expect(Object.keys(after.docs)).toEqual(["transactions"]);
    expect(after.docs.transactions!.map((d) => [d._id, d.note])).toEqual([[id, "Lunch"]]);

    expect((await apply("transactions.remove", { id })).status).toBe("applied");
    const gone = await as.query(api.sync.changes, { since: start + 1 });
    if (!gone || gone.reset) throw new Error("expected changes");
    expect(gone.docs).toEqual({});
    expect(gone.deleted).toEqual([{ table: "transactions", id }]);
  });

  test("ops that change nothing hand out no number", async () => {
    const { as, apply } = await setup();
    const before = (await as.query(api.sync.head))!;
    const r = await apply("transactions.remove", { id: "kd7000000000000000000000000000000" });
    expect(r.status).toBe("rejected");
    expect(await as.query(api.sync.head)).toBe(before);
  });

  test("a device ahead of the server, or behind the deletes still kept, is told to load everything", async () => {
    const { t, as, apply, accounts, food } = await setup();
    const created = await apply("transactions.create", create(accounts[0]._id, food._id, "Tea"));
    if (created.status !== "applied") throw new Error("not applied");
    await apply("transactions.remove", { id: Object.values(created.idMap)[0] });
    const now = (await as.query(api.sync.head))!;
    expect(await as.query(api.sync.changes, { since: now + 5 })).toEqual({ rev: now, reset: true });
    // the tombstone is dropped: a device that last looked before it cannot hear about the delete
    await t.mutation(internal.sync.pruneTombstones, { cutoff: Date.now() + 1000 });
    expect(await as.query(api.sync.changes, { since: 1 })).toEqual({ rev: now, reset: true });
    expect(await as.query(api.sync.changes, { since: now })).toEqual({ rev: now, docs: {}, deleted: [] });
  });

  test("writes from the server's own jobs reach devices too", async () => {
    const { t, as, userId, apply, accounts, food } = await setup();
    await apply("transactions.create", { ...create(accounts[0]._id, food._id, "Rent"), date: "2026-01-01", repeat: { frequency: "monthly" } });
    const before = (await as.query(api.sync.head))!;
    await t.mutation(internal.repeats.materialiseUser, { userId, today: "2026-03-15" });
    const got = await as.query(api.sync.changes, { since: before });
    if (!got || got.reset) throw new Error("expected changes");
    expect(got.docs.transactions?.length).toBeGreaterThan(0);
    expect(got.docs.repeats?.length).toBe(1);
  });
});

describe("scoped ops behave as before", () => {
  test("editing 'this and future' changes only the later entries of that series", async () => {
    const { apply, accounts, food, all } = await setup();
    const base = { type: "expense", accountId: accounts[0]._id, categoryId: food._id, amount: 1000, note: "Rent", tags: [], photoIds: [] };
    await apply("transactions.create", { ...base, date: "2026-01-01", installment: { count: 3 } });
    await apply("transactions.create", { ...base, date: "2026-01-01", note: "Other" });
    const series = (await all()).filter((d) => d.repeatId).sort((a, b) => a.date.localeCompare(b.date));
    const r = await apply("transactions.update", { ...base, id: series[1]._id, date: series[1].date, amount: series[1].amount, note: "Rent (new)", scope: "future" });
    expect(r.status).toBe("applied");
    const after = await all();
    expect(after.filter((d) => d.note === "Rent (new)").map((d) => d.date).sort()).toEqual(["2026-02-01", "2026-03-01"]);
    expect(after.find((d) => d.note === "Other")).toBeTruthy();
  });

  test("a field cleared in an edit is cleared on the server, where its key never arrives", async () => {
    const { apply, accounts, food, all, as } = await setup();
    await apply("categories.create", { type: "expense", name: "Chips", parentId: food._id });
    await apply("categories.create", { type: "expense", name: "Marriage" });
    const cats = (await as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[];
    const id = (name: string) => cats.find((c) => c.name === name)!._id;
    const base = { type: "expense", date: "2026-01-10", accountId: accounts[0]._id, amount: 1200, note: "Saree", tags: [], photoIds: [] };
    await apply("transactions.create", { ...base, categoryId: food._id, subcategoryId: id("Chips"), time: "19:41", description: "Card alert", subAmount: 15, subCurrency: "EUR", exchangeRate: 0.0125 });
    const [made] = await all();
    expect(made.subcategoryId).toBe(id("Chips"));

    // JSON drops the undefined ones, as the trip to the server does
    const edit = JSON.parse(JSON.stringify({ ...base, id: made._id, categoryId: id("Marriage"), subcategoryId: undefined, time: undefined, description: undefined, subAmount: undefined, subCurrency: undefined, exchangeRate: undefined }));
    expect((await apply("transactions.update", edit)).status).toBe("applied");
    const [after] = await all();
    expect(after.categoryId).toBe(id("Marriage"));
    for (const k of ["subcategoryId", "time", "description", "subAmount", "subCurrency", "exchangeRate"] as const) expect(after[k], k).toBeUndefined();
    // and it saves again as it stands
    expect((await apply("transactions.update", { ...edit, note: "Saree, 2 suits" })).status).toBe("applied");
  });

  test("a payment method's cleared description is cleared on the server too", async () => {
    const { apply, accounts, as } = await setup();
    const { _id: id, name, initialBalance, includeInTotals, hidden, transferAsExpense } = accounts[0];
    const fields = { id, name, kind: "cash", initialBalance, includeInTotals, hidden, transferAsExpense };
    const description = async () => ((await as.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[]).find((a) => a._id === id)!.description;
    expect((await apply("accounts.update", { ...fields, description: "Wallet" })).status).toBe("applied");
    expect(await description()).toBe("Wallet");
    expect((await apply("accounts.update", fields)).status).toBe("applied");
    expect(await description()).toBeUndefined();
  });

  test("deleting a whole series removes every entry of it and nothing else", async () => {
    const { apply, accounts, food, all } = await setup();
    const base = { type: "expense", accountId: accounts[0]._id, categoryId: food._id, amount: 1200, note: "TV", tags: [], photoIds: [], date: "2026-01-10" };
    await apply("transactions.create", { ...base, installment: { count: 4 } });
    await apply("transactions.create", { ...base, note: "Keep" });
    const first = (await all()).find((d) => d.installmentIndex === 3)!;
    expect((await apply("transactions.remove", { id: first._id, scope: "all" })).status).toBe("applied");
    expect((await all()).map((d) => d.note)).toEqual(["Keep"]);
  });

  test("a series created earlier in the same batch can be deleted in that batch", async () => {
    const { as, accounts, food, all } = await setup();
    const args = { type: "expense", accountId: accounts[0]._id, categoryId: food._id, amount: 900, note: "Phone", tags: [], photoIds: [], date: "2026-01-10", installment: { count: 3 } };
    // the client sends the second op with the first entry's temporary id
    const res = await as.mutation(api.sync.apply, {
      ops: [
        { id: "a", kind: "transactions.create", args, at: 1 },
        { id: "b", kind: "transactions.remove", args: { id: "tmp_a_2", scope: "all" }, at: 2 },
      ],
    });
    expect(res.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect(await all()).toEqual([]);
  });

  test("a resent batch still applies the op behind one whose reply was lost", async () => {
    const { as, accounts, all } = await setup();
    const create = { id: "x", kind: "categories.create", args: { type: "expense", name: "Pets" }, at: 1 };
    const [made] = await as.mutation(api.sync.apply, { ops: [create] });
    expect(made.status).toBe("applied");
    // the reply never reached the device: it resends the create, with the entry that names the new category by its temporary id
    const entry = { type: "expense", accountId: accounts[0]._id, categoryId: "tmp_x_1", amount: 500, note: "Vet", tags: [], photoIds: [], date: "2026-01-10" };
    const res = await as.mutation(api.sync.apply, { ops: [create, { id: "y", kind: "transactions.create", args: entry, at: 2 }] });
    expect(res.map((r) => r.status)).toEqual(["applied", "applied"]);
    const real = (made as { idMap: Record<string, string> }).idMap.tmp_x_1;
    expect((await all()).map((d) => [d.note, d.categoryId])).toEqual([["Vet", real]]);
  });

  test("the server's catch-up does not add an entry a schedule already has for that date", async () => {
    const { t, apply, accounts, food, all } = await setup();
    await apply("transactions.create", { type: "expense", accountId: accounts[0]._id, categoryId: food._id, amount: 1599, note: "Spotify", tags: [], photoIds: [], date: "2026-01-20", repeat: { frequency: "monthly" } });
    // its next date moved back onto the date it already has an entry for
    await t.run(async (ctx) => { for (const r of await ctx.db.query("repeats").collect()) await ctx.db.patch(r._id, { nextDate: "2026-01-20" }); });
    expect((await apply("repeats.catchUp", { today: "2026-01-20" })).status).toBe("applied");
    expect((await all()).map((d) => d.date)).toEqual(["2026-01-20"]);
  });

  test("a rescale chunk skips an entry deleted meanwhile", async () => {
    const { apply, seed, all } = await setup();
    await seed(2);
    const [a, b] = await all();
    await apply("transactions.remove", { id: b._id, scope: "one" });
    expect((await apply("transactions.rescale", { ids: [a._id, b._id], factor: 10 })).status).toBe("applied");
    expect((await all()).map((d) => d.amount)).toEqual([1000]);
  });

  test("deleting an account for good removes entries to and from it", async () => {
    const { apply, accounts, food, all } = await setup();
    const [cash, bank] = accounts;
    await apply("transactions.create", { type: "expense", accountId: cash._id, categoryId: food._id, amount: 100, note: "a", tags: [], photoIds: [], date: "2026-01-01" });
    await apply("transactions.create", { type: "transfer", accountId: bank._id, toAccountId: cash._id, amount: 100, note: "b", tags: [], photoIds: [], date: "2026-01-01" });
    await apply("transactions.create", { type: "expense", accountId: bank._id, categoryId: food._id, amount: 100, note: "c", tags: [], photoIds: [], date: "2026-01-01" });
    await apply("accounts.remove", { id: cash._id });
    expect((await apply("accounts.permanentlyDelete", { id: cash._id })).status).toBe("applied");
    expect((await all()).map((d) => d.note)).toEqual(["c"]);
  });

  test("another user's entry cannot be edited or deleted by id", async () => {
    const mine = await setup();
    const theirs = await setup();
    void theirs;
    const other = await mine.t.run(async (ctx) => {
      const otherUser = await ctx.db.insert("users", { email: "b@example.com" });
      return ctx.db.insert("transactions", { ...mine.tx(), userId: otherUser });
    });
    const r = await mine.apply("transactions.bulkRemove", { ids: [other] });
    expect(r.status).toBe("rejected");
    expect(await mine.t.run((ctx) => ctx.db.get(other))).not.toBeNull();
  });
});

describe("daily schedules", () => {
  test("the job adds each user's due entries in that user's own mutation", async () => {
    vi.useFakeTimers();
    const { t, apply, accounts, food, all } = await setup();
    await apply("transactions.create", { type: "expense", accountId: accounts[0]._id, categoryId: food._id, amount: 1599, note: "Spotify", tags: [], photoIds: [], date: "2026-01-20", repeat: { frequency: "monthly" } });
    await t.mutation(internal.repeats.materialiseAll, { today: "2026-03-25" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await all()).map((d) => d.date).sort()).toEqual(["2026-01-20", "2026-02-20", "2026-03-20"]);
    vi.useRealTimers();
  });
});

describe("tidying up categories on a ledger past the read limit", () => {
  /** Where the entries with this note are stored, as "main|sub". */
  const filedOf = (docs: Doc<"transactions">[], note: string) => [...new Set(docs.filter((x) => x.note === note).map((x) => `${x.categoryId}|${x.subcategoryId ?? ""}`))];

  test("a category with any number of entries moves at once, and what is stored follows in the background", async () => {
    vi.useFakeTimers();
    const { t, userId, apply, accounts, food, seed, all } = await setup();
    const trips = await t.run((ctx) => ctx.db.insert("categories", { userId, type: "expense", name: "Trips", order: 99 }));
    await seed(450, () => ({ categoryId: trips, note: "trip" }));
    await seed(7, () => ({ note: "food" }));
    const bookmark = await t.run((ctx) => ctx.db.insert("bookmarks", { userId, order: 0, template: { type: "expense" as const, accountId: accounts[0]._id, categoryId: trips, amount: 5, note: "", tags: [] } }));
    const before = await all();
    const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
    const template = async () => (await t.run((ctx) => ctx.db.get(bookmark)))!.template;

    expect((await apply("categories.update", { id: trips, parentId: food._id })).status).toBe("applied");
    // a device that has not heard of the move yet: its entry is kept, in the right place
    expect((await apply("transactions.create", { type: "expense", accountId: accounts[0]._id, categoryId: trips, amount: 9, note: "late", tags: [], photoIds: [], date: "2026-02-01" })).status).toBe("applied");
    expect(filedOf(await all(), "late")).toEqual([`${food._id}|${trips}`]);
    await settle();
    expect(filedOf(await all(), "trip")).toEqual([`${food._id}|${trips}`]);
    expect(await template()).toMatchObject({ categoryId: food._id, subcategoryId: trips });

    expect((await apply("categories.update", { id: trips, parentId: null })).status).toBe("applied");
    await settle();
    const after = await all();
    expect(filedOf(after, "trip")).toEqual([`${trips}|`]);
    expect(filedOf(after, "food")).toEqual([`${food._id}|`]);
    // there and back: every entry is as it was, but for its change number
    const bare = (docs: Doc<"transactions">[]) => docs.filter((x) => x.note !== "late").map(({ rev, ...x }) => { void rev; return x; });
    expect(bare(after)).toEqual(bare(before));
    vi.useRealTimers();
  }, 60_000);

  test("the one-off repair counts first, then changes only the two category ids of what is misfiled", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { t, userId, food, seed, all } = await setup();
    const trips = await t.run((ctx) => ctx.db.insert("categories", { userId, type: "expense", name: "Trips", parentId: food._id, order: 99 }));
    await seed(250, () => ({ categoryId: trips, note: "trip", tags: ["x"] }));
    await seed(3, () => ({ note: "food" }));
    const before = await all();
    const repair = async (args: { dryRun?: boolean }) => { await t.mutation(internal.refile.everyone, args); await t.finishAllScheduledFunctions(vi.runAllTimers); return log.mock.calls.at(-1)![0]; };

    expect(await repair({})).toContain("dry run, nothing written: 250 of 253");
    expect(await all()).toEqual(before);
    expect(await repair({ dryRun: false })).toContain("done: 250 of 253");
    const bare = (docs: Doc<"transactions">[]) => docs.map(({ rev, categoryId, subcategoryId, ...x }) => { void rev; void categoryId; void subcategoryId; return x; });
    const after = await all();
    expect(filedOf(after, "trip")).toEqual([`${food._id}|${trips}`]);
    expect(filedOf(after, "food")).toEqual([`${food._id}|`]);
    expect(bare(after)).toEqual(bare(before));
    expect(await repair({ dryRun: false })).toContain("done: 0 of 253");
    log.mockRestore();
    vi.useRealTimers();
  }, 60_000);

  test("a merge and its undo move exactly the entries of the merged category", async () => {
    const { t, userId, apply, accounts, food, seed } = await setup();
    const cats = await t.run((ctx) => ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId).eq("type", "expense")).collect());
    const other = cats.find((c) => c.name === "Other")!;
    const snacks = await t.run((ctx) => ctx.db.insert("categories", { userId, type: "expense", name: "Snacks", order: 99 }));
    const chips = await t.run((ctx) => ctx.db.insert("categories", { userId, type: "expense", name: "Chips", parentId: food._id, order: 100 }));
    await seed(BIG, () => ({ categoryId: other._id }));
    await seed(30, () => ({ categoryId: snacks, note: "snack" }));
    await seed(5, () => ({ categoryId: food._id, subcategoryId: chips, note: "chips" }));
    await seed(7, () => ({ categoryId: food._id, note: "food" }));
    void accounts;

    const merged = await apply("categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [snacks, chips], target: { id: food._id } }] });
    expect(merged.status).toBe("applied");
    const inFood = () => t.run((ctx) => ctx.db.query("transactions").withIndex("by_user_category", (q) => q.eq("userId", userId).eq("categoryId", food._id)).collect());
    let food2 = await inFood();
    expect(food2.length).toBe(42);
    expect(food2.filter((x) => x.subcategoryId).length).toBe(0);

    const record = await t.run((ctx) => ctx.db.query("categoryCleanups").withIndex("by_user", (q) => q.eq("userId", userId)).unique());
    expect((await apply("categories.undoCleanup", { id: record!._id })).status).toBe("applied");
    food2 = await inFood();
    expect(food2.map((x) => x.note).sort()).toEqual([...Array(5).fill("chips"), ...Array(7).fill("food")]);
    expect(food2.filter((x) => x.subcategoryId === chips).length).toBe(5);
    const back = await t.run((ctx) => ctx.db.query("transactions").withIndex("by_user_category", (q) => q.eq("userId", userId).eq("categoryId", snacks)).collect());
    expect(back.length).toBe(30);
  }, 120_000);
});

describe("bills and subscriptions", () => {
  test("Make it a repeat links the payment it came from, and Add now / Skip move the schedule on", async () => {
    const { t, apply, accounts, food, all } = await setup();
    const made = await apply("transactions.create", { type: "expense", date: "2026-09-05", accountId: accounts[0]._id, categoryId: food._id, amount: 19900, note: "Spotify", tags: [], photoIds: [] });
    const txId = Object.values(made.status === "applied" ? made.idMap : {})[0] as Id<"transactions">;
    const r = await apply("repeats.create", {
      template: { type: "expense", accountId: accounts[0]._id, categoryId: food._id, amount: 19900, note: "Spotify", tags: [] }, frequency: "monthly", after: "2026-09-05", today: "2026-10-21", fromTransactionId: txId,
    });
    expect(r.status).toBe("applied");
    const repeatId = Object.values(r.status === "applied" ? r.idMap : {})[0] as Id<"repeats">;
    expect((await t.run((ctx) => ctx.db.get(txId)))!.repeatId).toBe(repeatId);
    expect((await t.run((ctx) => ctx.db.get(repeatId)))!.nextDate).toBe("2026-11-05");

    expect((await apply("repeats.addNext", { id: repeatId, date: "2026-11-05", entryDate: "2026-10-21" })).status).toBe("applied");
    expect((await apply("repeats.skip", { id: repeatId, date: "2026-12-05" })).status).toBe("applied");
    expect((await t.run((ctx) => ctx.db.get(repeatId)))!.nextDate).toBe("2027-01-05");
    // a second device adding the same date is refused, not doubled
    const again = await apply("repeats.addNext", { id: repeatId, date: "2026-11-05", entryDate: "2026-10-21" });
    expect(again.status).toBe("rejected");
    expect((await all()).filter((x) => x.note === "Spotify").map((x) => x.date).sort()).toEqual(["2026-09-05", "2026-10-21"]);
  });
});

describe("a budget's amounts over time", () => {
  test("the server stores a change of amount with what came before, and clears it when it is undone", async () => {
    const { t, apply, food } = await setup();
    const budget = () => t.run(async (ctx) => (await ctx.db.query("budgets").collect())[0]);
    // as an older app version sends it: no period
    expect((await apply("budgets.upsert", { period: "monthly", categoryId: food._id, amount: 2000000 })).status).toBe("applied");
    const id = (await budget())._id;
    expect((await apply("budgets.upsert", { id, period: "monthly", categoryId: food._id, amount: 1500000, from: "2026-11" })).status).toBe("applied");
    expect(await budget()).toMatchObject({ amount: 1500000, earlier: [{ until: "2026-11", amount: 2000000 }] });
    // changed back in the same month: the field is removed from the stored document
    expect((await apply("budgets.upsert", { id, period: "monthly", categoryId: food._id, amount: 2000000, from: "2026-11" })).status).toBe("applied");
    const back = await budget();
    expect(back.amount).toBe(2000000);
    expect("earlier" in back).toBe(false);
    // a new budget records the period it starts in; a bad period is refused
    expect((await apply("budgets.upsert", { period: "monthly", amount: 6000000, from: "2026-11" })).status).toBe("applied");
    expect((await t.run((ctx) => ctx.db.query("budgets").collect())).find((b) => !b.categoryId)).toMatchObject({ since: "2026-11" });
    expect((await apply("budgets.upsert", { id, period: "monthly", categoryId: food._id, amount: 1, from: "November" })).status).toBe("rejected");
  });
});

describe("what a total budget leaves out", () => {
  test("the server saves the categories, checked against the person's own", async () => {
    const { t, apply, food } = await setup();
    expect((await apply("budgets.upsert", { period: "monthly", amount: 3000000, from: "2026-11" })).status).toBe("applied");
    const total = () => t.run(async (ctx) => (await ctx.db.query("budgets").collect()).find((b) => !b.categoryId)!);
    const id = (await total())._id;
    // the op reads categories to check them: the server must load that table for it
    expect((await apply("budgets.setExclude", { id, categoryIds: [food._id] })).status).toBe("applied");
    expect((await total()).exclude).toEqual([food._id]);
    expect((await apply("budgets.setExclude", { id, categoryIds: null })).status).toBe("applied");
    expect("exclude" in (await total())).toBe(false);
  });
});
