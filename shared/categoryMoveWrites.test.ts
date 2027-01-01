/** Every way an entry is written, from a device that still has a category where it used to be, in both directions. */
import { describe, expect, test } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { filedSnapshot, filer } from "./filing";
import { applyOp, emptySnapshot, restoreRowsFrom, type BackupData, type RestoreIds, type Snapshot } from "./ops";
import { monthRecap, recapDrill } from "./recap";
import { upcomingOccurrences } from "./upcoming";
import { backupExport, budgetAverage, budgetHistory, budgetImpact, budgetsAt, budgetsForCategory, budgetStatus, statsByCategory, statsEntries, statsTrend, txCsvRows, txSearch } from "./views";

const ctx = { userId: "u" as Id<"users"> };
let n = 0;
const exec = (snap: Snapshot, kind: string, args: unknown) => applyOp(snap, { id: `w${++n}`, kind: kind as never, args, at: n }, ctx);
const run = (snap: Snapshot, kind: string, args: unknown) => exec(snap, kind, args).snap;
const id = (s: Snapshot, name: string) => s.categories.find((c) => c.name === name)!._id;
const names = (s: Snapshot, x: { categoryId?: string; subcategoryId?: string }) => { const f = filer(s)(x as never); return [f.main, f.sub].map((i) => s.categories.find((c) => c._id === i)?.name).filter(Boolean).join(" › "); };
const stored = (s: Snapshot, x: { categoryId?: string; subcategoryId?: string }) => [x.categoryId, x.subcategoryId].map((i) => s.categories.find((c) => c._id === i)?.name).filter(Boolean).join(" › ");
const move = (s: Snapshot, name: string, to?: string) => run(s, "categories.update", { id: id(s, name), parentId: to ? id(s, to) : null });

function setup(type: "expense" | "income" = "expense") {
  let s = run(emptySnapshot(), "settings.completeOnboarding", { currency: "INR" });
  for (const name of ["Home", "Moved", "Other"]) s = run(s, "categories.create", { type, name });
  return run(s, "categories.create", { type, name: "Sub", parentId: id(s, "Home") });
}
const fields = (s: Snapshot, main: string, sub?: string, over: object = {}) => ({
  type: "expense", accountId: s.accounts[0]._id, categoryId: id(s, main), subcategoryId: sub && id(s, sub), amount: 500, note: "n", tags: [], photoIds: [], date: "2026-01-10", ...over,
});
const template = (s: Snapshot, main: string, sub?: string) => { const { date, photoIds, ...t } = fields(s, main, sub); void date; void photoIds; return t; };

/** What the stale device names, and what has happened since: the category became a subcategory, a main one, went to another parent, or its old parent was then deleted. */
const CASES: { title: string; main: string; sub?: string; change: (s: Snapshot) => Snapshot; want: string }[] = [
  { title: "main to subcategory", main: "Moved", change: (s) => move(s, "Moved", "Home"), want: "Home › Moved" },
  { title: "subcategory to main", main: "Home", sub: "Sub", change: (s) => move(s, "Sub"), want: "Sub" },
  { title: "one parent to another", main: "Home", sub: "Sub", change: (s) => move(s, "Sub", "Other"), want: "Other › Sub" },
  { title: "there and back", main: "Moved", change: (s) => move(move(s, "Moved", "Home"), "Moved"), want: "Moved" },
  { title: "to main, and the old parent deleted", main: "Home", sub: "Sub", change: (s) => run(move(s, "Sub"), "categories.remove", { id: id(s, "Home") }), want: "Sub" },
  { title: "to another parent, and the old one deleted", main: "Home", sub: "Sub", change: (s) => run(move(s, "Sub", "Other"), "categories.remove", { id: id(s, "Home") }), want: "Other › Sub" },
];

