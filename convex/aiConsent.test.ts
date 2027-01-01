/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { AI_CONSENT_VERSION } from "../shared/aiConsent";
import { SUPERADMIN_EMAIL } from "../shared/admin";

const modules = import.meta.glob("./**/*.ts");
// Claude is never called from tests. Whatever reaches this mock would have left for Anthropic.
const claude = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: claude }; } }));
beforeEach(() => {
  claude.mockReset();
  claude.mockRejectedValue(new Error("reached Claude"));
  vi.stubEnv("ANTHROPIC_API_KEY", "not-a-key");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const OFF = "turned on for your account";
const TODAY = "2026-11-25";

/** Someone with a ledger and photo reading on, and the superadmin. Neither half of AI is given yet. */
async function setup() {
  const t = convexTest({ schema, modules });
  const person = async (email: string) => {
    const userId = await t.run((ctx) => ctx.db.insert("users", { email }));
    const as = t.withIdentity({ subject: `${userId}|s` });
    await as.mutation(api.sync.apply, { ops: [{ id: `op-${email}`, kind: "settings.completeOnboarding", args: { currency: "INR" }, at: 1 }] });
    await t.run(async (ctx) => {
      const s = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
      await ctx.db.patch(s!._id, { receiptAiEnabled: true });
    });
    return { userId, as };
  };
  const me = await person("a@example.com"), admin = await person(SUPERADMIN_EMAIL);
  const account = ((await me.as.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[])[0];
  const food = ((await me.as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[]).find((c) => c.name === "Food")!;
  await t.run(async (ctx) => {
    for (let d = 1; d <= 9; d++) await ctx.db.insert("transactions", { userId: me.userId, type: "expense", date: `2026-10-0${d}`, accountId: account._id, categoryId: food._id, amount: 10_000 * d, note: "Lunch", tags: [], photoIds: [] });
  });
  const image = new Uint8Array([1, 2, 3]).buffer;
  /** Every public function that can end at Claude. */
  const features = {
    tidy: () => me.as.action(api.ai.suggestCategoryCleanup, { includeNotes: false, today: TODAY }),
    receipt: () => me.as.action(api.ai.readReceipt, { image, mediaType: "image/webp", type: "expense", today: TODAY }),
    search: () => me.as.action(api.ai.askMoney, { question: "food last month", today: TODAY }),
    quick: () => me.as.action(api.ai.quickEntry, { sentence: "450 swiggy dinner", today: TODAY }),
    budget: () => me.as.action(api.ai.suggestBudgetLeaveOut, {}),
    statement: () => me.as.action(api.ai.suggestImport, { lines: [{ text: "UPI-SWIGGY", kind: "out" }] }),
    layout: () => me.as.action(api.ai.readLayout, { header: ["A", "B"], rows: [["01.10.2026", "-45,90"]], card: false }),
    split: () => me.as.action(api.ai.readBill, { image, mediaType: "image/webp", amount: 110000 }),
    recap: () => me.as.action(api.recapAi.ask, { key: "2026-10" }),
  };
  const enable = (on: boolean) => admin.as.mutation(api.admin.setAi, { userIds: [me.userId], on });
  const agree = () => me.as.mutation(api.aiConsent.agree, { version: AI_CONSENT_VERSION });
  const withdraw = () => me.as.mutation(api.aiConsent.withdraw, {});
  const profile = async () => (await me.as.query(api.sync.me, {}))!.user!;
  const rows = () => t.run((ctx) => ctx.db.query("aiConsents").collect());
  return { t, me, admin, features, enable, agree, withdraw, profile, rows, account, food };
}

test("AI needs both halves: with either one missing, no feature sends anything or counts a call", async () => {
  const { t, features, enable, agree, withdraw, profile } = await setup();
  const refusedAll = async () => {
    for (const [name, run] of Object.entries(features)) await expect(run(), name).rejects.toThrow(/turned on for your account|is turned off/);
    expect(claude).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.query("aiDaily").collect())).toEqual([]);
  };
  expect(await profile()).toMatchObject({ ai: false, aiEnabled: false });
  await refusedAll();
  // the person agreed, the superadmin has not enabled it
  await agree();
  expect(await profile()).toMatchObject({ ai: false, aiEnabled: false, aiAgreedAt: expect.any(Number) });
  await refusedAll();
  // the superadmin enabled it, the person took their agreement back
  await enable(true);
  await withdraw();
  expect(await profile()).toMatchObject({ ai: false, aiEnabled: true });
  expect((await profile()).aiAgreedAt).toBeUndefined();
  await refusedAll();

  // both: the same calls now get as far as Claude
  await agree();
  expect(await profile()).toMatchObject({ ai: true });
  for (const [name, run] of Object.entries(features)) if (name !== "tidy") await expect(run(), name).rejects.not.toThrow(/turned on for your account|is turned off/); // (tidy wants more history than this ledger has)
  expect(claude.mock.calls.length).toBeGreaterThanOrEqual(8);

  // the superadmin has the last word
  claude.mockClear();
  await enable(false);
  for (const [name, run] of Object.entries(features)) await expect(run(), name).rejects.toThrow(/turned on for your account|is turned off/);
  expect(claude).not.toHaveBeenCalled();
});

test("nobody can agree for someone else: not the superadmin's switch, not another account, not someone signed out", async () => {
  const { t, me, admin, enable, rows, profile } = await setup();
  await enable(true);
  expect(await rows()).toEqual([]);
  expect((await profile()).ai).toBe(false);
  // the superadmin's own yes is theirs alone, and they need one too
  expect((await admin.as.query(api.sync.me, {}))!.user).toMatchObject({ ai: false, aiEnabled: true });
  await admin.as.mutation(api.aiConsent.agree, { version: AI_CONSENT_VERSION });
  expect((await admin.as.query(api.sync.me, {}))!.user!.ai).toBe(true);
  expect((await profile()).ai).toBe(false);
  await expect(t.mutation(api.aiConsent.agree, { version: AI_CONSENT_VERSION })).rejects.toThrow("Not signed in");
  await expect(t.mutation(api.aiConsent.withdraw, {})).rejects.toThrow("Not signed in");
  // there is no way to name another person
  await expect(me.as.mutation(api.aiConsent.agree, { version: AI_CONSENT_VERSION, userId: admin.userId } as never)).rejects.toThrow();
  // the dashboard shows who has agreed
  await admin.as.mutation(api.admin.open, {});
  const users = (await admin.as.query(api.admin.overview, { from: "2026-11-01", to: "2026-11-30" })).users;
  expect(users.find((u) => u.id === me.userId)).toMatchObject({ ai: true, aiAgreed: false });
  expect(users.find((u) => u.id === admin.userId)).toMatchObject({ aiAgreed: true });
});

test("each yes and no is kept with its date and version, and a yes to an older text does not count", async () => {
  const { t, me, enable, agree, withdraw, rows, profile, features } = await setup();
  await enable(true);
  await expect(me.as.mutation(api.aiConsent.agree, { version: "2020-01-01" })).rejects.toThrow("Reload");
  expect(await rows()).toEqual([]);
  await agree();
  await agree();
  await withdraw();
  await withdraw();
  await agree();
  expect(await rows()).toMatchObject([
    { version: AI_CONSENT_VERSION, agreedAt: expect.any(Number), withdrawnAt: expect.any(Number) },
    { version: AI_CONSENT_VERSION, agreedAt: expect.any(Number) },
  ]);
  // the text has changed since they agreed
  await t.run(async (ctx) => { for (const r of await ctx.db.query("aiConsents").collect()) await ctx.db.patch(r._id, { version: "2020-01-01" }); });
  expect((await profile()).ai).toBe(false);
  await expect(features.search()).rejects.toThrow(OFF);
  await agree();
  expect((await profile()).ai).toBe(true);
  // the old yes was closed when the new one was given
  expect((await rows()).filter((r) => !r.withdrawnAt)).toHaveLength(1);
});

test("taking it back stops a question already being answered", async () => {
  const { features, enable, agree, withdraw } = await setup();
  await enable(true);
  await agree();
  claude.mockReset();
  claude.mockImplementationOnce(async () => {
    await withdraw();
    return { model: "claude-haiku-5-5", stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "tool_use", id: "tu1", name: "find_entries", input: { words: [], from: null, to: null, type: null, categories: [], accounts: [], tag: null, min: null, max: null, currency: null, sipOnly: false } }] };
  });
  await expect(features.search()).rejects.toThrow(OFF);
  // the entries it asked for were never sent
  expect(claude).toHaveBeenCalledTimes(1);
});

