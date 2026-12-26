import { expect, test } from "vitest";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { tidyGroups } from "./tidy";

let n = 0;
const item = (note: string, from: string, type: Doc<"drafts">["proposal"]["type"] = "expense") => ({
  draft: { _id: `d${++n}` as Id<"drafts">, from, proposal: { type, date: "2026-12-01", amount: 100, note } },
});

test("clubs by merchant and type first, then leftovers by sender; one of a kind stays out", () => {
  const items = [
    item("Swiggy", "Swiggy <noreply@swiggy.in>"), item("SWIGGY ", "HDFC <alerts@hdfcbank.net>"), item("Swiggy", "noreply@swiggy.in"),
    item("Swiggy", "noreply@swiggy.in", "income"),
    item("GoDigitG", "alerts@axis.bank.in"), item("Juspayte", "Axis <alerts@axis.bank.in>"),
    item("Nvidia", "orders@indmoney.com"),
  ];
  const groups = tidyGroups(items);
  expect(groups.map((g) => [g.by, g.label, g.items.length])).toEqual([["merchant", "Swiggy", 3], ["sender", "alerts@axis.bank.in", 2]]);
  // the Swiggy income and the lone Nvidia are in no group
  const clubbed = groups.flatMap((g) => g.items.map((i) => i.draft._id));
  expect(clubbed).not.toContain(items[3].draft._id);
  expect(clubbed).not.toContain(items[6].draft._id);
});

test("a merchant's name variants club together, named the plainest way", () => {
  const items = [item("Uber", "a@uber.com"), item("UBER *TRIP", "a@hdfc.net"), item("Uber India", "a@uber.com"), item("Amazon.in", "a@amazon.in"), item("Amazon", "b@axis.in"), item("Swiggy Limited", "x@swiggy.in"), item("SWIGGY", "y@hdfc.net")];
  expect(tidyGroups(items).map((g) => [g.label, g.items.length])).toEqual([["Uber", 3], ["Amazon", 2], ["Swiggy", 2]]);
});
