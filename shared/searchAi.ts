/**
 * What Ask AI in Search knows about the person before it looks anything up: the names the search
 * page's own filters offer, with short ids, and the date ranges "this month" and "last week" mean for
 * them. askAi.ts sends these with the question and checks the filters Claude asks its lookups for
 * against them here (validateSearch). Pure, so the Convex action and the tests share the rules.
 */
import type { Doc, Id } from "../convex/_generated/dataModel";
import { addDays, weekday } from "./dates";
import { cutText } from "./categoryLint";
import { monthKeyForDate, monthRange, shiftMonthKey, weekRange, type Range } from "./period";

/** Questions answered per user per calendar month. */
export const SEARCH_MONTHLY_CAP = 300;
export const SEARCH_MAX_QUESTION = 200;
const MAX_CATEGORIES = 200;
const MAX_ACCOUNTS = 60;
const MAX_TAGS = 60;
const MAX_NAME = 40;
const MAX_TEXT = 80;
const MAX_IDS = 20;
const TYPES = ["expense", "income", "transfer"] as const;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Named = { id: string; name: string; parent?: string };
/** What Claude is told about the person. The same bytes from one question to the next, so it can be cached. */
export type SearchContext = {
  currency: string;
  monthStartDay: number;
  weekStartDay: number;
  expenseCategories: Named[];
  incomeCategories: Named[];
  paymentMethods: Named[];
  tags: string[];
};
export type SearchIds = { categories: Record<string, Id<"categories">>; accounts: Record<string, Id<"accounts">> };
/** The filters a lookup asked for, checked. Every one is optional: Claude leaves out what the question did not ask for. */
export type SearchFilters = {
  text?: string; from?: string; to?: string; type?: (typeof TYPES)[number];
  categoryIds?: Id<"categories">[]; accountIds?: Id<"accounts">[]; tag?: string;
  /** In the main currency's units, as a person would type them (499.5). */
  min?: number; max?: number;
};
type Snap = { settings: Doc<"settings">[]; categories: Doc<"categories">[]; accounts: Doc<"accounts">[]; transactions: Doc<"transactions">[] };

/** "2026-02-31" parses to March: a date that does not print back the same is not a date. */
export function isRealDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

/**
 * The names the search page's own filters offer (every category and payment method not deleted, and
 * the most used tags), with short ids to save tokens and so Claude can only point at ones that exist.
 * Nothing here changes from one question to the next unless the person renames or adds something:
 * the order is fixed and tags are listed by name, not by how often each was used.
 */
export function buildSearchContext(snap: Snap): { context: SearchContext; ids: SearchIds } {
  const settings = snap.settings[0];
  const name = (s: string) => cutText(s.replace(/\s+/g, " ").trim(), MAX_NAME);
  const ids: SearchIds = { categories: {}, accounts: {} };

  const cats = snap.categories.filter((c) => !c.deletedAt).sort((a, b) => a.type.localeCompare(b.type) || a.order - b.order).slice(0, MAX_CATEGORIES);
  const shortOf = new Map<string, string>();
  cats.forEach((c, i) => { ids.categories[`c${i + 1}`] = c._id; shortOf.set(c._id, `c${i + 1}`); });
  const categories = (type: "expense" | "income") =>
    cats.filter((c) => c.type === type).map((c) => ({ id: shortOf.get(c._id)!, name: name(c.name), parent: c.parentId ? shortOf.get(c.parentId) : undefined }));

  const accounts = snap.accounts.filter((a) => !a.deletedAt && !a.system).sort((a, b) => a.order - b.order).slice(0, MAX_ACCOUNTS);
  accounts.forEach((a, i) => { ids.accounts[`p${i + 1}`] = a._id; });

  const used = new Map<string, number>();
  for (const t of snap.transactions) for (const tag of t.tags) used.set(tag, (used.get(tag) ?? 0) + 1);
  const tags = [...used.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_TAGS).map(([tag]) => tag).sort();

  return {
    context: {
      currency: settings?.mainCurrency ?? "", monthStartDay: settings?.monthStartDay ?? 1, weekStartDay: settings?.weekStartDay ?? 0,
      expenseCategories: categories("expense"), incomeCategories: categories("income"),
      paymentMethods: accounts.map((a, i) => ({ id: `p${i + 1}`, name: name(a.name) })),
      tags,
    },
    ids,
  };
}

/** The part that changes with every question: the question, today, and the ranges "this month" and "last week" mean for this person. */
export function searchAsk(context: Pick<SearchContext, "monthStartDay" | "weekStartDay">, question: string, today: string): { today: string; weekday: string; thisMonth: Range; lastMonth: Range; thisWeek: Range; lastWeek: Range; question: string } {
  const month = monthKeyForDate(today, context.monthStartDay);
  return {
    today, weekday: WEEKDAYS[weekday(today)],
    thisMonth: monthRange(month, context.monthStartDay), lastMonth: monthRange(shiftMonthKey(month, -1), context.monthStartDay),
    thisWeek: weekRange(today, context.weekStartDay), lastWeek: weekRange(addDays(today, -7), context.weekStartDay),
    question,
  };
}

/**
 * Keep what makes sense: ids that are the person's, a tag they have, real dates in order, amounts that
 * are not negative and not the wrong way round. Anything else is left out quietly; the worst a bad
 * lookup can do is filter less.
 */
export function validateSearch(raw: unknown, ids: SearchIds, tags: string[]): SearchFilters {
  const r = raw as { text?: unknown; from?: unknown; to?: unknown; type?: unknown; categories?: unknown; accounts?: unknown; tag?: unknown; min?: unknown; max?: unknown } | null;
  if (!r || typeof r !== "object") return {};
  const out: SearchFilters = {};
  const text = typeof r.text === "string" ? cutText(r.text.replace(/\s+/g, " ").trim(), MAX_TEXT) : "";
  if (text) out.text = text;

  const from = isRealDate(r.from) ? r.from : undefined;
  const to = isRealDate(r.to) ? r.to : undefined;
  if (!from || !to || from <= to) {
    if (from) out.from = from;
    if (to) out.to = to;
  }
  const type = TYPES.find((t) => t === r.type);
  if (type) out.type = type;

  const real = <T>(list: unknown, map: Record<string, T>): T[] =>
    [...new Set(Array.isArray(list) ? list.filter((s): s is string => typeof s === "string" && Object.hasOwn(map, s)).map((s) => map[s]) : [])].slice(0, MAX_IDS);
  const categoryIds = real(r.categories, ids.categories);
  if (categoryIds.length) out.categoryIds = categoryIds;
  const accountIds = real(r.accounts, ids.accounts);
  if (accountIds.length) out.accountIds = accountIds;
  // however it was capitalised in the answer, the filter needs the tag as the person wrote it
  const tag = typeof r.tag === "string" ? tags.find((t) => t.toLowerCase() === (r.tag as string).trim().replace(/^#/, "").toLowerCase()) : undefined;
  if (tag) out.tag = tag;

  const amount = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : undefined);
  const min = amount(r.min);
  const max = amount(r.max);
  if (min === undefined || max === undefined || min <= max) {
    // a smallest amount of 0 leaves nothing out
    if (min) out.min = min;
    if (max !== undefined) out.max = max;
  }
  return out;
}
