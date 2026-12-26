import { expect, test } from "vitest";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { buildReviewInput, reviewRequest, validateReview } from "./reviewAi";

const cat = (id: string, name: string, type: "expense" | "income", order: number, parentId?: string) =>
  ({ _id: id as Id<"categories">, name, type, order, ...(parentId ? { parentId: parentId as Id<"categories"> } : {}) });
const categories = [cat("food", "Food", "expense", 1), cat("lunch", "Lunch", "expense", 2, "food"), cat("salary", "Salary", "income", 3)];
const draft = (id: string, date: string, amount: number, note = "Swiggy") => ({
  _id: id as Id<"drafts">, from: "Swiggy <noreply@swiggy.in>", summary: "Order delivered",
  proposal: { type: "expense" as const, date, amount, note },
});
const tx = (id: string, date: string, amount: number, note: string, extra: Partial<Doc<"transactions">> = {}) =>
  ({ _id: id as Id<"transactions">, type: "expense" as const, date, amount, note, accountId: "card" as Id<"accounts">, categoryId: "food" as Id<"categories">, ...extra });

function input() {
  return buildReviewInput({
    groups: [[draft("d1", "2026-11-02", 49900), draft("d2", "2026-11-09", 30000)]],
    transactions: [tx("t1", "2026-11-01", 50000, "Swiggy"), tx("t2", "2026-10-01", 20000, "swiggy", { source: { app: "gmail", messageId: "m" } })],
    categories, accounts: [{ _id: "card" as Id<"accounts">, name: "HDFC card" }],
    lookAlikes: new Map([["d1", "t1"]]), decimals: 2, currency: "INR",
  });
}

test("each group goes out with its mails, the entries they may be and the merchant's history, in units", () => {
  const { context, groups, ids } = input();
  expect(context.ledger).toEqual({ entries: 2, from: "2026-10-01", to: "2026-11-01" });
  expect(context.categories).toEqual([{ id: "e1", name: "Food" }, { id: "e2", name: "Lunch", parent: "e1" }, { id: "i1", name: "Salary" }]);
  expect(ids.e2).toBe("lunch");
  const g = groups[0];
  expect([g.id, g.kind, g.mails, g.total, g.senders]).toEqual(["g1", "out", 2, 799, ["noreply@swiggy.in"]]);
  expect(g.samples[0]).toEqual({ date: "2026-11-02", amount: 499, note: "Swiggy", said: "Order delivered" });
  expect(g.maybeSaved).toEqual({ count: 1, pairs: [{ mail: { date: "2026-11-02", amount: 499, note: "Swiggy" }, saved: { date: "2026-11-01", amount: 500, note: "Swiggy", method: "HDFC card", category: "Food" } }] });
  expect(g.history).toMatchObject({ saved: 2, fromGmail: 1, inTheseDates: 0, last: "2026-11-01", usualCategory: "e1" });
  // what doesn't change between asks is cached
  const req = reviewRequest(input());
  expect((req.messages[0].content as { cache_control?: unknown }[])[0].cache_control).toEqual({ type: "ephemeral" });
});

test("answers are kept only where they check out", () => {
  const built = input();
  const two = { ...built, groups: [...built.groups, { ...built.groups[0], id: "g2", kind: "in" as const }] };
  const out = validateReview([
    { id: "g1", verdict: "check", reason: "6 of these match Swiggy orders you saved by hand.", category: "e2" },
    { id: "g1", verdict: "import", reason: "Again", category: null }, // answered twice: the first stands
    { id: "g2", verdict: "import", reason: "Salary credits.", category: "e1" }, // an expense category on money in: dropped
    { id: "g9", verdict: "skip", reason: "Not asked", category: null },
  ], two, categories);
  expect(out[0]).toEqual({ verdict: "check", reason: "6 of these match Swiggy orders you saved by hand.", categoryId: "food", subcategoryId: "lunch" });
  expect(out[1]).toEqual({ verdict: "import", reason: "Salary credits." });
  expect(validateReview([{ id: "g1", verdict: "maybe", reason: "x", category: null }, { id: "g1", verdict: "skip", reason: "  ", category: null }], built, categories)).toEqual([null]);
});
