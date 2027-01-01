import { expect, test } from "vitest";
import { linkWorks } from "./linkWorks";

test("a link is used until a minute before it ends", () => {
  const now = 1_000_000_000;
  const at = (exp: number) => `https://x.convex.site/photo/abc?u=u&exp=${exp}&sig=s`;
  expect(linkWorks(at(now + 120_000), now)).toBe(true);
  expect(linkWorks(at(now + 30_000), now)).toBe(false);
  expect(linkWorks(at(now - 1), now)).toBe(false);
  expect(linkWorks("blob:https://app/1", now)).toBe(true);
  expect(linkWorks("https://x.convex.cloud/api/storage/abc", now)).toBe(false);
  expect(linkWorks(undefined, now)).toBe(false);
});
