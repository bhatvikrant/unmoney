/**
 * Read models computed from a Snapshot. These are the old Convex queries, rewritten as pure
 * functions so every screen can render from the local replica without a network.
 */
import type { Doc, Id } from "../convex/_generated/dataModel";
import { PASSCODE_FIELDS, type Snapshot } from "./ops";
import {
  buildCtx, cardStatus, computeBalances, cycleTotals, debitMonthlyUsage, drawsFromLinked, holderOf, kindsOf, resolveKind, statementCycles, statementDue, type Ctx as LedgerCtx,
} from "./ledger";
import type { AccountKind } from "./defaults";
import { addDays, addMonths, daysInMonth, diffDays, make, parts, todayISO } from "./dates";
import { budgetAmountAt, budgetSteps } from "./budgetAmounts";
import { guessLeftOut } from "./budgetAi";
import { elapsedFraction, monthKeyForDate, monthRange, parseMonthKey, periodKey, periodRange, shiftMonthKey, type Range } from "./period";
import { laterMatches } from "./gmail/dedup";

export type Tx = Doc<"transactions">;

export function settingsOf(snap: Snapshot): Doc<"settings"> | null {
  return snap.settings[0] ?? null;
}

export function ledgerOf(snap: Snapshot): LedgerCtx {
  const s = settingsOf(snap);
  return buildCtx(snap.accounts, snap.accountGroups, { cardExpenseDisplay: s?.cardExpenseDisplay ?? "atTime" });
}

/**
 * When an entry happened, to order a day by: the time on it, read as local time, else when it was added.
 * So an entry without a time sits where it was added in the day, not below every entry that has one.
 */
export function happenedAt(date: string, time: string | undefined, added: number): number {
  return (time && Date.parse(`${date}T${time}`)) || added;
}

/** Newest first: by day, then by time within the day, then by when it was added. */
export function byDateDesc(a: Tx, b: Tx): number {
  if (a.date !== b.date) return b.date.localeCompare(a.date);
  return happenedAt(b.date, b.time, b._creationTime) - happenedAt(a.date, a.time, a._creationTime) || b._creationTime - a._creationTime;
}

export function groupsList(snap: Snapshot, includeDeleted = false): Doc<"accountGroups">[] {
  return snap.accountGroups.filter((g) => includeDeleted || !g.deletedAt).sort((a, b) => a.order - b.order);
}

export function categoriesList(snap: Snapshot, includeDeleted = false): Doc<"categories">[] {
  return snap.categories.filter((c) => includeDeleted || !c.deletedAt).sort((a, b) => a.order - b.order);
}

export function currenciesList(snap: Snapshot): Doc<"currencies">[] {
  return [...snap.currencies].sort((a, b) => a.order - b.order);
}

export function repeatsList(snap: Snapshot): Doc<"repeats">[] {
  return [...snap.repeats].sort((a, b) => Number(b.active) - Number(a.active) || a.nextDate.localeCompare(b.nextDate));
}

export function bookmarksList(snap: Snapshot): Doc<"bookmarks">[] {
  return [...snap.bookmarks].sort((a, b) => a.order - b.order);
}

export function budgetsList(snap: Snapshot): Doc<"budgets">[] {
  return snap.budgets;
}

export function notesRange(snap: Snapshot, from: string, to: string): Doc<"notes">[] {
  return snap.notes.filter((n) => n.date >= from && n.date <= to);
}

/**
 * The entry each open draft looks like ("already added?"): the one the check found, or one the
 * user typed in since, before the next check records it.
 */
export function draftMatches(snap: Snapshot): Map<Id<"drafts">, Id<"transactions">> {
  // The ledger, its Gmail strip and the review page all ask for this on every render, and the answer
  // only changes when one of these three tables does (an op copies just the tables it touches, so the
  // others keep their identity): remember the last one.
  const c = matchesCache;
  if (c && c.drafts === snap.drafts && c.transactions === snap.transactions && c.accounts === snap.accounts) return c.out;
  const out = laterMatches(snap.drafts, snap.transactions, snap.accounts);
  for (const d of snap.drafts) if (d.status === "open" && d.matchedTransactionId) out.set(d._id, d.matchedTransactionId);
  matchesCache = { drafts: snap.drafts, transactions: snap.transactions, accounts: snap.accounts, out };
  return out;
}
let matchesCache: { drafts: Doc<"drafts">[]; transactions: Tx[]; accounts: Doc<"accounts">[]; out: Map<Id<"drafts">, Id<"transactions">> } | null = null;

/** How many drafts from Gmail wait to be saved or dismissed. */
export function waitingDrafts(snap: Snapshot): number {
  return snap.drafts.filter((d) => d.status === "open").length;
}

/** Open drafts from Gmail dated in the range, for the ledger's faded rows. Ones matched to an entry the user already has are left out. */
export function draftsRange(snap: Snapshot, from: string, to: string): Doc<"drafts">[] {
  const matched = draftMatches(snap);
  return snap.drafts.filter((d) => d.status === "open" && !matched.has(d._id) && d.proposal.date >= from && d.proposal.date <= to).sort(byDraftDesc);
}

/** Newest mail first within a day; days are grouped by the caller. */
export function byDraftDesc(a: Doc<"drafts">, b: Doc<"drafts">): number {
  if (a.proposal.date !== b.proposal.date) return b.proposal.date.localeCompare(a.proposal.date);
  return b.receivedAt - a.receivedAt;
}

/** Every draft still waiting, newest first, for the review page. Matched ones ("already added?") included. */
export function draftsOpen(snap: Snapshot): Doc<"drafts">[] {
  return snap.drafts.filter((d) => d.status === "open").sort(byDraftDesc);
}

export function draftGet(snap: Snapshot, id: string): Doc<"drafts"> | null {
  return snap.drafts.find((d) => d._id === id) ?? null;
}

// ---------- accounts ----------

