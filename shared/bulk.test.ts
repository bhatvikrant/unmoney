import { expect, test } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { applyOp, dropTmpPhotos, emptySnapshot, restoreRowsFrom, rewriteIds, type BackupData, type RestoreIds, type Snapshot } from "./ops";
import { backupExport } from "./views";

const ctx = { userId: "u" as Id<"users"> };
let n = 0;
function run(snap: Snapshot, kind: string, args: unknown) {
  return applyOp(snap, { id: `op${++n}`, kind: kind as never, args, at: n }, ctx);
}

/** A ledger with the awkward cases: a transfer with a fee, a subcategory, an installment series, a sub-currency. */
function ledger(): Snapshot {
  let s = run(emptySnapshot(), "settings.completeOnboarding", { currency: "USD" }).snap;
  const food = s.categories.find((c) => c.name === "Food")!._id;
  const [cash, bank] = s.accounts;
  const sub = run(s, "categories.create", { type: "expense", name: "Groceries", parentId: food });
  s = sub.snap;
  const tx = { type: "expense", accountId: cash._id, categoryId: food, amount: 1234, note: "a", tags: ["t"], photoIds: [], date: "2026-01-02" };
  s = run(s, "transactions.create", { ...tx, subcategoryId: sub.result }).snap;
  s = run(s, "transactions.create", { ...tx, installment: { count: 3 } }).snap;
  s = run(s, "transactions.create", { ...tx, amount: 900, subAmount: 1000, subCurrency: "EUR", exchangeRate: 0.9 }).snap;
  s = run(s, "transactions.create", { type: "transfer", accountId: bank._id, toAccountId: cash._id, amount: 5000, feeAmount: 150, note: "ATM", tags: [], photoIds: [], date: "2026-01-03" }).snap;
  const atm = s.transactions.find((t) => t.note === "ATM")!;
  s = run(s, "bookmarks.create", { template: { type: "transfer", accountId: bank._id, toAccountId: cash._id, amount: 5000, note: "ATM", tags: [] }, transactionId: atm._id }).snap;
  return s;
}

