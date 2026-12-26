/**
 * Which main categories a total budget leaves out: money that is invested, saved, lent, paid back or
 * moved between the person's own accounts is not spending, so it should not use up the total.
 * Until the person picks, guessLeftOut reads the category names (free, on the device). When asked,
 * Claude reads the names, a few recent notes in each and each one's share of spending, and suggests
 * a list the person reviews. Pure, so the Convex action (convex/ai.ts suggestBudgetLeaveOut), the
 * settings screen and the tests share it.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { cutText } from "./categoryLint";

export const BUDGET_MODEL = "claude-haiku-5-5";
/** Model calls per user per calendar month. */
export const BUDGET_MONTHLY_CAP = 20;
/** Recent notes shown per category. */
export const BUDGET_NOTES = 5;
/** Entries read for the notes and the shares, newest first. */
export const BUDGET_RECENT_ENTRIES = 2000;
const MAX_CATEGORIES = 100;

type Cat = Pick<Doc<"categories">, "_id" | "name" | "type" | "parentId" | "archivedAt" | "deletedAt">;
type Tx = Pick<Doc<"transactions">, "type" | "amount" | "note" | "categoryId">;

const live = (c: Cat) => !c.archivedAt && !c.deletedAt;

/** Names that are almost never day-to-day spending. */
const NOT_SPENDING = /\b(invest\w*|sips?|mutual funds?|mfs?|stocks?|shares?|equit(y|ies)|savings?|ppf|nps|epf|fds?|rds?|fixed deposits?|recurring deposits?|crypto|transfers?|self[- ]?transfers?)\b/i;

/** The main expense categories whose names say they aren't spending. */
export function guessLeftOut(categories: Cat[]): Id<"categories">[] {
  return categories.filter((c) => c.type === "expense" && !c.parentId && live(c) && NOT_SPENDING.test(c.name)).map((c) => c._id);
}

export type BudgetInput = { categories: { id: string; name: string; subcategories: string[]; share: number; notes: string[] }[] };

/** The person's main expense categories under short ids, with what goes out under each: no amounts or dates leave. */
export function buildBudgetInput(categories: Cat[], transactions: Tx[]): { input: BudgetInput; idMap: Record<string, Id<"categories">> } {
  const mains = categories.filter((c) => c.type === "expense" && !c.parentId && live(c)).slice(0, MAX_CATEGORIES);
  const mainOf = new Map(categories.map((c) => [c._id as string, (c.parentId ?? c._id) as string]));
  const spent = new Map<string, number>();
  const notes = new Map<string, string[]>();
  let all = 0;
  for (const t of transactions) {
    if (t.type !== "expense" || !t.categoryId || t.amount <= 0) continue;
    const m = mainOf.get(t.categoryId) ?? t.categoryId;
    spent.set(m, (spent.get(m) ?? 0) + t.amount);
    all += t.amount;
    const note = cutText((t.note ?? "").replace(/\s+/g, " ").trim(), 60);
    const list = notes.get(m) ?? [];
    if (note && list.length < BUDGET_NOTES && !list.includes(note)) notes.set(m, [...list, note]);
  }
  const idMap: Record<string, Id<"categories">> = {};
  const input: BudgetInput = {
    categories: mains.map((c, i) => {
      idMap[`c${i + 1}`] = c._id;
      return {
        id: `c${i + 1}`, name: cutText(c.name, 40),
        subcategories: categories.filter((s) => s.parentId === c._id && live(s)).slice(0, 20).map((s) => cutText(s.name, 40)),
        share: all ? Math.round(((spent.get(c._id) ?? 0) / all) * 100) : 0,
        notes: notes.get(c._id) ?? [],
      };
    }),
  };
  return { input, idMap };
}

export const SYSTEM_PROMPT = `You help a person set up a total budget in their expense tracker: one limit for everything they spend in a month (or week, or year). Some of their expense categories hold money that isn't really spent, and counting it would make the total meaningless. You get JSON with their main expense categories: an id, the name, its subcategories, "share" (the percent of all their recorded expenses lately that went under it) and a few recent notes from entries in it.

Pick the categories to leave out of the total: money invested (SIPs, mutual funds, stocks, gold bought as an investment, crypto), saved (deposits, PPF, NPS, savings pots), lent or paid back to people, given back to family as a repayment, or moved between the person's own accounts. Go by what the notes show, not only the name: a "Family" category whose notes are transfers back to a parent is a repayment; one whose notes are groceries or school fees is spending.

Keep everything that is real spending, even when large or occasional: rent, bills, EMIs, insurance, taxes, shopping, travel, gifts, medical, education and support given to family for their living costs. When unsure, keep it in.

For each category to leave out, give its id and "why": a short reason in plain words, under 12 words, e.g. "Monthly SIPs into mutual funds". Leave the list empty if nothing should be left out.`;

export const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    leaveOut: {
      type: "array",
      items: { type: "object", properties: { id: { type: "string" }, why: { type: "string" } }, required: ["id", "why"], additionalProperties: false },
    },
  },
  required: ["leaveOut"],
  additionalProperties: false,
} as const;

export function budgetRequest(input: BudgetInput): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: BUDGET_MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema: OUTPUT_SCHEMA as unknown as Record<string, unknown> } },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: JSON.stringify(input) }],
  };
}

export type LeaveOut = { categoryId: Id<"categories">; why: string };

/** Only categories that were asked about, each once, with a short reason. */
export function validateLeaveOut(raw: unknown, idMap: Record<string, Id<"categories">>): LeaveOut[] {
  const out: LeaveOut[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const r = (item ?? {}) as { id?: unknown; why?: unknown };
    const id = typeof r.id === "string" && Object.hasOwn(idMap, r.id) ? idMap[r.id] : undefined;
    if (!id || out.some((o) => o.categoryId === id)) continue;
    out.push({ categoryId: id, why: typeof r.why === "string" ? cutText(r.why.trim(), 80) : "" });
  }
  return out;
}
