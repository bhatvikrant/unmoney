import { expect, test } from "vitest";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { buildFieldsInput, fieldsRequest, guessFromHistory, validateFields } from "./fieldsAi";

const cat = (id: string, name: string, type: "expense" | "income", order: number, parentId?: string) =>
  ({ _id: id as Id<"categories">, name, type, order, ...(parentId ? { parentId: parentId as Id<"categories"> } : {}) });
const categories = [cat("food", "Food", "expense", 1), cat("lunch", "Lunch", "expense", 2, "food"), cat("travel", "Travel", "expense", 3), cat("salary", "Salary", "income", 4), cat("old", "Old", "expense", 5)];
categories[4] = { ...categories[4], deletedAt: 1 } as typeof categories[number];
const acc = (id: string, name: string, order: number, extra: Partial<Doc<"accounts">> = {}) => ({ _id: id as Id<"accounts">, name, order, hidden: false, ...extra });
const accounts = [acc("upi", "Pop UPI - Yes Bank", 1, { kind: "bank" }), acc("card", "HDFC card", 2, { kind: "credit", bankName: "HDFC", last4: "1234" })];
const draft = (id: string, note: string, extra: Partial<Doc<"drafts">["proposal"]> = {}) => ({
  _id: id as Id<"drafts">, from: "Axis Bank <alerts@axisbank.com>", summary: "Paid by UPI",
  proposal: { type: "expense" as const, date: "2026-12-01", amount: 40000, note, ...extra },
});
const tx = (id: string, date: string, note: string, categoryId: string, accountId: string, extra: Partial<Doc<"transactions">> = {}) =>
  ({ _id: id as Id<"transactions">, type: "expense" as const, date, amount: 50000, note, categoryId: categoryId as Id<"categories">, accountId: accountId as Id<"accounts">, ...extra });

test("an entry under a saved name gets the commonest category and method of the latest five", () => {
  const txs = [
    tx("1", "2026-11-30", "Swiggy", "food", "upi", { subcategoryId: "lunch" as Id<"categories"> }),
    tx("2", "2026-11-20", "SWIGGY LIMITED", "food", "upi", { subcategoryId: "lunch" as Id<"categories"> }),
    tx("3", "2026-11-10", "Swiggy", "travel", "card"),
    tx("4", "2026-11-05", "Uber", "travel", "card"),
    tx("5", "2026-11-04", "Uber", "old", "card"),
  ];
  const got = guessFromHistory([draft("d1", "Swiggy"), draft("d2", "Uber India"), draft("d3", "Anni"), draft("d4", "Uber", { type: "income" })], txs, categories, accounts);
  expect(got.get("d1" as Id<"drafts">)).toEqual({ categoryId: "food", subcategoryId: "lunch", accountId: "upi", by: "history", like: { date: "2026-11-30", note: "Swiggy" } });
  // a deleted category is never guessed; the method still is
  expect(got.get("d2" as Id<"drafts">)).toMatchObject({ categoryId: "travel", accountId: "card" });
  expect(got.has("d3" as Id<"drafts">)).toBe(false);
  // income doesn't learn from spending
  expect(got.has("d4" as Id<"drafts">)).toBe(false);
});

test("each mail goes out with what it said it was paid with and the saved entries that look like it", () => {
  const txs = [tx("1", "2026-11-30", "Pay back to Anni for the RCG", "food", "upi"), tx("2", "2026-11-01", "Netflix", "travel", "card")];
  const input = buildFieldsInput({
    drafts: [draft("d1", "Anni Alexender", { accountHint: { bankName: "Axis", channel: "upi" } })],
    transactions: txs, categories, accounts, decimals: 2, currency: "INR",
  });
  expect(input.context.categories.map((c) => c.id)).toEqual(["e1", "e2", "e3", "i1"]);
  expect(input.context.methods[1]).toEqual({ id: "m2", name: "HDFC card", kind: "credit", bank: "HDFC", last4: "1234" });
  expect(input.context.latest[0]).toEqual({ date: "2026-11-30", amount: 500, note: "Pay back to Anni for the RCG", category: "e1", method: "m1" });
  expect(input.entries[0]).toEqual({
    id: "x1", kind: "out", date: "2026-12-01", amount: 400, note: "Anni Alexender", from: "alerts@axisbank.com", said: "Paid by UPI",
    paidWith: { bank: "Axis", channel: "upi" },
    similar: [{ date: "2026-11-30", amount: 500, note: "Pay back to Anni for the RCG", category: "e1", method: "m1" }],
  });
  const req = fieldsRequest(input);
  expect((req.messages[0].content as { cache_control?: unknown }[])[0].cache_control).toEqual({ type: "ephemeral" });
});