describe.each(CASES)("$title", ({ main, sub, change, want }) => {
  const last = (s: Snapshot) => s.transactions.at(-1)!;
  const both = (s: Snapshot, x: { categoryId?: string; subcategoryId?: string }) => expect([stored(s, x), names(s, x)]).toEqual([want, want]);

  test("adding, with a repeat or an instalment plan", () => {
    const s0 = setup();
    for (const extra of [{}, { repeat: { frequency: "monthly" } }, { installment: { count: 3 } }]) {
      const s = run(change(s0), "transactions.create", fields(s0, main, sub, extra));
      expect(s.transactions.length).toBeGreaterThan(0);
      for (const t of s.transactions) both(s, t);
      for (const r of s.repeats) both(s, r.template);
    }
  });

  test("editing an entry from before, and one filed elsewhere into it", () => {
    let s = setup();
    s = run(s, "transactions.create", fields(s, main, sub));
    s = run(s, "transactions.create", fields(s, "Other"));
    const [old, other] = s.transactions.map((t) => t._id);
    const edit = fields(s, main, sub, { amount: 900, note: "edited" });
    s = change(s);
    s = run(run(s, "transactions.update", { ...edit, id: old }), "transactions.update", { ...edit, id: other });
    for (const t of s.transactions) { both(s, t); expect([t.amount, t.note]).toEqual([900, "edited"]); }
  });

  test("bulk edit, copy, merge and its undo", () => {
    let s = setup();
    for (const note of ["one", "two"]) s = run(s, "transactions.create", fields(s, "Other", undefined, { note }));
    const ids = s.transactions.map((t) => t._id);
    const where = { categoryId: id(s, main), subcategoryId: sub && id(s, sub) };
    s = run(change(s), "transactions.bulkUpdate", { ids, ...where });
    for (const t of s.transactions) both(s, t);
    s = run(s, "transactions.copy", { id: ids[0], useToday: false });
    both(s, last(s));
    s = run(s, "transactions.merge", { keepId: ids[0], removeId: ids[1] });
    s = run(s, "transactions.unmerge", { id: ids[0] });
    expect(s.transactions).toHaveLength(3);
    for (const t of s.transactions) both(s, t);
  });

  test("an undo of a merge made before the move", () => {
    let s = setup();
    for (const note of ["one", "two"]) s = run(s, "transactions.create", fields(s, main, sub, { note }));
    const [keepId, removeId] = s.transactions.map((t) => t._id);
    s = change(run(s, "transactions.merge", { keepId, removeId }));
    s = run(s, "transactions.unmerge", { id: keepId });
    expect(s.transactions).toHaveLength(2);
    for (const t of s.transactions) expect(names(s, t)).toBe(want);
  });

  test("bookmarks and repeats, made before and after", () => {
    let s = setup();
    const stale = template(s, main, sub);
    s = run(s, "bookmarks.create", { template: stale });
    s = run(s, "transactions.create", fields(s, main, sub, { repeat: { frequency: "monthly" } }));
    s = change(s);
    expect(names(s, s.bookmarks[0].template)).toBe(want);
    // what the schedule adds from here on lands in the new place, though the schedule was made before
    const before = s.transactions.length;
    s = run(s, "repeats.catchUp", { today: "2026-04-15" });
    expect(s.transactions.length).toBeGreaterThan(before);
    for (const t of s.transactions.slice(before)) both(s, t);
    for (const o of upcomingOccurrences(filedSnapshot(s), "2026-04-16", "2026-07-01", "2026-04-15")) expect(names(s, o.repeat.template)).toBe(want);
    s = run(s, "bookmarks.update", { id: s.bookmarks[0]._id, template: stale });
    s = run(s, "bookmarks.create", { template: { ...stale, note: "again" } });
    for (const b of s.bookmarks) both(s, b.template);
    s = run(s, "repeats.update", { id: s.repeats[0]._id, template: stale });
    both(s, s.repeats[0].template);
  });

  test("a Gmail draft waiting since before, accepted", () => {
    let s = setup();
    s = { ...s, drafts: [{ _id: "d1", _creationTime: 1, userId: ctx.userId, source: "gmail", messageId: "m1", extraMessageIds: [], threadId: "t", receivedAt: 1, from: "", subject: "", status: "open", confidence: "high", proposal: { type: "expense", date: "2026-01-10", amount: 500, note: "n", categoryId: id(s, main), subcategoryId: sub && id(s, sub) } } as never] };
    const stale = fields(s, main, sub);
    s = change(s);
    expect(names(s, filedSnapshot(s).drafts[0].proposal)).toBe(want);
    s = run(s, "drafts.accept", { ...stale, id: "d1" });
    both(s, last(s));
  });

  test("a backup from before and one from after, restored whole and in parts", () => {
    let s = setup();
    s = run(s, "transactions.create", fields(s, main, sub, { repeat: { frequency: "monthly" } }));
    s = run(s, "bookmarks.create", { template: template(s, main, sub) });
    const after = change(s);
    for (const source of [after, filedSnapshot(after)]) {
      const data = JSON.parse(JSON.stringify(backupExport(source))) as BackupData;
      const whole = run(emptySnapshot(), "backup.restore", { data });
      const first = exec(emptySnapshot(), "backup.restore", { data: { ...data, transactions: [] }, entries: false });
      const ids = first.result as RestoreIds;
      const parts = run(first.snap, "transactions.restoreRows", { rows: restoreRowsFrom(data, ids), bookmarks: ids.bookmarks });
      for (const r of [whole, parts]) {
        expect(r.transactions).toHaveLength(after.transactions.length);
        for (const x of [...r.transactions, ...r.repeats.map((q) => q.template), ...r.bookmarks.map((q) => q.template)]) expect(names(r, x)).toBe(want);
      }
    }
  });

  test("every screen's figure agrees: stats, trend, list, search, export, recap, budgets", () => {
    let s = setup();
    const own = sub ?? main;
    s = run(s, "budgets.upsert", { categoryId: id(s, own), period: "monthly", amount: 10_000, from: "2025-01" });
    s = run(s, "budgets.upsert", { period: "monthly", amount: 90_000, from: "2025-01" });
    for (const [month, amount] of [["2025-12", 300], ["2026-01", 700], ["2026-01", -200]] as const) s = run(s, "transactions.create", fields(s, main, sub, { date: `${month}-05`, amount }));
    for (const name of ["Home", "Moved", "Other"]) s = run(s, "transactions.create", fields(s, name, undefined, { amount: 1000, date: "2026-01-06" }));
    s = change(s);
    const x = id(s, own);
    const top = filer(s)({ categoryId: x }).main!;
    const jan = { key: "2026-01", from: "2026-01-01", to: "2026-01-31" };
    for (const v of [s, filedSnapshot(s)]) {
      // its own entries: 500 net, and the 1000 when it is the one that got one
      const mine = 500 + (own === "Moved" ? 1000 : 0);
      const stats = statsByCategory(v, jan.from, jan.to, "expense");
      expect(stats.total).toBe(3500);
      const row = stats.items.find((i) => i.id === top)!;
      expect((top === x ? row : row.children.find((c) => c.id === x)!).amount).toBe(mine);
      expect(statsTrend(v, "expense", x, [jan])[0].amount).toBe(mine);
      expect(statsTrend(v, "expense", top, [jan])[0].amount).toBe(row.amount);
      expect(statsEntries(v, jan.from, jan.to, "expense").filter((e) => e.bucket === top).reduce((a, e) => a + e.amount, 0)).toBe(row.amount);
      const status = budgetStatus(v, "monthly", "2026-01")!;
      expect(status.perCategory[0].spent).toBe(mine);
      expect(status.total!.spent).toBe(3500);
      const budget = v.budgets.find((b) => b.categoryId)!;
      expect(budgetHistory(v, budget, "2026-02-01").length).toBeGreaterThan(0);
      expect(budgetAverage(v, x, "monthly", "2026-02-15")!.amount).toBeGreaterThan(0);
      const items = budgetsAt(v, "2026-01-20");
      expect(budgetsForCategory(items, v, x).some((i) => i.budget._id === budget._id)).toBe(true);
      const due = { type: "expense" as const, date: "2026-01-21", amount: 50, accountId: v.accounts[0]._id, categoryId: id(v, main), subcategoryId: sub && id(v, sub) };
      expect(budgetImpact(v, [due] as never).some((i) => JSON.stringify(i).includes(budget._id))).toBe(true);
      const recap = monthRecap(v, "2026-01");
      if (recap) expect(recapDrill(v, jan, { kind: "category", id: top }).amount).toBe(row.amount);
    }
    const view = filedSnapshot(s);
    expect(txSearch(view, { q: "", categoryIds: [x] } as never)).toHaveLength(own === "Moved" ? 4 : 3);
    expect(txCsvRows(view).filter((r) => want.split(" › ").every((w) => JSON.stringify(r).includes(w))).length).toBeGreaterThanOrEqual(3);
  });
});

