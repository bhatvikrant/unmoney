/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { SUPERADMIN_EMAIL, dayAt } from "../shared/admin";
import { QUICK_MAX_SENTENCE, QUICK_MONTHLY_CAP } from "../shared/quickAi";
import { SEARCH_MAX_QUESTION, SEARCH_MONTHLY_CAP } from "../shared/searchAi";
import { ASK_MODEL, ASK_PROMPT } from "../shared/askAi";
import { SPLIT_MONTHLY_CAP } from "../shared/billSplit";
import { AI_CONSENT_VERSION } from "../shared/aiConsent";
import { STATEMENT_MAX_LINES, STATEMENT_MODEL } from "../shared/statementAi";

const modules = import.meta.glob("./**/*.ts");

// Claude is never called from tests: where one needs an answer, it says what Claude would have sent back.
const claude = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: claude }; } }));

/** They agreed to AI themselves (More › AI): what these tests turn on and off is the superadmin's half. */
const agreed = (t: ReturnType<typeof convexTest>, ...ids: Id<"users">[]) => t.run(async (ctx) => { for (const userId of ids) await ctx.db.insert("aiConsents", { userId, version: AI_CONSENT_VERSION, agreedAt: 1 }); });

test("photo reading: only for someone who turned it on, counted before Claude is asked, up to the month's limit", async () => {
  const t = convexTest({ schema, modules });
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com" }));
  const asUser = t.withIdentity({ subject: `${userId}|session` });
  const read = () => asUser.action(api.ai.readReceipt, { image: new Uint8Array([1, 2, 3]).buffer, mediaType: "image/webp", type: "expense", today: "2026-11-25" });
  // never turned on: refused before anything is counted or sent
  await expect(read()).rejects.toThrow("turned off");
  expect(await t.run((ctx) => ctx.db.query("aiDaily").collect())).toEqual([]);

  const claim = () => t.mutation(internal.usage.claimAi, { userId, feature: "receipt", cap: 2 });
  expect(await Promise.all([claim(), claim(), claim()])).toEqual([true, true, false]);
  // the answer adds its tokens to the call already counted, not a call of its own
  await t.mutation(internal.usage.recordAi, { userId, feature: "receipt", model: "claude-haiku-5-5", tokens: { input: 2000, output: 100, cacheWrite: 0, cacheRead: 0 }, counted: true });
  const rows = await t.run((ctx) => ctx.db.query("aiDaily").collect());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ feature: "receipt", calls: 2, inputTokens: 2000, outputTokens: 100 });
  // another feature's calls do not use up this one's month
  expect(await t.mutation(internal.usage.claimAi, { userId, feature: "gmail", cap: 2 })).toBe(true);
});

