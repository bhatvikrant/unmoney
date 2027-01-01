/**
 * AI suggestions for Tidy up. The browser asks; the server builds the category summary from the
 * database (so the prompt can't be inflated), enforces the data thresholds and the one-run-a-month
 * limit, asks Claude, and checks the answer against the user's categories before returning it.
 * Nothing is changed here: the user reviews the suggestions and applies them as a normal op.
 */
import Anthropic from "@anthropic-ai/sdk";
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, internalMutation, internalQuery, query, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { loadSnapshot, loadTable } from "./lib/snapshot";
import { toB64 } from "./lib/gmailCrypto";
import { recordSpend } from "./lib/aiSpend";
import { aiAllowed } from "./lib/auth";
import { reportServerError } from "./lib/posthog";
import {
  AI_MODEL, AI_RUN_EVERY_MS, OUTPUT_SCHEMA, SYSTEM_PROMPT, aiEligibility, buildSummary, summaryHash, validateSuggestions, type AiSuggestion,
} from "../shared/tidyAi";
import {
  RECEIPT_MAX_BYTES, RECEIPT_MEDIA_TYPES, RECEIPT_MONTHLY_CAP, RECEIPT_RECENT_ENTRIES, buildReceiptInput, receiptRequest, validateReceipt, type ReceiptRead,
} from "../shared/receiptAi";
import { SEARCH_MAX_QUESTION, SEARCH_MONTHLY_CAP, isRealDate } from "../shared/searchAi";
import { ASK_MAX_TURNS, askMessages, askRequest, moneyFormat, newAskState, runAskTool, validateAsk, type AskAnswer, type AskState } from "../shared/askAi";
import { QUICK_MAX_SENTENCE, QUICK_MONTHLY_CAP, buildQuickNames, quickRequest, validateQuick, type QuickRead } from "../shared/quickAi";
import { BUDGET_MONTHLY_CAP, BUDGET_RECENT_ENTRIES, budgetRequest, buildBudgetInput, validateLeaveOut, type LeaveOut } from "../shared/budgetAi";
import {
  STATEMENT_BATCH, STATEMENT_MAX_LINES, STATEMENT_MONTHLY_CAP, STATEMENT_RECENT_ENTRIES, buildLayoutInput, buildStatementContext, layoutRequest, statementRequest, validateLayout, validateStatement,
  type StatementLayout, type StatementSuggestion,
} from "../shared/statementAi";
import { SPLIT_MONTHLY_CAP, splitRequest, validateBill, type BillRead } from "../shared/billSplit";
import { REVIEW_MAX_DRAFTS, REVIEW_MAX_GROUPS, REVIEW_MONTHLY_CAP, buildReviewInput, reviewRequest, validateReview, type GroupReview } from "../shared/gmail/reviewAi";
import { lookAlikes } from "../shared/gmail/lookAlike";
import { FIELDS_MAX_ENTRIES, FIELDS_MONTHLY_CAP, buildFieldsInput, fieldsRequest, validateFields, type Fields } from "../shared/gmail/fieldsAi";
import { laterMatches } from "../shared/gmail/dedup";

type Usage = Doc<"aiUsage">;
export type SuggestResult = { suggestions: AiSuggestion[]; lastRunAt: number; cached: boolean };

/** When the last AI run was and what it suggested, or null if there never was one. */
export const status = query({
  args: {},
  handler: async (ctx): Promise<{ lastRunAt: number; result: AiSuggestion[] } | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId || !(await aiAllowed(ctx, userId))) return null;
    const u = await ctx.db.query("aiUsage").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    // lastRunAt 0 is a row that only counts attempts (claim): no run has worked yet
    return u?.lastRunAt ? { lastRunAt: u.lastRunAt, result: u.result } : null;
  },
});

/** Everything the action needs, read in one consistent query. */
export const prepare = internalQuery({
  args: { userId: v.id("users"), includeNotes: v.boolean(), today: v.string() },
  handler: async (ctx, { userId, includeNotes, today }) => {
    const snap = await loadSnapshot(ctx, userId, ["settings", "categories", "transactions"]);
    const eligible = aiEligibility(snap, today);
    const { summary, idMap } = buildSummary(snap, includeNotes);
    const usage = await ctx.db.query("aiUsage").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    return {
      allowed: await aiAllowed(ctx, userId), eligible, summary, idMap, hash: summaryHash(summary), usage,
      categories: snap.categories, subcategoriesEnabled: snap.settings[0]?.subcategoryEnabled ?? true,
    };
  },
});

