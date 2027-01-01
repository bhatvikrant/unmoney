import { describe, expect, it } from "vitest";
import { moneyFlow, type FlowItem } from "./flow";

const items = (...amounts: number[]): FlowItem[] => amounts.map((amount, i) => ({ id: `c${i}`, name: `C${i}`, amount }));
const names = (l: { name: string }[]) => l.map((n) => n.name);
const total = (l: { amount: number }[]) => l.reduce((s, n) => s + n.amount, 0);

describe("moneyFlow", () => {
  it("shows what was kept as Saved", () => {
    const f = moneyFlow(items(1000), items(400, 100));
    expect(names(f.left)).toEqual(["C0"]);
    expect(f.right.at(-1)).toMatchObject({ name: "Saved", amount: 500 });
  });

  it("shows spending past the income as Overspent, on the way in", () => {
    const f = moneyFlow(items(300), items(400, 100));
    expect(f.left.at(-1)).toMatchObject({ name: "Overspent", amount: 200 });
    expect(names(f.right)).toEqual(["C0", "C1"]);
  });

  it("works with only spending, only income, and neither", () => {
    expect(moneyFlow([], items(50)).left).toEqual([{ name: "Overspent", amount: 50, kind: "overspent" }]);
    expect(moneyFlow(items(50), []).right).toEqual([{ name: "Saved", amount: 50, kind: "saved" }]);
    expect(moneyFlow([], [])).toEqual({ left: [], right: [] });
  });

  it("folds the smallest into one, but never a single one", () => {
    expect(names(moneyFlow([], items(7, 6, 5, 4, 3, 2, 1)).right)).toHaveLength(7);
    const f = moneyFlow([], items(8, 7, 6, 5, 4, 3, 2, 1));
    expect(f.right.at(-1)).toEqual({ name: "2 more", amount: 3, kind: "rest" });
    expect(names(moneyFlow(items(5, 4, 3, 2, 1), items(15)).left)).toEqual(["C0", "C1", "C2", "2 more"]);
  });

  it("counts a category that refunds outweigh as money in", () => {
    const f = moneyFlow(items(100), items(80, -30));
    expect(f.left.at(-1)).toMatchObject({ name: "Refunds", amount: 30 });
    expect(f.right.at(-1)).toMatchObject({ name: "Saved", amount: 50 });
  });

  it("adds up to the same on both sides", () => {
    for (const [i, e] of [[items(100, 20), items(80, 10, -30)], [items(10, -4), items(90)], [[], items(-5)], [items(9, 8, 7, 6, 5), items(9, 8, 7, 6, 5, 4, 3, 2)]]) {
      const f = moneyFlow(i, e);
      expect(total(f.left)).toBe(total(f.right));
    }
  });
});