export type AccountRow = Omit<Doc<"accounts">, "kind"> & {
  kind: AccountKind;
  /** Spending comes out of the linked account (debit cards, linked UPIs): the row shows usage, not a balance. */
  linked: boolean;
  balance: number;
  payable?: number;
  outstanding?: number;
  /** When the payable is due (cards with a payment day): past it with something payable, the card is overdue. */
  nextPayment?: string;
  monthlyUsage?: number;
  /** Net of the entries dated after today: what the balance will move by, not counted in it yet. */
  upcoming: number;
};
/** A section of the payment methods list: a group, or (group null, id "none") the methods outside any group. */
export type AccountGroupRow = { id: string; name: string; group: Doc<"accountGroups"> | null; accounts: AccountRow[]; total: number; payable: number; outstanding: number };
export const NO_GROUP = "none";
export const NO_GROUP_NAME = "No group";
/** `groups` holds the methods in use; archived ones are only in `archived` (and `accounts`), and still count in the totals. */
export type AccountsList = {
  groups: AccountGroupRow[]; archived: AccountRow[]; accounts: AccountRow[]; assets: number; liabilities: number; total: number;
  /** Accounts the app keeps for itself (Balance adjustments): in no list, but their names still show on entries. */
  system: AccountRow[];
};

export function accountsList(snap: Snapshot, today = todayISO()): AccountsList {
  const ledger = ledgerOf(snap);
  const txs = snap.transactions;
  const balances = computeBalances(txs, ledger, today);
  const upcoming = computeBalances(txs, ledger, undefined, today);
  const live = snap.accounts.filter((a) => !a.deletedAt && !a.system).sort((a, b) => a.order - b.order);
  const liveGroups = groupsList(snap);
  const row = (a: Doc<"accounts">): AccountRow => {
    const kind = ledger.accounts.get(a._id)!.kind as AccountKind;
    const linked = drawsFromLinked({ kind, linkedAccountId: a.linkedAccountId });
    const balance = balances.get(a._id) ?? 0;
    const card = kind === "card" ? cardStatus(a, balance, txs, today) : undefined;
    const monthlyUsage = linked ? debitMonthlyUsage(a._id, txs, today) : undefined;
    // A method in a group that was deleted shows with the ungrouped ones.
    const groupId = a.groupId && liveGroups.some((g) => g._id === a.groupId) ? a.groupId : undefined;
    return {
      ...a, groupId, kind, linked, balance, upcoming: upcoming.get(a._id) ?? 0, payable: card?.payable, outstanding: card?.outstanding,
      nextPayment: kind === "card" ? statementDue(a, today) : undefined, monthlyUsage,
    };
  };
  const rows = live.map(row);
  let assets = 0;
  let liabilities = 0;
  for (const r of rows) {
    if (!r.includeInTotals) continue;
    if (r.linked) continue;
    if (r.balance >= 0) assets += r.balance;
    else liabilities += -r.balance;
  }
  const section = (id: string, name: string, group: Doc<"accountGroups"> | null, items: AccountRow[]): AccountGroupRow => ({
    id, name, group, accounts: items,
    total: items.filter((r) => r.includeInTotals && !r.linked).reduce((s, r) => s + r.balance, 0),
    payable: items.reduce((s, r) => s + (r.payable ?? 0), 0),
    outstanding: items.reduce((s, r) => s + (r.outstanding ?? 0), 0),
  });
  const inUse = rows.filter((r) => !r.archivedAt);
  const groups = [
    ...liveGroups.map((g) => section(g._id, g.name, g, inUse.filter((r) => r.groupId === g._id))),
    section(NO_GROUP, NO_GROUP_NAME, null, inUse.filter((r) => !r.groupId)),
  ].filter((g) => g.accounts.length > 0);
  const system = snap.accounts.filter((a) => !a.deletedAt && a.system).map(row);
  return { groups, archived: rows.filter((r) => r.archivedAt), accounts: rows, assets, liabilities, total: assets - liabilities, system };
}

/** Days before a card's due date that the ledger starts reminding. */
export const CARD_DUE_SOON_DAYS = 3;

export type CardDue = { account: AccountRow; due: string; payable: number; overdue: boolean; days: number };

/**
 * Credit cards with something payable that is due within the next few days, or overdue: what the
 * ledger's reminder lists, soonest first. Archived and hidden cards are left out.
 */
export function cardsDue(rows: AccountRow[], today: string, within = CARD_DUE_SOON_DAYS): CardDue[] {
  const out: CardDue[] = [];
  for (const a of rows) {
    if (a.kind !== "card" || a.archivedAt || a.hidden || !a.nextPayment || !(a.payable && a.payable > 0)) continue;
    const days = diffDays(today, a.nextPayment);
    if (days > within) continue;
    out.push({ account: a, due: a.nextPayment, payable: a.payable, overdue: days < 0, days });
  }
  return out.sort((x, y) => x.due.localeCompare(y.due));
}

/** A card's last `count` statements, newest (the open cycle) first, with their charges and payments. */
export function cardStatements(snap: Snapshot, id: string, today: string, count = 6) {
  const a = snap.accounts.find((x) => x._id === id);
  if (!a || a.kind !== "card") return [];
  return statementCycles(a, today, count).map((c) => ({ ...c, due: a.noDueTracking ? undefined : c.due, ...cycleTotals(id, snap.transactions, c) }));
}

/** What a card can still be charged: its limit less what it owes, future charges (later installments) included. */
export function creditAvailable(a: Pick<AccountRow, "creditLimit" | "balance" | "upcoming">): number | undefined {
  if (a.creditLimit === undefined) return undefined;
  return a.creditLimit - Math.max(0, -(a.balance + Math.min(0, a.upcoming)));
}

export function accountsListDeleted(snap: Snapshot) {
  return {
    accounts: snap.accounts.filter((a) => a.deletedAt).map((a) => ({ ...a, groupName: snap.accountGroups.find((g) => g._id === a.groupId)?.name })),
    groups: snap.accountGroups.filter((g) => g.deletedAt),
  };
}

