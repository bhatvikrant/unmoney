/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { decryptText, encryptText, sign, verify } from "./lib/gmailCrypto";
import { parseMail } from "../shared/gmail/rules";
import { noteOf } from "../shared/gmail/resolve";
import { merchantKey } from "../shared/gmail/learn";
import { patchSynced } from "./lib/changes";

const modules = import.meta.glob("./**/*.ts");

beforeAll(() => {
  // 32 zero bytes, base64: fine for tests, never for a deployment
  process.env.GMAIL_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.SITE_URL = "https://app.test";
  process.env.CONVEX_SITE_URL = "https://deployment.convex.site";
});

afterEach(() => { vi.useRealTimers(); });

type Listing = { messages?: { id: string }[]; nextPageToken?: string };
/**
 * Google as a check sees it: a token for the stored grant, then the mailbox's pages and its mails
 * (each a one-line note that is not about money). `calls` records every request's host and path.
 */
function fakeGoogle(list: (url: URL) => Listing | Promise<Listing>, receivedAt = 1, mail = { from: "Someone <hi@example.com>", subject: "Hello", text: "See you tomorrow" }) {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    calls.push(u.host + u.pathname + u.search);
    if (u.host === "oauth2.googleapis.com") return Response.json({ access_token: "at" });
    if (u.pathname.endsWith("/messages")) return Response.json(await list(u));
    const id = u.pathname.split("/").pop()!;
    return Response.json({ id, threadId: "t", internalDate: String(receivedAt), payload: { mimeType: "text/plain", headers: [{ name: "From", value: mail.from }, { name: "Subject", value: mail.subject }], body: { data: btoa(mail.text) } } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

async function setup() {
  const t = convexTest({ schema, modules });
  const userId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com" }));
  const as = t.withIdentity({ subject: `${userId}|session` });
  await as.mutation(api.sync.apply, { ops: [{ id: "op1", kind: "settings.completeOnboarding", args: { currency: "INR" }, at: 1 }] });
  const accounts = (await as.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[];
  const connect = (extra: Partial<Doc<"gmailConnections">> = {}) => t.run((ctx) => ctx.db.insert("gmailConnections", {
    userId, email: "me@gmail.com", refreshTokenEnc: "enc", iv: "iv", status: "ok", lookbackDays: 30, senders: ["hdfcbank.net"], scanPurchases: true, accountMap: {},
    aiMonth: "2026-09", aiCalls: 5, log: [], ...extra,
  }));
  const insert = (messageId: string, extra: Record<string, unknown> = {}) => ({
    source: "gmail" as const, messageId, extraMessageIds: [], threadId: "t", receivedAt: Date.parse("2026-10-18T10:00:00Z"), from: "HDFC <alerts@hdfcbank.net>", subject: "Alert",
    proposal: { type: "expense" as const, date: "2026-10-18", amount: 48500, note: "Swiggy", accountId: accounts[0]._id }, confidence: "high" as const, how: "rule" as const, ...extra,
  });
  return { t, as, userId, accounts, connect, insert };
}

test("tokens round-trip through the cipher and signatures only verify untouched", async () => {
  const { enc, iv } = await encryptText("1//refresh-token");
  expect(enc).not.toContain("refresh");
  expect(await decryptText(enc, iv)).toBe("1//refresh-token");
  const sig = await sign("user.30.123");
  expect(await verify("user.30.123", sig)).toBe(true);
  expect(await verify("user.90.123", sig)).toBe(false);
  expect(await verify("user.30.123", sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A"))).toBe(false);
});

test("a check's drafts are written once each, folds reach open drafts, and the connection keeps the books", async () => {
  const { t, userId, accounts, connect, insert } = await setup();
  const cid = await connect();
  const at = Date.parse("2026-10-20T10:00:00Z");
  const write = (inserts: ReturnType<typeof insert>[], extra: Partial<{ updates: { id: Id<"drafts">; extraMessageIds: string[]; note?: string }[]; aiCalls: number; note: string }> = {}) =>
    t.mutation(internal.gmail.writeSync, { userId, startedAt: at, inserts, updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 12, ...extra });
  await write([insert("m1"), insert("m2", { matchedTransactionId: undefined })], { aiCalls: 2 });
  let drafts = await t.run((ctx) => ctx.db.query("drafts").collect());
  expect(drafts.map((d) => [d.messageId, d.status])).toEqual([["m1", "open"], ["m2", "open"]]);
  // the same mail again (an overlapping window) is not a second draft; a receipt folds into the alert
  await write([insert("m1"), insert("m3")], { updates: [{ id: drafts[0]._id, extraMessageIds: ["r1"], note: "Zomato" }], aiCalls: 1, note: "monthly AI limit reached" });
  drafts = await t.run((ctx) => ctx.db.query("drafts").collect());
  expect(drafts.map((d) => d.messageId)).toEqual(["m1", "m2", "m3"]);
  expect(drafts[0].extraMessageIds).toEqual(["r1"]);
  expect(drafts[0].proposal.note).toBe("Zomato");
  const c = (await t.run((ctx) => ctx.db.get(cid)))!;
  // a new month starts the AI count over: 2 then +1
  expect([c.aiMonth, c.aiCalls]).toEqual(["2026-10", 3]);
  expect(c.lastSyncAt).toBe(at);
  expect(c.syncedUpTo).toBe(at);
  expect(c.log.map((l) => [l.scanned, l.found, l.note])).toEqual([[12, 1, "monthly AI limit reached"], [12, 2, undefined]]);
  // what the user picked is learned
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: at, inserts: [], updates: [], matches: [], learned: { "hdfcbank.net|4521": accounts[0]._id }, aiCalls: 0, scanned: 0 });
  expect((await t.run((ctx) => ctx.db.get(cid)))!.accountMap).toEqual({ "hdfcbank.net|4521": accounts[0]._id });
});

test("a receipt folded into a draft stays seen once that draft is handled", async () => {
  const { t, userId, connect, insert } = await setup();
  await connect();
  const at = Date.parse("2026-10-20T10:00:00Z");
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: at, inserts: [insert("alert", { extraMessageIds: ["receipt"] })], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 2 });
  const seen = () => t.query(internal.gmail.seenMessageIds, { userId, ids: ["alert", "receipt", "new"] });
  expect(await seen()).toEqual(["alert", "receipt"]);
  for (const status of ["accepted", "dismissed"] as const) {
    await t.run(async (ctx) => { for (const d of await ctx.db.query("drafts").collect()) await ctx.db.patch(d._id, { status }); });
    expect(await seen()).toEqual(["alert", "receipt"]);
  }
});

test("mail that made no draft is not read again, and mail the AI skipped holds the window back", async () => {
  const { t, userId, connect } = await setup();
  const cid = await connect();
  const at = Date.parse("2026-10-20T10:00:00Z");
  const hour = 60 * 60 * 1000;
  const write = (startedAt: number, processed: { id: string; receivedAt: number }[], syncedUpTo?: number) =>
    t.mutation(internal.gmail.writeSync, { userId, startedAt, inserts: [], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 0, processed, syncedUpTo });
  // "shipped" was not a payment; a mail the AI could not get to (the cap) arrived 35 days ago, so the
  // check holds syncedUpTo where the next window (it starts 30 days before) still reaches it
  const held = at - 35 * 24 * hour + 30 * 24 * hour;
  await write(at, [{ id: "shipped", receivedAt: at - hour }], held);
  let c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect(c.syncedUpTo).toBe(held);
  expect(await t.query(internal.gmail.seenMessageIds, { userId, ids: ["shipped", "other"] })).toEqual(["shipped"]);
  // kept as a small gmailSeen row, not on the connection, until no window can reach it any more
  await write(at + 31 * 24 * hour, []);
  c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.syncedUpTo, c.processed]).toEqual([at + 31 * 24 * hour, undefined]);
  await write(at + 181 * 24 * hour, []);
  expect(await t.query(internal.gmail.seenMessageIds, { userId, ids: ["shipped"] })).toEqual([]);
});