test("questions in Search: a bad one is refused before anything is counted, then counted up to the month's limit", async () => {
  const t = convexTest({ schema, modules });
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com" }));
  await agreed(t, userId);
  const asUser = t.withIdentity({ subject: `${userId}|session` });
  await asUser.mutation(api.sync.apply, { ops: [{ id: "op1", kind: "settings.completeOnboarding", args: { currency: "INR" }, at: 1 }] });

  const ask = (question: string, today = "2026-11-25") => asUser.action(api.ai.askMoney, { question, today });
  await expect(t.action(api.ai.askMoney, { question: "food last month", today: "2026-11-25" })).rejects.toThrow("Sign in first");
  await expect(ask("x".repeat(SEARCH_MAX_QUESTION + 1))).rejects.toThrow("too long");
  await expect(ask("   ")).rejects.toThrow("can't be read");
  await expect(ask("food last month", "25/11/2026")).rejects.toThrow("can't be read");
  expect(await t.run((ctx) => ctx.db.query("aiDaily").collect())).toEqual([]);

  const claim = () => t.mutation(internal.usage.claimAi, { userId, feature: "search", cap: 2 });
  expect(await Promise.all([claim(), claim(), claim()])).toEqual([true, true, false]);
  await t.run(async (ctx) => { for (const r of await ctx.db.query("aiDaily").collect()) await ctx.db.patch(r._id, { calls: SEARCH_MONTHLY_CAP }); });
  vi.stubEnv("ANTHROPIC_API_KEY", "not-a-key");
  try {
    // AI is off for this person until the superadmin turns it on: refused before the month's count is looked at
    await expect(ask("food last month")).rejects.toThrow("isn't turned on for your account");
    await t.run((ctx) => ctx.db.patch(userId, { aiEnabled: true }));
    await expect(ask("food last month")).rejects.toThrow(`AI has answered ${SEARCH_MONTHLY_CAP} questions this month`);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a question answered: Claude looks entries up, the server does the sums, and the answer names the entries it used", async () => {
  const t = convexTest({ schema, modules });
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com", aiEnabled: true }));
  await agreed(t, userId);
  const asUser = t.withIdentity({ subject: `${userId}|session` });
  await asUser.mutation(api.sync.apply, { ops: [{ id: "op1", kind: "settings.completeOnboarding", args: { currency: "INR" }, at: 1 }] });
  const accounts = (await asUser.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[];
  const categories = (await asUser.query(api.sync.table, { table: "categories" })) as Doc<"categories">[];
  const food = categories.find((c) => c.type === "expense" && c.name === "Food")!;
  const entry = (id: string, note: string, amount: number, date: string) =>
    ({ id, kind: "transactions.create", args: { type: "expense", accountId: accounts[0]._id, categoryId: food._id, amount, note, date, tags: [], photoIds: [], subAmount: amount / 20, subCurrency: "SGD" }, at: 2 });
  await asUser.mutation(api.sync.apply, { ops: [entry("op2", "Hawker centre", 300000, "2026-10-11"), entry("op3", "Chilli crab", 450000, "2026-10-12")] });
  const txs = (await asUser.query(api.sync.table, { table: "transactions" })) as Doc<"transactions">[];

  const usage = { input_tokens: 500, output_tokens: 100 };
  claude.mockClear();
  claude.mockResolvedValueOnce({ model: ASK_MODEL, stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: "tu1", name: "find_entries", input: { words: [], from: null, to: null, type: null, categories: [], accounts: [], tag: null, min: null, max: null, currency: "SGD", sipOnly: false } }] });
  claude.mockResolvedValueOnce({ model: ASK_MODEL, stop_reason: "end_turn", usage, content: [{ type: "text", text: JSON.stringify({ lead: "You spent {m1} in Singapore.", points: ["The crab was {e1}.", "About 7500 on food."], entries: ["e1", "e2"] }) }] });
  vi.stubEnv("ANTHROPIC_API_KEY", "not-a-key");
  try {
    const a = await asUser.action(api.ai.askMoney, { question: "how much did I spend on my Singapore trip", today: "2026-11-25" });
    expect(a).toEqual({ lead: "You spent ₹ 7,500.00 in Singapore.", points: ["The crab was ₹ 4,500.00."], ids: [txs.find((x) => x.note === "Chilli crab")!._id, txs.find((x) => x.note === "Hawker centre")!._id] });
  } finally {
    vi.unstubAllEnvs();
  }
  // the first call: the prompt and the names, no entry. The entries went only as the lookup's result, by id.
  const [first] = claude.mock.calls[0];
  expect(first.system).toBe(ASK_PROMPT);
  // (the mock holds the loop's own array, which grows after the call: only its first message went with the first call)
  expect(JSON.stringify(first.messages[0])).not.toContain("Chilli crab");
  const [second] = claude.mock.calls[1];
  const result = second.messages[2].content[0];
  expect(result).toMatchObject({ type: "tool_result", tool_use_id: "tu1" });
  expect(result.content).toContain("e1 | 2026-10-12 | spent 4,500.00 (paid 225.00 SGD)");
  expect(result.content).not.toContain(txs[0]._id);
  // one question is one count, with both calls' tokens
  const rows = await t.run((ctx) => ctx.db.query("aiDaily").collect());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ feature: "search", calls: 1, inputTokens: 1000, outputTokens: 200 });
});