export function accountGet(snap: Snapshot, id: string, granularity: "daily" | "monthly" | "yearly", from: string, to: string, today = todayISO()) {
  const account = snap.accounts.find((a) => a._id === id);
  if (!account) return null;
  const ledger = ledgerOf(snap);
  const fileOf = filer(snap);
  const all = snap.transactions;
  const balance = computeBalances(all, ledger, today).get(id) ?? 0;
  const upcoming = computeBalances(all, ledger, undefined, today).get(id) ?? 0;
  const kind = resolveKind(account, snap.accountGroups);

  const deltas = new Map<string, number>();
  const bump = (d: string, n: number) => deltas.set(d, (deltas.get(d) ?? 0) + n);
  for (const tx of all) {
    const holder = holderOf(ledger, tx.accountId);
    if (tx.type === "income" && holder === id) bump(tx.date, tx.amount);
    else if (tx.type === "expense" && holder === id) bump(tx.date, -tx.amount);
    else if (tx.type === "transfer") {
      if (holder === id) bump(tx.date, -tx.amount - (tx.feeAmount ?? 0));
      if (tx.toAccountId && holderOf(ledger, tx.toAccountId) === id) bump(tx.date, tx.amount);
    }
  }
  const sortedDates = [...deltas.keys()].sort();
  const balanceAt = (date: string) => {
    let b = account.initialBalance;
    for (const d of sortedDates) {
      if (d > date) break;
      b += deltas.get(d)!;
    }
    return b;
  };
  const series: { label: string; date: string; balance: number }[] = [];
  if (granularity === "daily") {
    for (let d = from; d <= to; d = addDays(d, 1)) series.push({ label: String(parts(d).d), date: d, balance: balanceAt(d) });
  } else if (granularity === "monthly") {
    const { y, m } = parts(to);
    for (let i = 11; i >= 0; i--) {
      const first = addMonths(make(y, m, 1), -i);
      const p = parts(first);
      const end = make(p.y, p.m, daysInMonth(p.y, p.m));
      series.push({ label: `${p.y}-${String(p.m).padStart(2, "0")}`, date: end, balance: balanceAt(end) });
    }
  } else {
    const { y } = parts(to);
    for (let i = 5; i >= 0; i--) {
      const end = make(y - i, 12, 31);
      series.push({ label: String(y - i), date: end, balance: balanceAt(end) });
    }
  }

  const expenses = new Map<string, number>();
  const income = new Map<string, number>();
  const transfersIn = new Map<string, number>();
  const transfersOut = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  const txs: Tx[] = [];
  for (const tx of all) {
    if (tx.date < from || tx.date > to) continue;
    const touches = tx.accountId === id || tx.toAccountId === id || holderOf(ledger, tx.accountId) === id ||
      (tx.toAccountId !== undefined && holderOf(ledger, tx.toAccountId) === id);
    if (!touches) continue;
    txs.push(tx);
    const k = kindsOf(tx, ledger);
    if (tx.type === "expense" && (tx.accountId === id || holderOf(ledger, tx.accountId) === id)) add(expenses, fileOf(tx).main ?? "none", k.expense);
    if (tx.type === "income" && (tx.accountId === id || holderOf(ledger, tx.accountId) === id)) add(income, fileOf(tx).main ?? "none", k.income);
    if (tx.type === "transfer") {
      if (tx.accountId === id || holderOf(ledger, tx.accountId) === id) add(transfersOut, tx.toAccountId ?? "none", tx.amount + (tx.feeAmount ?? 0));
      if (tx.toAccountId === id || (tx.toAccountId && holderOf(ledger, tx.toAccountId) === id)) add(transfersIn, tx.accountId, tx.amount);
    }
  }
  const toList = (m: Map<string, number>) => [...m.entries()].map(([key, amount]) => ({ key, amount })).sort((a, b) => b.amount - a.amount);
  const card = kind === "card" ? { ...cardStatus(account, balance, all, today), due: statementDue(account, today) } : undefined;
  return {
    account, kind, balance, upcoming, card, series,
    expenses: toList(expenses), income: toList(income), transfersIn: toList(transfersIn), transfersOut: toList(transfersOut),
    transactions: txs.sort(byDateDesc),
  };
}

// ---------- transactions ----------

export function txListRange(snap: Snapshot, from: string, to: string): Tx[] {
  return snap.transactions.filter((t) => t.date >= from && t.date <= to).sort(byDateDesc);
}

/** Net income minus expense before `date`, for the carry-over total. */
export function txCarryBefore(snap: Snapshot, date: string): number {
  const ledger = ledgerOf(snap);
  let net = 0;
  for (const t of snap.transactions) {
    if (t.date >= date) continue;
    const k = kindsOf(t, ledger);
    net += k.income - k.expense;
  }
  return net;
}

export type TxDetail = Tx & { siblings: number; repeat: Doc<"repeats"> | null };

export function txGet(snap: Snapshot, id: string): TxDetail | null {
  const tx = snap.transactions.find((t) => t._id === id);
  if (!tx) return null;
  const siblings = tx.repeatId ? snap.transactions.filter((t) => t.repeatId === tx.repeatId).length : 0;
  const repeat = tx.repeatId ? snap.repeats.find((r) => r._id === tx.repeatId) ?? null : null;
  return { ...tx, siblings, repeat };
}

export type SearchArgs = {
  q?: string; from?: string; to?: string; type?: "income" | "expense" | "transfer";
  accountIds?: string[]; categoryIds?: string[]; tag?: string;
  /** The smallest and largest amount to include, in the main currency's units as typed (499.5). */
  min?: number; max?: number;
};