test("a check matches open drafts to entries typed in since, but never undoes \"no, it's new\"", async () => {
  const { t, userId, accounts, connect, insert } = await setup();
  await connect();
  const typed = (extra: Partial<Doc<"transactions">> = {}) => t.run((ctx) => ctx.db.insert("transactions", { userId, type: "expense", date: "2026-10-18", accountId: accounts[0]._id, amount: 48500, note: "Swiggy", tags: [], photoIds: [], ...extra }));
  const write = (matches: { id: Id<"drafts">; transactionId: Id<"transactions"> }[], inserts: ReturnType<typeof insert>[] = []) =>
    t.mutation(internal.gmail.writeSync, { userId, startedAt: 5, inserts, updates: [], matches, learned: {}, aiCalls: 0, scanned: 0 });
  await write([], [insert("m1"), insert("m2"), insert("m3"), insert("m4")]);
  const [m1, m2, m3, m4] = await t.run((ctx) => ctx.db.query("drafts").collect());
  const tx = await typed();
  const fromMail = await typed({ source: { app: "gmail", messageId: "x" } });
  // while the check ran: m2 was kept as new, m3 was saved
  await t.run(async (ctx) => {
    await ctx.db.patch(m2._id, { keptNew: true });
    await ctx.db.patch(m3._id, { status: "accepted" });
  });
  await write([{ id: m1._id, transactionId: tx }, { id: m2._id, transactionId: tx }, { id: m3._id, transactionId: tx }, { id: m4._id, transactionId: fromMail }]);
  const after = await t.run((ctx) => ctx.db.query("drafts").collect());
  expect(after.map((d) => [d.messageId, d.matchedTransactionId])).toEqual([["m1", tx], ["m2", undefined], ["m3", undefined], ["m4", undefined]]);
});

test("failures are logged; three in a row pause the connection, a dead grant asks to reconnect", async () => {
  const { t, userId, connect } = await setup();
  const cid = await connect();
  const fail = (n: number, reauth = false) => t.mutation(internal.gmail.failSync, { userId, startedAt: n, error: `boom ${n}`, reauth });
  await fail(1);
  await fail(2);
  expect((await t.run((ctx) => ctx.db.get(cid)))!.status).toBe("ok");
  await fail(3);
  const c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.status, c.lastError, c.log.length]).toEqual(["paused", "boom 3", 3]);
  await t.run((ctx) => ctx.db.patch(cid, { status: "ok", log: [] }));
  await fail(4, true);
  expect((await t.run((ctx) => ctx.db.get(cid)))!.status).toBe("reauth");
});

test("settings are normalised and pausing is reversible", async () => {
  const { t, as, connect } = await setup();
  const cid = await connect();
  await as.mutation(api.gmail.updateSettings, { senders: [" Alerts@HDFCBank.net ", "amazon.in", "amazon.in", ""], scanPurchases: false, paused: true });
  let c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.senders, c.scanPurchases, c.status]).toEqual([["alerts@hdfcbank.net", "amazon.in"], false, "paused"]);
  await as.mutation(api.gmail.updateSettings, { paused: false });
  c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect(c.status).toBe("ok");
  // the pause switch never clears a reconnect
  await t.run((ctx) => ctx.db.patch(cid, { status: "reauth" }));
  await as.mutation(api.gmail.updateSettings, { paused: false });
  expect((await t.run((ctx) => ctx.db.get(cid)))!.status).toBe("reauth");
});

test("a new look-back counts from when it was chosen, and senders can be cleared", async () => {
  const { t, as, connect } = await setup();
  const cid = await connect();
  const before = Date.now();
  await as.mutation(api.gmail.updateSettings, { lookbackDays: 90, senders: [] });
  let c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect(c.lookbackDays).toBe(90);
  expect(c.readsFrom! - (before - 90 * 24 * 60 * 60 * 1000)).toBeGreaterThanOrEqual(0);
  expect(c.senders).toEqual([]);
  // "from now on" stops reading what is already in the inbox
  await as.mutation(api.gmail.updateSettings, { lookbackDays: 0 });
  c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect(c.readsFrom!).toBeGreaterThanOrEqual(before);
});

test("status shows the app a safe projection, and disconnecting removes the connection and the waiting drafts only", async () => {
  const { t, as, userId, accounts, connect, insert } = await setup();
  expect((await as.query(api.gmail.status))?.connected).toBe(false);
  await connect();
  const txId = await t.run((ctx) => ctx.db.insert("transactions", { userId, type: "expense", date: "2026-10-18", accountId: accounts[0]._id, amount: 48500, note: "Swiggy", tags: [], photoIds: [] }));
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: 5, inserts: [insert("m1"), insert("m2", { matchedTransactionId: txId })], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 2 });
  const [m1] = await t.run((ctx) => ctx.db.query("drafts").collect());
  await t.run((ctx) => ctx.db.patch(m1._id, { status: "accepted" }));
  const s = (await as.query(api.gmail.status))!;
  expect(s).toMatchObject({ connected: true, email: "me@gmail.com", status: "ok", lastSyncAt: 5 });
  expect(JSON.stringify(s)).not.toContain("enc");
  await t.mutation(internal.gmail.removeConnection, { userId });
  expect(await t.run((ctx) => ctx.db.query("gmailConnections").collect())).toEqual([]);
  expect((await t.run((ctx) => ctx.db.query("drafts").collect())).map((d) => d.status)).toEqual(["accepted"]);
  expect((await as.query(api.gmail.status))?.connected).toBe(false);
});

test("the callback refuses a forged or stale state and sends a refusal back to Settings", async () => {
  const { t, userId } = await setup();
  const bad = await t.fetch("/gmail/callback?code=x&state=forged.30.1.sig");
  expect(bad.status).toBe(400);
  const payload = `${userId}.30.${Date.now()}`;
  const denied = await t.fetch(`/gmail/callback?error=access_denied&state=${payload}.${await sign(payload)}`);
  expect(denied.status).toBe(302);
  expect(denied.headers.get("Location")).toBe("https://app.test/settings/gmail?gmail=denied");
  const stale = `${userId}.30.${Date.now() - 11 * 60 * 1000}`;
  expect((await t.fetch(`/gmail/callback?code=x&state=${stale}.${await sign(stale)}`)).status).toBe(400);
});

