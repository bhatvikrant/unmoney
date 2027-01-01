import { expect, test } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { filedSnapshot } from "./filing";
import { buildBudgetInput } from "./budgetAi";
import { applyMerchantMemory, merchantKey } from "./gmail/learn";
import { applyOp, emptySnapshot, type Snapshot } from "./ops";
import { budgetEntries, budgetStatus, statsByCategory, statsEntries, statsTrend, txCsvRows, txSearch } from "./views";

const ctx = { userId: "u" as Id<"users"> };
let n = 0;
const run = (snap: Snapshot, kind: string, args: unknown) => applyOp(snap, { id: `op${++n}`, kind: kind as never, args, at: n }, ctx).snap;
const id = (s: Snapshot, name: string) => s.categories.find((c) => c.name === name && !c.deletedAt)!._id;
const year = { key: "2026", from: "2026-01-01", to: "2026-12-31" };

function setup() {
  let s = run(emptySnapshot(), "settings.completeOnboarding", { currency: "INR" });
  for (const name of ["Travel", "Flights", "Rides"]) s = run(s, "categories.create", { type: "expense", name });
  s = run(s, "categories.create", { type: "expense", name: "Bike", parentId: id(s, "Travel") });
  const spend = (main: string, amount: number, sub?: string) => {
    s = run(s, "transactions.create", { accountId: s.accounts[0]._id, tags: [], photoIds: [], note: "", date: "2026-01-05", type: "expense", categoryId: id(s, main), subcategoryId: sub && id(s, sub), amount });
  };
  spend("Travel", 100);
  spend("Travel", 20, "Bike");
  spend("Flights", 3000);
  return s;
}
/** As Settings does it: only the category changes. */
const move = (s: Snapshot, name: string, parentId: Id<"categories"> | null = null) => run(s, "categories.update", { id: id(s, name), name, parentId });

/** Every figure the category screen, its bar, its list and its budget show for one category. */
function figures(s: Snapshot, cat: string) {
  const sub = s.categories.find((c) => c._id === cat)?.parentId;
  const main = statsByCategory(s, year.from, year.to, "expense").items.find((i) => i.id === (sub ?? cat));
  const list = statsEntries(s, year.from, year.to, "expense").filter((e) => (sub ? e.sub === cat : e.bucket === cat));
  return {
    header: (sub ? main?.children.find((c) => c.id === cat) : main)?.amount ?? 0,
    trend: statsTrend(s, "expense", cat, [year])[0].amount,
    list: list.reduce((a, e) => a + e.amount, 0),
  };
}
const all = (x: number) => ({ header: x, trend: x, list: x });

test("entries left behind by a move count under the new main category in every figure", () => {
  let s = setup();
  s = run(s, "budgets.upsert", { categoryId: id(s, "Travel"), period: "yearly", amount: 5000 });
  s = move(s, "Flights", id(s, "Travel"));
  expect(figures(s, id(s, "Travel"))).toEqual(all(3120));
  // opened on its own, the moved category shows its entries rather than an empty screen
  expect(figures(s, id(s, "Flights"))).toEqual(all(3000));
  // and it is no longer a main row next to the category it is part of
  const stats = statsByCategory(s, year.from, year.to, "expense");
  expect(stats.items.map((i) => i.name)).toEqual(["Travel"]);
  expect(stats.total).toBe(3120);
  expect(budgetStatus(s, "yearly", "2026")!.perCategory[0].spent).toBe(3120);
});

test("a subcategory made a main category takes its entries out of the old one in every figure", () => {
  let s = setup();
  s = run(s, "budgets.upsert", { categoryId: id(s, "Travel"), period: "yearly", amount: 5000 });
  s = move(s, "Bike");
  expect(figures(s, id(s, "Bike"))).toEqual(all(20));
  expect(figures(s, id(s, "Travel"))).toEqual(all(100));
  expect(budgetStatus(s, "yearly", "2026")!.perCategory[0].spent).toBe(100);
  expect(budgetEntries(s, id(s, "Travel"), year.from, year.to).map((t) => t.amount)).toEqual([100]);
});

test("a deleted subcategory of a category that moved still counts under the new main category", () => {
  let s = setup();
  s = run(s, "categories.create", { type: "expense", name: "Extra", parentId: id(s, "Flights") });
  s = run(s, "transactions.create", { accountId: s.accounts[0]._id, tags: [], photoIds: [], note: "", date: "2026-01-05", type: "expense", categoryId: id(s, "Flights"), subcategoryId: id(s, "Extra"), amount: 7 });
  s = run(s, "categories.remove", { id: id(s, "Extra") });
  s = move(s, "Flights", id(s, "Travel"));
  expect(figures(s, id(s, "Travel"))).toEqual(all(3127));
  expect(figures(s, id(s, "Flights"))).toEqual(all(3007));
});