export const record = internalMutation({
  args: { userId: v.id("users"), lastRunAt: v.number(), summaryHash: v.string(), result: schema.tables.aiUsage.validator.fields.result },
  handler: async (ctx, args) => {
    const old = await ctx.db.query("aiUsage").withIndex("by_user", (q) => q.eq("userId", args.userId)).unique();
    if (old) await ctx.db.replace(old._id, args);
    else await ctx.db.insert("aiUsage", args);
  },
});

/** A failed run does not use up the month, but each one is a paid Claude call: this many a day at most. */
const MAX_ATTEMPTS_A_DAY = 3;

/**
 * Counts a run before Claude is asked. In a transaction of its own, so runs started at the same moment
 * cannot all pass the limits the way they did when the run was only recorded after it had worked.
 */
export const claim = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<"ok" | "ran" | "tooMany"> => {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const u = await ctx.db.query("aiUsage").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (u && now - u.lastRunAt < AI_RUN_EVERY_MS) return "ran";
    const attempts = u?.attemptDay === day ? u.attempts ?? 0 : 0;
    if (attempts >= MAX_ATTEMPTS_A_DAY) return "tooMany";
    if (u) await ctx.db.patch(u._id, { attemptDay: day, attempts: attempts + 1 });
    else await ctx.db.insert("aiUsage", { userId, lastRunAt: 0, summaryHash: "", result: [], attemptDay: day, attempts: 1 });
    return "ok";
  },
});

const nextRunDate = (u: Usage) => new Date(u.lastRunAt + AI_RUN_EVERY_MS).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/**
 * Ask Claude for category suggestions. Errors meant for the user are ConvexErrors carrying a
 * plain sentence; a failed run does not use up the month.
 */
export const suggestCategoryCleanup = action({
  args: { includeNotes: v.boolean(), today: v.string() },
  handler: async (ctx, { includeNotes, today }): Promise<SuggestResult> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    const prep = await ctx.runQuery(internal.ai.prepare, { userId, includeNotes, today });
    if (!prep.allowed) throw new ConvexError("AI suggestions aren't turned on for your account");
    if (!prep.eligible.ok) throw new ConvexError(prep.eligible.reason);
    const usage = prep.usage;
    // Nothing changed since the last run: show its answer again, free.
    if (usage && usage.summaryHash === prep.hash) return { suggestions: usage.result, lastRunAt: usage.lastRunAt, cached: true };
    if (usage && Date.now() - usage.lastRunAt < AI_RUN_EVERY_MS) throw new ConvexError(`You can get new AI suggestions on ${nextRunDate(usage)}`);
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("AI suggestions aren't set up yet");
    const claimed = await ctx.runMutation(internal.ai.claim, { userId });
    if (claimed === "ran") throw new ConvexError("AI suggestions were just made. Open Tidy up again to see them.");
    if (claimed === "tooMany") throw new ConvexError("AI suggestions didn't work a few times today. Try again tomorrow.");

    const client = new Anthropic({ timeout: 60_000, maxRetries: 1 });
    let raw: unknown;
    try {
      const res = await client.messages.create({
        model: AI_MODEL,
        max_tokens: 8000,
        output_config: { effort: "low", format: { type: "json_schema", schema: OUTPUT_SCHEMA as unknown as Record<string, unknown> } },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: JSON.stringify(prep.summary) }],
      });
      console.log("tidy-ai", { userId, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "tidy", res);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      raw = JSON.parse(text && text.type === "text" ? text.text : "{}").suggestions;
    } catch (e) {
      console.error("tidy-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.suggestCategoryCleanup", e, { userId });
      throw new ConvexError("Couldn't get AI suggestions. Try again later.");
    }
    const suggestions = validateSuggestions(raw, prep.categories, prep.idMap, prep.subcategoriesEnabled);
    console.log("tidy-ai kept", { userId, returned: Array.isArray(raw) ? raw.length : 0, kept: suggestions.length });
    const lastRunAt = Date.now();
    await ctx.runMutation(internal.ai.record, { userId, lastRunAt, summaryHash: prep.hash, result: suggestions });
    return { suggestions, lastRunAt, cached: false };
  },
});

// ---- reading a photo attached to an entry (shared/receiptAi.ts) ----

const entryType = v.union(v.literal("expense"), v.literal("income"));

/** What goes with the photo, built from the database so the prompt can't be inflated, and whether the person turned this on and may use AI. */
export const prepareReceipt = internalQuery({
  args: { userId: v.id("users"), type: entryType, today: v.string() },
  handler: async (ctx, { userId, type, today }) => {
    const [settings, categories, transactions] = await Promise.all([
      loadTable(ctx, userId, "settings"),
      loadTable(ctx, userId, "categories"),
      // the newest entries of any type: enough of this type's notes among them without reading the whole ledger
      ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).order("desc").take(RECEIPT_RECENT_ENTRIES),
    ]);
    return { enabled: !!settings[0]?.receiptAiEnabled && (await aiAllowed(ctx, userId)), categories, ...buildReceiptInput({ settings, categories, transactions }, type, today) };
  },
});

