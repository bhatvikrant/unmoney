import { describe, expect, test } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { applyOp, emptySnapshot, type Snapshot } from "./ops";
import { accountsList, accountsListDeleted, backupExport, statsByCategory, txSearch } from "./views";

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
  test("one naming a method that never existed is still refused", () => {
    expect(() => run(setup(), "transactions.create", entry(setup(), { accountId: "nowhere" }))).toThrow("Pick an account");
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

/** A device that was offline while another one merged a payment method away, or deleted it for good. */
describe("what an offline device saved on a method that is gone for good", () => {
  /** With the ids the server gives: only a method that has synced can be named by another device. */
  const synced = (s: Snapshot): Snapshot => JSON.parse(JSON.stringify(s).replaceAll("tmp_", "id_"));
  const start = () => synced(setup());
  const expense = (s: Snapshot) => s.categories.find((c) => c.type === "expense")!._id;
  const entry = (s: Snapshot, over: object = {}) => ({ type: "expense", date: "2026-10-01", accountId: acc(s, "Cash")._id, categoryId: expense(s), amount: 700, note: "late", tags: [], photoIds: [], ...over });
  const transfer = (s: Snapshot, over: object = {}) => entry(s, { type: "transfer", categoryId: undefined, toAccountId: acc(s, "Bank")._id, ...over });
  const balance = (s: Snapshot, name: string) => accountsList(s, "2026-12-31").accounts.find((a) => a.name === name)?.balance;
  const deletedNames = (s: Snapshot) => accountsListDeleted(s).accounts.map((a) => a.name);

  describe("deleted for good", () => {
    const purge = (s: Snapshot, name = "Cash") => run(run(s, "accounts.remove", { id: acc(s, name)._id }), "accounts.permanentlyDelete", { id: acc(s, name)._id });
    const withDetails = () => {
      const s = start();
      return run(run(s, "accounts.update", { ...acc(s, "Cash"), id: acc(s, "Cash")._id, initialBalance: 5_000, description: "secret" }), "transactions.create", entry(s, { note: "old" }));
    };

    test("its entries and details go, and no list, backup or total has it", () => {
      const s = purge(withDetails());
      expect(s.transactions).toEqual([]);
      expect(deletedNames(s)).toEqual([]);
      expect(accountsList(s, "2026-12-31").accounts.map((a) => a.name)).not.toContain("Cash");
      expect(backupExport(s).accounts.map((a) => a.name)).not.toContain("Cash");
      expect(acc(s, "Cash")).toMatchObject({ initialBalance: 0 });
      expect(JSON.stringify(s.accounts)).not.toContain("secret");
    });
    test("nothing can be done to it any more", () => {
      const s = purge(withDetails());
      const id = acc(s, "Cash")._id;
      for (const [kind, args] of [["restore", { id }], ["remove", { id }], ["permanentlyDelete", { id }], ["update", { ...acc(s, "Cash"), id }], ["merge", { sourceIds: [id], targetId: acc(s, "Bank")._id }]] as const) expect(() => run(s, `accounts.${kind}`, args)).toThrow();
    });
    test("a late entry is kept and counted, and the method is listed as deleted with that entry alone", () => {
      const s0 = withDetails();
      const s = run(purge(s0), "transactions.create", entry(s0));
      expect(s.transactions).toMatchObject([{ note: "late", amount: 700 }]);
      expect(statsByCategory(s, "2026-01-01", "2026-12-31", "expense").total).toBe(700);
      expect(deletedNames(s)).toEqual(["Cash"]);
      // to take back, holding just that one
      expect(balance(run(s, "accounts.restore", { id: acc(s, "Cash")._id }), "Cash")).toBe(-700);
      // or to delete again
      const again = run(s, "accounts.permanentlyDelete", { id: acc(s, "Cash")._id });
      expect([again.transactions, deletedNames(again)]).toEqual([[], []]);
    });
    test("a transfer, a card payment and an edit that moved an entry to it are kept too, the live side moving", () => {
      const s0 = start();
      const at = balance(s0, "Bank")!;
      const t = run(purge(s0), "transactions.create", transfer(s0));
      expect([balance(t, "Bank"), deletedNames(t)]).toEqual([at + 700, ["Cash"]]);
      const paid = run(purge(s0), "accounts.payCard", { id: acc(s0, "Card")._id, amount: 300, date: "2026-10-01", fromAccountId: acc(s0, "Cash")._id });
      expect([balance(paid, "Card"), deletedNames(paid)]).toEqual([balance(s0, "Card")! + 300, ["Cash"]]);
      const s1 = run(s0, "transactions.create", entry(s0, { accountId: acc(s0, "Bank")._id }));
      const moved = run(purge(s1), "transactions.update", { ...entry(s1), id: s1.transactions[0]._id });
      expect([moved.transactions.length, deletedNames(moved)]).toEqual([1, ["Cash"]]);
    });
    test("one paid with a debit card deleted for good still comes out of its bank", () => {
      const s0 = start();
      expect(balance(run(purge(s0, "Debit"), "transactions.create", entry(s0, { accountId: acc(s0, "Debit")._id })), "Bank")).toBe(balance(s0, "Bank")! - 700);
    });
  });

  describe("merged into another", () => {
    const merge = (s: Snapshot, from: string, to: string) => run(s, "accounts.merge", { sourceIds: [acc(s, from)._id], targetId: acc(s, to)._id });

    test("everything that names it lands on the method kept, the same as if it had synced before the merge", () => {
      const s0 = start();
      const s1 = synced(run(s0, "accounts.create", { ...method, name: "Other", kind: "bank" }));
      const other = acc(s1, "Other");
      const ops: [string, unknown][] = [
        ["transactions.create", entry(s1)], ["transactions.create", transfer(s1, { toAccountId: other._id })], ["transactions.create", entry(s1, { installment: { count: 2 } })],
        ["accounts.payCard", { id: acc(s1, "Card")._id, amount: 300, date: "2026-10-01", fromAccountId: acc(s1, "Cash")._id }],
        ["bookmarks.create", { template: { type: "expense", accountId: acc(s1, "Cash")._id, categoryId: expense(s1), amount: 5, note: "", tags: [] } }],
        ["repeats.create", { template: { type: "expense", accountId: acc(s1, "Cash")._id, categoryId: expense(s1), amount: 5, note: "", tags: [] }, frequency: "monthly", after: "2026-10-01", today: "2026-10-01" }],
      ];
      const places = (s: Snapshot) => ({
        entries: s.transactions.map((t) => [t.type, t.amount, t.accountId, t.toAccountId]), templates: [...s.repeats, ...s.bookmarks].map((r) => r.template.accountId),
        balances: accountsList(s, "2026-12-31").accounts.map((a) => [a.name, a.balance]),
      });
      const all = (s: Snapshot) => ops.reduce((x, [kind, args]) => run(x, kind, args), s);
      expect(places(all(merge(s1, "Cash", "Bank")))).toEqual(places(merge(all(s1), "Cash", "Bank")));
    });
    test("through a second merge, and into one deleted for good since", () => {
      const s0 = synced(run(setup(), "accounts.create", { ...method, name: "Other", kind: "bank" }));
      const twice = merge(merge(s0, "Cash", "Other"), "Other", "Bank");
      expect(run(twice, "transactions.create", entry(s0)).transactions[0].accountId).toBe(acc(s0, "Bank")._id);
      const once = merge(s0, "Cash", "Other");
      const gone = run(run(once, "accounts.remove", { id: acc(once, "Other")._id }), "accounts.permanentlyDelete", { id: acc(once, "Other")._id });
      const s = run(gone, "transactions.create", entry(s0));
      expect([s.transactions[0].accountId, deletedNames(s)]).toEqual([acc(s0, "Other")._id, ["Other"]]);
    });
    test("a transfer between the two moves nothing: its fee stays as an expense, and without one the user is told", () => {
      const s0 = start();
      const s = merge(s0, "Cash", "Bank");
      expect(() => run(s, "transactions.create", transfer(s0))).toThrow(/have been merged/);
      const fee = run(s, "transactions.create", transfer(s0, { feeAmount: 50 }));
      const before = merge(run(s0, "transactions.create", transfer(s0, { feeAmount: 50 })), "Cash", "Bank");
      const say = (x: Snapshot) => x.transactions.map((t) => [t.type, t.amount, t.accountId, t.toAccountId, t.feeAmount, t.note, x.categories.find((c) => c._id === t.categoryId)?.name]);
      expect(say(fee)).toEqual(say(before));
    });
    test("deleting or renaming the merged one elsewhere does not reach the method kept", () => {
      const s0 = start();
      const s = merge(s0, "Cash", "Bank");
      for (const [kind, args] of [["remove", { id: acc(s0, "Cash")._id }], ["update", { ...acc(s0, "Cash"), id: acc(s0, "Cash")._id, name: "X" }]] as const) expect(() => run(s, `accounts.${kind}`, args)).toThrow();
    });
  });
});