test("an entry from a sentence: only with AI turned on, names only, and stopped at the month's limit before Claude is asked", async () => {
  const t = convexTest({ schema, modules });
  const userId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email: "a@example.com" });
    const food = await ctx.db.insert("categories", { userId, type: "expense", name: "Food", order: 1 });
    const hdfc = await ctx.db.insert("accounts", { userId, kind: "card", name: "HDFC Card", bankName: "HDFC", last4: "4321", initialBalance: 987654, includeInTotals: true, hidden: false, order: 1, transferAsExpense: false });
    await ctx.db.insert("transactions", { userId, type: "expense", date: "2026-11-20", accountId: hdfc, categoryId: food, amount: 123456, note: "Swiggy", description: "Dinner for two", tags: [], photoIds: [] });
    return userId;
  });
  await agreed(t, userId);
  const asUser = t.withIdentity({ subject: `${userId}|session` });
  const fill = (sentence = "450 swiggy dinner hdfc yesterday") => asUser.action(api.ai.quickEntry, { sentence, today: "2026-11-25" });
  // not turned on by the superadmin: refused before anything is counted or sent
  await expect(fill()).rejects.toThrow("turned on for your account");
  expect(await t.run((ctx) => ctx.db.query("aiDaily").collect())).toEqual([]);

  // what would go to Claude: the person's names and the note, and no amount, balance, date or description from the ledger
  const prep = await t.query(internal.ai.prepareQuick, { userId });
  expect(JSON.parse(prep.names)).toEqual({
    currency: "", currencies: [], expense: [{ id: "c1", name: "Food" }], income: [],
    methods: [{ id: "m1", name: "HDFC Card", kind: "card", bank: "HDFC", last4: "4321" }], notes: [["Swiggy", "c1"]],
  });
  for (const secret of ["123456", "987654", "2026-11-20", "Dinner for two"]) expect(prep.names).not.toContain(secret);

  await t.run((ctx) => ctx.db.patch(userId, { aiEnabled: true }));
  // a sentence too long to be one entry is refused, and no key means no call
  await expect(fill("x".repeat(QUICK_MAX_SENTENCE + 1))).rejects.toThrow("one short sentence");
  await expect(fill()).rejects.toThrow("set up");
  // the month used up: refused before Claude is asked (the key is made up, so a call would fail differently)
  await t.run((ctx) => ctx.db.insert("aiDaily", { userId, day: dayAt(Date.now(), 330), feature: "quick", calls: QUICK_MONTHLY_CAP, inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costUsd: 0 }));
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  try {
    await expect(fill()).rejects.toThrow("starts again next month");
  } finally {
    vi.unstubAllEnvs();
  }
  expect((await t.run((ctx) => ctx.db.query("aiDaily").collect())).map((r) => r.calls)).toEqual([QUICK_MONTHLY_CAP]);
});

test("a tidy-up run is counted before Claude is asked: three a day, and none within a month of one that worked", async () => {
  const t = convexTest({ schema, modules });
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com" }));
  const claim = () => t.mutation(internal.ai.claim, { userId });
  expect(await Promise.all([claim(), claim(), claim(), claim()])).toEqual(["ok", "ok", "ok", "tooMany"]);
  // attempts alone are not a run: the screen still shows "never ran"
  expect(await t.withIdentity({ subject: `${userId}|session` }).query(api.ai.status, {})).toBeNull();

  await t.mutation(internal.ai.record, { userId, lastRunAt: Date.now(), summaryHash: "h", result: [] });
  expect(await claim()).toBe("ran");
});

