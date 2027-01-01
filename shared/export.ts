/** Spreadsheet exports as plain 2D arrays. src/lib/xlsx.ts writes them to .xlsx files. */
import type { Snapshot } from "./ops";
import { byDateDesc, settingsOf } from "./views";
import { toMajor } from "./money";
import { kindLabel } from "./defaults";
import { resolveKind } from "./ledger";

/** A calendar day with no time of day: written as a date-only cell, so it reads back without one. */
export class Day {
  readonly date: Date;
  constructor(date: Date) {
    this.date = date;
  }
}

export type Cell = string | number | boolean | Date | Day | null;
export type SheetRows = Cell[][];

/**
 * A date as a wall-clock cell (UTC fields hold the local wall time, as Excel has no zone): with its time
 * when it has one, else a Day, so an entry without a time does not come back at 00:00.
 */
function when(date: string, time?: string): Date | Day {
  const [y, m, d] = date.split("-").map(Number);
  if (!time) return new Day(new Date(Date.UTC(y, m - 1, d)));
  const [hh, mm] = time.split(":").map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh || 0, mm || 0, 0));
}

/**
 * The layout of Money Manager's own Excel export, so the file imports back into Money Manager (and into UnMoney).
 * Transfers are written twice, as Transfer-Out and a mirrored Transfer-In. A transfer fee becomes its own expense row
 * so balances stay right.
 */
export function moneyManagerSheet(snap: Snapshot): SheetRows {
  const decimals = settingsOf(snap)?.decimals ?? 2;
  const main = settingsOf(snap)?.mainCurrency ?? "";
  const acc = new Map(snap.accounts.map((a) => [a._id, a.name]));
  const cat = new Map(snap.categories.map((c) => [c._id, c.name]));
  const cur = new Map(snap.currencies.map((c) => [c.code, c.decimals]));
  const rows: SheetRows = [["Period", "Accounts", "Category", "Subcategory", "Note", main, "Income/Expense", "Description", "Amount", "Currency", "Accounts"]];
  for (const t of [...snap.transactions].sort(byDateDesc)) {
    const at = when(t.date, t.time);
    const amount = toMajor(t.amount, decimals);
    const foreign = t.subAmount !== undefined && t.subCurrency;
    const orig = foreign ? toMajor(t.subAmount!, cur.get(t.subCurrency!) ?? decimals) : amount;
    const origCur = foreign ? t.subCurrency! : main;
    const line = (type: string, account: string, category: string, sub: string, note = t.note): Cell[] =>
      [at, account, category, sub, note || null, amount, type, t.description ?? null, orig, origCur, amount];
    const from = acc.get(t.accountId) ?? "";
    if (t.type === "transfer") {
      const to = t.toAccountId ? acc.get(t.toAccountId) ?? "" : "";
      rows.push(line("Transfer-In", to, from, ""), line("Transfer-Out", from, to, ""));
      if (t.feeAmount) {
        const fee = toMajor(t.feeAmount, decimals);
        rows.push([at, from, "Transfer Fee", null, t.note ? `Fee: ${t.note}` : "Transfer fee", fee, "Exp.", null, fee, main, fee]);
      }
    } else {
      rows.push(line(t.type === "income" ? "Income" : "Exp.", from, t.categoryId ? cat.get(t.categoryId) ?? "" : "", t.subcategoryId ? cat.get(t.subcategoryId) ?? "" : ""));
    }
  }
  return rows;
}