export function txSearch(snap: Snapshot, args: SearchArgs): Tx[] {
  const q = args.q?.trim().toLowerCase();
  const acc = args.accountIds && args.accountIds.length ? new Set(args.accountIds) : null;
  const cats = args.categoryIds && args.categoryIds.length ? new Set(args.categoryIds) : null;
  // a search for "groceries" or "visa" also finds entries by their category or account name
  const named = (docs: { _id: string; name: string }[]) => (q ? new Set(docs.filter((d) => d.name.toLowerCase().includes(q)).map((d) => d._id)) : new Set<string>());
  const qCats = named(snap.categories);
  const qAccs = named(snap.accounts);
  // "499" or "1,299.50" also finds the entry of that amount (to within one minor unit)
  const decimals = settingsOf(snap)?.decimals ?? 2;
  const minor = (n: number) => Math.round(n * 10 ** decimals);
  const qAmount = q && /^[\d,]*\.?\d+$/.test(q) ? minor(Number(q.replace(/,/g, ""))) : null;
  // an amount range, ends included; an entry's amount is in the main currency even when it was paid in another
  const min = args.min === undefined ? null : minor(args.min);
  const max = args.max === undefined ? null : minor(args.max);
  const out = snap.transactions.filter((t) => {
    if (args.from && t.date < args.from) return false;
    if (args.to && t.date > args.to) return false;
    if (args.type && t.type !== args.type) return false;
    if (acc && !acc.has(t.accountId) && !(t.toAccountId && acc.has(t.toAccountId))) return false;
    if (cats && !(t.categoryId && cats.has(t.categoryId)) && !(t.subcategoryId && cats.has(t.subcategoryId))) return false;
    if (args.tag && !t.tags.includes(args.tag)) return false;
    if (min !== null && t.amount < min) return false;
    if (max !== null && t.amount > max) return false;
    if (q && !(t.note.toLowerCase().includes(q) || t.description?.toLowerCase().includes(q) || t.tags.some((x) => x.toLowerCase().includes(q))
      || qCats.has(t.categoryId ?? "") || qCats.has(t.subcategoryId ?? "") || qAccs.has(t.accountId) || qAccs.has(t.toAccountId ?? "")
      || (qAmount !== null && Math.abs(t.amount - qAmount) <= 1))) return false;
    return true;
  });
  return out.sort(byDateDesc);
}

export type NoteSuggestion = Pick<Tx, "note" | "type" | "accountId" | "toAccountId" | "categoryId" | "subcategoryId" | "amount">;

/** Distinct notes for autocomplete, most recent first, with the fields last used with each note. */
export function noteSuggestions(snap: Snapshot, q: string, type?: "income" | "expense" | "transfer"): NoteSuggestion[] {
  const recent = [...snap.transactions].sort(byDateDesc).slice(0, 600);
  const lower = q.trim().toLowerCase();
  const seen = new Map<string, Tx>();
  for (const t of recent) {
    if (type && t.type !== type) continue;
    if (!t.note) continue;
    if (lower && !t.note.toLowerCase().includes(lower)) continue;
    const key = t.note.toLowerCase();
    if (!seen.has(key)) seen.set(key, t);
    if (seen.size >= 8) break;
  }
  return [...seen.values()].map((t) => ({
    note: t.note, type: t.type, accountId: t.accountId, toAccountId: t.toAccountId, categoryId: t.categoryId, subcategoryId: t.subcategoryId, amount: t.amount,
  }));
}

/** The categories of the latest entries of a type, newest first and each once, for the editor's quick picks. Archived and deleted ones are left out. */
export function recentCategories(snap: Snapshot, type: "income" | "expense", n = 5): Pick<Tx, "categoryId" | "subcategoryId">[] {
  const live = new Set(snap.categories.filter((c) => !c.deletedAt && !c.archivedAt).map((c) => c._id as string));
  const seen = new Map<string, Pick<Tx, "categoryId" | "subcategoryId">>();
  for (const t of [...snap.transactions].sort(byDateDesc)) {
    if (t.type !== type || !t.categoryId || !live.has(t.categoryId)) continue;
    const sub = t.subcategoryId && live.has(t.subcategoryId) ? t.subcategoryId : undefined;
    const key = `${t.categoryId}|${sub ?? ""}`;
    if (!seen.has(key)) seen.set(key, { categoryId: t.categoryId, subcategoryId: sub });
    if (seen.size >= n) break;
  }
  return [...seen.values()];
}

export function txTags(snap: Snapshot): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const t of snap.transactions) for (const tag of t.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

/** Rows exported with names, for CSV. */
export function txExportRows(snap: Snapshot, from?: string, to?: string) {
  const accName = new Map(snap.accounts.map((a) => [a._id, a.name]));
  const catName = new Map(snap.categories.map((c) => [c._id, c.name]));
  const txs = from || to ? txListRange(snap, from ?? "0000-00-00", to ?? "9999-99-99") : [...snap.transactions].sort(byDateDesc);
  return txs.map((t) => ({
    date: t.date,
    time: t.time ?? "",
    account: accName.get(t.accountId) ?? "",
    category: t.type === "transfer" ? (t.toAccountId ? accName.get(t.toAccountId) ?? "" : "") : (t.categoryId ? catName.get(t.categoryId) ?? "" : ""),
    subcategory: t.subcategoryId ? catName.get(t.subcategoryId) ?? "" : "",
    note: t.note,
    amount: t.amount,
    // a refund (an expense below zero) says so, so importing the file back keeps it a refund
    type: t.type === "income" ? "Income" : t.type === "expense" ? (t.amount < 0 ? "Refund" : "Expenses") : "Transfer-Out",
    description: t.description ?? "",
    subAmount: t.subAmount ?? "",
    subCurrency: t.subCurrency ?? "",
    fee: t.feeAmount ?? "",
    tags: t.tags.join(", "),
  }));
}

/**
 * Entries as CSV/TSV records, amounts in major units (a sub-currency amount in its own decimals).
 * The columns are the ones the importer reads back, fees and tags included.
 */
export function txCsvRows(snap: Snapshot, from?: string, to?: string): Record<string, string | number>[] {
  const decimals = snap.settings[0]?.decimals ?? 2;
  const curDecimals = new Map(snap.currencies.map((c) => [c.code, c.decimals]));
  const major = (minor: number | string, d: number) => (minor === "" ? "" : Number(minor) / 10 ** d);
  return txExportRows(snap, from, to).map((r) => ({
    Date: r.time ? `${r.date} ${r.time}` : r.date, Account: r.account, Category: r.category, Subcategory: r.subcategory, Note: r.note,
    Amount: major(r.amount, decimals), "Income/Expense": r.type, Description: r.description,
    "Amount Sub": major(r.subAmount, curDecimals.get(r.subCurrency) ?? 2), Currency: r.subCurrency, Fee: major(r.fee, decimals), Tags: r.tags,
  }));
}

const omit = <T extends object, K extends string>(o: T, keys: readonly K[]): Omit<T, K> => {
  const out = { ...o };
  for (const k of keys) delete (out as Record<string, unknown>)[k];
  return out;
};

export function backupExport(snap: Snapshot) {
  const settings = settingsOf(snap);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: settings && omit(settings, PASSCODE_FIELDS),
    accountGroups: snap.accountGroups,
    accounts: snap.accounts,
    categories: snap.categories,
    transactions: snap.transactions,
    repeats: snap.repeats,
    bookmarks: snap.bookmarks,
    budgets: snap.budgets,
    notes: snap.notes,
    currencies: snap.currencies,
  };
}