test("one check at a time: a run while another holds the connection is a no-op, and a failed or dead run frees it", async () => {
  const { t, as, userId, connect } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const { enc, iv } = await encryptText("1//refresh-token");
  const cid = await connect({ refreshTokenEnc: enc, iv });
  const connection = () => t.run((ctx) => ctx.db.get(cid)).then((c) => c!);
  const run = () => t.action(internal.gmail.syncUser, { userId });

  // the first run is at Gmail's door when a second one (the cron, say) comes along
  let atGmail!: () => void, release!: () => void;
  const reached = new Promise<void>((r) => { atGmail = r; });
  const gate = new Promise<void>((r) => { release = r; });
  const g = fakeGoogle(async () => { atGmail(); await gate; return { messages: [] }; });
  try {
    const first = run();
    await reached;
    expect((await connection()).syncingSince).toBeDefined();
    expect((await as.query(api.gmail.status))!.syncing).toBe(true);
    const before = g.calls.length;
    expect(await run()).toEqual({ ran: false });
    expect(g.calls.length).toBe(before);
    release();
    expect(await first).toEqual({ ran: true, found: 0 });
  } finally { g.restore(); }
  let c = await connection();
  expect([c.syncingSince, c.log.length]).toEqual([undefined, 1]);
  expect((await as.query(api.gmail.status))!.syncing).toBe(false);

  // a claim older than the longest a run can live is a run that died: the next one takes over
  await t.run((ctx) => ctx.db.patch(cid, { syncingSince: Date.now() - 9 * 60 * 1000 }));
  expect(await run()).toEqual({ ran: false });
  await t.run((ctx) => ctx.db.patch(cid, { syncingSince: Date.now() - 11 * 60 * 1000 }));
  const g2 = fakeGoogle(() => { throw new Error("boom"); });
  try {
    // and a run that fails lets go as well
    expect(await run()).toEqual({ ran: true, error: "Something went wrong on UnMoney's side. The next check will try again." });
  } finally { g2.restore(); }
  c = await connection();
  expect([c.syncingSince, c.status, c.lastError]).toEqual([undefined, "ok", "Something went wrong on UnMoney's side. The next check will try again."]);
  const g3 = fakeGoogle(() => ({ messages: [] }));
  try {
    expect(await run()).toEqual({ ran: true, found: 0 });
  } finally { g3.restore(); }
  // paused connections are never claimed
  await t.run((ctx) => ctx.db.patch(cid, { status: "paused" }));
  expect(await run()).toEqual({ ran: false });
  expect((await connection()).syncingSince).toBeUndefined();
});

test("a check pages past the mail it has seen, reads the newest 300 of the rest, and holds the window for the others", async () => {
  const { t, userId, connect, insert } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const { enc, iv } = await encryptText("1//refresh-token");
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const cid = await connect({ refreshTokenEnc: enc, iv, syncedUpTo: now - 2 * hour });
  // seen already: two drafts (one with a receipt folded in) and a mail read as not money
  await t.mutation(internal.gmail.writeSync, {
    userId, startedAt: now - 2 * hour, inserts: [insert("d1", { extraMessageIds: ["x1"] }), insert("d2")], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 3,
    processed: [{ id: "p1", receivedAt: now - 3 * hour }], syncedUpTo: now - 2 * hour,
  });
  const fresh = Array.from({ length: 305 }, (_, i) => `f${i + 1}`);
  const pages: Record<string, Listing> = {
    "": { messages: ["d1", "x1", "p1", ...fresh.slice(0, 150)].map((id) => ({ id })), nextPageToken: "pg2" },
    pg2: { messages: ["d2", ...fresh.slice(150)].map((id) => ({ id })) },
  };
  const g = fakeGoogle((u) => pages[u.searchParams.get("pageToken") ?? ""], now - hour);
  // the fetches are paced with real waits; fake time runs them in an instant
  vi.useFakeTimers({ now });
  try {
    let settled = false;
    const run = t.action(internal.gmail.syncUser, { userId }).finally(() => { settled = true; });
    while (!settled) await vi.advanceTimersByTimeAsync(1000);
    expect(await run).toEqual({ ran: true, found: 0 });
  } finally { vi.useRealTimers(); g.restore(); }
  expect(g.calls.filter((c) => c.includes("/messages?")).map((c) => new URL(`https://${c}`).searchParams.get("pageToken"))).toEqual([null, "pg2"]);
  // the seen ones on either page were not fetched; the 5 oldest unread wait for the next check
  expect(g.calls.flatMap((c) => c.match(/\/messages\/([^?]+)/)?.[1] ?? [])).toEqual(fresh.slice(0, 300));
  const c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect(c.log[0]).toMatchObject({ scanned: 309, found: 0, note: "5 older mails waiting" });
  // the window stays where this check's started (not moved up to now), so the next one reaches them
  expect(c.syncedUpTo).toBe(now - 2 * hour);
  expect(c.syncingSince).toBeUndefined();
  // what was read and made no draft is not read again
  expect(await t.query(internal.gmail.seenMessageIds, { userId, ids: ["f1", "f300", "f301", "p1"] })).toEqual(["f1", "f300", "p1"]);
});

test("a check searches the whole look-back once a day and when something asks for it, otherwise only the last day", async () => {
  const { t, as, userId, connect } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const { enc, iv } = await encryptText("1//refresh-token");
  const cid = await connect({ refreshTokenEnc: enc, iv });
  const hour = 60 * 60 * 1000, day = 24 * hour;
  const connection = () => t.run((ctx) => ctx.db.get(cid)).then((c) => c!);
  let after = 0;
  const g = fakeGoogle((u) => { after = Number(/after:(\d+)/.exec(u.searchParams.get("q")!)![1]) * 1000; return { messages: [] }; });
  /** A check, and how many days before `from` its search began. */
  const daysSearched = async (from?: number) => {
    const before = await connection();
    expect(await t.action(internal.gmail.syncUser, { userId })).toEqual({ ran: true, found: 0 });
    return Math.round(((from ?? before.syncedUpTo ?? (await connection()).lastSyncAt!) - after) / day);
  };
  try {
    // the first check: the whole look-back
    expect(await daysSearched()).toBe(30);
    const first = await connection();
    expect(first.searchedAllAt).toBe(first.lastSyncAt);
    // the next: only the day before where the last one ended, and it does not count as a whole search
    expect(await daysSearched()).toBe(1);
    expect((await connection()).searchedAllAt).toBe(first.searchedAllAt);
    // other senders: all of it again, then back to the last day
    await as.mutation(api.gmail.updateSettings, { senders: ["hdfcbank.net", "icicibank.com"] });
    expect(await daysSearched()).toBe(30);
    expect(await daysSearched()).toBe(1);
    // a day since the last whole search
    await t.run((ctx) => ctx.db.patch(cid, { searchedAllAt: Date.now() - 23.5 * hour }));
    expect(await daysSearched()).toBe(30);
    // the last check failed or held mail back (syncedUpTo behind lastSyncAt): that mail lies before the last day
    const held = (await connection()).lastSyncAt! - 5 * hour;
    await t.run((ctx) => ctx.db.patch(cid, { syncedUpTo: held }));
    expect(await daysSearched(held)).toBe(30);
    expect(await daysSearched()).toBe(1);
  } finally { g.restore(); }
});

