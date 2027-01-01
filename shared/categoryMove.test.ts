import { expect, test } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { applyOp, emptySnapshot, txScope, type Snapshot } from "./ops";
import { budgetEntries, budgetStatus, statsByCategory, statsEntries, statsTrend } from "./views";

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
/** Moves a category the way the app used to: its entries stay filed where they were. */
const moveOnly = (s: Snapshot, name: string, parentId?: Id<"categories">): Snapshot =>
  ({ ...s, categories: s.categories.map((c): Doc<"categories"> => (c.name === name ? { ...c, parentId } : c)) });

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
  s = moveOnly(s, "Flights", id(s, "Travel"));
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
  s = moveOnly(s, "Bike");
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
  s = moveOnly(s, "Flights", id(s, "Travel"));
  expect(figures(s, id(s, "Travel"))).toEqual(all(3127));
  expect(figures(s, id(s, "Flights"))).toEqual(all(3007));
});

test("moving a category re-files its entries, repeats and bookmarks", () => {
  let s = setup();
  const [travel, flights, rides] = ["Travel", "Flights", "Rides"].map((x) => id(s, x));
  const template = { type: "expense", accountId: s.accounts[0]._id, categoryId: flights, amount: 3000, note: "", tags: [] };
  s = run(s, "bookmarks.create", { template });
  s = run(s, "repeats.create", { template, frequency: "monthly", after: "2026-01-05", today: "2026-01-06" });
  const filed = () => [
    ...s.transactions.filter((t) => t.amount === 3000).map((t) => [t.categoryId, t.subcategoryId]),
    ...[...s.repeats, ...s.bookmarks].map((d) => [d.template.categoryId, d.template.subcategoryId]),
  ];
  const untouched = () => s.transactions.filter((t) => t.amount !== 3000);
  const others = untouched();

  s = run(s, "categories.update", { id: flights, parentId: travel });
  expect(filed()).toEqual(Array(3).fill([travel, flights]));
  s = run(s, "categories.update", { id: flights, parentId: rides });
  expect(filed()).toEqual(Array(3).fill([rides, flights]));
  s = run(s, "categories.update", { id: flights, parentId: null });
  expect(filed()).toEqual(Array(3).fill([flights, undefined]));
  expect(untouched()).toEqual(others);
});

test("a rename loads and touches no entries", () => {
  const s = setup();
  const args = { id: id(s, "Flights"), name: "Planes" };
  expect(txScope({ id: "x", kind: "categories.update", args, at: 1 })).toEqual({});
  expect(run(s, "categories.update", args).transactions).toEqual(s.transactions);
});
