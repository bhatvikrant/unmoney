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
/**
 * An amount is rare enough to match on alone when at most this many saved entries have it within
 * RARE_DAYS of the mail: a ₹1,50,000 salary or ₹649.00 is, a ₹200 on a busy ledger is not (tested on a
 * ledger of six round-amount entries a day: matching on the amount alone flagged 60 of 80 new UPI payments).
 */
const RARE_MAX = 2;
const RARE_DAYS = 15;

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
 * Draft → the saved entry it may be. Of the same type, within three days, and either under the
 * merchant's name with the same or a close amount (rounded when typed), or the very same amount when
 * that amount is rare in the ledger around then. A common amount under another name ("Paytm QR" ₹20
 * beside "Chai" ₹20) is not enough here: sameDayAmounts counts those for the AI to weigh. Entries made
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
  const rare = rareAmounts(transactions);
  for (const d of drafts) {
    const p = d.proposal;
    for (let k = -LOOK_ALIKE_DAYS; k <= LOOK_ALIKE_DAYS; k++) for (const t of byDate.get(addDays(p.date, k)) ?? []) {
      if (t.type !== p.type || !closeAmount(p.amount, t.amount)) continue;
      const gap = Math.abs(k);
      const named = sameName(p.note, t.note);
      if (!named && (t.amount !== p.amount || !rare(p.amount, p.date))) continue;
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

/** Whether few saved entries (RARE_MAX at most) have exactly this amount within RARE_DAYS of a date. */
function rareAmounts(transactions: Tx[]): (amount: number, date: string) => boolean {
  const dates = new Map<number, string[]>();
  for (const t of transactions) { const l = dates.get(t.amount); if (l) l.push(t.date); else dates.set(t.amount, [t.date]); }
  return (amount, date) => {
    const from = addDays(date, -RARE_DAYS), to = addDays(date, RARE_DAYS);
    let n = 0;
    for (const d of dates.get(amount) ?? []) if (d >= from && d <= to && ++n > RARE_MAX) return false;
    return true;
  };
}

/**
 * Of these drafts, how many have a saved entry of exactly their amount on the same day that the
 * look-alike check did not count (another name, a common amount), and the note most of those have.
 * Not proof of anything alone; the AI weighs it ("half of these ₹20 Paytm QR mails sit beside a ₹20 Chai").
 */
export function sameDayAmounts(drafts: Draft[], transactions: Tx[], skip: ReadonlySet<string>): { count: number; note?: string } {
  const byKey = new Map<string, Tx[]>();
  for (const t of transactions) {
    if (t.source || skip.has(t._id)) continue;
    const k = `${t.type}|${t.date}|${t.amount}`;
    const l = byKey.get(k);
    if (l) l.push(t); else byKey.set(k, [t]);
  }
  const notes = new Map<string, number>();
  let count = 0;
  for (const d of drafts) {
    const hit = byKey.get(`${d.proposal.type}|${d.proposal.date}|${d.proposal.amount}`)?.[0];
    if (!hit) continue;
    count++;
    if (hit.note.trim()) notes.set(hit.note.trim(), (notes.get(hit.note.trim()) ?? 0) + 1);
  }
  const note = [...notes].sort((a, b) => b[1] - a[1])[0]?.[0];
  return note ? { count, note } : { count };
}