test("the hourly check schedules one run per live connection", async () => {
  const { t, userId, connect } = await setup();
  await connect();
  const other = await t.run((ctx) => ctx.db.insert("users", { email: "b@example.com" }));
  await t.run((ctx) => ctx.db.insert("gmailConnections", { userId: other, email: "b@gmail.com", refreshTokenEnc: "e", iv: "i", status: "paused", lookbackDays: 7, senders: [], scanPurchases: true, accountMap: {}, aiMonth: "2026-10", aiCalls: 0, log: [] }));
  await t.mutation(internal.gmail.syncAll, {});
  const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(scheduled.map((s) => [s.name, (s.args[0] as { userId: string }).userId])).toEqual([["gmail:syncUser", userId]]);
});

test("the hourly check leaves a user who is away to one check a day, unless the last one failed or left mail waiting", async () => {
  const { t, userId, connect } = await setup();
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  const cid = await connect({ lastSyncAt: now - 2 * hour, syncedUpTo: now - 2 * hour });
  const runs = async () => {
    await t.mutation(internal.gmail.syncAll, {});
    const all = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    return all.filter((s) => s.name === "gmail:syncUser").length;
  };
  // checked two hours ago and never seen in the app: the app checks when it opens
  expect(await runs()).toBe(0);
  // in the app this morning: every hour, as before
  const device = await t.run((ctx) => ctx.db.insert("usageDevices", { userId, deviceId: "d", firstSeenAt: 1, lastSeenAt: now - 3 * hour, os: "iOS", browser: "Safari", formFactor: "phone", standalone: true, appVersion: "1", tzOffset: 330, sessions: 1 }));
  expect(await runs()).toBe(1);
  // away for days: not again today
  await t.run((ctx) => ctx.db.patch(device, { lastSeenAt: now - 72 * hour }));
  expect(await runs()).toBe(1);
  // the last check held mail back for the next one (or failed, which leaves syncedUpTo behind too)
  await t.run((ctx) => ctx.db.patch(cid, { syncedUpTo: now - 5 * hour }));
  expect(await runs()).toBe(2);
  // a day since the last check
  await t.run((ctx) => ctx.db.patch(cid, { lastSyncAt: now - 23.5 * hour, syncedUpTo: now - 23.5 * hour }));
  expect(await runs()).toBe(3);
});

test("new mail is compared with the waiting drafts around its days, not with every draft that waits", async () => {
  const { t, userId, insert } = await setup();
  const draft = (messageId: string, date: string, status: "open" | "dismissed" = "open") =>
    t.run((ctx) => ctx.db.insert("drafts", { userId, ...insert(messageId), proposal: { ...insert(messageId).proposal, date }, status }));
  const [, before, on, after] = [await draft("old", "2025-11-02"), await draft("before", "2026-10-16"), await draft("on", "2026-10-18"), await draft("after", "2026-10-20")];
  await draft("handled", "2026-10-18", "dismissed");
  const got = await t.query(internal.gmail.openDraftsBetween, { userId, from: "2026-10-16", to: "2026-10-20" });
  expect(got.map((d) => d._id)).toEqual([before, on, after]);
});

test("connecting records where reading may start: now for \"from now on\", the look-back before it otherwise", async () => {
  const { t, userId } = await setup();
  const before = Date.now();
  await t.mutation(internal.gmail.saveConnection, { userId, email: "me@gmail.com", refreshTokenEnc: "e", iv: "i", lookbackDays: 0 });
  const c = (await t.run((ctx) => ctx.db.query("gmailConnections").unique()))!;
  expect(c.lookbackDays).toBe(0);
  expect(c.readsFrom).toBeGreaterThanOrEqual(before);
  // reconnecting the same mailbox with a look-back moves the start back with it
  await t.mutation(internal.gmail.saveConnection, { userId, email: "me@gmail.com", refreshTokenEnc: "e2", iv: "i2", lookbackDays: 7 });
  const again = (await t.run((ctx) => ctx.db.get(c._id)))!;
  expect(again.readsFrom).toBeLessThanOrEqual(Date.now() - 7 * 24 * 60 * 60 * 1000);
});

test("mail that is already an entry is not drafted again, however long ago it was saved", async () => {
  const { t, userId, accounts, connect, insert } = await setup();
  await connect();
  // saved long ago: its draft and its seen row have been pruned, only the entry remembers the mail
  await t.run((ctx) => ctx.db.insert("transactions", { userId, type: "expense", date: "2025-03-02", accountId: accounts[0]._id, amount: 48500, note: "Swiggy", tags: [], photoIds: [], source: { app: "gmail", messageId: "old1" } }));
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: Date.now(), inserts: [insert("old1"), insert("new1")], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 2 });
  expect((await t.run((ctx) => ctx.db.query("drafts").collect())).map((d) => d.messageId)).toEqual(["new1"]);
});

test("reconnecting a mailbox whose grant had died still reads the mail from the days it was down", async () => {
  const { t, userId, connect } = await setup();
  const monday = Date.now() - 3 * 24 * 60 * 60 * 1000;
  const cid = await connect({ lookbackDays: 0, readsFrom: monday - 1000, syncedUpTo: monday, status: "reauth" });
  await t.mutation(internal.gmail.saveConnection, { userId, email: "me@gmail.com", refreshTokenEnc: "e2", iv: "i2", lookbackDays: 0 });
  const c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.status, c.readsFrom, c.syncedUpTo]).toEqual(["ok", monday - 1000, monday]);
});

test("reconnecting does not reset the month's Claude calls", async () => {
  const { t, userId } = await setup();
  const day = new Date().toISOString().slice(0, 10);
  const spend = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, costUsd: 0 };
  await t.run(async (ctx) => {
    await ctx.db.insert("aiDaily", { userId, day, feature: "gmail", calls: 40, ...spend });
    await ctx.db.insert("aiDaily", { userId, day, feature: "tidy", calls: 2, ...spend });
  });
  await t.mutation(internal.gmail.saveConnection, { userId, email: "me@gmail.com", refreshTokenEnc: "e", iv: "i", lookbackDays: 0 });
  expect((await t.run((ctx) => ctx.db.query("gmailConnections").unique()))!.aiCalls).toBe(40);
});

