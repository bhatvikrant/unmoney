/**
 * Tidy on the "From Gmail" list: the waiting drafts clubbed into groups that can be decided in one
 * go (import them all, with one category, or dismiss them). Same merchant and type first ("Swiggy",
 * 40 expenses); what is left over is clubbed by who sent it ("axis.bank.in", 25 one-off alerts).
 * A draft that is in no group of two or more is left for the list. Pure, for tests.
 */
import type { Doc } from "../../convex/_generated/dataModel";
import { merchantKey } from "./learn";
import { senderAddress } from "./mail";

type Draft = Pick<Doc<"drafts">, "_id" | "from" | "proposal">;
export type TidyGroup<T> = { key: string; by: "merchant" | "sender"; label: string; type: Draft["proposal"]["type"]; items: T[] };

export function tidyGroups<T extends { draft: Draft }>(items: T[]): TidyGroup<T>[] {
  const club = (by: TidyGroup<T>["by"], pool: T[], keyOf: (i: T) => string, labelOf: (i: T) => string) => {
    const m = new Map<string, TidyGroup<T>>();
    for (const i of pool) {
      const k = keyOf(i);
      if (!k) continue;
      const g = m.get(k) ?? { key: `${by}|${k}`, by, label: labelOf(i), type: i.draft.proposal.type, items: [] };
      g.items.push(i);
      m.set(k, g);
    }
    return [...m.values()].filter((g) => g.items.length > 1);
  };
  // type in the key: a category is picked per type, and income from a merchant isn't its spends
  const byMerchant = club("merchant", items, (i) => { const k = merchantKey(i.draft.proposal.note); return k && `${i.draft.proposal.type}|${k}`; }, (i) => i.draft.proposal.note);
  const taken = new Set(byMerchant.flatMap((g) => g.items.map((i) => i.draft._id as string)));
  const bySender = club("sender", items.filter((i) => !taken.has(i.draft._id)), (i) => { const a = senderAddress(i.draft.from); return a && `${i.draft.proposal.type}|${a}`; }, (i) => senderAddress(i.draft.from));
  return [...byMerchant, ...bySender].sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
}
