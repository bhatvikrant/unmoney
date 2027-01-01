import { describe, expect, test } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { applyOp, emptySnapshot, type Snapshot } from "./ops";
import { accountsList, statsByCategory, txSearch } from "./views";

const ctx = { userId: "u" as Id<"users"> };
let n = 0;
const run = (snap: Snapshot, kind: string, args: unknown) => applyOp(snap, { id: `op${++n}`, kind: kind as never, args, at: n }, ctx).snap;
const acc = (s: Snapshot, name: string) => s.accounts.find((a) => a.name === name)!;
const method = { initialBalance: 0, includeInTotals: true, hidden: false, transferAsExpense: false };

/** Cash, Bank and Card from onboarding; Card billed to Bank; a debit card and a UPI spending from Bank. */
function setup() {
  let s = run(emptySnapshot(), "settings.completeOnboarding", { currency: "USD" });
  const bank = acc(s, "Bank")._id;
  s = run(s, "accounts.update", { ...acc(s, "Card"), id: acc(s, "Card")._id, billingAccountId: bank, settlementDay: 1, paymentDay: 15 });
  s = run(s, "accounts.create", { ...method, name: "Debit", kind: "debitCard", linkedAccountId: bank });
  s = run(s, "accounts.create", { ...method, name: "GPay", kind: "upi", linkedAccountId: bank });
  return s;
}

test("a bank cannot be deleted while a card is billed to it or a method spends from it", () => {
  let s = setup();
  const bank = acc(s, "Bank")._id;
  expect(() => run(s, "accounts.remove", { id: bank })).toThrow(/Card is billed to Bank/);
  s = run(s, "accounts.update", { ...acc(s, "Card"), id: acc(s, "Card")._id, billingAccountId: acc(s, "Cash")._id });
  expect(() => run(s, "accounts.remove", { id: bank })).toThrow(/Debit spends from Bank/);
  s = run(s, "accounts.remove", { id: acc(s, "Debit")._id });
  expect(() => run(s, "accounts.remove", { id: bank })).toThrow(/GPay spends from Bank/);
  s = run(s, "accounts.remove", { id: acc(s, "GPay")._id });
  // with nothing depending on it any more, it goes
  expect(run(s, "accounts.remove", { id: bank }).accounts.find((a) => a._id === bank)!.deletedAt).toBeDefined();
});

test("a card is paid only from a method that is not a credit card; one deleted on another device meanwhile still counts", () => {
  let s = setup();
  const card = acc(s, "Card")._id;
  const pay = (from: string) => run(s, "accounts.payCard", { id: card, amount: 1000, date: "2026-10-01", fromAccountId: from });
  expect(pay(acc(s, "Cash")._id).transactions.length).toBe(1);
  expect(() => pay(card)).toThrow(/itself or another credit card/);
  s = run(s, "accounts.create", { ...method, name: "Amex", kind: "card", billingAccountId: acc(s, "Bank")._id, settlementDay: 1, paymentDay: 15 });
  expect(() => pay(acc(s, "Amex")._id)).toThrow(/itself or another credit card/);
  s = run(s, "accounts.remove", { id: acc(s, "Cash")._id });
  expect(pay(acc(s, "Cash")._id).transactions).toMatchObject([{ type: "transfer", accountId: acc(s, "Cash")._id, toAccountId: card, amount: 1000 }]);
});

test("a bank account keeps the last 4 digits of its number; other non-card methods do not", () => {
  let s = run(emptySnapshot(), "settings.completeOnboarding", { currency: "USD" });
  s = run(s, "accounts.create", { ...method, name: "Axis Savings", kind: "bank", last4: "9900", bankName: "Axis", color: "#123456" });
  const axis = acc(s, "Axis Savings");
  // only the digits: bank name and colour belong to cards
  expect([axis.last4, axis.bankName, axis.color]).toEqual(["9900", undefined, undefined]);
  expect(() => run(s, "accounts.create", { ...method, name: "Bad", kind: "bank", last4: "99" })).toThrow(/4 numbers/);
  s = run(s, "accounts.create", { ...method, name: "Wallet", kind: "cash", last4: "1111" });
  expect(acc(s, "Wallet").last4).toBeUndefined();
});

test("a card keeps its network when an edit leaves it out; null, or no longer being a card, removes it", () => {
  let s = setup();
  const card = () => acc(s, "Card");
  const edit = (extra: object) => { s = run(s, "accounts.update", { ...card(), id: card()._id, network: undefined, ...extra }); };
  edit({ network: "visa" });
  expect(card().network).toBe("visa");
  edit({}); // an older app, or a screen that changes something else
  expect(card().network).toBe("visa");
  expect(() => edit({ network: "discover" })).toThrow(/card network/);
  edit({ network: null });
  expect(card().network).toBeUndefined();
  edit({ network: "rupay" });
  edit({ kind: "bank" });
  expect(card().network).toBeUndefined();
  s = run(s, "accounts.create", { ...method, name: "Debit 2", kind: "debitCard", linkedAccountId: acc(s, "Bank")._id, network: "mastercard" });
  expect(acc(s, "Debit 2").network).toBe("mastercard");
});

