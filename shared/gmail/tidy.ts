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

/** Words that don't tell one merchant from another: "Uber India", "Swiggy Limited", "Amazon.in". */
const NOISE = new Set(["ltd", "limited", "pvt", "private", "india", "inc", "llp", "co", "com", "in", "www", "the", "technologies", "services", "online"]);

/** The merchant a note names, for clubbing: a card's code after "*" ("UBER *TRIP") and the words above are dropped. */
export function merchantName(note: string): string {
  const k = merchantKey(note.split("*")[0]);
  return k.split(" ").filter((w) => !NOISE.has(w)).join(" ") || k;
}

/**
 * The group's name as its mails write it, the plainest first: not in capitals, then the shortest,
 * then the commonest; for a merchant, cut down to the merchant's own words ("Swiggy" out of "Swiggy
 * Limited", over "SWIGGY").
 */
function plainest(notes: string[], name?: string): string {
  const n = new Map<string, number>();
  for (const x of notes) n.set(x, (n.get(x) ?? 0) + 1);
  const caps = (x: string) => (x === x.toUpperCase() && /\p{L}/u.test(x) ? 1 : 0);
  const ranked = [...n].sort((a, b) => caps(a[0]) - caps(b[0]) || a[0].length - b[0].length || b[1] - a[1]).map(([x]) => x);
  if (name) {
    const words = new RegExp(name.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+"), "iu");
    for (const x of ranked) { const m = x.match(words); if (m) return m[0]; }
  }
  return ranked[0];
}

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
    return [...m.values()].filter((g) => g.items.length > 1).map((g) => ({ ...g, label: plainest(g.items.map(labelOf), by === "merchant" ? merchantName(g.items[0].draft.proposal.note) : undefined) }));
  };
  // type in the key: a category is picked per type, and income from a merchant isn't its spends
  const byMerchant = club("merchant", items, (i) => { const k = merchantName(i.draft.proposal.note); return k && `${i.draft.proposal.type}|${k}`; }, (i) => i.draft.proposal.note);
  const taken = new Set(byMerchant.flatMap((g) => g.items.map((i) => i.draft._id as string)));
  const bySender = club("sender", items.filter((i) => !taken.has(i.draft._id)), (i) => { const a = senderAddress(i.draft.from); return a && `${i.draft.proposal.type}|${a}`; }, (i) => senderAddress(i.draft.from));
  return [...byMerchant, ...bySender].sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
}
