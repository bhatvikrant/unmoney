import { expect, test } from "vitest";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { closeAmount, lookAlikes, sameDayAmounts } from "./lookAlike";

const draft = (id: string, date: string, amount: number, note = "Amazon", type: Doc<"drafts">["proposal"]["type"] = "expense") =>
  ({ _id: id as Id<"drafts">, proposal: { type, date, amount, note } });
const tx = (id: string, date: string, amount: number, note = "Amazon", extra: Partial<Doc<"transactions">> = {}) =>
  ({ _id: id as Id<"transactions">, type: "expense" as const, date, amount, note, ...extra });

test("close amounts: equal, or within 2% with ₹1 of slack, on the same side of zero", () => {
  expect(closeAmount(49900, 50000)).toBe(true);
  expect(closeAmount(10000, 10100)).toBe(true);
  expect(closeAmount(10000, 10300)).toBe(false);
  expect(closeAmount(-49900, 49900)).toBe(false);
});

test("finds a rounded, a day-off or another card's entry; leaves Gmail-made ones and claimed ones alone", () => {
  const drafts = [draft("d1", "2026-11-29", 49900), draft("d2", "2026-11-20", 120000, "Uber"), draft("d3", "2026-11-10", 30000), draft("d4", "2026-11-01", 75000)];
  const txs = [
    tx("t1", "2026-11-28", 50000, "amazon order"), // rounded, a day off, same name
    tx("t2", "2026-11-23", 120000, "Cab"), // exact amount three days off, any name
    tx("t3", "2026-11-10", 30500, "Groceries"), // close amount the same day, other name: no
    tx("t4", "2026-11-01", 75000, "Amazon", { source: { app: "gmail", messageId: "m" } }), // made from Gmail: no
  ];
  expect(Object.fromEntries(lookAlikes(drafts, txs))).toEqual({ d1: "t1", d2: "t2" });
  // an entry the strict check already gave to another draft is not claimed again
  expect(lookAlikes(drafts, txs, new Set(["t1"])).has(drafts[0]._id)).toBe(false);
});

test("one entry, one draft: the closest draft gets it", () => {
  const drafts = [draft("far", "2026-11-03", 50000), draft("near", "2026-11-01", 50000)];
  expect(Object.fromEntries(lookAlikes(drafts, [tx("t", "2026-11-01", 50000)]))).toEqual({ near: "t" });
});

test("income only matches income", () => {
  expect(lookAlikes([draft("d", "2026-11-01", 500000, "Salary", "income")], [tx("t", "2026-11-01", 500000, "Salary")]).size).toBe(0);
});

test("on a busy ledger of round amounts, a common amount under another name is not a look-alike; a rare one is", () => {
  // six ₹200s a week typed by hand: a ₹200 UPI mail beside one of them is likely another payment
  const busy = [0, 1, 2, 3, 4, 5].map((i) => tx(`r${i}`, `2026-11-0${i + 1}`, 20000, "Groceries"));
  expect(lookAlikes([draft("upi", "2026-11-03", 20000, "Ramesh Kumar")], busy).size).toBe(0);
  // under its own name it still is
  expect(lookAlikes([draft("g", "2026-11-03", 20000, "Groceries")], busy).get("g" as Id<"drafts">)).toBe("r2");
  // a salary credited the day it was typed in, under another name: the amount is rare enough
  const pay = { ...draft("sal", "2026-11-01", 15000000, "Acme Corp", "income") };
  expect(lookAlikes([pay], [{ ...tx("s", "2026-11-01", 15000000, "Salary"), type: "income" as const }]).size).toBe(1);
});

test("same amount, same day, other name: counted as a hint for the AI, with the note most of them have", () => {
  const ds = [draft("a", "2026-11-01", 2000, "Paytm QR"), draft("b", "2026-11-02", 2000, "Paytm QR"), draft("c", "2026-11-03", 2000, "Paytm QR")];
  const txs = [tx("1", "2026-11-01", 2000, "Chai"), tx("2", "2026-11-02", 2000, "Chai"), tx("3", "2026-11-02", 2000, "Auto")];
  expect(sameDayAmounts(ds, txs, new Set())).toEqual({ count: 2, note: "Chai" });
  expect(sameDayAmounts(ds, txs, new Set(["1"]))).toEqual({ count: 1, note: "Chai" });
});
