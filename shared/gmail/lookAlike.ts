/**
 * Waiting drafts that may be an entry the user typed in themselves, found more loosely than the
 * "already added?" check (dedup.ts matchEntry: exact amount, within a day, the same money). A
 * hand-typed entry is often rounded (₹500 for ₹499.00), dated a day or two off, or put under
 * another card, and importing the mail as well would count the payment twice. Tidy shows these
 * side by side with the entry and leaves them out of Import. Pure, for tests.
 */
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { addDays } from "../dates";
import { merchantKey } from "./learn";

/** Days apart a typed-in entry may be dated from the mail. */
export const LOOK_ALIKE_DAYS = 3;

type Draft = Pick<Doc<"drafts">, "_id" | "proposal">;
type Tx = Pick<Doc<"transactions">, "_id" | "type" | "amount" | "date" | "note" | "source">;

/** Amounts a person could have typed for the same payment: equal, or within 2% (₹1 at least) on the same side of zero. */
export function closeAmount(a: number, b: number): boolean {
  if (a === b) return true;
  if (Math.sign(a) !== Math.sign(b)) return false;
  return Math.abs(a - b) <= Math.max(100, Math.round(Math.abs(a) * 0.02));
}

const sameName = (a: string, b: string) => {
  const x = merchantKey(a), y = merchantKey(b);
  return !!x && !!y && (x === y || x.split(" ").some((w) => w.length >= 3 && y.split(" ").includes(w)));
};

/**
 * Draft → the saved entry it may be. Of the same type, within three days, and the same amount, or a
 * close one (rounded when typed) under the merchant's name: a close amount alone is too common on a
 * busy day to mean anything. Entries made
 * from Gmail are left out (two mails the reader did not fold are two payments), and so are entries
 * in `taken` (claimed by the strict check). Each entry is claimed once, by the closest draft first.
 */
export function lookAlikes(drafts: Draft[], transactions: Tx[], taken: ReadonlySet<string> = new Set()): Map<Id<"drafts">, Id<"transactions">> {
  const pool = transactions.filter((t) => !t.source && !taken.has(t._id));
  // every possible pair with how good it is, then the best pairs first
  const pairs: { d: Draft; t: Tx; score: number }[] = [];
  // by day: a draft looks only at the week around its own date, not the whole ledger
  const byDate = new Map<string, Tx[]>();
  for (const t of pool) { const l = byDate.get(t.date); if (l) l.push(t); else byDate.set(t.date, [t]); }
  for (const d of drafts) {
    const p = d.proposal;
    for (let k = -LOOK_ALIKE_DAYS; k <= LOOK_ALIKE_DAYS; k++) for (const t of byDate.get(addDays(p.date, k)) ?? []) {
      if (t.type !== p.type || !closeAmount(p.amount, t.amount)) continue;
      const gap = Math.abs(k);
      const named = sameName(p.note, t.note);
      if (t.amount !== p.amount && !named) continue;
      pairs.push({ d, t, score: gap * 10 + (t.amount === p.amount ? 0 : 5) + (named ? 0 : 3) });
    }
  }
  pairs.sort((a, b) => a.score - b.score);
  const out = new Map<Id<"drafts">, Id<"transactions">>();
  const used = new Set<string>();
  for (const { d, t } of pairs) {
    if (out.has(d._id) || used.has(t._id)) continue;
    out.set(d._id, t._id);
    used.add(t._id);
  }
  return out;
}
