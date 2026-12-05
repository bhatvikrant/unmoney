/**
 * Dev only (break-ui): the data every screen renders from, swapped for a worst case at the store's
 * boundary. `?data=worst|empty|one|huge` picks it, and it stays for the tab (sessionStorage) as the app
 * navigates; `?data=demo` goes back to the real copy. Built by running the real ops on an empty
 * snapshot, so every document has the shape the server would give it. Read-only: the store refuses
 * writes while it is on, so nothing made here reaches the real queue.
 */
import { applyOp, emptySnapshot, type OpArgs, type OpKind, type Snapshot } from "../../shared/ops";
import { addDays, todayISO } from "../../shared/dates";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { Profile } from "./db";

export const DATA_MODES = ["demo", "worst", "empty", "one", "huge"] as const;
export type DataMode = (typeof DATA_MODES)[number];
const KEY = "unmoney:data";

export function dataMode(): DataMode {
  const q = new URLSearchParams(location.search).get("data");
  if (q && (DATA_MODES as readonly string[]).includes(q)) sessionStorage.setItem(KEY, q);
  const m = sessionStorage.getItem(KEY) as DataMode | null;
  return m && DATA_MODES.includes(m) ? m : "demo";
}

export function setDataMode(m: DataMode) {
  sessionStorage.setItem(KEY, m);
  const url = new URL(location.href);
  url.searchParams.set("data", m);
  location.replace(url);
}

export const WORST_USER: Record<Exclude<DataMode, "demo">, Profile> = {
  worst: { name: "Aleksandra Wiśniewska-Kowalczyk", email: "bartholomew.fitzgerald@northwind-industries-holdings.example.com", image: "https://example.com/avatars/404.png" },
  empty: { email: "a@b.test" },
  one: { name: "J", email: "j@example.com" },
  huge: { name: "Christopher Alexander Montgomery III", email: "first.last+billing-notifications@example.com" },
};