/**
 * Ask Claude what a photo attached to an entry says: a note in the person's own words, a description,
 * a category and the date. Only for people who turned it on, and at most RECEIPT_MONTHLY_CAP times a
 * month. The photo is passed through and not kept here; the entry's own copy is uploaded as before.
 * Nothing is saved: the form fills in what is still empty and the person checks it.
 */
export const readReceipt = action({
  args: { image: v.bytes(), mediaType: v.union(...RECEIPT_MEDIA_TYPES.map((t) => v.literal(t))), type: entryType, today: v.string() },
  handler: async (ctx, { image, mediaType, type, today }): Promise<ReceiptRead> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    if (!image.byteLength || image.byteLength > RECEIPT_MAX_BYTES || !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new ConvexError("That photo can't be read");
    const prep = await ctx.runQuery(internal.ai.prepareReceipt, { userId, type, today });
    if (!prep.enabled) throw new ConvexError("Reading photos with AI is turned off");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("Reading photos with AI isn't set up yet");
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "receipt", cap: RECEIPT_MONTHLY_CAP }))) {
      throw new ConvexError(`AI has read ${RECEIPT_MONTHLY_CAP} photos this month, the most it reads. It starts again next month.`);
    }
    const client = new Anthropic({ timeout: 45_000, maxRetries: 1 });
    try {
      const res = await client.messages.create(receiptRequest(prep.input, mediaType, toB64(new Uint8Array(image))));
      console.log("receipt-ai", { userId, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "receipt", res, true);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      return validateReceipt(JSON.parse(text && text.type === "text" ? text.text : "{}"), prep.ids, prep.categories, today);
    } catch (e) {
      console.error("receipt-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.readReceipt", e, { userId });
      throw new ConvexError("Couldn't read the photo with AI. Fill it in yourself this time.");
    }
  },
});

// ---- asking a question about one's money, in Search (shared/askAi.ts) ----

const askState = v.object({ ids: v.array(v.string()), amounts: v.array(v.number()), figures: v.array(v.number()), counts: v.array(v.number()) });

/** The first message of a question, its money format, and whether the person may use AI. Built from the database, so the prompt can't be inflated. */
export const prepareAsk = internalQuery({
  args: { userId: v.id("users"), question: v.string(), today: v.string() },
  handler: async (ctx, { userId, question, today }) => {
    const snap = await loadSnapshot(ctx, userId, ["settings", "categories", "accounts", "transactions"]);
    return { allowed: await aiAllowed(ctx, userId), messages: askMessages(snap, question, today), fmt: moneyFormat(snap) };
  },
});

/** One lookup Claude asked for, run over the person's ledger. Returns what Claude is sent and the state with what it was handed added. */
export const askTool = internalQuery({
  args: { userId: v.id("users"), name: v.string(), input: v.any(), state: askState, today: v.string() },
  handler: async (ctx, { userId, name, input, state, today }) => {
    const snap = await loadSnapshot(ctx, userId, ["settings", "categories", "accounts", "transactions", "repeats", "currencies"]);
    const next: AskState = { ids: [...state.ids], amounts: [...state.amounts], figures: [...state.figures], counts: [...state.counts] };
    return { result: JSON.stringify(runAskTool(snap, name, input, next, today)), state: next };
  },
});

/**
 * Answer a question about the person's money: Claude looks things up with the tools in
 * shared/askAi.ts (run here, over the database) and answers in a few lines that name the entries it
 * rests on. Only when the person taps Ask AI, and at most SEARCH_MONTHLY_CAP questions a month; one
 * question is one count however many lookups it takes. Every amount in the answer was worked out by
 * the tools: a line with a figure of Claude's own is dropped (validateAsk).
 */