test("a move touches no entry, and search and exports follow it", () => {
  const before = setup();
  const s = move(before, "Flights", id(before, "Travel"));
  expect(s.transactions).toBe(before.transactions);
  const seen = filedSnapshot(s);
  expect(txSearch(seen, { q: "", categoryIds: [id(s, "Travel")] } as never).map((t) => t.amount).sort()).toEqual([100, 20, 3000].sort());
  expect(txCsvRows(seen).map((r) => Object.values(r).join("|")).filter((r) => r.includes("Travel") && r.includes("Flights"))).toHaveLength(1);
  // nothing to change: the same snapshot, so nothing redraws
  expect(filedSnapshot(seen)).toBe(seen);
});

test("an entry made offline lands where its category sits by the time it syncs", () => {
  let s = setup();
  const entry = { accountId: s.accounts[0]._id, tags: [], photoIds: [], note: "", date: "2026-02-01", type: "expense", amount: 55 };
  const [travel, flights, bike] = ["Travel", "Flights", "Bike"].map((x) => id(s, x));
  s = move(s, "Flights", travel);
  s = move(s, "Bike");
  // the device still had Flights as a main category and Bike under Travel: neither entry is refused
  s = run(s, "transactions.create", { ...entry, categoryId: flights });
  s = run(s, "transactions.create", { ...entry, categoryId: travel, subcategoryId: bike });
  expect(s.transactions.slice(-2).map((t) => [t.categoryId, t.subcategoryId])).toEqual([[travel, flights], [bike, undefined]]);
  // editing one left behind works too, even once its new main category is deleted
  const old = s.transactions.find((t) => t.amount === 3000)!;
  s = run(s, "categories.remove", { id: travel });
  s = run(s, "transactions.update", { ...entry, id: old._id, categoryId: travel, subcategoryId: flights, amount: 3001 });
  expect(s.transactions.find((t) => t._id === old._id)).toMatchObject({ amount: 3001, categoryId: travel, subcategoryId: flights });
});

test("an entry still naming an old main category that was deleted since is kept, as its own category is alive", () => {
  let s = setup();
  const [travel, bike, rides] = [id(s, "Travel"), id(s, "Bike"), id(s, "Rides")];
  const entry = { accountId: s.accounts[0]._id, tags: [], photoIds: [], note: "", date: "2026-02-01", type: "expense", categoryId: travel, subcategoryId: bike, amount: 77 };
  s = move(s, "Bike");
  s = run(s, "categories.remove", { id: travel });
  s = run(s, "transactions.create", entry);
  expect(s.transactions.at(-1)).toMatchObject({ amount: 77, categoryId: bike });
  expect(s.transactions.at(-1)!.subcategoryId).toBeUndefined();
  const flights = s.transactions.find((t) => t.amount === 3000)!._id;
  s = run(s, "transactions.bulkUpdate", { ids: [flights], categoryId: travel, subcategoryId: bike });
  expect(s.transactions.find((t) => t._id === flights)!.categoryId).toBe(bike);
  // a category that is deleted itself still takes nothing new
  s = run(s, "categories.remove", { id: rides });
  expect(() => run(s, "transactions.create", { ...entry, categoryId: rides, subcategoryId: undefined })).toThrow("deleted");
});

test("what was learned for a merchant follows the category both ways", () => {
  let s = setup();
  const [travel, bike, flights] = [id(s, "Travel"), id(s, "Bike"), id(s, "Flights")];
  const fill = (x: Snapshot, pair: object) => applyMerchantMemory({ type: "expense", note: "Shop" }, "Shop", { [merchantKey("Shop")]: { note: "Shop", ...pair } }, x.categories) as { categoryId?: string; subcategoryId?: string };
  s = move(s, "Flights", travel);
  s = move(s, "Bike");
  expect(fill(s, { categoryId: flights })).toMatchObject({ categoryId: travel, subcategoryId: flights });
  expect(fill(s, { categoryId: travel, subcategoryId: bike }).categoryId).toBe(bike);
});

test("the shares the budget suggestion is asked about follow the move", () => {
  const s = move(setup(), "Bike");
  const { input } = buildBudgetInput(s.categories, s.transactions.filter((t) => t.amount < 1000));
  expect(Object.fromEntries(input.categories.filter((c) => c.share).map((c) => [c.name, c.share]))).toEqual({ Travel: 83, Bike: 17 });
});