// ---------- stats ----------

export type CategoryStat = { id: string; name: string; amount: number; children: { id: string; name: string; amount: number }[]; pct: number };

export type Filing = { main?: string; sub?: string };

/**
 * Where an entry counts: its main category and, if any, its subcategory, going by where the category
 * sits now rather than where it sat when the entry was saved. Every total (Stats, trends, budgets,
 * recaps) asks this, so a category that was moved can't count in one figure and be missing from another.
 */
export function filer(snap: Snapshot): (x: { categoryId?: string; subcategoryId?: string }) => Filing {
  const byId = new Map<string, Doc<"categories">>(snap.categories.map((c) => [c._id, c]));
  return (x) => {
    let c = (x.subcategoryId ? byId.get(x.subcategoryId) : undefined) ?? (x.categoryId ? byId.get(x.categoryId) : undefined);
    if (!c) return { main: x.categoryId };
    // a deleted subcategory of a category that has since moved under another: it counts as that category
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    if (parent?.parentId) c = parent;
    return c.parentId ? { main: c.parentId, sub: c._id } : { main: c._id };
  };
}

/**
 * Every entry the Stats tab counts for a period, with the amount it counts and its bucket: a main
 * category id, "none" (uncategorised), "transfer:<account>" or "fees", and its subcategory. The category screen lists
 * a bucket's entries from this, so its list always adds up to the figure on the Stats tab.
 */
export function statsEntries(snap: Snapshot, from: string, to: string, type: "income" | "expense") {
  const ledger = ledgerOf(snap);
  const catIds = new Set(snap.categories.filter((c) => c.type === type).map((c) => c._id as string));
  const fileOf = filer(snap);
  const out: ({ t: Doc<"transactions"> } & EntryBucket)[] = [];
  for (const t of snap.transactions) {
    if (t.date < from || t.date > to) continue;
    const k = kindsOf(t, ledger);
    const amount = type === "income" ? k.income : k.expense;
    if (!amount) continue;
    for (const b of entryBuckets(t, amount, catIds, fileOf)) out.push({ t, ...b });
  }
  return out;
}

export type EntryBucket = { bucket: string; sub?: string; amount: number };

/**
 * Splits what an entry counts into its Stats buckets. A transfer counts its amount (when the target
 * counts as spending) under "transfer:<account>" and its fee under "fees", so one transfer can be two.
 */
export function entryBuckets(t: Doc<"transactions">, amount: number, catIds: Set<string>, fileOf: (t: Doc<"transactions">) => Filing): EntryBucket[] {
  if (t.type !== "transfer") {
    const { main, sub } = fileOf(t);
    return [main && catIds.has(main) ? { bucket: main, sub, amount } : { bucket: "none", amount }];
  }
  const fee = Math.min(t.feeAmount ?? 0, amount);
  const out: EntryBucket[] = [];
  if (amount - fee) out.push({ bucket: `transfer:${t.toAccountId ?? ""}`, amount: amount - fee });
  if (fee) out.push({ bucket: "fees", amount: fee });
  return out;
}

/** Totals per main category for a period, with subcategory breakdown. Transfer-as-expense rows show as "Transfer to X". */
export function statsByCategory(snap: Snapshot, from: string, to: string, type: "income" | "expense"): { total: number; items: CategoryStat[] } {
  const catById = new Map<string, Doc<"categories">>(snap.categories.filter((c) => c.type === type).map((c) => [c._id, c]));
  const accName = new Map(snap.accounts.map((a) => [a._id, a.name]));
  const main = new Map<string, { id: string; name: string; amount: number; children: Map<string, { id: string; name: string; amount: number }> }>();
  const ensure = (id: string, name: string) => {
    let m = main.get(id);
    if (!m) {
      m = { id, name, amount: 0, children: new Map() };
      main.set(id, m);
    }
    return m;
  };
  let total = 0;
  for (const { t, amount, bucket, sub: subId } of statsEntries(snap, from, to, type)) {
    total += amount;
    if (bucket.startsWith("transfer:")) {
      ensure(bucket, `Transfer to ${t.toAccountId ? accName.get(t.toAccountId) ?? "account" : "account"}`).amount += amount;
      continue;
    }
    if (bucket === "fees") { ensure("fees", "Fees").amount += amount; continue; }
    const cat = catById.get(bucket);
    const m = ensure(bucket, cat?.name ?? "Uncategorised");
    m.amount += amount;
    const sub = subId ? catById.get(subId) : undefined;
    const childKey = sub?._id ?? "none";
    const child = m.children.get(childKey) ?? { id: childKey, name: sub?.name ?? "(no subcategory)", amount: 0 };
    child.amount += amount;
    m.children.set(childKey, child);
  }
  const items = [...main.values()]
    .map((m) => ({ ...m, children: [...m.children.values()].sort((a, b) => b.amount - a.amount), pct: total ? m.amount / total : 0 }))
    .sort((a, b) => b.amount - a.amount);
  return { total, items };
}

