/**
 * Where an entry is filed: its main category and, if any, its subcategory.
 *
 * An entry stores both ids, but the category tree can change after it was saved: a main category is
 * moved under another, a subcategory becomes a main one, on this device or on one that was offline.
 * So the stored pair says which category the entry belongs to, and the tree as it is now says where
 * that category sits. Everything that reads or writes entries goes by this one rule:
 * - screens, totals, search and exports read a snapshot filed by it (`filedSnapshot`);
 * - the reducer files what it writes by it (ops.ts Work);
 * - the server re-files stored entries after a category moved (convex/refile.ts).
 * Moving a category therefore never has to touch, refuse or lose an entry.
 */
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { Snapshot } from "./ops";

type Cat = Pick<Doc<"categories">, "_id" | "parentId">;
export type Filed = { categoryId?: Id<"categories">; subcategoryId?: Id<"categories"> };
export type Filing = { main?: Id<"categories">; sub?: Id<"categories"> };
type Get = (id: string) => Cat | undefined;

/** Where something filed as `x` counts now. The more exact id wins: a subcategory says more than the parent it had. */
export function placeOf(x: Filed, get: Get): Filing {
  let c = (x.subcategoryId ? get(x.subcategoryId) : undefined) ?? (x.categoryId ? get(x.categoryId) : undefined);
  if (!c) return { main: x.categoryId };
  // there is one level of subcategories; deeper only when a deleted subcategory's parent has moved since
  for (let i = 0; i < 10 && c.parentId; i++) {
    const parent = get(c.parentId);
    if (!parent?.parentId) return { main: c.parentId, sub: c._id };
    c = parent;
  }
  return { main: c._id };
}

/** `x` with its ids as the tree has them now; `x` itself when they already are, or when its category is unknown here. */
export function refiled<T extends Filed>(x: T, get: Get): T {
  if (!x.categoryId) return x;
  const { main, sub } = placeOf(x, get);
  if (main === x.categoryId && (sub === x.subcategoryId || (x.subcategoryId && !get(x.subcategoryId)))) return x;
  return { ...x, categoryId: main, subcategoryId: sub };
}

/**
 * `x` as it should be stored: filed as now, unless that would forget the category it names. That
 * happens only to a deleted subcategory whose main category has moved under another: there is no
 * third level to show it on, but the entry keeps naming it, so moving back or restoring it loses nothing.
 */
export function storedAs<T extends Filed>(x: T, get: Get): T {
  const now = refiled(x, get);
  const exact = x.subcategoryId && get(x.subcategoryId) ? x.subcategoryId : x.categoryId;
  return now.categoryId === exact || now.subcategoryId === exact ? now : x;
}

/** Does something filed there count under this category, main or sub? */
export const isIn = (f: Filing, id: string | undefined): boolean => id !== undefined && (f.main === id || f.sub === id);
export const isInAny = (f: Filing, ids: ReadonlySet<string> | undefined): boolean => !!ids?.size && ((!!f.main && ids.has(f.main)) || (!!f.sub && ids.has(f.sub)));

const getter = (categories: readonly Cat[]): Get => {
  const byId = new Map<string, Cat>(categories.map((c) => [c._id, c]));
  return (id) => byId.get(id);
};

/** placeOf for a snapshot's entries. Every total asks this, so no two figures can disagree about an entry. */
export function filer(snap: Pick<Snapshot, "categories">): (x: Filed) => Filing {
  const get = getter(snap.categories);
  return (x) => placeOf(x, get);
}

const storedSnapshots = new WeakMap<Snapshot, Snapshot>();
/** What a filed snapshot was made from: the ids as stored, for a backup to keep (see storedAs). */
export const storedSnapshot = (snap: Snapshot): Snapshot => storedSnapshots.get(snap) ?? snap;

/** The snapshot with every entry, repeat, bookmark and waiting draft filed where its category sits now. What is already right keeps its identity. */
export function filedSnapshot(snap: Snapshot): Snapshot {
  const get = getter(snap.categories);
  const each = <T>(docs: T[], fix: (d: T) => T): T[] => {
    let changed = false;
    const out = docs.map((d) => { const n = fix(d); if (n !== d) changed = true; return n; });
    return changed ? out : docs;
  };
  const template = <T extends { template: Filed }>(d: T): T => { const t = refiled(d.template, get); return t === d.template ? d : { ...d, template: t }; };
  const transactions = each(snap.transactions, (t) => refiled(t, get));
  const repeats = each(snap.repeats, template);
  const bookmarks = each(snap.bookmarks, template);
  const drafts = each(snap.drafts, (d) => { const p = refiled(d.proposal, get); return p === d.proposal ? d : { ...d, proposal: p }; });
  if (transactions === snap.transactions && repeats === snap.repeats && bookmarks === snap.bookmarks && drafts === snap.drafts) return snap;
  const filed = { ...snap, transactions, repeats, bookmarks, drafts };
  storedSnapshots.set(filed, storedSnapshot(snap));
  return filed;
}