test("picks are kept only where they check out", () => {
  const input = buildFieldsInput({ drafts: [draft("d1", "A"), draft("d2", "B"), draft("d3", "C", { type: "income" }), draft("d4", "D")], transactions: [], categories, accounts, decimals: 2, currency: "INR" });
  const got = validateFields([
    { id: "x1", category: "e2", method: "m2" },
    { id: "x1", category: "e3", method: "m1" }, // answered twice: the first stays
    { id: "x2", category: "i1", method: "m9" }, // income category for spending, unknown method
    { id: "x3", category: "i1", method: null },
    { id: "x9", category: "e1", method: "m1" },
    "junk",
  ], input, categories);
  expect(got).toEqual([
    { by: "ai", categoryId: "food", subcategoryId: "lunch", accountId: "card" },
    null,
    { by: "ai", categoryId: "salary" },
    null,
  ]);
});

test("an entry's own pick wins, then the group's; a field the mail filled is kept, a fallback is replaced", async () => {
  const { resolveFields } = await import("./fieldsAi");
  const c = (x: string) => x as Id<"categories">, a = (x: string) => x as Id<"accounts">;
  const ready = (filled: ("method" | "category")[]) => ({ filled, fields: { type: "expense" as const, date: "2026-12-01", accountId: a("default"), categoryId: c("other"), amount: 100, note: "x", tags: [], photoIds: [] } });
  const history = { categoryId: c("food"), accountId: a("upi"), by: "history" as const, like: { date: "2026-11-30", note: "Swiggy" } };
  const ai = { categoryId: c("travel"), accountId: a("card"), by: "ai" as const };
  // the mail filled both: kept, whatever history and AI say
  expect(resolveFields(ready([]), { history, ai })).toMatchObject({ categoryId: "other", accountId: "default", category: "mail", method: "mail" });
  // fallbacks: history first, then AI
  expect(resolveFields(ready(["category", "method"]), { history, ai })).toMatchObject({ categoryId: "food", accountId: "upi", category: "history", method: "history", like: { note: "Swiggy" } });
  expect(resolveFields(ready(["category", "method"]), { ai })).toMatchObject({ categoryId: "travel", accountId: "card", category: "ai", method: "ai" });
  // AI's category for the group only when nothing better; the person's group pick over history
  expect(resolveFields(ready(["category"]), { group: { categoryId: c("rent"), ai: true } })).toMatchObject({ categoryId: "rent", category: "ai" });
  expect(resolveFields(ready(["category"]), { history, group: { categoryId: c("rent") } })).toMatchObject({ categoryId: "rent", category: "group" });
  // their own pick for the entry over everything, even a field the mail filled
  expect(resolveFields(ready([]), { mine: { accountId: a("cash") }, group: { categoryId: c("rent") } })).toMatchObject({ categoryId: "rent", accountId: "cash", category: "group", method: "you" });
  expect(resolveFields(ready(["category"]), { mine: { categoryId: c("gift") }, group: { categoryId: c("rent") }, history })).toMatchObject({ categoryId: "gift", category: "you" });
  // a method picked for the group: over the mail's and history's, under the entry's own; a method-only pick leaves the category alone
  expect(resolveFields(ready([]), { group: { accountId: a("hdfc") } })).toMatchObject({ categoryId: "other", category: "mail", accountId: "hdfc", method: "group" });
  expect(resolveFields(ready(["method"]), { history, group: { accountId: a("hdfc") } })).toMatchObject({ accountId: "hdfc", method: "group" });
  expect(resolveFields(ready([]), { mine: { accountId: a("cash") }, group: { categoryId: c("rent"), accountId: a("hdfc") } })).toMatchObject({ categoryId: "rent", accountId: "cash", method: "you" });
  // still unfiled
  expect(resolveFields(ready(["category", "method"]), {})).toMatchObject({ category: "fallback", method: "fallback" });
  // one entry's pick for both over the group's both, history and AI
  expect(resolveFields(ready(["category", "method"]), { mine: { categoryId: c("gift"), accountId: a("cash") }, group: { categoryId: c("rent"), accountId: a("hdfc") }, history, ai })).toMatchObject({ categoryId: "gift", accountId: "cash", category: "you", method: "you" });
});

test("Import puts an entry's pick on the mail's fields; a transfer keeps the mail's", async () => {
  const { withFields } = await import("./fieldsAi");
  const c = (x: string) => x as Id<"categories">, a = (x: string) => x as Id<"accounts">;
  const exp = { type: "expense" as const, date: "2026-12-01", accountId: a("default"), categoryId: c("food"), subcategoryId: c("lunch"), amount: 100, note: "x", tags: [], photoIds: [] };
  expect(withFields(exp, undefined)).toBe(exp);
  expect(withFields(exp, { accountId: a("cash") })).toMatchObject({ accountId: "cash", categoryId: "food", subcategoryId: "lunch" });
  // a category without a subcategory clears the mail's subcategory
  expect(withFields(exp, { categoryId: c("gift") })).toMatchObject({ categoryId: "gift", subcategoryId: undefined, accountId: "default" });
  const tr = { type: "transfer" as const, date: "2026-12-01", accountId: a("hdfc"), toAccountId: a("cash"), amount: 100, note: "x", tags: [], photoIds: [] };
  expect(withFields(tr, { categoryId: c("gift"), accountId: a("upi") })).toBe(tr);
});
