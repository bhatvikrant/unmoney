import { expect, test } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { applyOp, emptySnapshot, type Snapshot } from "./ops";
import { budgetEntries, budgetImpact, budgetStatus, budgetsForCategory, budgetsAt } from "./views";
import { budgetPace } from "./budgetPace";
import { buildBudgetInput, guessLeftOut, validateLeaveOut } from "./budgetAi";

const ctx = { userId: "u" as Id<"users"> };
let n = 0;
function run(snap: Snapshot, kind: string, args: unknown) {
  return applyOp(snap, { id: `op${++n}`, kind: kind as never, args, at: n }, ctx);
}

/** A ₹10,000 total a month, with Food, "Investments" and "Family" to spend in. */
function ledger() {
  let s = run(emptySnapshot(), "settings.completeOnboarding", { currency: "INR" }).snap;
  const food = s.categories.find((c) => c.name === "Food")!._id;
  let r = run(s, "categories.create", { type: "expense", name: "Investments" });
  s = r.snap;
  const inv = r.result as Id<"categories">;
  r = run(s, "categories.create", { type: "expense", name: "Family" });
  s = r.snap;
  const family = r.result as Id<"categories">;
  r = run(s, "budgets.upsert", { period: "monthly", amount: 1000000 });
  s = r.snap;
  const total = r.result as Id<"budgets">;
  const spend = (snap: Snapshot, categoryId: Id<"categories">, amount: number, date = "2026-11-10") =>
    run(snap, "transactions.create", { type: "expense", date, accountId: snap.accounts[0]._id, categoryId, amount, note: "", tags: [], photoIds: [] }).snap;
  s = spend(spend(spend(s, food, 300000), inv, 500000), family, 200000);
  return { s, food, inv, family, total, spend };
}

test("the names say which categories aren't spending", () => {
  const { s, inv, family } = ledger();
  const guess = guessLeftOut(s.categories);
  expect(guess).toContain(inv);
  expect(guess).not.toContain(family);
  expect(s.categories.filter((c) => guess.includes(c._id)).every((c) => c.type === "expense" && !c.parentId)).toBe(true);
});

test("a total budget leaves out the guessed categories until the person picks, then their pick", () => {
  const { s, inv, family, total } = ledger();
  expect(budgetStatus(s, "monthly", "2026-11")!.total!.spent).toBe(500000); // food + family, not the investment
  const picked = run(s, "budgets.setExclude", { id: total, categoryIds: [inv, family] }).snap;
  expect(budgetStatus(picked, "monthly", "2026-11")!.total!.spent).toBe(300000);
  const none = run(picked, "budgets.setExclude", { id: total, categoryIds: [] }).snap;
  expect(budgetStatus(none, "monthly", "2026-11")!.total!.spent).toBe(1000000);
  const back = run(none, "budgets.setExclude", { id: total, categoryIds: null }).snap;
  expect(budgetStatus(back, "monthly", "2026-11")!.total!.spent).toBe(500000);
});

test("its entries, pace, the entry form and bills still due leave the same categories out", () => {
  const { s, food, inv, total } = ledger();
  const skip = new Set<string>([inv]);
  const entries = budgetEntries(s, undefined, "2026-11-01", "2026-11-30", skip);
  expect(entries.reduce((a, t) => a + t.amount, 0)).toBe(500000);
  const status = budgetStatus(s, "monthly", "2026-11", "2026-11-20")!;
  expect(budgetPace(s, "monthly", status, "2026-11-20").get(total)!.end).toBeLessThan(1000000);
  const items = budgetsAt(s, "2026-11-20");
  expect(budgetsForCategory(items, s, inv)).toEqual([]);
  expect(budgetsForCategory(items, s, food).map((i) => i.budget._id)).toEqual([total]);
  const acc = s.accounts[0]._id;
  expect(budgetImpact(s, [{ type: "expense", date: "2026-11-21", amount: 1000, accountId: acc, categoryId: inv }])).toEqual([]);
  expect(budgetImpact(s, [{ type: "expense", date: "2026-11-21", amount: 1000, accountId: acc, categoryId: food }])).toHaveLength(1);
});

test("only a total budget leaves out, and only main expense categories", () => {
  const { s, food, inv } = ledger();
  const r = run(s, "budgets.upsert", { period: "monthly", categoryId: food, amount: 1000 });
  expect(() => run(r.snap, "budgets.setExclude", { id: r.result, categoryIds: [inv] })).toThrow();
  const sub = run(s, "categories.create", { type: "expense", name: "SIP", parentId: inv });
  const total = s.budgets.find((b) => !b.categoryId)!._id;
  expect(() => run(sub.snap, "budgets.setExclude", { id: total, categoryIds: [sub.result] })).toThrow();
});

test("the AI is sent names, shares and notes, and only its known ids come back", () => {
  const { s, inv } = ledger();
  const { input, idMap } = buildBudgetInput(s.categories, s.transactions);
  const sent = input.categories.find((c) => c.name === "Investments")!;
  expect(sent.share).toBe(50);
  expect(JSON.stringify(input)).not.toMatch(/500000|2026-/);
  const short = Object.keys(idMap).find((k) => idMap[k] === inv)!;
  expect(validateLeaveOut([{ id: short, why: "SIPs" }, { id: short, why: "again" }, { id: "c999", why: "x" }, "junk"], idMap)).toEqual([{ categoryId: inv, why: "SIPs" }]);
});