export const askMoney = action({
  args: { question: v.string(), today: v.string() },
  handler: async (ctx, args): Promise<AskAnswer> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    const question = args.question.replace(/\s+/g, " ").trim();
    if (!question || !isRealDate(args.today)) throw new ConvexError("That question can't be read");
    if (question.length > SEARCH_MAX_QUESTION) throw new ConvexError(`That question is too long for AI: keep it under ${SEARCH_MAX_QUESTION} characters`);
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("Asking AI isn't set up yet");
    const prep = await ctx.runQuery(internal.ai.prepareAsk, { userId, question, today: args.today });
    if (!prep.allowed) throw new ConvexError("Asking AI isn't turned on for your account");
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "search", cap: SEARCH_MONTHLY_CAP }))) {
      throw new ConvexError(`AI has answered ${SEARCH_MONTHLY_CAP} questions this month, the most it answers. It starts again next month.`);
    }
    const client = new Anthropic({ timeout: 30_000, maxRetries: 1 });
    const messages: Anthropic.MessageParam[] = prep.messages as Anthropic.MessageParam[];
    let state = newAskState();
    try {
      for (let turn = 0; turn < ASK_MAX_TURNS; turn++) {
        const res = await client.messages.create(askRequest(messages, turn === ASK_MAX_TURNS - 1));
        console.log("ask-ai", { userId, turn, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens, cacheRead: res.usage.cache_read_input_tokens ?? 0 });
        await recordSpend(ctx, userId, "search", res, true);
        if (res.stop_reason === "tool_use") {
          messages.push({ role: "assistant", content: res.content });
          const results: Anthropic.ToolResultBlockParam[] = [];
          for (const b of res.content) {
            if (b.type !== "tool_use") continue;
            const out = await ctx.runQuery(internal.ai.askTool, { userId, name: b.name, input: b.input, state, today: args.today });
            state = out.state;
            results.push({ type: "tool_result", tool_use_id: b.id, content: out.result });
          }
          messages.push({ role: "user", content: results });
          continue;
        }
        if (res.stop_reason !== "end_turn") throw new Error(`stopped: ${res.stop_reason}`);
        const text = res.content.filter((b) => b.type === "text").pop();
        const answer = validateAsk(JSON.parse(text && text.type === "text" ? text.text : "{}"), state, prep.fmt);
        if (!answer) throw new Error("no line held up");
        return answer;
      }
      throw new Error("no answer after the last turn");
    } catch (e) {
      console.error("ask-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.askMoney", e, { userId });
      throw new ConvexError("AI couldn't answer that question. Try asking it another way.");
    }
  },
});

// ---- an entry from a typed sentence (shared/quickAi.ts) ----

/**
 * The person's names for Claude, built from the database so the prompt can't be inflated, and whether
 * they may use AI. Entries are read only for the notes on them: no entry or amount is passed on.
 */
export const prepareQuick = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const [settings, categories, accounts, currencies, transactions] = await Promise.all([
      loadTable(ctx, userId, "settings"),
      loadTable(ctx, userId, "categories"),
      loadTable(ctx, userId, "accounts"),
      loadTable(ctx, userId, "currencies"),
      ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).order("desc").take(RECEIPT_RECENT_ENTRIES),
    ]);
    return { allowed: await aiAllowed(ctx, userId), ...buildQuickNames({ settings, categories, accounts, currencies, transactions }) };
  },
});

/**
 * Ask Claude to turn a typed or dictated sentence ("450 swiggy dinner hdfc yesterday") into the fields
 * of an entry, in the person's own categories, payment methods and notes. At most QUICK_MONTHLY_CAP
 * times a month. Nothing is saved: the form is filled in, and the person checks it and saves.
 */
export const quickEntry = action({
  args: { sentence: v.string(), today: v.string() },
  handler: async (ctx, args): Promise<QuickRead> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    const sentence = args.sentence.replace(/\s+/g, " ").trim();
    const today = args.today;
    if (!sentence || sentence.length > QUICK_MAX_SENTENCE || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
      throw new ConvexError(`Describe the entry in one short sentence, up to ${QUICK_MAX_SENTENCE} characters`);
    }
    const prep = await ctx.runQuery(internal.ai.prepareQuick, { userId });
    if (!prep.allowed) throw new ConvexError("Filling in an entry from a sentence isn't turned on for your account");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("Filling in an entry from a sentence isn't set up yet");
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "quick", cap: QUICK_MONTHLY_CAP }))) {
      throw new ConvexError(`AI has filled in ${QUICK_MONTHLY_CAP} entries this month, the most it does. It starts again next month.`);
    }
    // someone is looking at the form: better to give up soon than to keep them waiting
    const client = new Anthropic({ timeout: 15_000, maxRetries: 1 });
    try {
      const res = await client.messages.create(quickRequest(prep.names, sentence, today));
      console.log("quick-ai", { userId, stop: res.stop_reason, input: res.usage.input_tokens, cached: res.usage.cache_read_input_tokens ?? 0, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "quick", res, true);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      return validateQuick(JSON.parse(text && text.type === "text" ? text.text : "{}"), prep.known, sentence, today);
    } catch (e) {
      console.error("quick-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.quickEntry", e, { userId });
      throw new ConvexError("Couldn't fill that in. Enter it yourself this time.");
    }
  },
});

// ---- which categories a total budget leaves out (shared/budgetAi.ts) ----