test("a callback whose Gmail call is refused for setup reasons says which, instead of a bare error", async () => {
  const { t, userId } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const payload = `${userId}.30.${Date.now()}`;
  const state = `${payload}.${await sign(payload)}`;
  const real = globalThis.fetch;
  const answer = (scope: string, gmail: Response) => async (input: string | URL | Request) => {
    const u = String(input instanceof Request ? input.url : input);
    if (u.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "at", refresh_token: "rt", scope });
    if (u.startsWith("https://gmail.googleapis.com/")) return gmail;
    return real(input as RequestInfo);
  };
  const gmailScope = "https://www.googleapis.com/auth/gmail.readonly";
  const run = async (fake: typeof fetch) => {
    globalThis.fetch = fake;
    try { return (await t.fetch(`/gmail/callback?code=c&state=${state}`)).headers.get("Location"); } finally { globalThis.fetch = real; }
  };
  // the Gmail API is switched off in the Cloud project
  expect(await run(answer(`openid ${gmailScope}`, Response.json({ error: { code: 403, status: "PERMISSION_DENIED", errors: [{ reason: "accessNotConfigured" }] } }, { status: 403 })) as typeof fetch))
    .toBe("https://app.test/settings/gmail?gmail=api-off");
  // the user left Gmail unticked on the consent screen
  expect(await run(answer("openid email", Response.json({}, { status: 403 })) as typeof fetch)).toBe("https://app.test/settings/gmail?gmail=no-scope");
  expect(await t.run((ctx) => ctx.db.query("gmailConnections").collect())).toEqual([]);
});

test("a grant from Google attaches only to the account that started connecting, once", async () => {
  const { t, userId } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const attacker = await t.run((ctx) => ctx.db.insert("users", { email: "attacker@example.com" }));
  const real = globalThis.fetch;
  const google = (async (input: string | URL | Request) => {
    const u = String(input instanceof Request ? input.url : input);
    if (u.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "at", refresh_token: "rt", scope: "https://www.googleapis.com/auth/gmail.readonly" });
    if (u.startsWith("https://gmail.googleapis.com/")) return Response.json({ emailAddress: "victim@gmail.com" });
    return real(input as RequestInfo);
  }) as typeof fetch;
  /** The victim's browser coming back from Google with a link the given account started. */
  const consent = async (startedBy: Id<"users">) => {
    const payload = `${startedBy}.30.${Date.now()}`;
    globalThis.fetch = google;
    try {
      const location = (await t.fetch(`/gmail/callback?code=c&state=${payload}.${await sign(payload)}`)).headers.get("Location")!;
      expect(location).toMatch(/^https:\/\/app\.test\/settings\/gmail\?gmail=claim&claim=/);
      return new URL(location).searchParams.get("claim")!;
    } finally { globalThis.fetch = real; }
  };
  const victim = t.withIdentity({ subject: `${userId}|session` });
  const connections = () => t.run((ctx) => ctx.db.query("gmailConnections").collect());

  // the attacker sent the victim their own connect link: the victim's mailbox lands nowhere
  expect(await victim.mutation(api.gmail.claimConnection, { claim: await consent(attacker) })).toBe("other-account");
  expect(await connections()).toEqual([]);
  // nor can the attacker claim it: the claim went to the victim's browser, and it is used up
  expect(await t.run((ctx) => ctx.db.query("gmailPending").collect())).toEqual([]);

  const claim = await consent(userId);
  expect(await victim.mutation(api.gmail.claimConnection, { claim })).toBe("connected");
  expect((await connections()).map((c) => [c.userId, c.email])).toEqual([[userId, "victim@gmail.com"]]);
  expect(await victim.mutation(api.gmail.claimConnection, { claim })).toBe("expired");

  // the account's own mailbox (same address as its sign-in) attaches straight away, as before
  await t.run(async (ctx) => { for (const c of await ctx.db.query("gmailConnections").collect()) await ctx.db.delete(c._id); });
  await t.run((ctx) => ctx.db.patch(userId, { email: "Victim@gmail.com" }));
  const payload = `${userId}.30.${Date.now()}`;
  globalThis.fetch = google;
  try {
    expect((await t.fetch(`/gmail/callback?code=c&state=${payload}.${await sign(payload)}`)).headers.get("Location")).toBe("https://app.test/settings/gmail?gmail=connected");
  } finally { globalThis.fetch = real; }
  expect((await connections()).map((c) => [c.userId, c.email])).toEqual([[userId, "victim@gmail.com"]]);
  expect(await t.run((ctx) => ctx.db.query("gmailPending").collect())).toEqual([]);
});

test("a check can turn a draft into the transfer its other side shows, and keeps what it learned about merchants", async () => {
  const { t, as, userId, accounts, connect, insert } = await setup();
  const cid = await connect();
  const [cash, bank] = accounts;
  const at = Date.parse("2026-10-20T10:00:00Z");
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: at, inserts: [insert("m1", { merchant: "NEFT ICICI" })], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 1 });
  const [d] = await t.run((ctx) => ctx.db.query("drafts").collect());
  expect(d.merchant).toBe("NEFT ICICI");
  const food = ((await as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[]).find((c) => c.name === "Food")!._id;
  await t.mutation(internal.gmail.writeSync, {
    userId, startedAt: at, inserts: [], matches: [], learned: {}, aiCalls: 0, scanned: 1,
    updates: [{ id: d._id, extraMessageIds: ["m2"], transfer: { accountId: cash._id, toAccountId: bank._id } }],
    learnedMerchants: { paytmqr2812: { note: "Chai stall", categoryId: food } },
  });
  const after = (await t.run((ctx) => ctx.db.get(d._id)))!;
  expect([after.proposal.type, after.proposal.accountId, after.proposal.toAccountId, after.proposal.categoryId, after.extraMessageIds]).toEqual(["transfer", cash._id, bank._id, undefined, ["m2"]]);
  expect(after.proposal.description).toContain("paired with the other side's mail");
  // merchants are kept beside the connection, which every check rewrites, not on it
  const memory = () => t.run((ctx) => ctx.db.query("gmailMemory").withIndex("by_user", (q) => q.eq("userId", userId)).unique());
  expect((await memory())!.merchantMap).toEqual({ paytmqr2812: { note: "Chai stall", categoryId: food } });
  expect((await t.run((ctx) => ctx.db.get(cid)))!.merchantMap).toBeUndefined();
  // what reading mail is given comes from there, and disconnecting forgets it with the connection
  expect((await t.query(internal.gmail.prepareRead, { userId, since: 0 })).merchantMap).toEqual({ paytmqr2812: { note: "Chai stall", categoryId: food } });
  await t.mutation(internal.gmail.removeConnection, { userId });
  expect(await memory()).toBeNull();
});

test("a connection from before merchants had a row of their own hands them over at its first check, once, and later lessons add to them", async () => {
  const { t, userId, connect } = await setup();
  const at = Date.parse("2026-10-20T10:00:00Z");
  const cid = await connect({ merchantMap: { swiggy: { note: "Swiggy" }, zomato: { note: "Zomato" } } });
  const memory = () => t.run((ctx) => ctx.db.query("gmailMemory").withIndex("by_user", (q) => q.eq("userId", userId)).collect());
  // not claimed yet (the dry run reads without claiming): reading still finds them on the connection
  expect((await t.query(internal.gmail.prepareRead, { userId, since: 0 })).merchantMap).toBeUndefined();
  expect(await t.mutation(internal.gmail.claimSync, { userId, startedAt: at })).not.toBeNull();
  expect((await memory()).map((m) => m.merchantMap)).toEqual([{ swiggy: { note: "Swiggy" }, zomato: { note: "Zomato" } }]);
  expect((await t.run((ctx) => ctx.db.get(cid)))!.merchantMap).toBeUndefined();
  // the check's write adds what it learned to the row and leaves the connection without them
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: at, inserts: [], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 0, learnedMerchants: { swiggy: { note: "Swiggy Instamart" } } });
  expect((await memory()).map((m) => m.merchantMap)).toEqual([{ zomato: { note: "Zomato" }, swiggy: { note: "Swiggy Instamart" } }]);
  // a check with nothing learned does not touch the row
  const before = (await memory())[0];
  await t.mutation(internal.gmail.claimSync, { userId, startedAt: at + 60 * 60 * 1000 });
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: at + 60 * 60 * 1000, inserts: [], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 0 });
  expect((await memory())[0]).toEqual(before);
  expect((await t.run((ctx) => ctx.db.get(cid)))!.merchantMap).toBeUndefined();
});

