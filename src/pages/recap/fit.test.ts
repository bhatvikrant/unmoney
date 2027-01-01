import { expect, test } from "vitest";
import { emWidth } from "./fit";

/** The size Num comes to in a card with `room` px between its paddings. */
const size = (text: string, room: number) => Math.min(60, room / emWidth(text));

test("a short amount keeps the full size, a long one shrinks to the card", () => {
  expect(size("₹\u00a04,935.59", 342)).toBe(60);
  // measured in the browser: "₹ 3,354,935.59" is 6.67em wide
  const long = size("₹\u00a03,354,935.59", 342);
  expect(long).toBeLessThan(342 / 6.67);
  expect(long).toBeGreaterThan(48);
  expect(size("₹\u00a03,354,935.59", 272) * 6.67).toBeLessThan(272);
});
