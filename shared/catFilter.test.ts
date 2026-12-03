import { expect, test } from "vitest";
import { toggleCategory } from "./catFilter";

const subs = ["kids", "parents"];
const ids = (s: Set<string>) => [...s].sort();

test("ticking a main category replaces the ticks on its subcategories, and unticking it clears both", () => {
  const whole = toggleCategory(new Set(["kids", "food"]), "family", subs);
  expect(ids(whole)).toEqual(["family", "food"]);
  expect(ids(toggleCategory(whole, "family", subs))).toEqual(["food"]);
});

test("unticking one subcategory of a ticked main leaves the other subcategories", () => {
  expect(ids(toggleCategory(new Set(["family"]), "kids", subs, "family"))).toEqual(["parents"]);
});

test("subcategories tick on their own, and all of them ticked is not the main category", () => {
  const one = toggleCategory(new Set(), "kids", subs, "family");
  const both = toggleCategory(one, "parents", subs, "family");
  expect(ids(both)).toEqual(["kids", "parents"]);
  expect(ids(toggleCategory(both, "kids", subs, "family"))).toEqual(["parents"]);
});