/** The person's categories and the notes and shares of their latest entries, built from the database so the prompt can't be inflated. */
export const prepareBudget = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const [categories, transactions] = await Promise.all([
      loadTable(ctx, userId, "categories"),
      ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).order("desc").take(BUDGET_RECENT_ENTRIES),
    ]);
    return { allowed: await aiAllowed(ctx, userId), ...buildBudgetInput(categories, transactions) };
  },
});

/**
 * Ask Claude which main expense categories aren't real spending (investments, savings, repayments),
 * so a total budget can leave them out. At most BUDGET_MONTHLY_CAP times a month. Nothing is saved:
 * the picks are ticked in the budget's editor, and the person checks them and saves.
 */
export const suggestBudgetLeaveOut = action({
  args: {},
  handler: async (ctx): Promise<LeaveOut[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    const prep = await ctx.runQuery(internal.ai.prepareBudget, { userId });
    if (!prep.allowed) throw new ConvexError("AI suggestions aren't turned on for your account");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("AI suggestions aren't set up yet");
    if (!prep.input.categories.length) return [];
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "budget", cap: BUDGET_MONTHLY_CAP }))) {
      throw new ConvexError(`AI has suggested ${BUDGET_MONTHLY_CAP} times this month, the most it does. Tick them yourself this time.`);
    }
    const client = new Anthropic({ timeout: 30_000, maxRetries: 1 });
    try {
      const res = await client.messages.create(budgetRequest(prep.input));
      console.log("budget-ai", { userId, categories: prep.input.categories.length, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "budget", res, true);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      return validateLeaveOut(JSON.parse(text && text.type === "text" ? text.text : "{}").leaveOut, prep.idMap);
    } catch (e) {
      console.error("budget-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.suggestBudgetLeaveOut", e, { userId });
      throw new ConvexError("Couldn't get AI suggestions. Tick them yourself this time.");
    }
  },
});

// ---- naming and filing the rows of a statement being imported (shared/statementAi.ts) ----

/** What goes with the rows, built from the database so the prompt can't be inflated, and whether the person may use AI. */
export const prepareStatement = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const [settings, categories, transactions] = await Promise.all([
      loadTable(ctx, userId, "settings"),
      loadTable(ctx, userId, "categories"),
      // the newest entries: enough of the person's notes among them without reading the whole ledger
      ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).order("desc").take(STATEMENT_RECENT_ENTRIES),
    ]);
    return { allowed: await aiAllowed(ctx, userId), categories, ...buildStatementContext({ settings, categories, transactions }) };
  },
});

/**
 * Ask Claude for a note and a category for the rows of a statement the person is about to import:
 * the bank's text of each row, in batches, with their categories and most-used notes. Nothing is
 * saved: the answers fill the import's review, where the person changes what they like and confirms
 * as before. One answer per line, in the order sent: null where a batch was not asked (the month's
 * limit) or failed, and `missed` says which, so the page can say some rows got nothing.
 */
export const suggestImport = action({
  args: { lines: v.array(v.object({ text: v.string(), kind: v.union(v.literal("out"), v.literal("in"), v.literal("refund")) })) },
  handler: async (ctx, { lines }): Promise<{ suggestions: (StatementSuggestion | null)[]; missed?: "cap" | "failed" }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    if (!lines.length || lines.length > STATEMENT_MAX_LINES) throw new ConvexError(`AI suggests for up to ${STATEMENT_MAX_LINES} different descriptions of a file`);
    const prep = await ctx.runQuery(internal.ai.prepareStatement, { userId });
    if (!prep.allowed) throw new ConvexError("AI suggestions aren't turned on for your account");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("AI suggestions aren't set up yet");
    const client = new Anthropic({ timeout: 60_000, maxRetries: 1 });
    // serialised once: every batch must send the same bytes to read what the first one cached
    const context = JSON.stringify(prep.context);
    const suggestions: (StatementSuggestion | null)[] = lines.map(() => null);
    let missed: "cap" | "failed" | undefined;
    const ask = async (start: number) => {
      const batch = lines.slice(start, start + STATEMENT_BATCH);
      if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "statement", cap: STATEMENT_MONTHLY_CAP }))) { missed ??= "cap"; return; }
      try {
        const res = await client.messages.create(statementRequest(context, batch));
        console.log("statement-ai", { userId, rows: batch.length, stop: res.stop_reason, input: res.usage.input_tokens, cacheRead: res.usage.cache_read_input_tokens, output: res.usage.output_tokens });
        await recordSpend(ctx, userId, "statement", res, true);
        if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
        const text = res.content.find((b) => b.type === "text");
        const got = validateStatement(JSON.parse(text && text.type === "text" ? text.text : "{}").rows, batch, prep, prep.categories);
        // a row the model left out was still asked about: it is not sent again
        got.forEach((s, i) => { suggestions[start + i] = s ?? {}; });
      } catch (e) {
        console.error("statement-ai failed", e instanceof Error ? e.message : e);
        await reportServerError("ai.suggestImport", e, { userId, context: { rows: batch.length } });
        missed = "failed";
      }
    };
    // The first batch alone, so the rest find the person's categories and notes cached; then the
    // rest together. If the first cannot be asked, the rest are not tried (and not counted).
    await ask(0);
    if (!missed) await Promise.all(lines.map((_, i) => i).filter((i) => i && i % STATEMENT_BATCH === 0).map(ask));
    if (!suggestions.some(Boolean)) {
      throw new ConvexError(missed === "cap" ? "AI has made as many suggestions as it does in a month. It starts again next month." : "Couldn't get AI suggestions. You can still import the file as it is.");
    }
    return missed ? { suggestions, missed } : { suggestions };
  },
});