test("muting a sender takes it off the allowlist and shows in status; unmuting brings it back to the search only", async () => {
  const { t, as, connect } = await setup();
  const cid = await connect({ senders: ["hdfcbank.net", "offers@swiggy.in"] });
  await as.mutation(api.gmail.muteSender, { from: "Swiggy Offers <Offers@Swiggy.in>", muted: true });
  let c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.muted, c.senders]).toEqual([["offers@swiggy.in"], ["hdfcbank.net"]]);
  expect((await as.query(api.gmail.status))!.muted).toEqual(["offers@swiggy.in"]);
  await as.mutation(api.gmail.muteSender, { from: "offers@swiggy.in", muted: false });
  c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.muted, c.senders]).toEqual([[], ["hdfcbank.net"]]);
  await expect(as.mutation(api.gmail.muteSender, { from: "swiggy.in", muted: true })).rejects.toThrow(/mail address/);
});

test("releasing folded mail frees what open drafts absorbed, but not paired transfers or handled drafts", async () => {
  const { t, userId, connect, insert } = await setup();
  await connect();
  await t.mutation(internal.gmail.writeSync, {
    userId, startedAt: 1, updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 3,
    inserts: [
      insert("a", { extraMessageIds: ["a2", "a3"] }),
      insert("b", { extraMessageIds: ["b2"], proposal: { type: "transfer" as const, date: "2026-10-18", amount: 100, note: "", description: "paired with the other side's mail" } }),
      insert("c", { extraMessageIds: ["c2"] }),
      insert("z", { extraMessageIds: ["z2"], proposal: { type: "expense" as const, date: "2026-10-03", amount: 0, note: "Ijooz", subAmount: 250, subCurrency: "SGD" } }),
    ],
  });
  const c = (await t.run((ctx) => ctx.db.query("drafts").collect())).find((d) => d.messageId === "c")!;
  await t.run((ctx) => ctx.db.patch(c._id, { status: "accepted" }));
  expect(await t.mutation(internal.gmail.releaseFolded, { userId })).toEqual({ drafts: 1, mails: 2, unpriced: 1 });
  // the ₹0 draft is gone, so its mails are read again
  expect(await t.query(internal.gmail.seenMessageIds, { userId, ids: ["a2", "a3", "b2", "c2", "z", "z2"] })).toEqual(["b2", "c2"]);
});

test("rebuilding removes waiting drafts and forgets \"not money\" mail, keeping handled drafts and \"it's new\" ones", async () => {
  const { t, userId, connect, insert } = await setup();
  await connect();
  await t.mutation(internal.gmail.writeSync, {
    userId, startedAt: 1, updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 4, processed: [{ id: "otp", receivedAt: 1 }],
    inserts: [insert("a"), insert("b"), insert("c")],
  });
  const all = await t.run((ctx) => ctx.db.query("drafts").collect());
  await t.run(async (ctx) => {
    await ctx.db.patch(all.find((d) => d.messageId === "b")!._id, { status: "accepted" });
    await ctx.db.patch(all.find((d) => d.messageId === "c")!._id, { keptNew: true });
  });
  expect(await t.mutation(internal.gmail.rebuildOpenDrafts, { userId })).toEqual({ removed: 1, forgotten: 1 });
  expect(await t.query(internal.gmail.seenMessageIds, { userId, ids: ["a", "b", "c", "otp"] })).toEqual(["b", "c"]);
});

test("the first check after the change remembers what the drafts and the old processed list knew, once", async () => {
  const { t, userId, connect, insert } = await setup();
  const at = Date.parse("2026-10-20T10:00:00Z");
  const cid = await connect({ processed: [{ id: "otp", receivedAt: at - 1000 }] });
  // drafts written before gmailSeen existed
  await t.run(async (ctx) => {
    await ctx.db.insert("drafts", { userId, ...insert("alert", { extraMessageIds: ["receipt"] }), status: "accepted" });
    await ctx.db.insert("drafts", { userId, ...insert("open"), status: "open" });
  });
  const seen = () => t.query(internal.gmail.seenMessageIds, { userId, ids: ["alert", "receipt", "open", "otp", "new"] });
  expect(await seen()).toEqual([]);
  // the claim hands back what the check needs, so the connection is not read again for it
  expect((await t.mutation(internal.gmail.claimSync, { userId, startedAt: at }))?.connection._id).toBe(cid);
  expect(await t.mutation(internal.gmail.claimSync, { userId, startedAt: at + 1 })).toBeNull();
  expect(await seen()).toEqual(["alert", "receipt", "open", "otp"]);
  const c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.seenFilled, c.processed]).toEqual([true, undefined]);
});

test("reading mail looks up past entries by the merchant and the days around it, not the whole ledger", async () => {
  const { t, userId, accounts } = await setup();
  const entry = (date: string, note: string) => t.run((ctx) => ctx.db.insert("transactions", { userId, type: "expense", date, accountId: accounts[0]._id, amount: 100, note, tags: [], photoIds: [] }));
  const swiggyOld = await entry("2025-01-03", "Swiggy");
  const sameDay = await entry("2026-10-18", "Rent");
  await entry("2026-05-01", "Zomato");
  const got = await t.query(internal.gmail.entriesFor, { userId, notes: ["Swiggy"], dates: ["2026-10-17", "2026-10-18", "2026-10-19"] });
  expect(got.map((d) => d._id).sort()).toEqual([swiggyOld, sameDay].sort());
});