test("a subcategory made offline under a category that became one itself is kept, beside it", () => {
  let s = setup();
  const flights = id(s, "Flights");
  s = move(s, "Flights", id(s, "Travel"));
  s = run(s, "categories.create", { type: "expense", name: "Seats", parentId: flights });
  expect(s.categories.find((c) => c.name === "Seats")!.parentId).toBe(id(s, "Travel"));
});

test("a budget stays with its category when that moves, and the total still leaves out what it left out", () => {
  let s = setup();
  s = run(s, "budgets.upsert", { categoryId: id(s, "Flights"), period: "yearly", amount: 5000 });
  s = run(s, "budgets.upsert", { period: "yearly", amount: 9000 });
  s = run(s, "budgets.setExclude", { id: s.budgets.find((b) => !b.categoryId)!._id, categoryIds: [id(s, "Flights")] });
  const spent = (x: Snapshot) => { const st = budgetStatus(x, "yearly", "2026")!; return [st.perCategory[0].spent, st.total!.spent]; };
  expect(spent(s)).toEqual([3000, 120]);
  expect(spent(move(s, "Flights", id(s, "Travel")))).toEqual([3000, 120]);
});

test("a tidy-up finds entries still naming an older place", () => {
  let s = setup();
  s = move(s, "Bike");
  const [bike, rides] = [id(s, "Bike"), id(s, "Rides")];
  s = run(s, "categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [bike], target: { id: rides } }] });
  expect(figures(s, rides)).toEqual(all(20));
  s = run(s, "categories.undoCleanup", { id: s.categoryCleanups[0]._id });
  expect(figures(s, bike)).toEqual(all(20));
});

test("a tidy-up can still be undone after the category it merged into has moved", () => {
  let s = setup();
  const [flights, rides] = [id(s, "Flights"), id(s, "Rides")];
  s = run(s, "categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [flights], target: { id: rides } }] });
  s = move(s, "Rides", id(s, "Travel"));
  // as the server leaves them once its background job has run
  s = { ...s, transactions: filedSnapshot(s).transactions };
  s = run(s, "categories.undoCleanup", { id: s.categoryCleanups[0]._id });
  expect(figures(s, flights)).toEqual(all(3000));
});

test("whatever is moved, in any order, no money is lost and every figure agrees", () => {
  let seed = 7;
  const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
  for (let round = 0; round < 15; round++) {
    let s = setup();
    for (const name of ["A", "B", "C"]) s = run(s, "categories.create", { type: "expense", name });
    let expected = 3120;
    const attempt = (kind: string, args: unknown) => { try { s = run(s, kind, args); return true; } catch { return false; } };
    for (let step = 0; step < 40; step++) {
      const cats = s.categories.filter((c) => c.type === "expense");
      const a = cats[rnd(cats.length)], b = cats[rnd(cats.length)];
      const was = s.transactions;
      switch (rnd(6)) {
        case 0: attempt("categories.update", { id: a._id, parentId: b._id }); break;
        case 1: attempt("categories.update", { id: a._id, parentId: null }); break;
        case 2: attempt("categories.remove", { id: a._id }); break;
        case 3: attempt("categories.restore", { id: a._id }); break;
        case 4: attempt("categories.applyCleanup", { steps: [{ kind: rnd(2) ? "merge" : "nest", id: a._id, parent: { id: b._id }, sourceIds: [a._id], target: { id: b._id } }] }); break;
        // as a stale device would: any category with any subcategory
        default: if (attempt("transactions.create", { accountId: s.accounts[0]._id, tags: [], photoIds: [], note: "", date: "2026-03-01", type: "expense", categoryId: a._id, subcategoryId: rnd(2) ? b._id : undefined, amount: 1 + step })) expected += 1 + step;
      }
      expect(s.transactions.length).toBeGreaterThanOrEqual(was.length);
      const stats = statsByCategory(s, year.from, year.to, "expense");
      expect(stats.total).toBe(expected);
      expect(stats.items.reduce((x, i) => x + i.amount, 0)).toBe(expected);
      // stored as they are or filed first, the answer is the same
      expect(statsByCategory(filedSnapshot(s), year.from, year.to, "expense")).toEqual(stats);
      for (const i of stats.items) {
        expect(figures(s, i.id)).toEqual(all(i.amount));
        for (const c of i.children) if (c.id !== "none") expect(figures(s, c.id)).toEqual(all(c.amount));
      }
    }
  }
});