/** Whether a user may use AI, for an action that needs nothing else from the database. */
export const allowed = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => aiAllowed(ctx, userId),
});

/**
 * Ask Claude which column of a statement is which, for a file whose header the importer could not
 * work out: it sees the header row and a few rows under it, never the whole file, and does no sums.
 * The answer is a column mapping; the import page tries it on the file, fills the "Match the
 * columns" step with it for the person to check, and reads the file on the device as before.
 */
export const readLayout = action({
  args: { header: v.array(v.string()), rows: v.array(v.array(v.string())), card: v.boolean() },
  handler: async (ctx, { header, rows, card }): Promise<StatementLayout> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    if (!(await ctx.runQuery(internal.ai.allowed, { userId }))) throw new ConvexError("AI suggestions aren't turned on for your account");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("AI suggestions aren't set up yet");
    const input = buildLayoutInput(header, rows, card);
    if (input.columns.length < 2) throw new ConvexError("That file has no columns to match");
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "statement", cap: STATEMENT_MONTHLY_CAP }))) {
      throw new ConvexError("AI has made as many suggestions as it does in a month. It starts again next month.");
    }
    const client = new Anthropic({ timeout: 45_000, maxRetries: 1 });
    let layout: StatementLayout | null;
    try {
      const res = await client.messages.create(layoutRequest(input));
      console.log("statement-layout-ai", { userId, columns: input.columns.length, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "statement", res, true);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      layout = validateLayout(JSON.parse(text && text.type === "text" ? text.text : "{}"), input);
    } catch (e) {
      console.error("statement-layout-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.readLayout", e, { userId });
      throw new ConvexError("Couldn't ask AI about this file. Match the columns yourself.");
    }
    if (!layout) throw new ConvexError("AI couldn't work out this file's columns. Match them yourself.");
    return layout;
  },
});

// ---- advice on the groups in Tidy on the Gmail review page (shared/gmail/reviewAi.ts) ----

/**
 * The groups as the person's own open drafts (ids that aren't theirs, or no longer waiting, are
 * dropped), with what they already have, built from the database so the prompt can't be inflated.
 */
export const prepareGmailReview = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const [settings, categories, accounts] = await Promise.all([
      loadTable(ctx, userId, "settings"),
      loadTable(ctx, userId, "categories"),
      loadTable(ctx, userId, "accounts"),
    ]);
    return { allowed: await aiAllowed(ctx, userId), settings: settings[0] ?? null, categories, accounts };
  },
});

/** Entries or waiting drafts read a page at a time. A query gets a second, and a big ledger read in one go ran past it. */
const REVIEW_PAGE = 1000;
export const reviewPage = internalQuery({
  args: { userId: v.id("users"), table: v.union(v.literal("transactions"), v.literal("drafts")), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { userId, table, cursor }) => {
    const page = table === "transactions"
      ? await ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).paginate({ numItems: REVIEW_PAGE, cursor })
      : await ctx.db.query("drafts").withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "open")).paginate({ numItems: REVIEW_PAGE, cursor });
    return { page: page.page as (Doc<"transactions"> | Doc<"drafts">)[], cursor: page.isDone ? null : page.continueCursor };
  },
});

async function readAll<T extends "transactions" | "drafts">(ctx: ActionCtx, userId: Id<"users">, table: T): Promise<Doc<T>[]> {
  const out: Doc<T>[] = [];
  let cursor: string | null = null;
  do {
    const r: { page: unknown[]; cursor: string | null } = await ctx.runQuery(internal.ai.reviewPage, { userId, table, cursor });
    out.push(...(r.page as Doc<T>[]));
    cursor = r.cursor;
  } while (cursor);
  return out;
}