test("income categories move like expense ones", () => {
  let s = setup("income");
  s = run(s, "transactions.create", fields(s, "Moved", undefined, { type: "income" }));
  s = move(s, "Moved", "Home");
  const stats = statsByCategory(s, "2026-01-01", "2026-01-31", "income");
  expect(stats.items.map((i) => [i.name, i.amount, i.children.map((c) => c.name)])).toEqual([["Home", 500, ["Moved"]]]);
});

test("a category archived, renamed or reordered as well as moved changes no figure", () => {
  let s = setup();
  s = run(s, "transactions.create", fields(s, "Moved"));
  s = run(s, "categories.update", { id: id(s, "Moved"), name: "Renamed", parentId: id(s, "Home") });
  s = run(s, "categories.setArchived", { ids: [id(s, "Renamed")], archived: true });
  expect(statsByCategory(s, "2026-01-01", "2026-01-31", "expense").items.map((i) => [i.name, i.amount])).toEqual([["Home", 500]]);
  expect(names(s, s.transactions[0])).toBe("Home › Renamed");
});

test("transfers and entries without a category are never touched by a move", () => {
  let s = setup();
  s = { ...s, accounts: [...s.accounts, { ...s.accounts[0], _id: "acc2" as never, name: "Second" }] };
  s = run(s, "transactions.create", { type: "transfer", accountId: s.accounts[0]._id, toAccountId: "acc2", amount: 10, note: "", tags: [], photoIds: [], date: "2026-01-10" });
  s = { ...s, transactions: [...s.transactions, { ...s.transactions[0], _id: "bare" as never, type: "expense", toAccountId: undefined }] };
  const after = filedSnapshot(move(s, "Moved", "Home"));
  expect(after.transactions).toBe(s.transactions);
});