test("AI is off for everyone but the superadmin until the superadmin turns it on for them", async () => {
  const t = convexTest({ schema, modules });
  const [admin, userId] = await t.run(async (ctx) => {
    const ids = [await ctx.db.insert("users", { email: SUPERADMIN_EMAIL }), await ctx.db.insert("users", { email: "a@example.com" })] as const;
    // both asked for photo reading in Preferences
    for (const userId of ids) await ctx.db.insert("settings", {
      userId, receiptAiEnabled: true, onboarded: true, mainCurrency: "USD", symbol: "$", symbolPosition: "before", decimals: 2, monthStartDay: 1, weekStartDay: 0,
      carryOver: false, startScreen: "daily", theme: "system", accent: "neutral", colorSet: "A", subcategoryEnabled: true, autocompleteEnabled: true,
      timeInputEnabled: false, repeatDisplay: "onDate", cardExpenseDisplay: "atTime", lockAfter: "always",
    } as never);
    return ids;
  });
  await agreed(t, admin, userId);
  const asAdmin = t.withIdentity({ subject: `${admin}|s` });
  const asUser = t.withIdentity({ subject: `${userId}|s` });
  const read = (as: typeof asUser) => as.action(api.ai.readReceipt, { image: new Uint8Array([1, 2, 3]).buffer, mediaType: "image/webp", type: "expense", today: "2026-11-25" });
  const allowed = async (as: typeof asUser) => (await as.query(api.sync.me, {}))?.user?.ai;

  expect(await allowed(asUser)).toBe(false);
  await expect(read(asUser)).rejects.toThrow("turned off");
  await expect(asUser.action(api.ai.suggestCategoryCleanup, { includeNotes: false, today: "2026-11-25" })).rejects.toThrow("turned on for your account");
  // the superadmin gets past the switch (no key in tests, so it stops at the next check)
  expect(await allowed(asAdmin)).toBe(true);
  await expect(read(asAdmin)).rejects.toThrow("set up");

  // nobody else can flip it, themselves included
  await expect(asUser.mutation(api.admin.setAi, { userIds: [userId], on: true })).rejects.toThrow(/Not allowed/);
  await asAdmin.mutation(api.admin.setAi, { userIds: [userId], on: true });
  expect(await allowed(asUser)).toBe(true);
  await expect(read(asUser)).rejects.toThrow("set up");
  await asAdmin.mutation(api.admin.open, {});
  expect((await asAdmin.query(api.admin.overview, { from: "2026-11-01", to: "2026-11-30" })).users.find((u) => u.id === userId)?.ai).toBe(true);

  await asAdmin.mutation(api.admin.setAi, { userIds: [userId], on: false });
  await expect(read(asUser)).rejects.toThrow("turned off");
});

test("statement suggestions: only for someone AI is turned on for, a capped number of rows, each call counted first", async () => {
  const t = convexTest({ schema, modules });
  const [admin, userId] = await t.run(async (ctx) => [await ctx.db.insert("users", { email: SUPERADMIN_EMAIL }), await ctx.db.insert("users", { email: "a@example.com" })] as const);
  await agreed(t, admin, userId);
  const asAdmin = t.withIdentity({ subject: `${admin}|s` });
  const asUser = t.withIdentity({ subject: `${userId}|s` });
  const lines = [{ text: "UPI-SWIGGY-8812", kind: "out" as const }];
  await expect(t.action(api.ai.suggestImport, { lines })).rejects.toThrow("Sign in");
  // not turned on: refused before anything is counted or sent
  await expect(asUser.action(api.ai.suggestImport, { lines })).rejects.toThrow("turned on for your account");
  // more rows than one file may ask about, or none, even for someone who may
  await expect(asAdmin.action(api.ai.suggestImport, { lines: Array.from({ length: STATEMENT_MAX_LINES + 1 }, () => lines[0]) })).rejects.toThrow("up to");
  await expect(asAdmin.action(api.ai.suggestImport, { lines: [] })).rejects.toThrow("up to");
  // turned on gets past the switch (no key in tests, so it stops at the next check, still uncounted)
  await asAdmin.mutation(api.admin.setAi, { userIds: [userId], on: true });
  await expect(asUser.action(api.ai.suggestImport, { lines })).rejects.toThrow("set up");
  expect(await t.run((ctx) => ctx.db.query("aiDaily").collect())).toEqual([]);

  // every batch is a call, counted against the month before it is made
  const claim = () => t.mutation(internal.usage.claimAi, { userId, feature: "statement", cap: 2 });
  expect(await Promise.all([claim(), claim(), claim()])).toEqual([true, true, false]);
  await t.mutation(internal.usage.recordAi, { userId, feature: "statement", model: STATEMENT_MODEL, tokens: { input: 900, output: 700, cacheWrite: 0, cacheRead: 2500 }, counted: true });
  expect(await t.run((ctx) => ctx.db.query("aiDaily").collect())).toMatchObject([{ feature: "statement", calls: 2, inputTokens: 900, cacheReadTokens: 2500 }]);
});