/** Everything the Gmail review actions look at: the lists in one query, the entries and open drafts in pages. */
async function reviewData(ctx: ActionCtx, userId: Id<"users">) {
  const [base, transactions, open] = await Promise.all([
    ctx.runQuery(internal.ai.prepareGmailReview, { userId }),
    readAll(ctx, userId, "transactions"),
    readAll(ctx, userId, "drafts"),
  ]);
  return { ...base, transactions, open };
}

/** The request for the groups asked about, and which of them are sent: a group whose drafts were all decided meanwhile is not. */
function reviewInputFor(groups: string[][], data: { settings: Doc<"settings"> | null; categories: Doc<"categories">[]; accounts: Doc<"accounts">[]; transactions: Doc<"transactions">[]; open: Doc<"drafts">[] }) {
  const { settings, categories, accounts, transactions, open } = data;
  const byId = new Map(open.map((d) => [d._id as string, d]));
  const found = groups.map((ids) => ids.flatMap((id) => byId.get(id) ?? []));
  const kept = found.flatMap((g, i) => (g.length ? [i] : []));
  const asked = kept.map((i) => found[i]);
  // the strict "already added?" matches are claimed first, as on the page (shared/views.ts draftMatches)
  const strict = laterMatches(open, transactions, accounts);
  for (const d of open) if (d.matchedTransactionId) strict.set(d._id, d.matchedTransactionId);
  const taken = new Set<string>([...strict.values()]);
  const alike = lookAlikes(asked.flat().filter((d) => !strict.has(d._id)), transactions, taken);
  const input = buildReviewInput({ groups: asked, transactions, categories, accounts, lookAlikes: alike, taken, decimals: settings?.decimals ?? 2, currency: settings?.mainCurrency ?? "INR" });
  return { input, kept };
}

/**
 * Ask Claude whether to import each group of waiting Gmail entries in Tidy, check it first, or skip
 * it, with a reason and a category: one call for up to REVIEW_MAX_GROUPS groups, at most
 * REVIEW_MONTHLY_CAP a month. Nothing is saved: the answers show on the groups' cards. One answer
 * per group sent, in order; null where a group was dropped or got no usable answer.
 */
export const reviewGmail = action({
  args: { groups: v.array(v.array(v.string())) },
  handler: async (ctx, { groups }): Promise<(GroupReview | null)[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    if (!groups.length || groups.length > REVIEW_MAX_GROUPS || groups.reduce((n, g) => n + g.length, 0) > REVIEW_MAX_DRAFTS) {
      throw new ConvexError(`AI looks at up to ${REVIEW_MAX_GROUPS} groups at a time`);
    }
    const data = await reviewData(ctx, userId);
    if (!data.allowed) throw new ConvexError("AI suggestions aren't turned on for your account");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("AI suggestions aren't set up yet");
    const prep = { ...reviewInputFor(groups, data), categories: data.categories };
    if (!prep.input.groups.length) return groups.map(() => null);
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "review", cap: REVIEW_MONTHLY_CAP }))) {
      throw new ConvexError("AI has given as much advice as it does in a month. It starts again next month.");
    }
    const client = new Anthropic({ timeout: 60_000, maxRetries: 1 });
    let answers: (GroupReview | null)[];
    try {
      const res = await client.messages.create(reviewRequest(prep.input));
      console.log("review-ai", { userId, groups: prep.input.groups.length, stop: res.stop_reason, input: res.usage.input_tokens, cacheRead: res.usage.cache_read_input_tokens, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "review", res, true);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      answers = validateReview(JSON.parse(text && text.type === "text" ? text.text : "{}").groups, prep.input, prep.categories);
    } catch (e) {
      console.error("review-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.reviewGmail", e, { userId, context: { groups: prep.input.groups.length } });
      throw new ConvexError("Couldn't get AI advice. You can still decide the groups yourself.");
    }
    // back in the order asked, with nothing for the groups that were not sent
    const out: (GroupReview | null)[] = groups.map(() => null);
    prep.kept.forEach((i, j) => { out[i] = answers[j]; });
    return out;
  },
});

/**
 * Ask Claude for the category and payment method of each of these waiting Gmail entries (Tidy, for
 * the ones the mail and the person's history left on a fallback), from their own lists. At most
 * FIELDS_MAX_ENTRIES a call and FIELDS_MONTHLY_CAP calls a month. Nothing is saved: the picks show
 * on the entries until they import. One answer per id, in order; null where there is none.
 */