describe("an entry from a device that had not heard its payment method was deleted", () => {
  const entry = (s: Snapshot, over: object = {}) => ({ type: "expense", date: "2026-10-01", accountId: acc(s, "Cash")._id, categoryId: s.categories.find((c) => c.type === "expense")!._id, amount: 700, note: "late", tags: [], photoIds: [], ...over });
  const gone = (s: Snapshot, name = "Cash") => run(s, "accounts.remove", { id: acc(s, name)._id });
  const balance = (s: Snapshot, name: string) => accountsList(s, "2026-12-31").accounts.find((a) => a.name === name)?.balance;
  const total = (s: Snapshot) => accountsList(s, "2026-12-31").total;

  test("it is kept, listed and counted in Stats, and changes no live balance", () => {
    const s0 = setup();
    for (const extra of [{}, { type: "income", categoryId: s0.categories.find((c) => c.type === "income")!._id }, { installment: { count: 2 } }, { repeat: { frequency: "monthly" } }]) {
      const before = gone(s0);
      const s = run(before, "transactions.create", entry(s0, extra));
      const type = "type" in extra ? "income" : "expense";
      expect(statsByCategory(s, "2026-01-01", "2026-12-31", type).total).toBe(700);
      expect(txSearch(s, { q: "late" } as never)).toHaveLength(s.transactions.length);
      expect([total(s), balance(s, "Bank")]).toEqual([total(before), balance(before, "Bank")]);
      if ("repeat" in extra) expect(run(s, "repeats.catchUp", { today: "2026-12-31" }).repeats[0]).toMatchObject({ active: false, pausedForDeleted: true });
    }
  });
  test("restoring the method has the entry in its balance, the same as if it had never been deleted", () => {
    const s0 = setup();
    const never = run(s0, "transactions.create", entry(s0));
    const s = run(run(gone(s0), "transactions.create", entry(s0)), "accounts.restore", { id: acc(s0, "Cash")._id });
    expect([balance(s, "Cash"), total(s)]).toEqual([balance(never, "Cash"), total(never)]);
  });
  test("a transfer with one deleted side still moves the other", () => {
    const s0 = setup();
    const [cash, bank] = [acc(s0, "Cash")._id, acc(s0, "Bank")._id];
    const at = balance(s0, "Bank")!;
    const t = (accountId: string, toAccountId: string) => run(gone(s0), "transactions.create", entry(s0, { type: "transfer", categoryId: undefined, accountId, toAccountId }));
    expect([balance(t(bank, cash), "Bank"), balance(t(cash, bank), "Bank")]).toEqual([at - 700, at + 700]);
  });
  test("one paid with a deleted debit card still comes out of its bank", () => {
    const s0 = setup();
    const s = run(gone(s0, "Debit"), "transactions.create", entry(s0, { accountId: acc(s0, "Debit")._id }));
    expect(balance(s, "Bank")).toBe(balance(s0, "Bank")! - 700);
  });
  test("an edit that moved an entry to it is kept", () => {
    const s0 = setup();
    const s = run(s0, "transactions.create", entry(s0, { accountId: acc(s0, "Bank")._id }));
    const edit = { ...entry(s, { amount: 900 }), id: s.transactions[0]._id };
    expect(run(gone(s), "transactions.update", edit).transactions).toMatchObject([{ amount: 900, accountId: acc(s, "Cash")._id }]);
  });
  test("one deleted for good is still refused", () => {
    const s0 = setup();
    const s = run(s0, "accounts.permanentlyDelete", { id: acc(s0, "Cash")._id });
    expect(() => run(s, "transactions.create", entry(s0))).toThrow("Pick an account");
  });
});

describe("a schedule takes no deleted payment method or category: it would stop at once, and refusing it loses no entry", () => {
  const setups = () => {
    const s0 = setup();
    const [cash, bank] = [acc(s0, "Cash")._id, acc(s0, "Bank")._id];
    const [live, dead] = s0.categories.filter((c) => c.type === "expense" && !c.parentId);
    const s = run(run(s0, "accounts.remove", { id: cash }), "categories.remove", { id: dead._id });
    const fine = { type: "expense", accountId: bank, categoryId: live._id, amount: 700, note: "", tags: [] };
    const create = (snap: Snapshot, template: object) => run(snap, "repeats.create", { template, frequency: "monthly", after: "2026-10-01", today: "2026-10-01" });
    return { s0, s, cash, dead: dead._id, fine, create };
  };
  const bad = ({ cash, dead, fine }: ReturnType<typeof setups>) => [
    [{ ...fine, accountId: cash }, "That payment method has been deleted"],
    [{ ...fine, type: "transfer", categoryId: undefined, toAccountId: cash }, "That payment method has been deleted"],
    [{ ...fine, categoryId: dead }, "That category has been deleted"],
  ] as const;

  test("neither a new one nor an edited one", () => {
    const x = setups();
    const made = x.create(x.s, x.fine);
    expect(made.repeats).toHaveLength(1);
    for (const [template, why] of bad(x)) {
      expect(() => x.create(x.s, template)).toThrow(why);
      expect(() => run(made, "repeats.update", { id: made.repeats[0]._id, template })).toThrow(why);
    }
  });
  test("one whose own was deleted since can still be changed, and adds nothing ahead of time", () => {
    const x = setups();
    for (const [template, why] of bad(x)) {
      const made = x.create(x.s0, template);
      const s = run(run(made, "accounts.remove", { id: x.cash }), "categories.remove", { id: x.dead });
      const rep = s.repeats[0];
      expect(run(s, "repeats.update", { id: rep._id, template: { ...template, amount: 900 } }).repeats[0].template.amount).toBe(900);
      expect(() => run(s, "repeats.addNext", { id: rep._id, date: rep.nextDate, entryDate: "2026-10-01" })).toThrow(why);
    }
  });
});
