/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Op } from "../shared/ops";

const modules = import.meta.glob("./**/*.ts");
const userTables = (Object.keys(schema.tables) as (keyof typeof schema.tables)[]).filter((t) => "userId" in (schema.tables[t].validator as { fields?: object }).fields!);

test("deleting an account removes every document, file and sign-in of that user, and nothing of anyone else's", async () => {
  vi.useFakeTimers();
  const t = convexTest({ schema, modules, transactionLimits: true });
  const makeUser = async (email: string, entries: number) => {
    const userId = await t.run((ctx) => ctx.db.insert("users", { email }));
    const as = t.withIdentity({ subject: `${userId}|s` });
    const op = (kind: Op["kind"], args: unknown): Op => ({ id: `${email}-${kind}-${Math.random()}`, kind, args, at: 1 });
    await as.mutation(api.sync.apply, { ops: [op("settings.completeOnboarding", { currency: "USD" })] });
    const [account] = (await as.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[];
    const photo = await t.run((ctx) => ctx.storage.store(new Blob(["jpg"])));
    await as.mutation(api.files.claim, { storageId: photo });
    await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 1e9 });
      await ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: Date.now() + 1e9 });
      await ctx.db.insert("authAccounts", { userId, provider: "google", providerAccountId: email });
      for (let i = 0; i < entries; i++) await ctx.db.insert("transactions", { userId, type: "expense", date: "2026-01-01", accountId: account._id, amount: 1, note: "", tags: [], photoIds: i === 0 ? [photo] : [] });
      await ctx.db.insert("notes", { userId, date: "2026-01-01", text: "x", color: "#000" });
      await ctx.db.insert("gmailConnections", { userId, email, refreshTokenEnc: "x", iv: "y", status: "ok", lookbackDays: 30, senders: [], scanPurchases: false, accountMap: {}, aiMonth: "2026-10", aiCalls: 0, log: [] });
      await ctx.db.insert("gmailMemory", { userId, merchantMap: { swiggy: { note: "Swiggy" } } });
      await ctx.db.insert("drafts", {
        userId, source: "gmail", messageId: "m", extraMessageIds: [], threadId: "t", receivedAt: 1, from: "a@b", subject: "s",
        proposal: { type: "expense", date: "2026-01-01", amount: 1, note: "" }, confidence: "high", how: "rule", status: "open",
      });
      await ctx.db.insert("aiConsents", { userId, version: "1", agreedAt: 1 });
      await ctx.db.insert("aiUsage", { userId, lastRunAt: 1, summaryHash: "h", result: [] });
      await ctx.db.insert("recapInsights", { userId, key: "2026-01", hash: "h", at: 1, insights: ["x"], budgets: [] });
    });
    return { userId, as, photo };
  };
  const me = await makeUser("me@x", 1_200);
  const other = await makeUser("other@x", 3);

  // an entry of mine holding someone else's photo (a backup restored from their account)
  await t.run(async (ctx) => {
    const mine = await ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", me.userId)).first();
    await ctx.db.patch(mine!._id, { photoIds: [other.photo] });
  });

  await me.as.mutation(api.account.deleteMyAccount, { confirm: "DELETE" });
  // a device still holding the old token cannot write while the purge runs
  await expect(me.as.mutation(api.sync.apply, { ops: [{ id: "late", kind: "notes.upsert", args: { date: "2026-01-02", text: "late", color: "#000" }, at: 1 }] })).rejects.toThrow(/Not signed in/);
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  const left = await t.run(async (ctx) => {
    const count = async (userId: Id<"users">) => {
      const n: Record<string, number> = {};
      // every table that holds a userId, so a table added later cannot be forgotten
      for (const table of userTables) {
        const rows = (await ctx.db.query(table).collect()) as { userId?: Id<"users"> }[];
        n[table] = rows.filter((r) => r.userId === userId).length;
      }
      return n;
    };
    return {
      mine: await count(me.userId), theirs: await count(other.userId),
      user: await ctx.db.get(me.userId), refreshTokens: (await ctx.db.query("authRefreshTokens").collect()).length,
      authAccounts: (await ctx.db.query("authAccounts").collect()).map((a) => a.providerAccountId),
      myPhoto: await ctx.storage.getUrl(me.photo), theirPhoto: await ctx.storage.getUrl(other.photo),
    };
  });
  expect(userTables).toContain("aiUsage");
  expect(Object.entries(left.mine).filter(([, n]) => n > 0)).toEqual([]);
  expect(left.user).toBeNull();
  expect(left.myPhoto).toBeNull();
  expect(left.theirs.transactions).toBe(3);
  expect(left.theirs.accounts).toBeGreaterThan(0);
  expect(left.theirPhoto).toBeTruthy();
  expect(left.authAccounts).toEqual(["other@x"]);
  expect(left.refreshTokens).toBe(1);
  vi.useRealTimers();
}, 120_000);

test("deleting an account asks PostHog to delete its data too, twice, and tries again when it does not answer", async () => {
  vi.useFakeTimers();
  process.env.POSTHOG_PERSONAL_API_KEY = "phx_test";
  process.env.POSTHOG_PROJECT_ID = "42";
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("network")).mockImplementation(async () => new Response("{}", { status: 202 }));
  vi.stubGlobal("fetch", fetch);
  try {
    const t = convexTest({ schema, modules });
    const userId = await t.run((ctx) => ctx.db.insert("users", { email: "gone@x" }));
    await t.withIdentity({ subject: `${userId}|s` }).mutation(api.account.deleteMyAccount, { confirm: "DELETE" });
    expect(fetch).not.toHaveBeenCalled();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // one that failed, its second try, and the later pass
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [, init] of fetch.mock.calls) expect(JSON.parse(init.body).distinct_ids).toEqual([userId]);
  } finally {
    vi.unstubAllGlobals();
    delete process.env.POSTHOG_PERSONAL_API_KEY;
    delete process.env.POSTHOG_PROJECT_ID;
    vi.useRealTimers();
  }
});