test("a file's layout is worked out by AI only for someone AI is turned on for", async () => {
  const t = convexTest({ schema, modules });
  const [admin, userId] = await t.run(async (ctx) => [await ctx.db.insert("users", { email: SUPERADMIN_EMAIL }), await ctx.db.insert("users", { email: "a@example.com" })] as const);
  await agreed(t, admin, userId);
  const file = { header: ["Buchungstag", "Verwendungszweck", "Betrag"], rows: [["01.10.2026", "REWE SAGT DANKE", "-45,90"]], card: false };
  await expect(t.action(api.ai.readLayout, file)).rejects.toThrow("Sign in");
  await expect(t.withIdentity({ subject: `${userId}|s` }).action(api.ai.readLayout, file)).rejects.toThrow("turned on for your account");
  // the superadmin gets past the switch (no key in tests, so it stops at the next check)
  await expect(t.withIdentity({ subject: `${admin}|s` }).action(api.ai.readLayout, file)).rejects.toThrow("set up");
  // nothing was counted or sent
  expect(await t.run((ctx) => ctx.db.query("aiDaily").collect())).toEqual([]);
});

test("bill splitting: only with AI allowed and photo reading turned on, and no more than the month's bills", async () => {
  const t = convexTest({ schema, modules });
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com" }));
  await agreed(t, userId);
  const asUser = t.withIdentity({ subject: `${userId}|s` });
  const read = (over: object = {}) => asUser.action(api.ai.readBill, { image: new Uint8Array([1, 2, 3]).buffer, mediaType: "image/webp", amount: 110000, ...over });
  const calls = () => t.run(async (ctx) => (await ctx.db.query("aiDaily").collect()).reduce((n, r) => n + r.calls, 0));

  await expect(t.action(api.ai.readBill, { image: new Uint8Array([1]).buffer, mediaType: "image/webp", amount: 110000 })).rejects.toThrow("Sign in");
  // the superadmin turned AI on for them, but they never asked for photos to be read
  await t.run((ctx) => ctx.db.patch(userId, { aiEnabled: true }));
  await expect(read()).rejects.toThrow("turned off");
  // they asked, and the superadmin has since turned AI off for them
  const settingsId = await t.run((ctx) => ctx.db.insert("settings", {
    userId, receiptAiEnabled: true, onboarded: true, mainCurrency: "INR", symbol: "₹", symbolPosition: "before", decimals: 2, monthStartDay: 1, weekStartDay: 0,
    carryOver: false, startScreen: "daily", theme: "system", accent: "neutral", colorSet: "A", subcategoryEnabled: true, autocompleteEnabled: true,
    timeInputEnabled: false, repeatDisplay: "onDate", cardExpenseDisplay: "atTime", lockAfter: "always",
  } as never));
  await t.run((ctx) => ctx.db.patch(userId, { aiEnabled: false }));
  await expect(read()).rejects.toThrow("turned off");
  await t.run((ctx) => ctx.db.patch(userId, { aiEnabled: true }));
  // an empty photo, or no amount to check the bill against, is refused whoever asks
  await expect(read({ image: new ArrayBuffer(0) })).rejects.toThrow("can't be read");
  await expect(read({ amount: 0 })).rejects.toThrow("can't be read");
  // both switches on, no key in tests: it stops before anything is counted or sent
  await expect(read()).rejects.toThrow("set up");
  expect(await calls()).toBe(0);

  // with a key, a month that is used up refuses before Claude is asked, and counts nothing more
  for (let i = 0; i < SPLIT_MONTHLY_CAP; i++) expect(await t.mutation(internal.usage.claimAi, { userId, feature: "split", cap: SPLIT_MONTHLY_CAP })).toBe(true);
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  try {
    await expect(read()).rejects.toThrow(`${SPLIT_MONTHLY_CAP} bills this month`);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(await calls()).toBe(SPLIT_MONTHLY_CAP);
  // bills do not use up the month's photos
  expect(await t.mutation(internal.usage.claimAi, { userId, feature: "receipt", cap: 1 })).toBe(true);
  await t.run((ctx) => ctx.db.patch(settingsId, { receiptAiEnabled: false }));
  await expect(read()).rejects.toThrow("turned off");
});