/** Totals for a category (or everything) over a list of ranges, for trend charts. */
/** `skip`: main categories left out when `categoryId` is unset, as a total budget leaves them out (leftOutOf). */
export function statsTrend(snap: Snapshot, type: "income" | "expense", categoryId: string | undefined, ranges: { key: string; from: string; to: string }[], skip?: Set<string>) {
  if (!ranges.length) return [];
  const ledger = ledgerOf(snap);
  const fileOf = filer(snap);
  const catIds = new Set<string>(snap.categories.filter((c) => c.type === type).map((c) => c._id));
  return ranges.map((r) => {
    let amount = 0;
    for (const t of snap.transactions) {
      if (t.date < r.from || t.date > r.to) continue;
      const k = kindsOf(t, ledger);
      let a = type === "income" ? k.income : k.expense;
      if (!a) continue;
      if (categoryId) {
        // the same buckets as statsEntries, so a bar is always the figure its period shows
        // (of a transfer, only the part in this bucket: the amount, or the fee for "fees")
        a = entryBuckets(t, a, catIds, fileOf).reduce((s, b) => s + (b.bucket === categoryId || b.sub === categoryId ? b.amount : 0), 0);
      } else if (skip?.size && t.type === "expense" && skip.has(fileOf(t).main ?? "")) continue;
      amount += a;
    }
    return { key: r.key, amount };
  });
}

// ---------- budgets ----------

export type BudgetStatusItem = {
  budget: Doc<"budgets">;
  /** What can be spent this period: the period's amount plus `carry`. */
  limit: number;
  spent: number;
  remaining: number;
  isOverride: boolean;
  /** Left over (or, below zero, overspent) in the earlier periods since carrying over was turned on. */
  carry: number;
};
/** `spentAll`: what went out in the period, less what a total budget leaves out. */
export type BudgetStatus = { range: Range; total: BudgetStatusItem | undefined; perCategory: BudgetStatusItem[]; spentAll: number; elapsed: number };

/**
 * The main categories a total budget doesn't count (investments, savings…): the person's pick, else
 * the guess from the names. Empty for a category budget, which counts only its own category anyway.
 */
export function leftOutOf(snap: Snapshot, b: Pick<Doc<"budgets">, "categoryId" | "exclude"> | undefined): Set<string> {
  if (!b || b.categoryId) return new Set();
  return new Set<string>(b.exclude ?? guessLeftOut(snap.categories));
}

/** Spent vs limit for every budget of a period. `key` is the period key (month "2026-07", week start date, or year). */
export function budgetStatus(snap: Snapshot, period: Doc<"budgets">["period"], key: string, today = todayISO()): BudgetStatus | null {
  const settings = settingsOf(snap);
  if (!settings) return null;
  const ledger = ledgerOf(snap);
  const range = periodRange(period, key, settings.monthStartDay, settings.weekStartDay);
  const fileOf = filer(snap);
  const spentByCat = new Map<string, number>();
  let spentAll = 0;
  for (const t of snap.transactions) {
    if (t.date < range.from || t.date > range.to) continue;
    const k = kindsOf(t, ledger);
    if (!k.expense) continue;
    spentAll += k.expense;
    const { main } = fileOf(t);
    if (main) spentByCat.set(main, (spentByCat.get(main) ?? 0) + k.expense);
  }
  const budgets = snap.budgets.filter((b) => b.period === period);
  // what the total counts: everything but the categories it leaves out
  for (const c of leftOutOf(snap, budgets.find((b) => !b.categoryId))) spentAll -= spentByCat.get(c) ?? 0;
  const carried = carryOver(snap, budgets, period, key);
  const items = budgets
    .map((b) => {
      const carry = carried.get(b._id) ?? 0;
      const limit = (b.overrides[key] ?? budgetAmountAt(b, key)) + carry;
      const spent = b.categoryId ? spentByCat.get(b.categoryId) ?? 0 : spentAll;
      return { budget: b, limit, spent, remaining: limit - spent, isOverride: b.overrides[key] !== undefined, carry };
    });
  const total = items.find((i) => !i.budget.categoryId);
  const perCategory = items.filter((i) => i.budget.categoryId).sort((a, b) => b.spent / Math.max(1, b.limit) - a.spent / Math.max(1, a.limit));
  return { range, total, perCategory, spentAll, elapsed: elapsedFraction(range, today) };
}

/**
 * The entries one budget counts between `from` and `to`, newest first, chosen the way budgetStatus
 * counts its spending: whatever counts as an expense, and with `categoryId` only those in that main
 * category or one of its subcategories; without one, all but `skip` (leftOutOf). Their expense amounts add up to that budget's `spent`.
 */
export function budgetEntries(snap: Snapshot, categoryId: string | undefined, from: string, to: string, skip?: Set<string>): Doc<"transactions">[] {
  const ledger = ledgerOf(snap);
  const fileOf = filer(snap);
  return snap.transactions
    .filter((t) => {
      if (t.date < from || t.date > to || !kindsOf(t, ledger).expense) return false;
      const { main } = fileOf(t);
      return categoryId ? main === categoryId : !(main && skip?.has(main));
    })
    .sort(byDateDesc);
}

/**
 * What went out per `period` on average over the `months` whole months before today's, in one main
 * category (or in all, without one), counted the way budgetStatus counts it. Months before the first
 * entry are left out so a new ledger isn't averaged down; null when no earlier month has any entries.
 */
export function budgetAverage(snap: Snapshot, categoryId: string | undefined, period: Doc<"budgets">["period"], today = todayISO(), months = 6, skip?: Set<string>): { amount: number; months: number } | null {
  const settings = settingsOf(snap);
  if (!settings) return null;
  const msd = settings.monthStartDay;
  const current = monthKeyForDate(today, msd);
  const to = monthRange(shiftMonthKey(current, -1), msd).to;
  let first: string | undefined;
  for (const t of snap.transactions) if (!first || t.date < first) first = t.date;
  if (!first || first > to) return null;
  const startKey = [shiftMonthKey(current, -months), monthKeyForDate(first, msd)].sort()[1];
  const from = monthRange(startKey, msd).from;
  const index = (k: string) => { const { y, m } = parseMonthKey(k); return y * 12 + m; };
  const n = index(current) - index(startKey);
  const ledger = ledgerOf(snap);
  const fileOf = filer(snap);
  let spent = 0;
  for (const t of snap.transactions) {
    if (t.date < from || t.date > to) continue;
    const e = kindsOf(t, ledger).expense;
    if (!e) continue;
    const { main } = fileOf(t);
    if (categoryId ? main !== categoryId : main && skip?.has(main)) continue;
    spent += e;
  }
  const per = period === "weekly" ? (spent * 7) / (diffDays(from, to) + 1) : period === "yearly" ? (spent * 12) / n : spent / n;
  return { amount: Math.round(per), months: n };
}