describe("a subcategory deleted before its main category moved", () => {
  const nested = () => {
    let s = setup();
    s = run(s, "categories.create", { type: "expense", name: "Gone", parentId: id(s, "Moved") });
    s = run(s, "transactions.create", fields(s, "Moved", "Gone"));
    s = run(s, "categories.remove", { id: id(s, "Gone") });
    return move(s, "Moved", "Home");
  };
  const t = (s: Snapshot) => s.transactions[0];

  test("its entries show under the moved category, and are right again once it moves back", () => {
    const s = nested();
    expect(names(s, t(s))).toBe("Home › Moved");
    expect(stored(s, t(s))).toBe("Moved › Gone");
    expect(names(move(s, "Moved"), t(s))).toBe("Moved › Gone");
  });
  test("editing one from its screen does not forget it; picking another category does", () => {
    let s = nested();
    const shown = filedSnapshot(s).transactions[0];
    s = run(s, "transactions.update", { ...fields(s, "Home", "Moved", { note: "typo fixed" }), id: shown._id });
    expect([t(s).note, stored(s, t(s))]).toEqual(["typo fixed", "Moved › Gone"]);
    s = run(s, "transactions.update", { ...fields(s, "Other"), id: shown._id });
    expect(stored(s, t(s))).toBe("Other");
  });
  test("restoring it brings its entries back to it", () => {
    let s = nested();
    s = run(s, "categories.restore", { id: id(s, "Gone") });
    expect(names(s, t(s))).toBe("Home › Gone");
  });
  test("a copy keeps it, and so does a backup of what is on screen", () => {
    let s = nested();
    s = run(s, "transactions.copy", { id: t(s)._id, useToday: false });
    expect(s.transactions.map((x) => stored(s, x))).toEqual(["Moved › Gone", "Moved › Gone"]);
    const data = JSON.parse(JSON.stringify(backupExport(filedSnapshot(s)))) as BackupData;
    // whatever order its categories are listed in
    for (const categories of [data.categories, [...data.categories!].reverse()]) {
      const r = run(emptySnapshot(), "backup.restore", { data: { ...data, categories } });
      expect(r.categories).toHaveLength(s.categories.length);
      expect(r.transactions.map((x) => stored(r, x))).toEqual(["Moved › Gone", "Moved › Gone"]);
    }
  });
  test("a tidy-up and its undo give it back", () => {
    let s = nested();
    const before = s.transactions;
    s = run(s, "categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [id(s, "Moved")], target: { id: id(s, "Other") } }] });
    expect(names(s, t(s))).toBe("Other");
    s = run(s, "categories.undoCleanup", { id: s.categoryCleanups[0]._id });
    expect(s.transactions).toEqual(before);
  });
});

test("the category the total leaves out can be kept or unpicked after it moved, and a new subcategory still cannot be picked", () => {
  let s = setup();
  s = run(s, "budgets.upsert", { period: "monthly", amount: 1000 });
  const b = s.budgets[0]._id;
  s = run(s, "budgets.setExclude", { id: b, categoryIds: [id(s, "Moved")] });
  s = move(s, "Moved", "Home");
  s = run(s, "budgets.setExclude", { id: b, categoryIds: [id(s, "Moved"), id(s, "Other")] });
  expect(s.budgets[0].exclude).toHaveLength(2);
  expect(() => run(s, "budgets.setExclude", { id: b, categoryIds: [id(s, "Sub")] })).toThrow("main expense");
  // leaving out both it and its new main category takes its spending off once
  s = run(s, "transactions.create", fields(s, "Home", "Moved", { amount: 300 }));
  s = run(s, "transactions.create", fields(s, "Other", undefined, { amount: 40 }));
  s = run(s, "transactions.create", fields(s, "Home", undefined, { amount: 7 }));
  s = run(s, "budgets.setExclude", { id: b, categoryIds: [id(s, "Moved"), id(s, "Home")] });
  expect(budgetStatus(s, "monthly", "2026-01")!.total!.spent).toBe(40);
});

test("a move the app refuses changes nothing", () => {
  const s = setup();
  for (const [args, why] of [
    [{ id: id(s, "Home"), parentId: id(s, "Other") }, "subcategories first"], [{ id: id(s, "Moved"), parentId: id(s, "Sub") }, "one level"],
    [{ id: id(s, "Moved"), parentId: id(s, "Moved") }, "its own parent"], [{ id: id(s, "Moved"), parentId: "nope" }, "Parent not found"],
  ] as const) {
    const before = JSON.stringify(s);
    expect(() => run(s, "categories.update", args)).toThrow(why);
    expect(JSON.stringify(s)).toBe(before);
  }
});

describe("an entry from a device that had not heard its category was deleted", () => {
  // deleted alone, as a subcategory, along with its main category, and folded into another by a tidy-up
  const GONE: { title: string; main: string; sub?: string; gone: (s: Snapshot) => Snapshot }[] = [
    { title: "a main category", main: "Moved", gone: (s) => run(s, "categories.remove", { id: id(s, "Moved") }) },
    { title: "a subcategory", main: "Home", sub: "Sub", gone: (s) => run(s, "categories.remove", { id: id(s, "Sub") }) },
    { title: "a subcategory with its main category", main: "Home", sub: "Sub", gone: (s) => run(s, "categories.remove", { id: id(s, "Home") }) },
    { title: "one merged into another", main: "Moved", gone: (s) => run(s, "categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [id(s, "Moved")], target: { id: id(s, "Other") } }] }) },
  ];
  test.each(GONE)("$title: it is kept, shown and counted under that category's name", ({ main, sub, gone }) => {
    const s0 = setup();
    const entry = fields(s0, main, sub);
    for (const extra of [{}, { repeat: { frequency: "monthly" } }, { installment: { count: 2 } }]) {
      const s = run(gone(s0), "transactions.create", { ...entry, ...extra });
      const name = sub ? `${main} › ${sub}` : main;
      for (const t of s.transactions) expect(names(s, t)).toBe(name);
      const stats = statsByCategory(s, "2026-01-01", "2026-12-31", "expense");
      expect([stats.total, stats.items.map((i) => i.name)]).toEqual([500, [main]]);
      expect(txSearch(filedSnapshot(s), { q: "n" } as never)).toHaveLength(s.transactions.length);
      // a schedule on a deleted main category waits, as one made before it was deleted does
      if (s.repeats[0]?.kind === "repeat" && s.categories.find((c) => c.name === main)!.deletedAt) expect(run(s, "repeats.catchUp", { today: "2026-06-01" }).repeats[0]).toMatchObject({ active: false, pausedForDeleted: true });
    }
  });
  test.each(GONE)("$title: an edit made there is kept too", ({ main, sub, gone }) => {
    let s = setup();
    s = run(s, "transactions.create", fields(s, "Other"));
    const edit = { ...fields(s, main, sub, { amount: 900 }), id: s.transactions[0]._id };
    s = run(gone(s), "transactions.update", edit);
    expect([s.transactions[0].amount, names(s, s.transactions[0])]).toEqual([900, sub ? `${main} › ${sub}` : main]);
  });
  test.each(GONE)("$title: a new schedule is refused, as it would stop at once", ({ main, sub, gone }) => {
    const s = setup();
    expect(() => run(gone(s), "repeats.create", { template: template(s, main, sub), frequency: "monthly", after: "2026-01-10", today: "2026-01-10" })).toThrow("category has been deleted");
  });
  test("restoring the category has the entry in it", () => {
    let s = setup();
    const entry = fields(s, "Moved");
    s = run(run(s, "categories.remove", { id: id(s, "Moved") }), "transactions.create", entry);
    s = run(s, "categories.restore", { id: id(s, "Moved") });
    expect(s.categories.find((c) => c._id === s.transactions[0].categoryId)).toMatchObject({ name: "Moved" });
    expect(s.categories.find((c) => c.name === "Moved")!.deletedAt).toBeUndefined();
  });
  test("one naming a category that never existed, or of the other type, is still refused", () => {
    const s = setup();
    expect(() => run(s, "transactions.create", { ...fields(s, "Home"), categoryId: "nope" })).toThrow("Pick a category");
    expect(() => run(s, "transactions.create", { ...fields(s, "Home"), type: "income" })).toThrow("type does not match");
  });
});