test("a new alert still takes the category its merchant had and finds the entry already typed in that day", async () => {
  const { t, as, userId, accounts, connect } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const { enc, iv } = await encryptText("1//refresh-token");
  const now = Date.now();
  await connect({ refreshTokenEnc: enc, iv, syncedUpTo: now - 60 * 60 * 1000 });
  const mail = { from: "KVB <alerts@kvb.bank.in>", subject: "Alert", text: "INR 120.00 debited from A/c XX3344 on 21-10-2026. Info: UPI/P2M/529712345602/BOOK HOUSE." };
  const note = noteOf(parseMail({ id: "m", threadId: "t", receivedAt: now, ...mail })!);
  const books = ((await as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[]).find((c) => c.type === "expense" && c.name === "Education")!._id;
  const entry = (date: string, extra: Partial<Doc<"transactions">>) => t.run((ctx) => ctx.db.insert("transactions", { userId, type: "expense", date, accountId: accounts[0]._id, amount: 100, note: "", tags: [], photoIds: [], ...extra }));
  // months ago, the user filed this shop under Education; today they typed the payment in themselves
  await entry("2026-02-02", { note, categoryId: books });
  const typed = await entry("2026-10-21", { amount: 12000, note: "Books" });
  const g = fakeGoogle(() => ({ messages: [{ id: "m1" }] }), now, mail);
  try {
    expect(await t.action(internal.gmail.syncUser, { userId })).toEqual({ ran: true, found: 1 });
  } finally { g.restore(); }
  const [draft] = await t.run((ctx) => ctx.db.query("drafts").collect());
  expect([draft.proposal.note, draft.proposal.categoryId, draft.matchedTransactionId]).toEqual([note, books, typed]);
});

test("a check names a merchant as the user taught it, from the row the connection's old memory moved to", async () => {
  const { t, as, userId, connect } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const { enc, iv } = await encryptText("1//refresh-token");
  const now = Date.now();
  const mail = { from: "KVB <alerts@kvb.bank.in>", subject: "Alert", text: "INR 120.00 debited from A/c XX3344 on 21-10-2026. Info: UPI/P2M/529712345602/BOOK HOUSE." };
  const books = ((await as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[]).find((c) => c.type === "expense" && c.name === "Education")!._id;
  const taught = { [merchantKey(noteOf(parseMail({ id: "m", threadId: "t", receivedAt: now, ...mail })!))]: { note: "College bookshop", categoryId: books } };
  // a connection from before gmailMemory, still carrying what it learned
  const cid = await connect({ refreshTokenEnc: enc, iv, syncedUpTo: now - 60 * 60 * 1000, merchantMap: taught });
  const g = fakeGoogle(() => ({ messages: [{ id: "m1" }] }), now, mail);
  try {
    expect(await t.action(internal.gmail.syncUser, { userId })).toEqual({ ran: true, found: 1 });
  } finally { g.restore(); }
  const [draft] = await t.run((ctx) => ctx.db.query("drafts").collect());
  expect([draft.proposal.note, draft.proposal.categoryId]).toEqual(["College bookshop", books]);
  expect((await t.run((ctx) => ctx.db.get(cid)))!.merchantMap).toBeUndefined();
  expect((await t.run((ctx) => ctx.db.query("gmailMemory").collect())).map((m) => m.merchantMap)).toEqual([taught]);
});

test("a draft saved offline, with an old time on it, is still learned from", async () => {
  const { t, userId, accounts, connect, insert } = await setup();
  await connect();
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: 5, inserts: [insert("m1")], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 1 });
  const learnedRev = (await t.query(internal.gmail.prepareSync, { userId }))!.rev;
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: 10, inserts: [], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 0, learnedRev });
  expect((await t.query(internal.gmail.prepareSync, { userId }))!.learnFrom).toEqual([]);
  // saved on a phone that was offline: the time it carries is before the last check
  const txId = await t.run((ctx) => ctx.db.insert("transactions", { userId, type: "expense", date: "2026-10-18", accountId: accounts[0]._id, amount: 48500, note: "Swiggy", tags: [], photoIds: [] }));
  await t.run(async (ctx) => {
    const d = (await ctx.db.query("drafts").collect())[0];
    await patchSynced(ctx, userId, d._id, { status: "accepted", transactionId: txId, resolvedAt: 1 });
  });
  expect((await t.query(internal.gmail.prepareSync, { userId }))!.learnFrom.map((l) => l.tx._id)).toEqual([txId]);
});

test("disconnecting forgets what was seen, but not what a new connection filled in since", async () => {
  const { t, userId, connect, insert } = await setup();
  await connect();
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: 5, inserts: [insert("old")], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 1 });
  const before = Date.now() + 1;
  await new Promise((r) => setTimeout(r, 5));
  await t.run((ctx) => ctx.db.insert("gmailSeen", { userId, messageId: "new", receivedAt: 1 }));
  await t.mutation(internal.gmail.forgetAllSeen, { userId, before });
  expect(await t.query(internal.gmail.seenMessageIds, { userId, ids: ["old", "new"] })).toEqual(["new"]);
});

/** A mailbox of money-looking ids spread over time: Gmail's list, honouring after:/before: and paging 500 at a time. */
function mailbox(dates: Map<string, number>) {
  return (u: URL): Listing => {
    const q = u.searchParams.get("q") ?? "";
    const after = Number(q.match(/after:(\d+)/)?.[1] ?? 0) * 1000;
    const before = Number(q.match(/before:(\d+)/)?.[1] ?? Infinity) * 1000;
    // newest first, as Gmail lists
    const ids = [...dates].filter(([, at]) => at >= after && at < before).sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const start = Number(u.searchParams.get("pageToken") ?? 0);
    const page = ids.slice(start, start + 500);
    return { messages: page.map((id) => ({ id })), ...(start + 500 < ids.length ? { nextPageToken: String(start + 500) } : {}) };
  };
}

