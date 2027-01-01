import { expect, test } from "vitest";
import { filedSnapshot, filer, isIn, isInAny, placeOf, refiled, storedAs, storedSnapshot, type Filed } from "./filing";
import { emptySnapshot, type Snapshot } from "./ops";

type Tree = Record<string, string | undefined>;
const getOf = (tree: Tree) => (id: string) => (id in tree ? ({ _id: id, parentId: tree[id] } as never) : undefined);
const pair = (categoryId?: string, subcategoryId?: string) => ({ categoryId, subcategoryId }) as Filed;
const NAMES = ["a", "b", "c", "d"];

/** Every tree of four categories without a loop: each a main one or under any other, so also deeper than the app lets people build. */
const TREES: Tree[] = [];
for (let n = 0; n < 5 ** 4; n++) {
  const tree: Tree = {};
  NAMES.forEach((x, i) => { const p = Math.floor(n / 5 ** i) % 5; tree[x] = p === 4 ? undefined : NAMES[p]; });
  const loops = NAMES.some((x) => { let at: string | undefined = x; for (let i = 0; i < 5 && at; i++) at = tree[at]; return !!at; });
  if (!loops) TREES.push(tree);
}
/** Every pair an entry could name, including one unknown here. */
const PAIRS = NAMES.flatMap((m) => [undefined, ...NAMES, "gone"].map((s) => pair(m, s)));
const rootOf = (tree: Tree, x: string) => { let at = x; while (tree[at]) at = tree[at]!; return at; };

test("over every tree and every stored pair: a real main category, a subcategory right under it, and nothing forgotten", () => {
  expect(TREES).toHaveLength(125);
  for (const tree of TREES) {
    const get = getOf(tree);
    for (const x of PAIRS) {
      const exact = (x.subcategoryId && x.subcategoryId in tree ? x.subcategoryId : x.categoryId)!;
      const at = placeOf(x, get);
      expect(at.main).toBe(rootOf(tree, exact));
      if (at.sub) expect(tree[at.sub]).toBe(at.main);
      else expect(exact).toBe(at.main);
      // filing twice is filing once, and what is stored is shown in the same place and still names the same category
      const shown = refiled(x, get);
      expect(refiled(shown, get)).toBe(shown);
      const kept = storedAs(x, get);
      expect(placeOf(kept, get)).toEqual(at);
      expect([kept.categoryId, kept.subcategoryId]).toContain(exact);
      expect(storedAs(kept, get)).toBe(kept);
    }
  }
});

test("over every change from one tree to another and back: each entry is where it was", () => {
  for (const from of TREES) for (const to of TREES) for (const x of PAIRS) {
    const there = storedAs(storedAs(x, getOf(from)), getOf(to));
    const back = storedAs(there, getOf(from));
    if (placeOf(back, getOf(from)).main !== placeOf(x, getOf(from)).main || placeOf(back, getOf(from)).sub !== placeOf(x, getOf(from)).sub) throw new Error(JSON.stringify({ from, to, x, there, back }));
  }
});

test("what cannot be filed is left as it is", () => {
  const get = getOf({ a: undefined });
  for (const x of [pair(), pair("gone"), pair("gone", "gone2"), pair("a", "gone")]) {
    expect(refiled(x, get)).toBe(x);
    expect(storedAs(x, get)).toBe(x);
  }
  // a parent that is not here: it still counts under it, as its subcategory
  expect(placeOf(pair("b"), getOf({ b: "gone" }))).toEqual({ main: "gone", sub: "b" });
  // damaged data cannot hang the app
  expect(() => placeOf(pair("a"), getOf({ a: "b", b: "a" }))).not.toThrow();
  expect(() => storedAs(pair("a", "a"), getOf({ a: "a" }))).not.toThrow();
});

test("an entry naming one category as both is one in that category", () => {
  expect(refiled(pair("a", "a"), getOf({ a: undefined }))).toEqual(pair("a"));
  expect(refiled(pair("a", "a"), getOf({ a: "b", b: undefined }))).toEqual(pair("b", "a"));
});

test("isIn and isInAny count the main category and the subcategory, and nothing for none", () => {
  const f = { main: "a", sub: "b" } as never;
  expect([isIn(f, "a"), isIn(f, "b"), isIn(f, "c"), isIn({}, undefined), isIn(f, undefined)]).toEqual([true, true, false, false, false]);
  expect([isInAny(f, new Set(["b"])), isInAny(f, new Set(["c"])), isInAny(f, new Set()), isInAny(f, undefined), isInAny({}, new Set(["a"]))]).toEqual([true, false, false, false, false]);
});

test("a filed snapshot covers entries, repeats, bookmarks and drafts, changes only their ids, and remembers what it came from", () => {
  const snap = {
    ...emptySnapshot(),
    categories: [{ _id: "a" }, { _id: "b", parentId: "a" }],
    transactions: [{ _id: "1", ...pair("b"), amount: 5 }, { _id: "2", ...pair("a", "b"), amount: 6 }, { _id: "3", type: "transfer", amount: 7 }],
    repeats: [{ _id: "r", template: { ...pair("b"), note: "x" } }], bookmarks: [{ _id: "k", template: { ...pair("b"), note: "y" } }], drafts: [{ _id: "d", proposal: { ...pair("b"), note: "z" } }],
  } as unknown as Snapshot;
  const copy = JSON.stringify(snap);
  const filed = filedSnapshot(snap);
  const ab = { categoryId: "a", subcategoryId: "b" };
  expect(filed.transactions[0]).toEqual({ _id: "1", ...ab, amount: 5 });
  expect(filed.transactions[1]).toBe(snap.transactions[1]);
  expect(filed.transactions[2]).toBe(snap.transactions[2]);
  expect([filed.repeats[0].template, filed.bookmarks[0].template, filed.drafts[0].proposal]).toMatchObject([{ ...ab, note: "x" }, { ...ab, note: "y" }, { ...ab, note: "z" }]);
  expect(JSON.stringify(snap)).toBe(copy);
  expect(storedSnapshot(filed)).toBe(snap);
  expect(storedSnapshot(filedSnapshot(filed))).toBe(snap);
  expect(storedSnapshot(snap)).toBe(snap);
  expect(filer(filed)(filed.transactions[0])).toEqual(filer(snap)(snap.transactions[0]));
});