/** The snapshot for a mode, built once. */
export function fixtureFor(mode: Exclude<DataMode, "demo">): Snapshot {
  let snap = emptySnapshot();
  let n = 0;
  const run = <K extends OpKind>(kind: K, args: OpArgs<K>): Id<never> => {
    const r = applyOp(snap, { id: `fx${n++}`, kind, args, at: Date.now() - 1e6 + n }, { userId: "fixture" as Id<"users"> });
    snap = r.snap;
    return r.result as Id<never>;
  };
  run("settings.completeOnboarding", { currency: "INR" });
  const today = todayISO();
  const day = (back: number) => addDays(today, -back);
  const group = (name: string) => snap.accountGroups.find((g) => g.name === name)!._id;
  const account = (name: string) => snap.accounts.find((a) => a.name === name)!._id;
  const cat = (name: string, type = "expense") => snap.categories.find((c) => c.name === name && c.type === type)!._id;
  const base = { includeInTotals: true, hidden: false, transferAsExpense: false };
  const tx = (t: Partial<OpArgs<"transactions.create">> & Pick<OpArgs<"transactions.create">, "type" | "amount" | "accountId">) =>
    run("transactions.create", { date: today, note: "", tags: [], photoIds: [], ...t } as OpArgs<"transactions.create">);
  if (mode === "empty") return snap;

  const bank = account("Bank");
  const food = cat("Food");
  if (mode === "one") {
    tx({ type: "expense", amount: 100, accountId: bank, categoryId: food, note: "Coffee" });
    run("budgets.upsert", { categoryId: food, period: "monthly", amount: 100 });
    run("notes.upsert", { date: today, text: "One note", color: "#3b82f6" });
    return snap;
  }

  if (mode === "huge") {
    for (let i = 0; i < 40; i++) run("accounts.create", { ...base, name: `Account ${i + 1}`, kind: "bank", groupId: group("Bank accounts"), initialBalance: 100000 * i });
    const cats = snap.categories.filter((c) => c.type === "expense");
    for (let i = 0; i < 1284; i++) {
      tx({ type: "expense", amount: 1000 + ((i * 7919) % 900000), accountId: bank, categoryId: cats[i % cats.length]._id, note: `Entry ${i + 1}`, date: day(i % 28) });
    }
    return snap;
  }

  // worst: the long, the short, the missing and the extreme, spread across the rows on screen
  const salary = account("Bank");
  const card = account("Card");
  run("accounts.update", { ...base, id: salary, name: "State Bank of India Savings Account – Salary", kind: "bank", groupId: group("Bank accounts"), initialBalance: 98765432_10, description: "Joint account with Konstantin Oberhauser-Wettstein; statements go to bartholomew.fitzgerald@northwind-industries-holdings.example.com" });
  run("accounts.update", { ...base, id: card, name: "HDFC Bank Millennia Credit Card — Primary (Ending 4821)", kind: "card", groupId: group("Credit cards"), initialBalance: -4_56_789_12, billingAccountId: salary, settlementDay: 31, paymentDay: 1, bankName: "Housing Development Finance Corporation", last4: "4821", creditLimit: 5_00_000_00 });
  const j = run("accounts.create", { ...base, name: "J", kind: "bank", groupId: group("Bank accounts"), initialBalance: 0 });
  run("accounts.create", { ...base, name: "王秀英的储蓄账户", kind: "savings", initialBalance: 1 });
  run("accounts.create", { ...base, name: "Paytm Payments Bank Wallet (UPI: aleksandra.wisniewska@paytm)", kind: "upi", groupId: group("UPIs"), linkedAccountId: salary, initialBalance: 0 });
  const loan = run("accounts.create", { ...base, name: "Home loan — LIC Housing Finance", kind: "loan", initialBalance: -1_25_00_000_00 });
  const grp = run("accountGroups.create", { name: "Benachrichtigungseinstellungen und Sonderkonten" });
  run("accounts.create", { ...base, name: "Kotak 811 #DreamDifferent 🎯", kind: "bank", groupId: grp, initialBalance: -42_50 });

  const subs = run("categories.create", { type: "expense", name: "Subscriptions & Software Licences (Annual)" });
  const sub = run("categories.create", { type: "expense", name: "Benachrichtigungseinstellungen", parentId: subs });
  const kids = run("categories.create", { type: "expense", name: "Kinderbetreuungskosten" });
  const freelance = run("categories.create", { type: "income", name: "Freelance — Upwork / Toptal / Direct Clients" });
  run("categories.create", { type: "expense", name: "🐶" });

  tx({ type: "expense", amount: 12_345_67, accountId: card, categoryId: subs, subcategoryId: sub, note: "Aleksandra Wiśniewska-Kowalczyk — dinner split at Bombay Canteen, Kamala Mills",
    tags: ["work", "reimbursable", "q4", "client-dinner", "needs-receipt", "customer-feedback-from-enterprise-onboarding"], time: "23:59" });
  tx({ type: "expense", amount: 1, accountId: j, categoryId: food, note: "J" });
  tx({ type: "expense", amount: 4_99_00, accountId: salary, categoryId: kids, note: "" });
  tx({ type: "transfer", amount: 9_99_99_999_99, accountId: salary, toAccountId: loan, feeAmount: 1_180_00, note: "" });
  tx({ type: "expense", amount: -2_499_00, accountId: card, categoryId: subs, note: "Refund: Adobe Creative Cloud All Apps (cancelled within 14 days)" });
  tx({ type: "expense", amount: 8_421_06, accountId: card, categoryId: food, note: "Tokyo ramen", subAmount: 9_999_999, subCurrency: "JPY", exchangeRate: 0.0084, date: day(1) });
  tx({ type: "income", amount: 98_76_54_321_00, accountId: salary, categoryId: freelance, note: "Invoice INV-000918273645", date: day(1) });
  tx({ type: "expense", amount: 1_499_00, accountId: salary, categoryId: subs, note: "https://example.com/invoices/2025/acme-industries-holdings/INV-000918273645?download=1", date: day(2) });
  tx({ type: "expense", amount: 15_000_00, accountId: salary, categoryId: cat("Social Life"), note: "👩🏽‍💻 Priya's laptop repair", date: day(2) });
  tx({ type: "expense", amount: 3_200_00, accountId: salary, categoryId: cat("Household"), note: "نور الهدى عبد الرحمن", date: day(3) });
  tx({ type: "expense", amount: 2_50_000_00, accountId: salary, categoryId: cat("Household"), note: "Đặng Thị Ngọc Hân — tiền thuê nhà tháng này", date: day(3) });
  run("transactions.create", { type: "expense", date: day(4), amount: 1_84_900_00, accountId: card, categoryId: cat("Other"), note: "iPhone 17 Pro Max 1TB Desert Titanium (No-cost EMI)", tags: [], photoIds: [], installment: { count: 24 } });
  run("transactions.create", { type: "expense", date: day(5), amount: 649_00, accountId: card, categoryId: subs, note: "Netflix Premium 4K + Spatial Audio", tags: [], photoIds: [], repeat: { frequency: "monthly" } });

  run("budgets.upsert", { categoryId: subs, period: "monthly", amount: 10_000_00 });
  run("budgets.upsert", { categoryId: kids, period: "monthly", amount: 1_00 });
  run("budgets.upsert", { categoryId: cat("Pets"), period: "monthly", amount: 5_000_00 });
  run("budgets.upsert", { period: "monthly", amount: 1_00_00_000_00 });
  run("notes.upsert", { date: today, text: "Line one\nLine two\n" + "Remember to ask Konstantin Oberhauser-Wettstein about the reimbursement for the Q4 offsite in Lisbon, the hotel invoice still shows the wrong GSTIN and finance won't approve it until it's reissued. ".repeat(6), color: "#ef4444" });
  run("notes.upsert", { date: day(1), text: "Benachrichtigungseinstellungen", color: "#22c55e" });
  const firstTx = snap.transactions[0];
  run("bookmarks.create", { template: { type: "expense", accountId: firstTx.accountId, categoryId: firstTx.categoryId, subcategoryId: firstTx.subcategoryId, amount: firstTx.amount, note: firstTx.note, tags: firstTx.tags } as Doc<"bookmarks">["template"], transactionId: firstTx._id });
  return snap;
}