test("reading back to a year walks the mailbox in slices on the server, fetches each mail once and finishes with one log line", async () => {
  const { t, as, connect } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const now = Date.parse("2026-11-02T10:00:00Z");
  const { enc, iv } = await encryptText("1//refresh-token");
  const cid = await connect({ refreshTokenEnc: enc, iv, lastSyncAt: now, aiMonth: "2026-11", aiCalls: 0 });
  const day = 24 * 60 * 60 * 1000;
  const from = new Date(2025, 0, 1).getTime();
  // a mail a day since then, a burst of 400 on one day (more than a check reads), and some from before the year
  const dates = new Map<string, number>();
  for (let i = 0; from + i * day < now; i++) dates.set(`d${i}`, from + i * day + 3600_000);
  for (let i = 0; i < 400; i++) dates.set(`b${i}`, Date.parse("2025-06-10T08:00:00Z") + i * 1000);
  for (let i = 0; i < 20; i++) dates.set(`old${i}`, from - (i + 1) * day);
  const inYear = [...dates.keys()].filter((id) => !id.startsWith("old"));

  // out of range years are refused before anything is read
  await expect(as.mutation(api.gmail.startBackfill, { year: 2003, from: new Date(2003, 0, 1).getTime() })).rejects.toThrow(/2004/);
  await expect(as.mutation(api.gmail.startBackfill, { year: 2025, from: from + 2 * day })).rejects.toThrow(/start of the year/);

  const g = fakeGoogle(mailbox(dates), now - day);
  vi.useFakeTimers({ now });
  try {
    await as.mutation(api.gmail.startBackfill, { year: 2025, from });
    const status = (await as.query(api.gmail.status))!;
    expect(status.backfill).toMatchObject({ year: 2025, state: "running", total: null, read: 0 });
    expect(status.syncing).toBe(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  } finally { vi.useRealTimers(); g.restore(); }

  const fetched = g.calls.flatMap((c) => c.match(/\/messages\/([^?]+)/)?.[1] ?? []);
  // every mail since 1 January once, none from before
  expect(fetched.sort()).toEqual([...inYear].sort());
  const lists = g.calls.filter((c) => c.includes("/messages?")).map((c) => new URL(`https://${c}`).searchParams.get("q")!);
  for (const q of lists) expect(Number(q.match(/after:(\d+)/)![1]) * 1000).toBeGreaterThanOrEqual(from - 1000);
  const c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect(c.backfill).toMatchObject({ state: "done", total: inYear.length, read: inYear.length, found: 0, timedRead: inYear.length });
  // the reading and the pauses between steps, never less than those pauses
  expect(c.backfill!.timedMs).toBeGreaterThan(0);
  expect(c.backfill!.cursor).toBeLessThanOrEqual(from);
  expect(c.log[0]).toMatchObject({ scanned: inYear.length, found: 0, note: "Read back to 1 Jan 2025" });
  expect([c.syncingSince, c.readsFrom, c.lookbackDays]).toEqual([undefined, from, 30]);
});

test("a backfill waits for next month's AI reads, an older chain stops, and the hourly cron picks it up again", async () => {
  const { t, as, userId, connect } = await setup();
  const now = Date.now();
  const month = new Date(now).toISOString().slice(0, 7);
  const from = new Date(new Date(now).getFullYear() - 1, 0, 1).getTime();
  const cid = await connect({ lastSyncAt: now, aiMonth: month, aiCalls: 240 });
  await as.mutation(api.gmail.startBackfill, { year: new Date(from).getFullYear(), from });
  const run = (await t.run((ctx) => ctx.db.get(cid)))!.backfill!.run;
  const g = fakeGoogle(() => ({ messages: [] }));
  try {
    // a step from a chain that was replaced does nothing
    await t.action(internal.gmail.backfillStep, { userId, run: "old" });
    expect(g.calls).toEqual([]);
    // what the month leaves is kept for new mail: wait, without reading
    await t.action(internal.gmail.backfillStep, { userId, run });
    expect(g.calls).toEqual([]);
  } finally { g.restore(); }
  let c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.backfill!.state, c.syncingSince]).toEqual(["waiting-ai", undefined]);

  // still no reads to spare: the cron leaves it waiting
  await t.mutation(internal.gmail.syncAll, {});
  expect((await t.run((ctx) => ctx.db.get(cid)))!.backfill!.run).toBe(run);
  // a new month: it carries on, as a new chain
  await t.run((ctx) => ctx.db.patch(cid, { aiMonth: "2000-01" }));
  await t.mutation(internal.gmail.syncAll, {});
  c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect(c.backfill!.state).toBe("running");
  expect(c.backfill!.run).not.toBe(run);
  const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(scheduled.filter((s) => s.name === "gmail:backfillStep" && s.state.kind === "pending").map((s) => (s.args[0] as { run: string }).run)).toContain(c.backfill!.run);

  // stopping, or picking a look-back in days, ends it
  await as.mutation(api.gmail.stopBackfill, {});
  expect((await t.run((ctx) => ctx.db.get(cid)))!.backfill).toBeUndefined();
  await as.mutation(api.gmail.startBackfill, { year: new Date(from).getFullYear(), from });
  await as.mutation(api.gmail.updateSettings, { lookbackDays: 7 });
  c = (await t.run((ctx) => ctx.db.get(cid)))!;
  expect([c.backfill, c.lookbackDays]).toEqual([undefined, 7]);
});

test("which ids were seen comes back in the order asked, from one query however many there are", async () => {
  const { t, userId, insert } = await setup();
  await t.run((ctx) => ctx.db.insert("gmailConnections", { userId, email: "me@gmail.com", refreshTokenEnc: "e", iv: "i", status: "ok", lookbackDays: 30, senders: [], scanPurchases: true, accountMap: {}, aiMonth: "2026-10", aiCalls: 0, log: [] }));
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: 1, inserts: [insert("a"), insert("c")], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 2, processed: [{ id: "e", receivedAt: 1 }] });
  const ids = Array.from({ length: 500 }, (_, i) => `x${i}`);
  ids.splice(10, 0, "e", "c");
  ids.push("a");
  expect(await t.query(internal.gmail.seenMessageIds, { userId, ids })).toEqual(["e", "c", "a"]);
});

test("the estimate counts money mail since the year that no check has read, without fetching any", async () => {
  const { t, as, userId, connect, insert } = await setup();
  process.env.AUTH_GOOGLE_ID = "id";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  const { enc, iv } = await encryptText("1//refresh-token");
  const now = Date.now();
  await connect({ refreshTokenEnc: enc, iv, aiMonth: new Date(now).toISOString().slice(0, 7), aiCalls: 0 });
  await t.mutation(internal.gmail.writeSync, { userId, startedAt: now, inserts: [insert("m1")], updates: [], matches: [], learned: {}, aiCalls: 0, scanned: 1 });
  const dates = new Map(Array.from({ length: 1200 }, (_, i) => [`m${i}`, now - (i + 1) * 3600_000] as [string, number]));
  const g = fakeGoogle(mailbox(dates));
  try {
    const e = await as.action(api.gmail.estimateBackfill, { from: now - 400 * 24 * 3600_000 });
    expect(e).toMatchObject({ count: 1199, capped: false });
    expect(e.ms).toBeGreaterThan(0);
  } finally { g.restore(); }
  expect(g.calls.filter((c) => /\/messages\/[^?]/.test(c))).toEqual([]);
  expect(g.calls.filter((c) => c.includes("/messages?")).length).toBe(3);
});

test("migrations.gmailTimes gives saved entries and waiting drafts the time their mail arrived, and leaves the rest", async () => {
  const { t, userId, accounts, insert } = await setup();
  const entry = (messageId: string, extra: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert("transactions", {
    userId, rev: 1, type: "expense", date: "2026-10-18", accountId: accounts[0]._id, amount: 48500, note: "Swiggy", tags: [], photoIds: [], source: { app: "gmail", messageId }, ...extra,
  } as never));
  const draft = (messageId: string, extra: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert("drafts", { userId, ...insert(messageId), status: "open", ...extra } as never));
  const [saved, timed, moved] = [await entry("saved"), await entry("timed", { time: "09:15" }), await entry("moved", { date: "2026-10-20" })];
  for (const [m, transactionId] of [["saved", saved], ["timed", timed], ["moved", moved]] as const) await draft(m, { status: "accepted", transactionId });
  // an entry of the user's own that a draft was linked to
  const linkedDraft = await draft("linked", { status: "accepted" });
  const linked = await entry("linked", { merged: { at: 1, kept: {}, draftId: linkedDraft } });
  await t.run((ctx) => ctx.db.patch(linkedDraft, { transactionId: linked }));
  const open = await draft("open");

  expect(await t.mutation(internal.migrations.gmailTimes, {})).toBe(2);
  const time = async (id: Id<"transactions">) => (await t.run((ctx) => ctx.db.get(id)))?.time;
  // the fixture's mail arrived 10:00 UTC, 15:30 in India
  expect([await time(saved), await time(timed), await time(moved), await time(linked)]).toEqual(["15:30", "09:15", undefined, undefined]);
  expect((await t.run((ctx) => ctx.db.get(open)))?.proposal.time).toBe("15:30");
  expect(await t.mutation(internal.migrations.gmailTimes, {})).toBe(0);
});