/** Everything in the app, one sheet per kind of data. Entries keep fees, tags, rates and recurrence. */
export function completeSheets(snap: Snapshot): { sheet: string; data: SheetRows }[] {
  const s = settingsOf(snap);
  const decimals = s?.decimals ?? 2;
  const major = (n: number | undefined) => (n === undefined ? null : toMajor(n, decimals));
  const acc = new Map(snap.accounts.map((a) => [a._id, a.name]));
  const cat = new Map(snap.categories.map((c) => [c._id, c.name]));
  const grp = new Map(snap.accountGroups.map((g) => [g._id, g]));
  const cur = new Map(snap.currencies.map((c) => [c.code, c.decimals]));
  const repeatOf = new Map(snap.repeats.map((r) => [r._id, r]));
  const name = (m: Map<string, string>, id?: string) => (id ? m.get(id) ?? null : null);
  const typeLabel = (t: string) => (t === "income" ? "Income" : t === "expense" ? "Expense" : "Transfer");

  const transactions: SheetRows = [["Date", "Time", "Type", "Payment method", "Category / To payment method", "Subcategory", "Note", "Description", "Amount", "Sub amount", "Sub currency", "Exchange rate", "Fee", "Tags", "Repeat", "Installment", "Installment total", "Bookmarked"]];
  const bookmarked = new Set(snap.bookmarks.map((b) => b.transactionId).filter(Boolean));
  for (const t of [...snap.transactions].sort(byDateDesc)) {
    const r = t.repeatId ? repeatOf.get(t.repeatId) : undefined;
    transactions.push([
      when(t.date), t.time ?? null, typeLabel(t.type), name(acc, t.accountId),
      t.type === "transfer" ? name(acc, t.toAccountId) : name(cat, t.categoryId), name(cat, t.subcategoryId),
      t.note || null, t.description ?? null, major(t.amount),
      t.subAmount === undefined ? null : toMajor(t.subAmount, cur.get(t.subCurrency ?? "") ?? decimals), t.subCurrency ?? null, t.exchangeRate ?? null,
      major(t.feeAmount), t.tags.join(" ") || null, r ? r.frequency : null,
      t.installmentIndex && t.installmentCount ? `${t.installmentIndex}/${t.installmentCount}` : null, major(t.installmentTotal), bookmarked.has(t._id),
    ]);
  }

  const accounts: SheetRows = [["Payment method", "Group", "Type", "Opening balance", "Include in totals", "Hidden", "Transfer as expense", "Billing account", "Settlement day", "Payment day", "Linked account", "Bank", "Last 4 digits", "Card colour", "Card network", "Description", "Archived", "Deleted"]];
  for (const a of snap.accounts) {
    if (a.purgedAt) continue;
    const g = a.groupId ? grp.get(a.groupId) : undefined;
    accounts.push([a.name, g && !g.deletedAt ? g.name : null, kindLabel(resolveKind(a, snap.accountGroups)), major(a.initialBalance), a.includeInTotals, a.hidden, a.transferAsExpense, name(acc, a.billingAccountId), a.settlementDay ?? null, a.paymentDay ?? null, name(acc, a.linkedAccountId), a.bankName ?? null, a.last4 ?? null, a.color ?? null, a.network ?? null, a.description ?? null, !!a.archivedAt, !!a.deletedAt]);
  }

  const categories: SheetRows = [["Type", "Category", "Parent category", "Archived", "Deleted"]];
  for (const c of snap.categories) categories.push([c.type === "income" ? "Income" : "Expense", c.name, name(cat, c.parentId), !!c.archivedAt, !!c.deletedAt]);

  const budgets: SheetRows = [["Category", "Period", "Amount", "Overrides (period start = amount)", "Earlier amounts (until period = amount)"]];
  for (const b of snap.budgets) {
    budgets.push([b.categoryId ? name(cat, b.categoryId) : "Total", b.period, major(b.amount), Object.entries(b.overrides).map(([k, v]) => `${k}=${toMajor(v, decimals)}`).join("; ") || null,
      b.earlier?.map((x) => `${x.until}=${toMajor(x.amount, decimals)}`).join("; ") || null]);
  }

  const repeats: SheetRows = [["Kind", "Frequency", "Start", "End", "Next", "Installments", "Active", "Type", "Payment method", "Category / To payment method", "Subcategory", "Note", "Amount"]];
  for (const r of snap.repeats) {
    const t = r.template;
    repeats.push([r.kind, r.frequency, when(r.startDate), r.endDate ? when(r.endDate) : null, when(r.nextDate), r.installmentCount ?? null, r.active, typeLabel(t.type), name(acc, t.accountId), t.type === "transfer" ? name(acc, t.toAccountId) : name(cat, t.categoryId), name(cat, t.subcategoryId), t.note || null, major(t.amount)]);
  }

  const notes: SheetRows = [["Date", "Note", "Color"]];
  for (const n of [...snap.notes].sort((a, b) => b.date.localeCompare(a.date))) notes.push([when(n.date), n.text, n.color]);

  const currencies: SheetRows = [["Code", "Name", "Symbol", "Rate to main", "Decimals", "Custom"]];
  for (const c of snap.currencies) currencies.push([c.code, c.name, c.symbol, c.rate, c.decimals, c.isCustom]);

  return [
    { sheet: "Transactions", data: transactions }, { sheet: "Payment methods", data: accounts }, { sheet: "Categories", data: categories },
    { sheet: "Budgets", data: budgets }, { sheet: "Repeats", data: repeats }, { sheet: "Notes", data: notes }, { sheet: "Currencies", data: currencies },
  ];
}