test("work on the server with nobody watching keeps to it too: Gmail checks, also part way through, and UnFuel", async () => {
  const { t, me, enable, agree, withdraw, account, food } = await setup();
  process.env.GMAIL_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.CONVEX_SITE_URL = "https://deployment.convex.site";
  vi.stubEnv("AUTH_GOOGLE_ID", "id");
  vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
  const { encryptText } = await import("./lib/gmailCrypto");
  const { enc, iv } = await encryptText("1//grant");
  // mail about money that no rule can read, more than one batch of it
  const mail = (id: string) => ({ id, threadId: id, internalDate: String(Date.now() - 60_000), payload: { mimeType: "text/plain", headers: [{ name: "From", value: "Odd Shop <pay@oddshop.example>" }, { name: "Subject", value: "Payment received" }], body: { data: btoa("You paid Rs. 450.00 to Odd Shop, thank you") } } });
  let batch = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    if (u.host === "oauth2.googleapis.com") return Response.json({ access_token: "at" });
    if (u.pathname.endsWith("/messages")) return Response.json({ messages: Array.from({ length: 12 }, (_, i) => ({ id: `m${batch}-${i}` })) });
    return Response.json(mail(u.pathname.split("/").pop()!));
  });
  await t.run((ctx) => ctx.db.insert("gmailConnections", { userId: me.userId, email: "me@gmail.com", refreshTokenEnc: enc, iv, status: "ok", lookbackDays: 30, senders: ["oddshop.example"], scanPurchases: false, accountMap: {}, aiMonth: "2026-09", aiCalls: 0, log: [] }));
  const check = async () => { batch++; return t.action(internal.gmail.syncUser, { userId: me.userId }); };
  const lastNote = () => t.run(async (ctx) => (await ctx.db.query("gmailConnections").first())!.log[0].note);

  await enable(true);
  expect((await check()).error).toBeUndefined();
  expect(claude).not.toHaveBeenCalled();
  expect(await lastNote()).toContain("AI reading is off");

  await agree();
  claude.mockImplementationOnce(async () => {
    await withdraw();
    return { model: "claude-haiku-5-5", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: "{\"results\":[]}" }] };
  });
  expect((await check()).error).toBeUndefined();
  // the first batch went while they still agreed; the second did not
  expect(claude).toHaveBeenCalledTimes(1);
  expect(await lastNote()).toContain("turned off during this check");

  const { url } = await me.as.action(api.unFuel.createLink, { accountId: account._id, categoryId: food._id });
  const post = () => t.fetch(new URL(url).pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: 1, source: "unfuel", ref: "s1", kind: "upkeep", amount: "500.00", currency: "INR", date: "2026-10-20", time: "18:04", note: "Service", description: "Oil" }) });
  expect((await post()).status).toBe(200);
  expect(claude).toHaveBeenCalledTimes(1);
});

test("nothing reaches Claude except through lib/claude.ts, which checks first", () => {
  const sources = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./_generated/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const users = Object.entries(sources).filter(([, s]) => /^import (?!type ).*@anthropic-ai\/sdk|import\(["']@anthropic|api\.anthropic\.com/m.test(s)).map(([f]) => f);
  expect(users).toEqual(["./lib/claude.ts"]);
  const gate = sources["./lib/claude.ts"];
  expect(gate.indexOf("internal.ai.allowed")).toBeLessThan(gate.indexOf("messages.create"));
});
