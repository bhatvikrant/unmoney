/** Moving a category must never change what was spent, whoever moved it, whenever, and whatever was offline. */
import { convex } from "./stack.ts";
import { expect, LOST, test } from "./helpers.ts";

test("moving a category both ways keeps every figure on Stats in step", async ({ phone, user }) => {
  const accountId = await user.cash();
  const travel = await user.category("Journeys"), flights = await user.category("Flights", travel), pets = await user.category("Animals");
  await user.entry({ accountId, categoryId: travel, amount: 10_000, note: "Cab" });
  await user.entry({ accountId, categoryId: travel, subcategoryId: flights, amount: 20_000, note: "Plane" });
  await user.entry({ accountId, categoryId: pets, amount: 30_000, note: "Vet" });
  const content = async () => (await user.entries()).map(({ rev: _r, categoryId: _c, subcategoryId: _s, ...x }) => x);
  const before = await content();
  await phone.ready(user, "Cab", "Plane", "Vet");
  await phone.stats({ Journeys: { total: "300.00", subs: { Flights: "200.00" } }, Animals: { total: "300.00" } });

  await phone.move("Flights", null);
  await phone.stats({ Journeys: { total: "100.00" }, Flights: { total: "200.00" }, Animals: { total: "300.00" } });
  await user.holds({ Cab: [travel, undefined], Plane: [flights, undefined], Vet: [pets, undefined] }, (e) => [e.categoryId, e.subcategoryId]);

  await phone.move("Flights", "Animals");
  await phone.stats({ Journeys: { total: "100.00" }, Animals: { total: "500.00", subs: { Flights: "200.00" } } });
  await phone.move("Flights", "Journeys");
  await phone.stats({ Journeys: { total: "300.00", subs: { Flights: "200.00" } }, Animals: { total: "300.00" } });
  await user.holds({ Cab: [travel, undefined], Plane: [travel, flights], Vet: [pets, undefined] }, (e) => [e.categoryId, e.subcategoryId]);
  expect(await content()).toEqual(before);
});

test("a category moved offline on one phone, and an entry added offline on another where it used to be", async ({ phone, user, another }) => {
  const accountId = await user.cash();
  const travel = await user.category("Journeys"), flights = await user.category("Flights", travel);
  await user.entry({ accountId, categoryId: travel, amount: 10_000, note: "Cab" });
  await user.entry({ accountId, categoryId: travel, subcategoryId: flights, amount: 20_000, note: "Plane" });
  const again = await user.bookmark({ accountId, categoryId: travel, subcategoryId: flights, amount: 5_000, note: "Plane again" });
  const other = await another();
  await Promise.all([phone.ready(user, "Cab", "Plane"), other.ready(user, "Cab", "Plane")]);

  await Promise.all([phone.offline(), other.offline()]);
  await phone.move("Flights", null);
  await phone.stats({ Journeys: { total: "100.00" }, Flights: { total: "200.00" } });
  await other.added(again);
  await other.stats({ Journeys: { total: "350.00", subs: { Flights: "250.00" } } });

  // the move arrives first, then the entry that still names the old place
  await phone.online();
  await user.holds({ Cab: [travel, undefined], Plane: [flights, undefined] }, (e) => [e.categoryId, e.subcategoryId]);
  await other.online();
  await user.holds({ Cab: [travel, undefined], Plane: [flights, undefined], "Plane again": [flights, undefined] }, (e) => [e.categoryId, e.subcategoryId]);
  for (const d of [phone, other]) {
    await d.ready(user, "Plane again");
    await d.stats({ Journeys: { total: "100.00" }, Flights: { total: "250.00" } });
    expect(d.said.filter((t) => LOST.test(t))).toEqual([]);
  }
});

test("entries an older app left in the old place show right, and the repair files them without changing anything else", async ({ phone, user }, info) => {
  const accountId = await user.cash();
  const travel = await user.category("Journeys"), flights = await user.category("Flights", travel);
  await user.entry({ accountId, categoryId: travel, amount: 10_000, note: "Cab" });
  await user.entry({ accountId, categoryId: travel, subcategoryId: flights, amount: 20_000, note: "Plane" });
  await user.asOldAppLeft([{ accountId, categoryId: flights, amount: 70_000, note: "Left behind" }], info.outputPath("rows.jsonl"));
  const right = { Journeys: { total: "1,000.00", subs: { Flights: "900.00" } } };
  await phone.ready(user, "Cab", "Plane", "Left behind");
  await phone.stats(right);

  const before = await user.entries();
  convex("run", "refile:everyone");
  await phone.page.waitForTimeout(2_000); // a write is what must not come
  expect(await user.entries()).toEqual(before);

  convex("run", "refile:everyone", '{"dryRun": false}');
  await user.holds({ Cab: [travel, undefined, 10_000], Plane: [travel, flights, 20_000], "Left behind": [travel, flights, 70_000] }, (e) => [e.categoryId, e.subcategoryId, e.amount]);
  const same = (rows: typeof before) => rows.map(({ rev: _r, categoryId: _c, subcategoryId: _s, ...x }) => x);
  expect(same(await user.entries())).toEqual(same(before));
  await phone.stats(right);
});
