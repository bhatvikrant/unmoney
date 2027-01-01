/** What someone saved offline is kept, even when its category or payment method was deleted on another device meanwhile. */
import { expect, LOST, test } from "./helpers.ts";

test("entries saved offline to a deleted category are kept, shown and counted", async ({ phone, user, another }) => {
  const accountId = await user.cash();
  const gym = await user.category("Gym"), home = await user.category("Homestuff"), lamps = await user.category("Lamps", home), trips = await user.category("Trips"), hotels = await user.category("Hotels", trips);
  const old = await user.entry({ accountId, categoryId: gym, amount: 100, note: "Old one" });
  const mark = (categoryId: string, subcategoryId: string | undefined, amount: number, note: string) => user.bookmark({ accountId, categoryId, subcategoryId, amount, note });
  const main = await mark(gym, undefined, 50_000, "Main gone"), sub = await mark(home, lamps, 20_000, "Sub gone"), both = await mark(trips, hotels, 30_000, "Both gone");
  await phone.ready(user, "Old one");

  await phone.offline();
  for (const b of [main, sub, both]) await phone.added(b);
  await phone.rename(old, "Old one edited");
  await user.holds({ "Old one": [100] }, (e) => [e.amount]);
  // on another device
  for (const id of [gym, lamps, trips]) await user.op("categories.remove", { id });
  await phone.online();

  await user.holds({
    "Main gone": [50_000, gym, undefined], "Sub gone": [20_000, home, lamps], "Both gone": [30_000, trips, hotels], "Old one edited": [100, gym, undefined],
  }, (e) => [e.amount, e.categoryId, e.subcategoryId]);
  const right = { Gym: { total: "501.00" }, Homestuff: { total: "200.00" }, Trips: { total: "300.00" } };
  await phone.stats(right);
  expect(phone.said.filter((t) => LOST.test(t))).toEqual([]);
  const other = await another();
  await other.ready(user, "Main gone", "Sub gone", "Both gone", "Old one edited");
  await other.stats(right);

  // the form, which knows by now, asks for another category instead
  await phone.add(main);
  await expect.poll(() => phone.said.join()).toContain("That category has been deleted. Pick another one.");
  await expect(phone.page).toHaveURL(/\/t\/new/);
  // and takes it again once it is back
  await user.op("categories.restore", { id: gym });
  await phone.ready(user, "Main gone");
  await phone.added(main);
  await expect.poll(async () => (await user.entries()).filter((e) => e.note === "Main gone" && e.categoryId === gym).length).toBe(2);
});

test("an expense, a transfer and a card payment saved offline with a deleted payment method are kept, and count once it is back", async ({ phone, user }) => {
  const food = await user.category("Snacks");
  const gone = await user.method("Oldbank"), bank = await user.method("Mainbank");
  const plastic = { kind: "card", initialBalance: 0, settlementDay: 1, paymentDay: 15 };
  const card = await user.method("Plastic", { ...plastic, billingAccountId: gone });
  await user.entry({ accountId: bank, categoryId: food, amount: 100, note: "Old one" });
  const spend = await user.bookmark({ accountId: gone, categoryId: food, amount: 50_000, note: "Spend late" });
  const transfer = await user.bookmark({ type: "transfer", accountId: bank, toAccountId: gone, amount: 20_000, note: "Move late" });
  await phone.ready(user, "Old one");

  await phone.offline();
  await phone.added(spend);
  await phone.added(transfer);
  await phone.page.goto(`/payment-methods/${card}?pay=1`);
  const dialog = phone.page.getByRole("dialog");
  await dialog.getByRole("textbox").first().fill("30");
  await dialog.getByRole("button", { name: /^(Pay|Record|Save)/ }).click();
  await expect(dialog).toBeHidden();
  await user.holds({ "Old one": [100] }, (e) => [e.amount]);
  // on another device
  await user.op("accounts.update", { id: card, name: "Plastic", includeInTotals: true, hidden: false, transferAsExpense: false, ...plastic, billingAccountId: bank });
  await user.op("accounts.remove", { id: gone });
  await phone.online();

  await user.holds({
    "Old one": [100, bank, undefined], "Spend late": [50_000, gone, undefined], "Move late": [20_000, bank, gone], "Plastic payment": [3_000, gone, card],
  }, (e) => [e.amount, e.accountId, e.toAccountId]);
  await phone.ready(user, "Spend late", "Move late", "Plastic payment");
  expect(phone.said.filter((t) => LOST.test(t))).toEqual([]);
  await phone.stats({ Snacks: { total: "501.00" } });
  const main = phone.page.getByRole("main");
  await phone.page.goto("/payment-methods");
  await expect(main.getByText("Mainbank").first()).toBeVisible();
  await expect(main).toContainText("799.00");
  await expect(main.getByText("Oldbank")).toHaveCount(0);

  // the form asks for another method, but an entry already kept can still be edited
  await phone.add(spend);
  await expect.poll(() => phone.said.join()).toContain("That payment method has been deleted. Pick another one.");
  await phone.rename((await user.entries()).find((e) => e.note === "Spend late")!._id, "Spend edited");
  await expect.poll(async () => (await user.entries()).filter((e) => e.note === "Spend edited" && e.accountId === gone).length).toBe(1);
  expect(await user.entries()).toHaveLength(4);

  // 1,000 − 500 + 200 − 30
  await user.op("accounts.restore", { id: gone });
  await phone.page.goto("/payment-methods");
  await expect(main.getByText("Oldbank").first()).toBeVisible();
  await expect(main).toContainText("670.00");
});

test("entries saved offline with a method merged away, and with one deleted for good, are kept where they can be seen", async ({ phone, user, another }) => {
  const food = await user.category("Snacks");
  const merged = await user.method("Oldbank"), kept = await user.method("Mainbank"), gone = await user.method("Lostbank");
  await user.entry({ accountId: kept, categoryId: food, amount: 100, note: "Old one" });
  await user.entry({ accountId: gone, categoryId: food, amount: 900, note: "Wiped" });
  const onMerged = await user.bookmark({ accountId: merged, categoryId: food, amount: 50_000, note: "On merged" });
  const onGone = await user.bookmark({ accountId: gone, categoryId: food, amount: 20_000, note: "On gone" });
  await phone.ready(user, "Old one", "Wiped");

  await phone.offline();
  await phone.added(onMerged);
  await phone.added(onGone);
  // on another device
  await user.op("accounts.merge", { sourceIds: [merged], targetId: kept });
  await user.op("accounts.remove", { id: gone });
  const other = await another();
  await user.op("accounts.permanentlyDelete", { id: gone });
  await phone.online();

  await user.holds({ "Old one": [100, kept], "On merged": [50_000, kept], "On gone": [20_000, gone] }, (e) => [e.amount, e.accountId]);
  expect(phone.said.filter((t) => LOST.test(t))).toEqual([]);
  await phone.stats({ Snacks: { total: "701.00" } });
  const main = phone.page.getByRole("main");
  await phone.page.goto("/payment-methods");
  await expect(main).toContainText("1,499.00"); // 1,000 + 1,000 − 1 − 500
  await expect(main.getByText("Lostbank")).toHaveCount(0);

  // listed as deleted again on the other device, holding just the late entry once restored
  await other.page.goto("/settings/deleted-payment-methods");
  await expect(other.page.getByRole("main").getByText("Lostbank")).toBeVisible();
  await user.op("accounts.restore", { id: gone });
  await phone.page.goto("/payment-methods");
  await expect(main.getByText("Lostbank").first()).toBeVisible();
  await expect(main).toContainText("200.00");
});