/** Entries described by names, not ids, so two restores can be compared. */
function describe(s: Snapshot) {
  const acc = (id?: string) => s.accounts.find((a) => a._id === id)?.name;
  const cat = (id?: string) => s.categories.find((c) => c._id === id)?.name;
  const rep = (id?: string) => (id ? s.repeats.find((r) => r._id === id)?.kind : undefined);
  return s.transactions.map((t) => ({
    type: t.type, date: t.date, amount: t.amount, fee: t.feeAmount, note: t.note, tags: t.tags, sub: [t.subAmount, t.subCurrency, t.exchangeRate],
    acc: acc(t.accountId), to: acc(t.toAccountId), cat: cat(t.categoryId), subcat: cat(t.subcategoryId), rep: rep(t.repeatId), inst: [t.installmentIndex, t.installmentCount, t.installmentTotal],
  })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

test("a chunked restore ends up exactly where the one-shot restore did", () => {
  const source = ledger();
  const data = JSON.parse(JSON.stringify(backupExport(source))) as BackupData;
  const target = run(emptySnapshot(), "settings.completeOnboarding", { currency: "USD" }).snap;

  const oneShot = run(target, "backup.restore", { data }).snap;

  const restored = run(target, "backup.restore", { data: { ...data, transactions: [] }, entries: false });
  let chunked = restored.snap;
  const rows = restoreRowsFrom(data, restored.result as RestoreIds);
  for (let i = 0; i < rows.length; i += 2) chunked = run(chunked, "transactions.restoreRows", { rows: rows.slice(i, i + 2), bookmarks: (restored.result as RestoreIds).bookmarks }).snap;
  // bookmarks point at the restored copy of their entry, as in a one-shot restore
  const linked = (x: Snapshot) => x.bookmarks.map((b) => x.transactions.find((t) => t._id === b.transactionId)?.note ?? null);
  expect(linked(chunked)).toEqual(linked(oneShot));
  expect(linked(chunked)).toEqual(["ATM"]);

  expect(describe(chunked)).toEqual(describe(oneShot));
  expect(describe(chunked)).toEqual(describe(source));
  expect(chunked.repeats.length).toBe(oneShot.repeats.length);
});

test("restore refuses a file that would only wipe the ledger", () => {
  const s = ledger();
  const data = JSON.parse(JSON.stringify(backupExport(s))) as BackupData;
  for (const bad of [{ version: 1 }, { ...data, settings: undefined }, { ...data, accounts: [] }, { ...data, version: 2 }]) {
    expect(() => run(s, "backup.restore", { data: bad })).toThrow(/backup/);
  }
  expect(() => run(s, "backup.restore", { data })).not.toThrow();
});

test("a large restore removes the old entries only after the rest is in, skipping any the server already swept", () => {
  const source = ledger();
  const data = JSON.parse(JSON.stringify(backupExport(source))) as BackupData;
  const fresh = run(emptySnapshot(), "settings.completeOnboarding", { currency: "USD" }).snap;
  const food = fresh.categories.find((c) => c.name === "Food")!._id;
  const target = run(fresh, "transactions.create", { type: "expense", accountId: fresh.accounts[0]._id, categoryId: food, amount: 1, note: "old", tags: [], photoIds: [], date: "2026-01-01" }).snap;
  const oneShot = run(target, "backup.restore", { data }).snap;

  const restored = run(target, "backup.restore", { data: { ...data, transactions: [] }, entries: false });
  let chunked = restored.snap;
  const old = target.transactions.map((t) => t._id);
  // without ifPresent an entry that is already gone refuses the chunk
  expect(() => run(chunked, "transactions.bulkRemove", { ids: [...old, "gone"] })).toThrow();
  chunked = run(chunked, "transactions.bulkRemove", { ids: [...old, "gone"], ifPresent: true }).snap;
  chunked = run(chunked, "transactions.restoreRows", { rows: restoreRowsFrom(data, restored.result as RestoreIds), bookmarks: (restored.result as RestoreIds).bookmarks }).snap;
  expect(describe(chunked)).toEqual(describe(oneShot));
});

test("rescaling in chunks matches changing currency in one go", () => {
  const source = ledger();
  const oneShot = run(source, "settings.changeMainCurrency", { code: "JPY", keepData: true }).snap;
  let chunked = run(source, "transactions.rescale", { ids: source.transactions.slice(0, 3).map((t) => t._id), factor: 0.01 }).snap;
  chunked = run(chunked, "transactions.rescale", { ids: source.transactions.slice(3).map((t) => t._id), factor: 0.01 }).snap;
  chunked = run(chunked, "settings.changeMainCurrency", { code: "JPY", keepData: true, entries: false }).snap;
  expect(describe(chunked)).toEqual(describe(oneShot));
  expect(chunked.accounts).toEqual(oneShot.accounts);
  expect(chunked.settings).toEqual(oneShot.settings);
});

test("restored rows cannot point at accounts the user does not have", () => {
  const s = ledger();
  const r = run(s, "transactions.restoreRows", { rows: [{ type: "expense", date: "2026-01-01", accountId: "someone-elses", amount: 1, note: "", tags: [], photoIds: [] }] });
  expect(r.result).toBe(0);
  expect(r.snap.transactions.length).toBe(s.transactions.length);
});

test("changing currency rescales what repeats and bookmarks will enter", () => {
  let s = ledger();
  const food = s.categories.find((c) => c.name === "Food")!._id;
  s = run(s, "transactions.create", { type: "expense", accountId: s.accounts[0]._id, categoryId: food, amount: 1599, note: "Spotify", tags: [], photoIds: [], date: "2026-01-20", repeat: { frequency: "monthly" } }).snap;
  s = run(s, "bookmarks.create", { template: { type: "expense", accountId: s.accounts[0]._id, categoryId: food, amount: 450, note: "Coffee", tags: [] } }).snap;
  const after = run(s, "settings.changeMainCurrency", { code: "JPY", keepData: true }).snap;
  expect(after.repeats.find((r) => r.kind === "repeat")!.template.amount).toBe(16);
  expect(after.bookmarks.find((b) => b.template.note === "Coffee")!.template.amount).toBe(5);
});

test("fewer decimal places rounds amounts instead of multiplying what they show", () => {
  const s = ledger();
  const before = s.transactions.map((t) => t.amount / 100);
  const chunked = run(run(s, "transactions.rescale", { ids: s.transactions.map((t) => t._id), factor: 0.01 }).snap, "settings.changeDecimals", { decimals: 0, entries: false }).snap;
  const oneShot = run(s, "settings.changeDecimals", { decimals: 0 }).snap;
  expect(chunked.transactions.map((t) => t.amount)).toEqual(before.map(Math.round));
  expect(chunked.settings[0].decimals).toBe(0);
  expect(describe(chunked)).toEqual(describe(oneShot));
});

test("a schedule on a deleted account stops, and none can be made on one; an entry from a device that had not heard is kept", () => {
  let s = ledger();
  const food = s.categories.find((c) => c.name === "Food")!._id;
  const card = s.accounts[2]._id;
  s = run(s, "transactions.create", { type: "expense", accountId: card, categoryId: food, amount: 999, note: "sub", tags: [], photoIds: [], date: "2026-01-05", repeat: { frequency: "monthly" } }).snap;
  const entry = s.transactions.find((t) => t.note === "sub")!;
  s = run(s, "accounts.remove", { id: card }).snap;
  const late = { type: "expense", accountId: card, categoryId: food, amount: 1, note: "", tags: [], photoIds: [], date: "2026-02-01" };
  expect(run(s, "transactions.create", late).snap.transactions.at(-1)).toMatchObject({ accountId: card, amount: 1 });
  const { date, photoIds, ...template } = late;
  expect(photoIds).toEqual([]);
  expect(() => run(s, "repeats.create", { template, frequency: "monthly", after: date, today: date })).toThrow(/payment method has been deleted/);
  // the entry already there can still be edited
  expect(() => run(s, "transactions.update", { ...entry, id: entry._id, note: "fixed" })).not.toThrow();
  const after = run(s, "repeats.catchUp", { today: "2026-06-01" }).snap;
  expect(after.transactions.filter((t) => t.note === "sub").length).toBe(1);
  expect(after.repeats.find((r) => r.kind === "repeat")!.active).toBe(false);
  // restoring the account starts the schedule again from its next date, without filling the gap
  const restored = applyOp(after, { id: "restore", kind: "accounts.restore", args: { id: card }, at: Date.parse("2026-06-10T12:00:00Z") }, ctx).snap;
  const rep = restored.repeats.find((r) => r.kind === "repeat")!;
  expect([rep.active, rep.nextDate, rep.pausedForDeleted]).toEqual([true, "2026-07-05", undefined]);
  expect(restored.transactions.filter((t) => t.note === "sub").length).toBe(1);
});

test("scaling down by 10^4 rounds halves up, and scaling up past the limit is refused", async () => {
  const { scaleAmount, MAX_AMOUNT } = await import("./ops");
  expect(scaleAmount(5000, 10 ** -4)).toBe(1);
  expect(scaleAmount(15000, 10 ** -4)).toBe(2);
  expect(scaleAmount(123456, 10 ** -2)).toBe(1235);
  expect(() => scaleAmount(MAX_AMOUNT, 10)).toThrow(/too large/);
});

test("a tidy-up undone after a change of decimals puts budgets back at the new scale", () => {
  let s = ledger();
  const food = s.categories.find((c) => c.name === "Food")!._id;
  const snacks = s.categories.find((c) => c.name === "Groceries")!._id;
  s = run(s, "budgets.upsert", { categoryId: food, period: "monthly", amount: 50000 }).snap;
  void snacks;
  const social = s.categories.find((c) => c.name === "Social Life")!._id;
  s = run(s, "budgets.upsert", { categoryId: social, period: "monthly", amount: 20000 }).snap;
  s = run(s, "categories.applyCleanup", { steps: [{ kind: "merge", sourceIds: [social], target: { id: food } }] }).snap;
  s = run(s, "settings.changeDecimals", { decimals: 0 }).snap;
  const record = s.categoryCleanups[0];
  s = run(s, "categories.undoCleanup", { id: record._id }).snap;
  expect(s.budgets.find((b) => b.categoryId === social)!.amount).toBe(200);
});

test("a backup leaves the passcode out, and a restore keeps the passcode the account has now", () => {
  let old = run(ledger(), "settings.setPasscode", { hash: "old-hash", salt: "old-salt" }).snap;
  const exported = backupExport(old);
  expect(exported.settings).not.toHaveProperty("passcodeHash");
  expect(exported.settings).not.toHaveProperty("passcodeSalt");
  // a backup made before this, which still carries a PIN hash
  const data = JSON.parse(JSON.stringify({ ...exported, settings: { ...exported.settings, passcodeHash: "old-hash", passcodeSalt: "old-salt" } })) as BackupData;
  old = run(old, "settings.setPasscode", { hash: "new-hash", salt: "new-salt" }).snap;
  expect(run(old, "backup.restore", { data }).snap.settings[0]).toMatchObject({ passcodeHash: "new-hash", passcodeSalt: "new-salt" });
  const unlocked = run(old, "settings.setPasscode", {}).snap;
  expect(run(unlocked, "backup.restore", { data }).snap.settings[0].passcodeHash).toBeUndefined();
});

test("an installment transfer pays its fee once, on the first part", () => {
  let s = run(emptySnapshot(), "settings.completeOnboarding", { currency: "USD" }).snap;
  const [cash, bank] = s.accounts;
  s = run(s, "transactions.create", { type: "transfer", accountId: bank._id, toAccountId: cash._id, amount: 3000, feeAmount: 100, note: "Loan", tags: [], photoIds: [], date: "2026-01-05", installment: { count: 3 } }).snap;
  expect(s.transactions.map((t) => [t.amount, t.feeAmount])).toEqual([[1000, 100], [1000, undefined], [1000, undefined]]);
});

test("a restore leaves nothing pointing at what it replaced", () => {
  const source = ledger();
  const data = JSON.parse(JSON.stringify(backupExport(source))) as BackupData;
  const [cash] = source.accounts;
  const food = source.categories.find((c) => c.name === "Food")!._id;
  const draft = (id: string, accountId: string, categoryId: string) => ({
    _id: id, userId: "u", source: "gmail", messageId: id, extraMessageIds: [], threadId: "t", receivedAt: 1, from: "Bank <a@b.c>", subject: "Alert", status: "open", confidence: "high", how: "rule",
    proposal: { type: "expense", date: "2026-01-02", amount: 500, note: "Swiggy", accountId, categoryId },
  });
  // one draft filed under things the backup holds, one under things it does not; and a tidy-up waiting to be undone
  const before = { ...source, drafts: [draft("d1", cash._id, food), draft("d2", "acc-not-in-backup", "cat-not-in-backup")], categoryCleanups: [{ _id: "c1", userId: "u" }] } as unknown as Snapshot;
  const after = run(before, "backup.restore", { data }).snap;
  const ids = new Set([...after.accounts, ...after.categories].map((x) => x._id as string));
  const [d1, d2] = after.drafts;
  expect([ids.has(d1.proposal.accountId!), ids.has(d1.proposal.categoryId!)]).toEqual([true, true]);
  expect([d2.proposal.accountId, d2.proposal.categoryId, d2.proposal.note]).toEqual([undefined, undefined, "Swiggy"]);
  expect(after.categoryCleanups).toEqual([]);
});

/** Both ways a restore is sent (src/lib/bulk.ts): in one op, and as everything-but-entries followed by chunks of rows. */
function restoreBothWays(data: BackupData) {
  const target = run(emptySnapshot(), "settings.completeOnboarding", { currency: "USD" }).snap;
  const oneShot = run(target, "backup.restore", { data }).snap;
  const restored = run(target, "backup.restore", { data: { ...data, transactions: [] }, entries: false });
  let chunked = restored.snap;
  const rows = restoreRowsFrom(data, restored.result as RestoreIds);
  for (let i = 0; i < rows.length; i += 2) chunked = run(chunked, "transactions.restoreRows", { rows: rows.slice(i, i + 2), bookmarks: (restored.result as RestoreIds).bookmarks }).snap;
  return { oneShot, chunked };
}
const photosByNote = (s: Snapshot) => Object.fromEntries(s.transactions.filter((t) => t.photoIds.length).map((t) => [t.note, t.photoIds]));

test("a backup's photos come back under their new ids, on the one-shot and the chunked restore", () => {
  const withPhotos = [{ note: "two", photoIds: ["old1", "old2"] }, { note: "one", photoIds: ["old3"] }, { note: "kept", photoIds: ["notInFile"] }];
  const ledgerNow = ledger();
  const source = { ...ledgerNow, transactions: ledgerNow.transactions.map((t, i) => ({ ...t, ...withPhotos[i] })) } as Snapshot;
  const backup = JSON.parse(JSON.stringify(backupExport(source))) as BackupData;

  // what bulk.restore does once each photo in the file is queued for upload: old id -> the upload's temporary id
  const queued = { old1: "tmp_a_1", old2: "tmp_b_1", old3: "tmp_c_1" };
  const data = { ...backup, transactions: rewriteIds(backup.transactions, queued) };
  const want = { two: ["tmp_a_1", "tmp_b_1"], one: ["tmp_c_1"], kept: ["notInFile"] };
  const { oneShot, chunked } = restoreBothWays(data);
  expect(photosByNote(oneShot)).toEqual(want);
  expect(photosByNote(chunked)).toEqual(want);

  // once the uploads are through, the queue swaps in the real ids; a photo whose upload failed is dropped, not the entries with it
  const uploaded = { tmp_a_1: "new1", tmp_c_1: "new3" };
  const sent = dropTmpPhotos(rewriteIds({ data, rows: [{ note: "a row of a chunk", photoIds: ["tmp_b_1", "tmp_c_1"] }] }, uploaded));
  expect(photosByNote({ transactions: sent.data.transactions } as never)).toEqual({ two: ["new1"], one: ["new3"], kept: ["notInFile"] });
  expect(sent.rows[0].photoIds).toEqual(["new3"]);
});

test("a backup from before photos were in the file restores as it always did", () => {
  const source = ledger();
  const backup = JSON.parse(JSON.stringify(backupExport(source))) as BackupData;
  // older still: entries with no photoIds at all
  const data = { ...backup, transactions: backup.transactions!.map((t) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== "photoIds"))) };
  const { oneShot, chunked } = restoreBothWays(data);
  expect(describe(oneShot)).toEqual(describe(source));
  expect(describe(chunked)).toEqual(describe(source));
  expect([...oneShot.transactions, ...chunked.transactions].every((t) => t.photoIds.length === 0)).toBe(true);
});