export const suggestGmailFields = action({
  args: { ids: v.array(v.string()) },
  handler: async (ctx, { ids }): Promise<(Fields | null)[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    if (!ids.length || ids.length > FIELDS_MAX_ENTRIES) throw new ConvexError(`AI picks for up to ${FIELDS_MAX_ENTRIES} entries at a time`);
    const data = await reviewData(ctx, userId);
    if (!data.allowed) throw new ConvexError("AI suggestions aren't turned on for your account");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("AI suggestions aren't set up yet");
    const byId = new Map(data.open.map((d) => [d._id as string, d]));
    // only the ones still waiting, and not transfers (they have two methods and no category)
    const kept = ids.flatMap((id, i) => { const d = byId.get(id); return d && d.proposal.type !== "transfer" ? [i] : []; });
    if (!kept.length) return ids.map(() => null);
    const input = buildFieldsInput({ drafts: kept.map((i) => byId.get(ids[i])!), transactions: data.transactions, categories: data.categories, accounts: data.accounts, decimals: data.settings?.decimals ?? 2, currency: data.settings?.mainCurrency ?? "INR" });
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "fields", cap: FIELDS_MONTHLY_CAP }))) {
      throw new ConvexError("AI has picked as many categories as it does in a month. It starts again next month.");
    }
    const client = new Anthropic({ timeout: 90_000, maxRetries: 1 });
    let answers: (Fields | null)[];
    try {
      const res = await client.messages.create(fieldsRequest(input));
      console.log("fields-ai", { userId, entries: input.entries.length, stop: res.stop_reason, input: res.usage.input_tokens, cacheRead: res.usage.cache_read_input_tokens, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "fields", res, true);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      answers = validateFields(JSON.parse(text && text.type === "text" ? text.text : "{}").entries, input, data.categories);
    } catch (e) {
      console.error("fields-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.suggestGmailFields", e, { userId, context: { entries: input.entries.length } });
      throw new ConvexError("Couldn't get AI picks. You can still pick them yourself.");
    }
    const out: (Fields | null)[] = ids.map(() => null);
    kept.forEach((i, j) => { out[i] = answers[j]; });
    return out;
  },
});

// ---- splitting a bill by line item from its photo (shared/billSplit.ts) ----

/** Whether the person turned photo reading on and may use AI, and the currency their amounts are in. */
export const prepareBill = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const settings = (await loadTable(ctx, userId, "settings"))[0];
    return { enabled: !!settings?.receiptAiEnabled && (await aiAllowed(ctx, userId)), currency: settings?.mainCurrency ?? "", decimals: settings?.decimals ?? 2 };
  },
});

/**
 * Ask Claude to list what is on the bill in an entry's photo, so the entry can be split by who had
 * what. The same switch as photo reading, and at most SPLIT_MONTHLY_CAP bills a month. The app sends
 * the photo it shows the person (fetched by a link files.links gives only its owner, then shrunk), so
 * nothing is read from storage here and nothing is kept. `amount` is the entry's: a bill whose total
 * is anything else is refused, like one whose lines do not add up. Nothing is saved.
 */
export const readBill = action({
  args: { image: v.bytes(), mediaType: v.union(...RECEIPT_MEDIA_TYPES.map((t) => v.literal(t))), amount: v.number() },
  handler: async (ctx, { image, mediaType, amount }): Promise<BillRead> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    if (!image.byteLength || image.byteLength > RECEIPT_MAX_BYTES || !Number.isSafeInteger(amount) || amount <= 0) throw new ConvexError("That photo can't be read");
    const prep = await ctx.runQuery(internal.ai.prepareBill, { userId });
    if (!prep.enabled) throw new ConvexError("Reading photos with AI is turned off");
    if (!process.env.ANTHROPIC_API_KEY) throw new ConvexError("Reading photos with AI isn't set up yet");
    if (!(await ctx.runMutation(internal.usage.claimAi, { userId, feature: "split", cap: SPLIT_MONTHLY_CAP }))) {
      throw new ConvexError(`AI has read ${SPLIT_MONTHLY_CAP} bills this month, the most it reads. It starts again next month.`);
    }
    const client = new Anthropic({ timeout: 60_000, maxRetries: 1 });
    try {
      const res = await client.messages.create(splitRequest(prep.currency, mediaType, toB64(new Uint8Array(image))));
      console.log("split-ai", { userId, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens });
      await recordSpend(ctx, userId, "split", res, true);
      if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`stopped: ${res.stop_reason}`);
      const text = res.content.find((b) => b.type === "text");
      return validateBill(JSON.parse(text && text.type === "text" ? text.text : "{}"), prep.decimals, amount);
    } catch (e) {
      console.error("split-ai failed", e instanceof Error ? e.message : e);
      await reportServerError("ai.readBill", e, { userId });
      throw new ConvexError("Couldn't read the bill from the photo.");
    }
  },
});