/** The period after `key`. */
function nextPeriodKey(period: Doc<"budgets">["period"], key: string, monthStartDay: number, weekStartDay: number): string {
  return periodKey(period, addDays(periodRange(period, key, monthStartDay, weekStartDay).to, 1), monthStartDay, weekStartDay);
}

/**
 * What each rollover budget brings into `key`: the sum of (amount − spent) over every period from
 * the one carrying over was turned on in (`rolloverFrom`) up to, not including, `key`. Unspent
 * money adds to the next period, overspending takes from it. One pass over the entries.
 */
function carryOver(snap: Snapshot, budgets: Doc<"budgets">[], period: Doc<"budgets">["period"], key: string): Map<string, number> {
  const out = new Map<string, number>();
  const rolling = budgets.filter((b) => b.rolloverFrom && b.rolloverFrom < key);
  const settings = settingsOf(snap);
  if (!rolling.length || !settings) return out;
  const { monthStartDay: msd, weekStartDay: wsd } = settings;
  const earliest = rolling.reduce((m, b) => (b.rolloverFrom! < m ? b.rolloverFrom! : m), key);
  const from = periodRange(period, earliest, msd, wsd).from;
  const to = periodRange(period, key, msd, wsd).from;
  const ledger = ledgerOf(snap);
  const fileOf = filer(snap);
  const skip = leftOutOf(snap, budgets.find((b) => !b.categoryId));
  // spent per period key, per main category and in all ("", less what the total leaves out)
  const spent = new Map<string, Map<string, number>>();
  const add = (k: string, cat: string, n: number) => {
    let m = spent.get(k);
    if (!m) spent.set(k, (m = new Map()));
    m.set(cat, (m.get(cat) ?? 0) + n);
  };
  for (const t of snap.transactions) {
    if (t.date < from || t.date >= to) continue;
    const e = kindsOf(t, ledger).expense;
    if (!e) continue;
    const k = periodKey(period, t.date, msd, wsd);
    const { main } = fileOf(t);
    if (!main || !skip.has(main)) add(k, "", e);
    if (main) add(k, main, e);
  }
  for (const b of rolling) {
    let carry = 0;
    let k = b.rolloverFrom!;
    for (let guard = 0; k < key && guard < 2000; guard++) {
      carry += (b.overrides[k] ?? budgetAmountAt(b, k)) - (spent.get(k)?.get(b.categoryId ?? "") ?? 0);
      k = nextPeriodKey(period, k, msd, wsd);
    }
    out.set(b._id, carry);
  }
  return out;
}

/** One stretch of a budget's default amount: from which period, and what went out per finished period while it applied. */
export type BudgetHistoryStep = { from?: string; amount: number; avgSpent?: number; periods: number };

/**
 * A budget's default amounts over time, oldest first, each with the average spent per period in the
 * finished periods it covered (from the ledger's first entry on, counted the way budgetStatus counts
 * it). The last step is the amount that applies now.
 */
export function budgetHistory(snap: Snapshot, b: Doc<"budgets">, today = todayISO()): BudgetHistoryStep[] {
  const steps = budgetSteps(b);
  const settings = settingsOf(snap);
  if (!settings) return steps.map((s) => ({ ...s, periods: 0 }));
  const { monthStartDay: msd, weekStartDay: wsd } = settings;
  const ledger = ledgerOf(snap);
  const fileOf = filer(snap);
  const spent = new Map<string, number>();
  const skip = leftOutOf(snap, b);
  let first: string | undefined;
  for (const t of snap.transactions) {
    if (!first || t.date < first) first = t.date;
    const e = kindsOf(t, ledger).expense;
    const { main } = fileOf(t);
    if (!e || (b.categoryId ? main !== b.categoryId : main && skip.has(main))) continue;
    const k = periodKey(b.period, t.date, msd, wsd);
    spent.set(k, (spent.get(k) ?? 0) + e);
  }
  const current = periodKey(b.period, today, msd, wsd);
  const firstKey = first ? periodKey(b.period, first, msd, wsd) : current;
  return steps.map((s, i) => {
    const until = steps[i + 1]?.from ?? current;
    let k = s.from !== undefined && s.from > firstKey ? s.from : firstKey;
    let sum = 0, periods = 0;
    for (; k < until && periods < 2000; k = nextPeriodKey(b.period, k, msd, wsd)) { sum += spent.get(k) ?? 0; periods++; }
    return { ...s, periods, ...(periods ? { avgSpent: Math.round(sum / periods) } : {}) };
  });
}

/** How far a budget is through its limit: 0 under 80%, 1 from 80%, 2 at or past it. */
export type BudgetLevel = 0 | 1 | 2;
export const BUDGET_WARN = 0.8;
export type BudgetAlertItem = BudgetStatusItem & { level: BudgetLevel; range: Range; period: Doc<"budgets">["period"] };

export function budgetLevel(item: Pick<BudgetStatusItem, "limit" | "spent">): BudgetLevel {
  if (item.spent <= 0) return 0;
  if (item.spent >= item.limit) return 2;
  return item.spent >= item.limit * BUDGET_WARN ? 1 : 0;
}

/** Every budget in the period that holds `today`, with how far through it is: what the alerts and the Stats tab's dot read. */
export function currentBudgetLevels(snap: Snapshot, today: string): BudgetAlertItem[] {
  return budgetsAt(snap, today);
}

/**
 * Every budget in the weekly, monthly and annual periods that hold `date`, with its level. `without`
 * leaves one entry out of the spending: the one open in the form, so its old amount isn't counted
 * on top of what is being typed. Weekly first, then monthly, then annual; a period's total budget before its categories.
 */
export function budgetsAt(snap: Snapshot, date: string, without?: string): BudgetAlertItem[] {
  const settings = settingsOf(snap);
  if (!settings || !snap.budgets.length) return [];
  const s = without ? { ...snap, transactions: snap.transactions.filter((t) => t._id !== without) } : snap;
  const out: BudgetAlertItem[] = [];
  for (const period of BUDGET_PERIODS) {
    if (!snap.budgets.some((b) => b.period === period)) continue;
    out.push(...periodItems(s, period, periodKey(period, date, settings.monthStartDay, settings.weekStartDay), date));
  }
  return out;
}

const BUDGET_PERIODS = ["weekly", "monthly", "yearly"] as const;

/** Every budget of one period with its level: the total first, then the categories. */
function periodItems(snap: Snapshot, period: Doc<"budgets">["period"], key: string, today: string): BudgetAlertItem[] {
  const status = budgetStatus(snap, period, key, today);
  if (!status) return [];
  return [...(status.total ? [status.total] : []), ...status.perCategory].map((it) => ({ ...it, level: budgetLevel(it), range: status.range, period }));
}

/**
 * The budgets of each period budgetImpact has counted, by "period|key", for the last ledger it was
 * asked about. Drafts read from a year of mail fall on hundreds of days but only a few dozen weeks
 * and months, and the review page asks again on every tick: each period is counted once, and only
 * again when a table it reads changes (an op copies just the tables it touches).
 */
let impactCache: { tables: unknown[]; byPeriod: Map<string, BudgetAlertItem[]> } | null = null;
function periodsOf(snap: Snapshot): Map<string, BudgetAlertItem[]> {
  const tables = [snap.transactions, snap.budgets, snap.settings, snap.categories, snap.accounts, snap.accountGroups];
  if (!impactCache || impactCache.tables.some((t, i) => t !== tables[i])) impactCache = { tables, byPeriod: new Map() };
  return impactCache.byPeriod;
}

/** An expense that isn't in the ledger yet (a bill still due, a Gmail draft), as budgets would count it. */
export type PendingExpense = Pick<Tx, "type" | "date" | "amount" | "accountId"> & Partial<Pick<Tx, "categoryId" | "toAccountId" | "feeAmount">>;
/** A budget as it stands, and what `adds` more would leave in it (`after`, below zero when over). */
export type BudgetImpact = { item: BudgetAlertItem; adds: number; after: number };

/**
 * What a set of expenses not in the ledger yet would do to the budgets: every budget (category and
 * total, in the period holding each one's date) they add to, with what it has left before and after.
 * Counted as budgets count entries (kindsOf), so a card purchase shown when paid adds nothing.
 * The ones left worst off come first.
 */
export function budgetImpact(snap: Snapshot, pending: PendingExpense[]): BudgetImpact[] {
  const settings = settingsOf(snap);
  if (!settings || !snap.budgets.length || !pending.length) return [];
  const ledger = ledgerOf(snap);
  const periods = BUDGET_PERIODS.filter((period) => snap.budgets.some((b) => b.period === period));
  const byPeriod = periodsOf(snap);
  const parentOf = new Map(snap.categories.map((c) => [c._id as string, (c.parentId ?? c._id) as string]));
  const atDate = new Map<string, BudgetAlertItem[]>();
  const out = new Map<string, BudgetImpact>();
  for (const p of pending) {
    const adds = kindsOf({ _id: "", ...p } as Parameters<typeof kindsOf>[0], ledger).expense;
    if (!adds) continue;
    let items = atDate.get(p.date);
    if (!items) {
      items = [];
      for (const period of periods) {
        const key = periodKey(period, p.date, settings.monthStartDay, settings.weekStartDay);
        let got = byPeriod.get(`${period}|${key}`);
        if (!got) byPeriod.set(`${period}|${key}`, (got = periodItems(snap, period, key, p.date)));
        items.push(...got);
      }
      atDate.set(p.date, items);
    }
    const main = p.type === "expense" && p.categoryId ? parentOf.get(p.categoryId) ?? p.categoryId : undefined;
    for (const item of items) {
      if (item.budget.categoryId ? item.budget.categoryId !== main : main && leftOutOf(snap, item.budget).has(main)) continue;
      const key = `${item.budget._id}|${item.range.from}`;
      const hit = out.get(key) ?? { item, adds: 0, after: item.remaining };
      hit.adds += adds;
      hit.after -= adds;
      out.set(key, hit);
    }
  }
  return [...out.values()].sort((a, b) => a.after / Math.max(1, a.item.limit) - b.after / Math.max(1, b.item.limit));
}

/**
 * The budgets an expense in `categoryId` (a main category or a subcategory) counts against: its
 * main category's own budgets, else the total ones that don't leave it out. Empty when neither exists.
 */
export function budgetsForCategory(items: BudgetAlertItem[], snap: Snapshot, categoryId: string | undefined): BudgetAlertItem[] {
  const c = categoryId ? snap.categories.find((x) => x._id === categoryId) : undefined;
  const main = c?.parentId ?? categoryId;
  const own = main ? items.filter((i) => i.budget.categoryId === main) : [];
  return own.length ? own : items.filter((i) => !i.budget.categoryId && !(main && leftOutOf(snap, i.budget).has(main)));
}

/**
 * Budgets that went up a level between two readings (an entry pushed Food past 80%, or over):
 * what deserves a toast. A budget that wasn't in the earlier reading (just made) never alerts.
 */
export function budgetCrossings(before: BudgetAlertItem[], after: BudgetAlertItem[]): BudgetAlertItem[] {
  const was = new Map(before.map((i) => [`${i.budget._id}|${i.range.from}`, i.level]));
  return after.filter((i) => {
    const w = was.get(`${i.budget._id}|${i.range.from}`);
    return w !== undefined && i.level > w;
  });
}

export type { Id };
