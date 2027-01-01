/**
 * Gmail sync (docs/specs/gmail-sync.md). The user connects their Gmail once, through a consent
 * screen separate from sign-in. From then on an hourly check (and "Check now") searches their
 * mailbox for money mail, reads each new mail with the rules in shared/gmail (and Claude for the
 * rest), and writes draft entries. Mail bodies and tokens exist only inside the actions here:
 * the refresh token is stored encrypted, drafts keep ids and the extracted fields, never the mail.
 */
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, httpAction, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { FunctionReturnType } from "convex/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { aiAllowed, requireUser } from "./lib/auth";
import { AiOff, callClaude } from "./lib/claude";
import { logBeforeReading } from "./accessLog";
import { currentRev, deleteSynced, insertSynced, patchSynced } from "./lib/changes";
import { runOps } from "./lib/snapshot";
import { decryptText, encryptText, hasTokenKey, sign, verify } from "./lib/gmailCrypto";
import * as gmailApi from "./lib/gmailApi";
import { recordSpend } from "./lib/aiSpend";
import { reportServerError } from "./lib/posthog";
import { GmailAuthError, GmailSetupError, SCOPE } from "./lib/gmailApi";
import { addDays } from "../shared/dates";
import { cutText } from "../shared/categoryLint";
import { clean } from "../shared/ops";
import type { Mail } from "../shared/gmail/mail";
import { triage } from "../shared/gmail/triage";
import { parseMail } from "../shared/gmail/rules";
import { latestRates } from "./lib/fxFeed";
import { accountMapKey, noteOf, resolveParsed, type ResolveCtx } from "../shared/gmail/resolve";
import { foldDrafts, laterMatches, matchEntry, samePayment, type DraftCandidate } from "../shared/gmail/dedup";
import { buildQuery, DEFAULT_SENDERS, DEFAULT_SPAN_DAYS, LOOKBACKS, matchesSender, normaliseSender, readsFromFor, spanMs, windowStart, withNewDefaults, type Lookback } from "../shared/gmail/query";
import { aiShortfall, BACKFILL_AI_RESERVE, COUNT_MAX, estimateMs, isYearStart, MAX_SPAN_DAYS, nextMonthStart, nextSpanDays, START_SPAN_DAYS, yearProblem } from "../shared/gmail/backfill";
import { applyMerchantMemory, learnMerchants, mergeMerchants, type MerchantMemory } from "../shared/gmail/learn";
import { PAIRED_NOTE } from "../shared/gmail/dedup";
import { arrivalTime, senderAddress } from "../shared/gmail/mail";
import { AI_BATCH, AI_EFFORT, AI_MODEL, AI_MONTHLY_CAP, aiContent, buildAiInput, CLUTTER_LABEL, lowerConfidence, OUTPUT_SCHEMA, SYSTEM_PROMPT, validateAiResults, type AiRead, type Clutter } from "../shared/gmail/ai";

type Connection = Doc<"gmailConnections">;
/** Mails one check reads; the rest of the window waits for the next one. */
const SYNC_MAX = 300;
/** A check holds the connection at most this long: Convex ends an action after 10 minutes, so an older claim is a run that died. */
const LEASE_MS = 10 * 60 * 1000;
/** How many checks the log keeps, and after how many failures in a row a connection pauses itself. */
const LOG_KEEP = 10;
const PAUSE_AFTER_FAILURES = 3;
/** "Check now" at most this often. */
const MANUAL_EVERY_MS = 60 * 1000;
/** The OAuth state is good for this long. */
const STATE_TTL_MS = 10 * 60 * 1000;
/** Past entries with a mail's merchant as their note that a check looks at: for the category it had last time, and the purchase a refund returns. */
const SAME_NOTE_MAX = 50;
/** Saved drafts this far before a check's window are looked at for the other mail of a payment already saved. */
const SAVED_SLACK_MS = 7 * 24 * 60 * 60 * 1000;
/** gmailSeen rows this far before the start of the next check's window are dropped: past the longest look-back, with room to spare. */
const SEEN_KEEP_MS = 120 * 24 * 60 * 60 * 1000;
const MAX_SENDERS = 100;
/** Mails fetched in parallel, and the least time each such batch takes: 3 per 300 ms is 50 quota units a second. */
const FETCH_AT_ONCE = 3;
const FETCH_BATCH_MS = 300;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** What a check searches when it does not search the whole look-back: this long before the last check's end (wholeWindow). */
const RECENT_MS = DAY_MS;
/** The cron checks a user who was in the app within this long every hour, and one who is away once a day: the app checks when it opens (src/pages/transactions/GmailNudge.tsx). */
const AWAY_AFTER_MS = DAY_MS;
/** Between one backfill slice and the next; longer after a failure or while the AI could not read some mail. */
const STEP_GAP_MS = 5000;
const STEP_BUSY_MS = 60 * 1000;
const STEP_RETRY_MS = 10 * 60 * 1000;
/** A running backfill whose last step is older than this lost its chain (a step that died): the hourly cron starts it again. */
const STALL_MS = 15 * 60 * 1000;
/** AI reads a backfill may use in a month: the cap less what is kept for new mail. */
const BACKFILL_AI_CAP = AI_MONTHLY_CAP - BACKFILL_AI_RESERVE;

const lookbackArg = v.union(...LOOKBACKS.map((d) => v.literal(d)));
// Google's consent screen names the host of this address. With CUSTOM_AUTH_SITE_URL set (the app's own
// address, which Convex Auth also uses for sign-in), it is the app's: vercel.json passes /api/gmail/callback
// on to /gmail/callback here. Without it, the deployment's own address.
const redirectUri = () => (process.env.CUSTOM_AUTH_SITE_URL ? `${process.env.CUSTOM_AUTH_SITE_URL}/api/gmail/callback` : `${process.env.CONVEX_SITE_URL}/gmail/callback`);
const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);
/** Whether a check is running on this connection (claimed, and not so long ago that it must have died). */
const syncing = (c: Pick<Connection, "syncingSince">, now: number) => c.syncingSince !== undefined && now - c.syncingSince < LEASE_MS;

// ---------- what the app sees ----------

/**
 * The connection without its secrets; null when Gmail is not connected. How many drafts wait the
 * app counts in its own copy (shared/views waitingDrafts), so this never reads them.
 */
export const status = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    const month = monthOf(Date.now());
    return {
      connected: !!c,
      configured: hasTokenKey(),
      email: c?.email ?? null,
      status: c?.status ?? null,
      syncing: !!c && syncing(c, Date.now()),
      lastSyncAt: c?.lastSyncAt ?? null,
      lastError: c?.lastError ?? null,
      lookbackDays: (c?.lookbackDays ?? 30) as Lookback,
      readsFrom: c?.readsFrom ?? null,
      syncedUpTo: c?.syncedUpTo ?? null,
      senders: c?.senders ?? DEFAULT_SENDERS,
      muted: c?.muted ?? [],
      scanPurchases: c?.scanPurchases ?? true,
      log: c?.log ?? [],
      aiCalls: c && c.aiMonth === month ? c.aiCalls : 0,
      aiCap: AI_MONTHLY_CAP,
      ai: await aiAllowed(ctx, userId),
      backfill: c?.backfill ? {
        year: c.backfill.year, from: c.backfill.from, state: c.backfill.state, startedAt: c.backfill.startedAt, cursor: c.backfill.cursor,
        total: c.backfill.total ?? null, read: c.backfill.read, found: c.backfill.found, finishedAt: c.backfill.finishedAt ?? null,
        timedMs: c.backfill.timedMs ?? 0, timedRead: c.backfill.timedRead ?? 0,
        aiResumesAt: nextMonthStart(Date.now()),
      } : null,
    };
  },
});

// ---------- connecting ----------

/** The signed-in user's address, to pre-fill Google's account chooser. */
export const signInEmail = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => (await ctx.db.get(userId))?.email ?? undefined,
});

const sinceArg = v.object({ year: v.number(), from: v.number() });
type Since = { year: number; from: number };

/** Why a year to read back to can't be used, as the error the app shows. */
function checkSince({ year, from }: Since, now: number) {
  const problem = yearProblem(year, now);
  if (problem) throw new ConvexError(problem);
  if (!isYearStart(year, from)) throw new ConvexError("That isn't the start of the year");
}

/**
 * Where to send the browser to connect Gmail. The state carries who started it and the lookback
 * they chose (or the year to read back to, as `y<year>_<from>`), signed, so the callback can trust it without a table.
 */
export const connectUrl = action({
  args: { lookbackDays: lookbackArg, since: v.optional(sinceArg) },
  handler: async (ctx, { lookbackDays, since }): Promise<string> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    if (!hasTokenKey()) throw new ConvexError("Gmail sync isn't set up on this server yet");
    if (since) checkSince(since, Date.now());
    const payload = `${userId}.${since ? `y${since.year}_${since.from}` : lookbackDays}.${Date.now()}`;
    const state = `${payload}.${await sign(payload)}`;
    const loginHint = await ctx.runQuery(internal.gmail.signInEmail, { userId });
    return gmailApi.authUrl({ redirectUri: redirectUri(), state, loginHint: loginHint ?? undefined });
  },
});

async function readState(state: string): Promise<{ userId: Id<"users">; lookbackDays: Lookback; since?: Since } | null> {
  const parts = state.split(".");
  if (parts.length !== 4) return null;
  const [userId, lookback, ts, sig] = parts;
  const payload = `${userId}.${lookback}.${ts}`;
  if (!(await verify(payload, sig))) return null;
  if (!Number.isFinite(Number(ts)) || Date.now() - Number(ts) > STATE_TTL_MS) return null;
  if (lookback.startsWith("y")) {
    const [year, from] = lookback.slice(1).split("_").map(Number);
    if (yearProblem(year, Date.now()) || !isYearStart(year, from)) return null;
    return { userId: userId as Id<"users">, lookbackDays: DEFAULT_SPAN_DAYS, since: { year, from } };
  }
  const lookbackDays = Number(lookback) as Lookback;
  if (!LOOKBACKS.includes(lookbackDays)) return null;
  return { userId: userId as Id<"users">, lookbackDays };
}

/**
 * GET /gmail/callback?code&state, from Google. Ends on the settings page with ?gmail=connected |
 * denied | error | …, or ?gmail=claim&claim=… for the app to attach a mailbox that isn't the
 * account's own address (claimConnection). The state says
 * which account started connecting, but anyone can be sent that account's Google link: only the
 * signed-in app that started it can claim the grant.
 */
export const callback = httpAction(async (ctx, req) => {
  const url = new URL(req.url);
  const back = (outcome: string) => new Response(null, { status: 302, headers: { Location: `${process.env.SITE_URL ?? ""}/settings/gmail?gmail=${outcome}` } });
  const state = await readState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Start again from Settings › Gmail.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  if (url.searchParams.get("error")) return back("denied");
  const code = url.searchParams.get("code");
  if (!code) return back("error");
  try {
    const tokens = await gmailApi.exchangeCode(code, redirectUri());
    // Google's consent screen lets the user untick Gmail and still continue
    if (tokens.scopes.length && !tokens.scopes.includes(SCOPE)) return back("no-scope");
    if (!tokens.refreshToken) throw new Error("Google returned no refresh token");
    const { email } = await gmailApi.profile(tokens.accessToken);
    const { enc, iv } = await encryptText(tokens.refreshToken);
    // The account's own mailbox can't be someone else's: attach it now, as before (an app still on
    // the previous version only knows ?gmail=connected). Another mailbox waits for this browser's claim.
    const signedInAs = await ctx.runQuery(internal.gmail.signInEmail, { userId: state.userId });
    if (signedInAs && signedInAs.toLowerCase() === email.toLowerCase()) {
      await ctx.runMutation(internal.gmail.saveConnection, { userId: state.userId, email, refreshTokenEnc: enc, iv, lookbackDays: state.lookbackDays, backfillFrom: state.since });
      await ctx.scheduler.runAfter(0, internal.gmail.syncUser, { userId: state.userId });
      return back("connected");
    }
    const claim = crypto.randomUUID();
    await ctx.runMutation(internal.gmail.holdConnection, { userId: state.userId, claim, email, refreshTokenEnc: enc, iv, lookbackDays: state.lookbackDays, backfillFrom: state.since });
    return back(`claim&claim=${claim}`);
  } catch (e) {
    console.error("gmail connect failed", e instanceof Error ? e.message : e);
    // a setup problem is a known outcome the settings page explains, not a bug
    if (!(e instanceof GmailSetupError)) await reportServerError("gmail.callback", e);
    return back(e instanceof GmailSetupError ? e.kind : "error");
  }
});

/** A grant back from Google, until the app that started connecting claims it (or 10 minutes pass). */
export const holdConnection = internalMutation({
  args: { userId: v.id("users"), claim: v.string(), email: v.string(), refreshTokenEnc: v.string(), iv: v.string(), lookbackDays: lookbackArg, backfillFrom: v.optional(sinceArg) },
  handler: async (ctx, args) => {
    const id = await ctx.db.insert("gmailPending", args);
    await ctx.scheduler.runAfter(STATE_TTL_MS, internal.gmail.dropPending, { id });
  },
});

export const dropPending = internalMutation({
  args: { id: v.id("gmailPending") },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

/** The app, back from Google: attach the mailbox if this is the account that started connecting. */
export const claimConnection = mutation({
  args: { claim: v.string() },
  handler: async (ctx, { claim }): Promise<"connected" | "expired" | "other-account"> => {
    const userId = await requireUser(ctx);
    const p = await ctx.db.query("gmailPending").withIndex("by_claim", (q) => q.eq("claim", claim)).unique();
    if (!p) return "expired";
    await ctx.db.delete(p._id);
    // someone sent this user a link that another account started: never attach their mail there
    if (p.userId !== userId) return "other-account";
    await saveConnectionFor(ctx, { userId, email: p.email, refreshTokenEnc: p.refreshTokenEnc, iv: p.iv, lookbackDays: p.lookbackDays, backfillFrom: p.backfillFrom });
    await ctx.scheduler.runAfter(0, internal.gmail.syncUser, { userId });
    return "connected";
  },
});

/** A new connection, or the existing one's token replaced (a reconnect keeps its senders and what it learned). */
export const saveConnection = internalMutation({
  args: { userId: v.id("users"), email: v.string(), refreshTokenEnc: v.string(), iv: v.string(), lookbackDays: lookbackArg, backfillFrom: v.optional(sinceArg) },
  handler: (ctx, args) => saveConnectionFor(ctx, args),
});

/** A backfill not started yet: the whole mailbox from 1 January `year` to now still to read. */
function newBackfill({ year, from }: Since, now: number): NonNullable<Connection["backfill"]> {
  return { year, from, run: crypto.randomUUID(), state: "running", startedAt: now, cursor: now, spanDays: START_SPAN_DAYS, read: 0, found: 0 };
}

/**
 * Start a backfill's chain of steps afresh (an older chain stops at its next step). The first one
 * waits `delayMs`, so a check just scheduled reads the newest mail first.
 */
async function kickBackfill(ctx: MutationCtx, c: Pick<Connection, "_id" | "userId" | "backfill">, delayMs = 0) {
  if (!c.backfill || c.backfill.state === "done") return;
  const run = crypto.randomUUID();
  await ctx.db.patch(c._id, { backfill: { ...c.backfill, run, state: "running", lastStepAt: Date.now() } });
  await ctx.scheduler.runAfter(delayMs, internal.gmail.backfillStep, { userId: c.userId, run });
}

async function saveConnectionFor(ctx: MutationCtx, { userId, email, refreshTokenEnc, iv, lookbackDays, backfillFrom }: { userId: Id<"users">; email: string; refreshTokenEnc: string; iv: string; lookbackDays: number; backfillFrom?: Since }) {
  if (!(await ctx.db.get(userId))) return;
  const now = Date.now();
  const readsFrom = backfillFrom ? backfillFrom.from : readsFromFor(lookbackDays, now);
  const old = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  if (old) {
    // a different mailbox is a fresh start; the same one picks up where it left off, a backfill included
    const same = old.email.toLowerCase() === email.toLowerCase();
    const backfill = backfillFrom ? newBackfill(backfillFrom, now) : same ? old.backfill : undefined;
    await ctx.db.patch(old._id, {
      // the same mailbox again (its grant had died): never later than before, or the mail from the days it was down is skipped
      email, refreshTokenEnc, iv, lookbackDays, readsFrom: backfill && !backfillFrom ? backfill.from : same && old.readsFrom !== undefined ? Math.min(old.readsFrom, readsFrom) : readsFrom, status: "ok", lastError: undefined,
      syncedUpTo: same ? old.syncedUpTo : undefined, accountMap: same ? old.accountMap : {}, backfill, searchedAllAt: undefined,
    });
    // after the first check (scheduled by the caller), so the newest mail shows up first
    await kickBackfill(ctx, { _id: old._id, userId, backfill }, 30_000);
    return;
  }
  const backfill = backfillFrom ? newBackfill(backfillFrom, now) : undefined;
  // Disconnecting removes the row that counts the month's Claude calls: a new one starts from what was
  // already spent this month (usage.recordAi), so reconnecting does not reset the cap.
  const month = monthOf(now);
  const spent = await ctx.db.query("aiDaily").withIndex("by_user_day", (q) => q.eq("userId", userId).gte("day", `${month}-01`).lte("day", `${month}-31`)).collect();
  const aiCalls = spent.reduce((n, r) => n + (r.feature === "gmail" ? r.calls : 0), 0);
  const id = await ctx.db.insert("gmailConnections", {
    userId, email, refreshTokenEnc, iv, status: "ok", lookbackDays, readsFrom, senders: DEFAULT_SENDERS, scanPurchases: true, accountMap: {},
    aiMonth: month, aiCalls, log: [], ...(backfill ? { backfill } : {}),
  });
  await kickBackfill(ctx, { _id: id, userId, backfill }, 30_000);
}

export const connectionOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique(),
});

/** Senders, Purchases, lookback and pause, from the settings page. */
export const updateSettings = mutation({
  args: { senders: v.optional(v.array(v.string())), scanPurchases: v.optional(v.boolean()), lookbackDays: v.optional(lookbackArg), paused: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const userId = await requireUser(ctx);
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c) throw new ConvexError("Gmail is not connected");
    const patch: Partial<Connection> = {};
    if (args.senders) patch.senders = [...new Set(args.senders.map(normaliseSender).filter(Boolean))].slice(0, MAX_SENDERS);
    if (args.scanPurchases !== undefined) patch.scanPurchases = args.scanPurchases;
    // a new look-back counts from now: a longer one reaches older mail, "from now on" stops reading it; it ends reading back to a year
    if (args.lookbackDays !== undefined) Object.assign(patch, { lookbackDays: args.lookbackDays, readsFrom: readsFromFor(args.lookbackDays, Date.now()), backfill: undefined });
    // other senders, another look-back: the next check searches all of it, not only the last day
    if (args.senders || args.scanPurchases !== undefined || args.lookbackDays !== undefined) patch.searchedAllAt = undefined;
    if (args.paused === true && c.status === "ok") patch.status = "paused";
    const resumed = args.paused === false && c.status === "paused";
    if (resumed) { patch.status = "ok"; patch.lastError = undefined; }
    await ctx.db.patch(c._id, patch);
    // pausing stopped reading back too: carry on where it was
    if (resumed && args.lookbackDays === undefined) await kickBackfill(ctx, c);
  },
});

/**
 * Read the mailbox back to 1 January `year` (`from` is that midnight on the device), on the
 * server, a slice at a time: the app can be closed meanwhile. Choosing again starts over;
 * mail that already became a draft or was read is skipped.
 */
export const startBackfill = mutation({
  args: sinceArg.fields,
  handler: async (ctx, since) => {
    const userId = await requireUser(ctx);
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c) throw new ConvexError("Gmail is not connected");
    if (c.status === "reauth") throw new ConvexError("Gmail needs reconnecting");
    checkSince(since, Date.now());
    const backfill = newBackfill(since, Date.now());
    // hourly checks keep reading the usual 30 days; the backfill reads the rest
    await ctx.db.patch(c._id, { lookbackDays: DEFAULT_SPAN_DAYS, readsFrom: since.from, backfill });
    if (c.status === "ok") await ctx.scheduler.runAfter(0, internal.gmail.backfillStep, { userId, run: backfill.run });
  },
});

/** Stop reading back: drafts it already made stay; hourly checks read the last 30 days. */
export const stopBackfill = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUser(ctx);
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c?.backfill) return;
    await ctx.db.patch(c._id, { backfill: undefined, lookbackDays: DEFAULT_SPAN_DAYS, readsFrom: readsFromFor(DEFAULT_SPAN_DAYS, Date.now()) });
  },
});

/**
 * Money mail since `from` that no check has read yet, counted by listing ids (one Gmail call per
 * 500, nothing fetched), up to `max`.
 */
async function countUnread(ctx: ActionCtx, token: string, c: Connection, afterMs: number, beforeMs: number, max = COUNT_MAX): Promise<number> {
  const q = buildQuery({ senders: c.senders, scanPurchases: c.scanPurchases, afterSeconds: afterMs / 1000, beforeSeconds: beforeMs / 1000, muted: c.muted ?? [] });
  let count = 0;
  for await (const page of gmailApi.aheadOne(gmailApi.listMessageIds(token, q))) {
    const seen = await ctx.runQuery(internal.gmail.seenMessageIds, { userId: c.userId, ids: page });
    count += page.length - seen.length;
    if (count >= max) return max;
  }
  return count;
}

/**
 * Before reading back: how much money mail since `from` waits, how long reading it takes, and
 * whether this month's AI reads may run out on the way (the rest is then read next month).
 */
export const estimateBackfill = action({
  args: { from: v.number() },
  handler: async (ctx, { from }): Promise<{ count: number; capped: boolean; ms: number; aiShort: boolean; aiResumesAt: number }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    const c = await ctx.runQuery(internal.gmail.connectionOf, { userId });
    if (!c) throw new ConvexError("Gmail is not connected");
    if (c.status === "reauth") throw new ConvexError("Gmail needs reconnecting");
    const now = Date.now();
    const token = await gmailApi.accessToken(await decryptText(c.refreshTokenEnc, c.iv));
    const count = await countUnread(ctx, token, c, from, now);
    const used = c.aiMonth === monthOf(now) ? c.aiCalls : 0;
    return { count, capped: count >= COUNT_MAX, ms: estimateMs(count), aiShort: aiShortfall(count, BACKFILL_AI_CAP - used, AI_BATCH), aiResumesAt: nextMonthStart(now) };
  },
});

/**
 * "Not money mail from this sender" (the review list), or bringing a sender back (Settings): a muted
 * address is left out of the search and never read. It comes off the allowlist too when it is on it
 * by that exact address. The review page dismisses its open drafts itself, as ops.
 */
export const muteSender = mutation({
  args: { from: v.string(), muted: v.boolean() },
  handler: async (ctx, { from, muted }) => {
    const userId = await requireUser(ctx);
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c) throw new ConvexError("Gmail is not connected");
    const address = normaliseSender(senderAddress(from));
    if (!address.includes("@")) throw new ConvexError("That isn't a mail address");
    const list = new Set(c.muted ?? []);
    if (muted) list.add(address);
    else list.delete(address);
    await ctx.db.patch(c._id, { muted: [...list].slice(-MAX_SENDERS), ...(muted ? { senders: c.senders.filter((s) => s !== address) } : {}), searchedAllAt: undefined });
  },
});

/**
 * One-off, after DEFAULT_SENDERS grows: give every existing connection the new defaults, since
 * a connection keeps the list it was made with. It only adds: every default missing from a list is
 * appended (a default the user once removed comes back too), and nothing the user added is touched.
 * Run with `npx convex run gmail:addNewDefaultSenders` (add --prod for production).
 */
export const addNewDefaultSenders = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ connections: number; updated: number }> => {
    const all = await ctx.db.query("gmailConnections").collect();
    let updated = 0;
    for (const c of all) {
      const senders = withNewDefaults(c.senders).slice(0, MAX_SENDERS);
      if (senders.length === c.senders.length) continue;
      await ctx.db.patch(c._id, { senders, searchedAllAt: undefined });
      updated++;
    }
    return { connections: all.length, updated };
  },
});

/** Forget the grant at Google, the connection and every draft still waiting. Saved entries keep their link to the mail. */
export const disconnect = action({
  args: {},
  handler: async (ctx): Promise<void> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    const c = await ctx.runQuery(internal.gmail.connectionOf, { userId });
    if (c) {
      try {
        await gmailApi.revoke(await decryptText(c.refreshTokenEnc, c.iv));
      } catch (e) {
        console.warn("gmail revoke skipped", e instanceof Error ? e.message : e);
      }
    }
    await ctx.runMutation(internal.gmail.removeConnection, { userId });
  },
});

export const removeConnection = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    for (const c of await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(c._id);
    // what the connection had learned about merchants goes with it, as when the connection held it
    const memory = await memoryOf(ctx, userId);
    if (memory) await ctx.db.delete(memory._id);
    for (const d of await ctx.db.query("drafts").withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "open")).collect()) await deleteSynced(ctx, userId, "drafts", d._id);
    // a new connection fills this again from the drafts left (seenFilled), so the waiting ones just removed are read again
    await ctx.scheduler.runAfter(0, internal.gmail.forgetAllSeen, { userId, before: Date.now() });
  },
});

/** Revoke a user's grant when they delete their account (account.ts), before the purge removes the row. */
export const revokeForUser = internalAction({
  args: { refreshTokenEnc: v.string(), iv: v.string() },
  handler: async (_ctx, { refreshTokenEnc, iv }) => {
    try {
      await gmailApi.revoke(await decryptText(refreshTokenEnc, iv));
    } catch (e) {
      console.warn("gmail revoke skipped", e instanceof Error ? e.message : e);
    }
  },
});

// ---------- checking the mailbox ----------

/**
 * Hourly cron: every live connection gets its own check, spread over a few minutes. A backfill
 * whose chain broke starts again, and one waiting for AI reads carries on once a new month gives some.
 */
export const syncAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), started: v.optional(v.number()) },
  handler: async (ctx, { cursor = null, started = 0 }) => {
    // A page at a time, like repeats.materialiseAll: one mutation reading every connection (each carries its
    // log and what it has learned) stops fitting in a transaction long before there are thousands of them.
    const res = await ctx.db.query("gmailConnections").paginate({ numItems: 100, cursor });
    const now = Date.now();
    let i = started;
    for (const c of res.page) {
      if (c.status !== "ok") continue;
      // three seconds apart, starting over after 45 minutes' worth so the last ones still run inside the hour
      const delay = (i++ % 900) * 3000;
      if (await dueForCron(ctx, c, now)) await ctx.scheduler.runAfter(delay, internal.gmail.syncUser, { userId: c.userId });
      const b = c.backfill;
      const used = c.aiMonth === monthOf(now) ? c.aiCalls : 0;
      if (b && ((b.state === "running" && now - (b.lastStepAt ?? b.startedAt) > STALL_MS) || (b.state === "waiting-ai" && used < BACKFILL_AI_CAP))) await kickBackfill(ctx, c, delay + 60_000);
    }
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.gmail.syncAll, { cursor: res.continueCursor, started: i });
  },
});

/**
 * Whether the hourly cron checks this connection now. A check reads and rewrites the connection and
 * looks up its whole window of mail: database I/O every hour for people who are not looking, when
 * the app checks as it opens anyway. Hourly still for a user who is around, and for a connection never checked, checked
 * a day ago, or whose last check failed or left mail for the next one (syncedUpTo held back).
 */
async function dueForCron(ctx: MutationCtx, c: Connection, now: number): Promise<boolean> {
  if (!c.lastSyncAt || now - c.lastSyncAt >= DAY_MS - HOUR_MS || (c.syncedUpTo ?? 0) < c.lastSyncAt) return true;
  // a build too old to report usage has not been opened since usage was added: away
  const devices = await ctx.db.query("usageDevices").withIndex("by_user_device", (q) => q.eq("userId", c.userId)).collect();
  return devices.some((d) => now - d.lastSeenAt < AWAY_AFTER_MS);
}

/** "Check now" from the settings page or the app coming to the front. At most once a minute; says whether it ran. */
export const syncNow = action({
  args: {},
  handler: async (ctx): Promise<{ ran: boolean; found?: number; error?: string }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first");
    const c = await ctx.runQuery(internal.gmail.connectionOf, { userId });
    if (!c) throw new ConvexError("Gmail is not connected");
    if (c.status === "reauth") throw new ConvexError("Gmail needs reconnecting");
    if (c.status === "paused") throw new ConvexError("Gmail checks are paused");
    if (c.lastSyncAt && Date.now() - c.lastSyncAt < MANUAL_EVERY_MS) return { ran: false };
    return ctx.runAction(internal.gmail.syncUser, { userId });
  },
});

/**
 * The start of a check claims the connection, so the hourly check, "Check now" and the first check
 * after connecting never run at once; null when another run holds it or the connection is not live.
 * Otherwise what the check needs (prepOf), so it does not read the connection a second time for it.
 */
export const claimSync = internalMutation({
  args: { userId: v.id("users"), startedAt: v.number() },
  handler: async (ctx, { userId, startedAt }) => {
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c || c.status !== "ok" || syncing(c, startedAt)) return null;
    if (!c.seenFilled) {
      // once per connection: what the drafts and the old `processed` list knew, as gmailSeen rows
      const rows: SeenRow[] = (c.processed ?? []).map((p) => ({ messageId: p.id, receivedAt: p.receivedAt, processed: true }));
      for (const d of await ctx.db.query("drafts").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) rows.push(...seenOfDraft(d));
      await markSeen(ctx, userId, rows);
    }
    // once per connection from before gmailMemory: its merchants move to their own row, so checks stop reading and rewriting them
    if (c.merchantMap) await rememberMerchants(ctx, c, {});
    await ctx.db.patch(c._id, { syncingSince: startedAt, ...(c.seenFilled ? {} : { seenFilled: true, processed: undefined }), ...(c.merchantMap ? { merchantMap: undefined } : {}) });
    return prepOf(ctx, c);
  },
});

/** What the user taught about merchants: a row of its own (schema.ts gmailMemory), read only when there is mail to read. */
const memoryOf = (ctx: QueryCtx | MutationCtx, userId: Id<"users">) => ctx.db.query("gmailMemory").withIndex("by_user", (q) => q.eq("userId", userId)).unique();

/** Add to what the user taught about merchants. A connection from before gmailMemory still carries its own: the row starts from that. */
async function rememberMerchants(ctx: MutationCtx, c: Connection, learned: Record<string, MerchantMemory>) {
  const row = await memoryOf(ctx, c.userId);
  if (row) await ctx.db.patch(row._id, { merchantMap: mergeMerchants(row.merchantMap, learned) });
  else await ctx.db.insert("gmailMemory", { userId: c.userId, merchantMap: mergeMerchants(c.merchantMap ?? {}, learned) });
}

type SeenRow = { messageId: string; receivedAt: number; processed?: boolean };

/** A draft's mails: its own and the ones folded into it. */
function seenOfDraft(d: Pick<Doc<"drafts">, "messageId" | "extraMessageIds" | "receivedAt">): SeenRow[] {
  return [d.messageId, ...d.extraMessageIds].map((messageId) => ({ messageId, receivedAt: d.receivedAt }));
}

/** Remember these mails as dealt with; ones already remembered are left as they are. */
async function markSeen(ctx: MutationCtx, userId: Id<"users">, rows: SeenRow[]) {
  const done = new Set<string>();
  for (const r of rows) {
    if (done.has(r.messageId)) continue;
    done.add(r.messageId);
    const had = await ctx.db.query("gmailSeen").withIndex("by_user_message", (q) => q.eq("userId", userId).eq("messageId", r.messageId)).first();
    if (!had) await ctx.db.insert("gmailSeen", { userId, ...r });
  }
}

/** Forget these mails, so the next check reads them again. */
async function forgetSeen(ctx: MutationCtx, userId: Id<"users">, messageIds: string[]) {
  for (const messageId of new Set(messageIds)) {
    for (const r of await ctx.db.query("gmailSeen").withIndex("by_user_message", (q) => q.eq("userId", userId).eq("messageId", messageId)).collect()) await ctx.db.delete(r._id);
  }
}

/**
 * Forget every mail of a user's (or only those that made no draft) remembered before `before`, a
 * page at a time: a user's rows can outgrow one mutation. Rows written after `before` (a new
 * connection filling them again) are kept.
 */
export const forgetAllSeen = internalMutation({
  args: { userId: v.id("users"), before: v.number(), processedOnly: v.optional(v.boolean()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { userId, before, processedOnly, cursor = null }): Promise<number> => {
    const res = await ctx.db.query("gmailSeen").withIndex("by_user_message", (q) => q.eq("userId", userId)).paginate({ numItems: 1000, cursor });
    let forgotten = 0;
    for (const r of res.page) {
      if (r._creationTime >= before || (processedOnly && !r.processed)) continue;
      await ctx.db.delete(r._id);
      forgotten++;
    }
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.gmail.forgetAllSeen, { userId, before, processedOnly, cursor: res.continueCursor });
    return forgotten;
  },
});

/**
 * What every check needs: the connection, and the drafts saved since the last check learned (with
 * the entries they became) to learn from, by the server's change number rather than the device's
 * clock, so a draft saved offline is not missed. Small on purpose: an hour without new mail reads little else.
 */
export const prepareSync = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const connection = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    return connection ? prepOf(ctx, connection) : null;
  },
});

async function prepOf(ctx: QueryCtx | MutationCtx, connection: Connection) {
  const userId = connection.userId;
  const written = await ctx.db.query("drafts").withIndex("by_user_rev", (q) => q.eq("userId", userId).gt("rev", connection.learnedRev ?? 0)).collect();
  return { connection, ai: await aiAllowed(ctx, userId), rev: await currentRev(ctx, userId), learnFrom: await withEntries(ctx, written.filter((d) => d.status === "accepted")) };
}

/** Saved drafts with the entry each became (what the user picked when saving). */
async function withEntries(ctx: QueryCtx | MutationCtx, drafts: Doc<"drafts">[]): Promise<{ draft: Doc<"drafts">; tx: Doc<"transactions"> }[]> {
  const out: { draft: Doc<"drafts">; tx: Doc<"transactions"> }[] = [];
  for (const d of drafts) {
    const tx = d.transactionId ? await ctx.db.get(d.transactionId) : null;
    if (tx) out.push({ draft: d, tx });
  }
  return out;
}

/**
 * What reading mail needs, only when there is mail to read or something to learn: the user's
 * methods, categories and currencies, the drafts waiting, and the drafts saved since `since` (for
 * the other mail of a payment already saved).
 */
export const prepareRead = internalQuery({
  args: { userId: v.id("users"), since: v.number() },
  handler: async (ctx, { userId, since }) => {
    const [settings, accounts, categories, currencies, saved, memory] = await Promise.all([
      ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).unique(),
      ctx.db.query("accounts").withIndex("by_user", (q) => q.eq("userId", userId)).collect(),
      Promise.all([
        ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId).eq("type", "expense")).collect(),
        ctx.db.query("categories").withIndex("by_user_type", (q) => q.eq("userId", userId).eq("type", "income")).collect(),
      ]).then(([e, i]) => [...e, ...i]),
      ctx.db.query("currencies").withIndex("by_user", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("drafts").withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "accepted").gte("_creationTime", since)).collect(),
      memoryOf(ctx, userId),
    ]);
    return {
      settings: { mainCurrency: settings?.mainCurrency ?? "INR", decimals: settings?.decimals ?? 2 },
      accounts, categories, currencies, saved: await withEntries(ctx, saved), merchantMap: memory?.merchantMap,
    };
  },
});

/**
 * The waiting drafts dated from `from` to `to`: the ones new mail can fold into, pair with or be
 * matched beside. Every draft that waits is thousands after a mailbox was read back a year, and a
 * check with new mail used to read them all.
 */
export const openDraftsBetween = internalQuery({
  args: { userId: v.id("users"), from: v.string(), to: v.string() },
  handler: (ctx, { userId, from, to }) =>
    ctx.db.query("drafts").withIndex("by_user_status_date", (q) => q.eq("userId", userId).eq("status", "open").gte("proposal.date", from).lte("proposal.date", to)).collect(),
});

/**
 * The past entries reading these mails looks at, through indexes rather than a year of the
 * ledger: the latest few with each merchant as their note (the category it had last time, the
 * purchase a refund returns), and every entry on these days ("already added?").
 */
export const entriesFor = internalQuery({
  args: { userId: v.id("users"), notes: v.array(v.string()), dates: v.array(v.string()) },
  handler: async (ctx, { userId, notes, dates }) => {
    const found = new Map<string, Doc<"transactions">>();
    for (const date of new Set(dates)) {
      for (const t of await ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date)).collect()) found.set(t._id, t);
    }
    for (const note of new Set(notes.map((n) => n.trim()).filter(Boolean))) {
      const same = await ctx.db.query("transactions").withSearchIndex("search_note", (q) => q.search("note", note).eq("userId", userId)).take(SAME_NOTE_MAX);
      for (const t of same) found.set(t._id, t);
    }
    return [...found.values()];
  },
});

/**
 * Which of these Gmail message ids a check has dealt with: a draft's (its own or folded in, open
 * or handled), or read and made none. The lookups run at once: a page is 500 of them.
 */
export const seenMessageIds = internalQuery({
  args: { userId: v.id("users"), ids: v.array(v.string()) },
  handler: async (ctx, { userId, ids }) => {
    const hits = await Promise.all(ids.map((id) => ctx.db.query("gmailSeen").withIndex("by_user_message", (q) => q.eq("userId", userId).eq("messageId", id)).first()));
    return ids.filter((_, i) => hits[i]);
  },
});

type Prep = Awaited<ReturnType<typeof prepOf>>;

type Collected = {
  scanned: number;
  /** The search covered the whole look-back, not only the last day (wholeWindow). */
  whole: boolean;
  inserts: (DraftCandidate & { matchedTransactionId?: Id<"transactions"> })[];
  updates: ReturnType<typeof foldDrafts>["updates"];
  /** Open drafts that look like an entry the user typed in since the draft was written. */
  matches: { id: Id<"drafts">; transactionId: Id<"transactions"> }[];
  learned: Record<string, Id<"accounts">>;
  learnedMerchants: Record<string, MerchantMemory>;
  /** Mails read that made no draft, so later checks skip them. */
  processed: { id: string; receivedAt: number }[];
  /** Where the next check may start from: before the oldest mail the AI could not read this time, so it is retried. */
  syncedUpTo: number;
  aiCalls: number;
  aiSkipped: number;
  aiDropped: number;
  notes: string[];
  /** Mails in the window no check had read, and how many of them this one fetched. */
  unread: number;
  fetched: number;
  /** When the mails the AI could not read this time arrived, and whether that was the monthly limit. */
  retryAt: number[];
  aiCapped: boolean;
};

/** A backfill slice instead of the usual window: its bounds, the AI reads it may use, and since when saved drafts are looked at. */
type Range = { token: string; afterMs: number; beforeMs: number; aiCap: number; savedSince: number };

function candidateOf(mail: Mail, resolved: ReturnType<typeof resolveParsed>, how: "rule" | "ai", merchant?: string, summary?: string): DraftCandidate {
  return {
    source: "gmail",
    messageId: mail.id,
    ...(merchant ? { merchant: cutText(merchant, 120) } : {}),
    ...(summary ? { summary } : {}),
    extraMessageIds: [],
    threadId: mail.threadId,
    receivedAt: mail.receivedAt,
    from: cutText(mail.from, 200),
    subject: cutText(mail.subject.replace(/\s+/g, " ").trim(), 120),
    // a mail that states no time: when it arrived, as alerts come within moments of the payment
    proposal: clean({ ...resolved.proposal, time: resolved.proposal.time ?? arrivalTime(resolved.proposal.date, mail.receivedAt) }),
    confidence: resolved.confidence,
    how,
  };
}

type Read = FunctionReturnType<typeof internal.gmail.prepareRead>;

/** What the user picked when saving drafts whose method the mail only hinted at: "domain|last4" → that method. */
function learnAccounts(prep: Prep, read: Read): Record<string, Id<"accounts">> {
  const learned: Record<string, Id<"accounts">> = {};
  for (const { draft, tx } of prep.learnFrom) {
    if (tx.type === "transfer") continue;
    const key = accountMapKey(draft.from, draft.proposal.accountHint?.last4);
    if (!key || prep.connection.accountMap[key] === tx.accountId) continue;
    if (read.accounts.some((a) => a._id === tx.accountId && !a.deletedAt)) learned[key] = tx.accountId;
  }
  return learned;
}

/** One batch of mail no rule could read. `reuse`: more batches for this person follow within minutes, so the part they share is cached. */
async function askClaude(ctx: ActionCtx, userId: Id<"users">, mails: Mail[], read: Read, reuse: boolean): Promise<ReturnType<typeof validateAiResults>> {
  const { input, ids } = buildAiInput(mails, { categories: read.categories, accounts: read.accounts, mainCurrency: read.settings.mainCurrency });
  const res = await callClaude(ctx, userId, {
    model: AI_MODEL,
    // every field is filled for every mail (shared/gmail/ai.ts ITEM_FIELDS): a batch of 10 ran to ~2.5k tokens with thinking
    max_tokens: 8000,
    output_config: { effort: AI_EFFORT, format: { type: "json_schema", schema: OUTPUT_SCHEMA as unknown as Record<string, unknown> } },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: aiContent(input, reuse) }],
  }, 90_000);
  console.log("gmail-ai", { mails: mails.length, stop: res.stop_reason, input: res.usage.input_tokens, output: res.usage.output_tokens, cacheWrite: res.usage.cache_creation_input_tokens, cacheRead: res.usage.cache_read_input_tokens });
  await recordSpend(ctx, userId, "gmail", res);
  if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`model stopped: ${res.stop_reason}`);
  const text = res.content.find((b) => b.type === "text");
  const raw = JSON.parse(text && text.type === "text" ? text.text : "{}").results;
  return validateAiResults(raw, mails, ids, read.categories);
}

/** A day and the days either side: what "already added?" compares a mail's date with. */
const around = (date: string) => [addDays(date, -1), date, addDays(date, 1)];

/**
 * Whether this check searches the whole look-back, or only the last day before the last check's end.
 * Every mail a search lists is looked up (seenMessageIds), and the whole window is the same few hundred
 * mails every hour. All of it still once a day (late or back-dated mail), on the first check, after
 * anything that asks for it (searchedAllAt cleared: other senders, another look-back, mail forgotten so
 * that it is read again), and after a check that failed or held mail back, which lies before the last day.
 */
const wholeWindow = (c: Connection, now: number) =>
  !c.searchedAllAt || now - c.searchedAllAt >= DAY_MS - HOUR_MS || c.syncedUpTo === undefined || !c.lastSyncAt || c.syncedUpTo < c.lastSyncAt;

/** Search, fetch, triage, parse, dedup: everything a check does short of writing. Shared by the check, a backfill slice and the dry run. */
async function collect(ctx: ActionCtx, prep: Prep, startedAt: number, range?: Range): Promise<Collected> {
  const c = prep.connection;
  const token = range?.token ?? await gmailApi.accessToken(await decryptText(c.refreshTokenEnc, c.iv));
  const windowFrom = range?.afterMs ?? windowStart(c, startedAt);
  const whole = !!range || wholeWindow(c, startedAt);
  const afterMs = whole ? windowFrom : Math.max(windowFrom, (c.syncedUpTo ?? startedAt) - RECENT_MS);
  const aiCap = range?.aiCap ?? AI_MONTHLY_CAP;
  const muted = c.muted ?? [];
  const q = buildQuery({ senders: c.senders, scanPurchases: c.scanPurchases, afterSeconds: afterMs / 1000, beforeSeconds: range && range.beforeMs / 1000, muted });
  // The whole window, a page at a time, less what already has a draft or was read and made none:
  // a check reaches past the mail it has handled to what it has not. The newest SYNC_MAX of those
  // are read now; the rest wait, and the window is held so the next check carries on from there.
  const unread: string[] = [];
  let scanned = 0;
  for await (const page of gmailApi.aheadOne(gmailApi.listMessageIds(token, q))) {
    scanned += page.length;
    const seen = new Set(await ctx.runQuery(internal.gmail.seenMessageIds, { userId: c.userId, ids: page }));
    unread.push(...page.filter((id) => !seen.has(id)));
  }
  // nothing new and nothing saved to learn from (most hours): nothing more to read
  if (!unread.length && !prep.learnFrom.length) {
    return { scanned, whole, inserts: [], updates: [], matches: [], learned: {}, learnedMerchants: {}, processed: [], syncedUpTo: startedAt, aiCalls: 0, aiSkipped: 0, aiDropped: 0, notes: [], unread: 0, fetched: 0, retryAt: [], aiCapped: false };
  }
  const read = await ctx.runQuery(internal.gmail.prepareRead, { userId: c.userId, since: range?.savedSince ?? afterMs - SAVED_SLACK_MS });
  const fresh = unread.slice(0, SYNC_MAX);
  const waiting = unread.length - fresh.length;
  const mails: Mail[] = [];
  // Paced to about half of Gmail's per-user quota (6,000 units a minute, 5 per mail), so even a
  // first check of 300 mails never trips it; a call that is still refused backs off on its own.
  for (let i = 0; i < fresh.length; i += FETCH_AT_ONCE) {
    const started = Date.now();
    const got = await Promise.allSettled(fresh.slice(i, i + FETCH_AT_ONCE).map((id) => gmailApi.getMail(token, id)));
    const failed = got.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    for (const r of got) if (r.status === "fulfilled") mails.push(r.value);
    const wait = FETCH_BATCH_MS - (Date.now() - started);
    if (wait > 0 && i + FETCH_AT_ONCE < fresh.length) await new Promise((r) => setTimeout(r, wait));
  }

  const forAi: Mail[] = [];
  const notes: string[] = [];
  const processed: { id: string; receivedAt: number }[] = [];
  const retry: Mail[] = [];
  /** Each mail read, by a rule or by the model (with the method and category it suggested). */
  const reads: { mail: Mail; parsed: NonNullable<ReturnType<typeof parseMail>>; ai?: AiRead }[] = [];
  for (const mail of mails) {
    if (!triage(mail).keep || matchesSender(mail.from, muted)) { processed.push({ id: mail.id, receivedAt: mail.receivedAt }); continue; }
    const parsed = parseMail(mail);
    if (parsed) reads.push({ mail, parsed });
    else forAi.push(mail);
  }

  let aiCalls = 0, aiSkipped = 0, aiDropped = 0, aiCapped = false;
  /** Mail the model set aside as not a payment, by kind, for the log; and pairs of mails it read as one payment ("idA|idB", both ways round). */
  const setAside: Partial<Record<Clutter, number>> = {};
  const same = new Set<string>();
  if (forAi.length && (!prep.ai || !process.env.ANTHROPIC_API_KEY)) {
    aiSkipped = forAi.length;
    // say how many, so a mail no rule knows does not just vanish
    notes.push(`${forAi.length} ${forAi.length === 1 ? "mail looked like money but no rule could read it" : "mails looked like money but no rule could read them"} (AI reading is ${prep.ai ? "not set up" : "off"})`);
  } else if (forAi.length) {
    const used = c.aiMonth === monthOf(startedAt) ? c.aiCalls : 0;
    for (let i = 0; i < forAi.length; i += AI_BATCH) {
      const batch = forAi.slice(i, i + AI_BATCH);
      if (used + aiCalls >= aiCap) { aiSkipped += batch.length; retry.push(...batch); aiCapped = true; continue; }
      aiCalls++;
      try {
        const { reads: answers, dropped, clutter } = await askClaude(ctx, c.userId, batch, read, !!range || forAi.length > AI_BATCH);
        aiDropped += dropped;
        for (const [kind, n] of Object.entries(clutter) as [Clutter, number][]) setAside[kind] = (setAside[kind] ?? 0) + n;
        const byId = new Map(batch.map((m) => [m.id, m]));
        // not a payment, or an answer that failed validation: asking again next hour would say the same
        const answered = new Set(answers.map((r) => r.mailId));
        for (const m of batch) if (!answered.has(m.id)) processed.push({ id: m.id, receivedAt: m.receivedAt });
        for (const r of answers) {
          reads.push({ mail: byId.get(r.mailId)!, parsed: r.parsed, ai: r });
          if (r.sameAs) { same.add(`${r.mailId}|${r.sameAs}`); same.add(`${r.sameAs}|${r.mailId}`); }
        }
      } catch (e) {
        if (e instanceof AiOff) {
          // turned off while this check ran: nothing was sent, and the rest is left as it would be with AI off
          aiCalls--;
          aiSkipped += forAi.length - i;
          notes.push("AI was turned off during this check, so mail no rule could read was left");
          break;
        }
        console.error("gmail-ai failed", e instanceof Error ? e.message : e);
        await reportServerError("gmail.ai", e, { batch: batch.length });
        aiSkipped += batch.length;
        retry.push(...batch);
        notes.push("AI reading failed for some mail; it will be retried");
      }
    }
    if (aiCapped) notes.push(`monthly AI limit reached, ${aiSkipped} mails waiting`);
    // so mail that named an amount and made no draft does not just vanish
    const aside = (Object.entries(setAside) as [Clutter, number][]).map(([kind, n]) => `${n} ${CLUTTER_LABEL[kind]}`);
    if (aside.length) notes.push(`not payments: ${aside.join(", ")}`);
  }

  // The past entries resolving looks at: the merchant's own (its category last time, the purchase
  // a refund returns) and those around each mail's day (already added?).
  const dates = reads.flatMap((r) => around(r.parsed.date));
  const transactions = reads.length ? await ctx.runQuery(internal.gmail.entriesFor, { userId: c.userId, notes: reads.map((r) => noteOf(r.parsed)), dates }) : [];
  const rctx: ResolveCtx = { accounts: read.accounts, categories: read.categories, transactions, settings: read.settings, currencies: read.currencies, accountMap: c.accountMap };
  // a currency with no saved rate is converted at today's rate from the public feed, fetched once per check
  const main = read.settings.mainCurrency.toUpperCase();
  const saved = new Set(read.currencies.filter((x) => x.rate > 0).map((x) => x.code.toUpperCase()));
  if (reads.some((r) => r.parsed.currency.toUpperCase() !== main && !saved.has(r.parsed.currency.toUpperCase()))) rctx.liveRates = (await latestRates(main)) ?? undefined;
  // what the user taught about a merchant wins over the rules' and the model's guesses; the merchant as read is kept to learn under
  // a connection from before gmailMemory that no check has claimed yet (the dry run reads without claiming) still carries them
  const merchants = read.merchantMap ?? c.merchantMap ?? {};
  const remember = (mail: Mail, resolved: ReturnType<typeof resolveParsed>, how: "rule" | "ai", summary?: string) =>
    candidateOf(mail, { ...resolved, proposal: applyMerchantMemory(resolved.proposal, resolved.proposal.note, merchants, read.categories) }, how, resolved.proposal.note, summary);
  const candidates: DraftCandidate[] = [];
  for (const { mail, parsed, ai } of reads) {
    const resolved = resolveParsed(parsed, mail, rctx);
    if (!ai) { candidates.push(remember(mail, resolved, "rule")); continue; }
    const p = resolved.proposal;
    if (!p.accountId && ai.accountId && p.type !== "transfer") p.accountId = ai.accountId;
    if (!p.categoryId && ai.categoryId && p.type !== "transfer") p.categoryId = ai.categoryId;
    candidates.push(remember(mail, { proposal: p, confidence: lowerConfidence(resolved.confidence, ai.confidence) }, "ai", ai.summary));
  }

  // no amount means a currency no rate could be found for: no ₹0 draft; the mail stays unread, so the next check tries again
  const waitingRate = candidates.filter((d) => d.proposal.amount === 0);
  if (waitingRate.length) notes.push(`${waitingRate.length} ${waitingRate.length === 1 ? "mail waits" : "mails wait"} for an exchange rate`);
  if (waiting) notes.push(`${waiting} older ${waiting === 1 ? "mail" : "mails"} waiting`);
  // New mail and a waiting draft are compared a day either way (dedup.ts), and an entry a draft already has is
  // within a day of that draft: two days around the days read (`dates` holds one already) reaches every draft that counts.
  const days = [...dates].sort();
  const openDrafts = days.length ? await ctx.runQuery(internal.gmail.openDraftsBetween, { userId: c.userId, from: addDays(days[0], -1), to: addDays(days[days.length - 1], 1) }) : [];
  const { inserts: folded, updates } = foldDrafts(candidates.filter((d) => d.proposal.amount !== 0), openDrafts, read.accounts.filter((a) => !a.deletedAt), same);
  // The other mail of a purchase whose first mail was already saved (the shop's receipt arriving after
  // the bank's alert was accepted): the entry exists, so this is nothing new. Remembered as read.
  const inserts = folded.filter((d) => {
    if (!read.saved.some(({ draft }) => samePayment(draft, d))) return true;
    for (const id of [d.messageId, ...d.extraMessageIds]) processed.push({ id, receivedAt: d.receivedAt });
    return false;
  });
  // waiting drafts are matched only where every day around them was read; the app matches the rest itself (shared/views draftMatches)
  const covered = new Set(dates);
  const matchable = openDrafts.filter((d) => d.matchedTransactionId || around(d.proposal.date).every((x) => covered.has(x)));
  return {
    scanned, whole,
    inserts: inserts.map((d) => ({ ...d, matchedTransactionId: matchEntry(d, transactions, read.accounts) })),
    updates,
    matches: [...laterMatches(matchable, transactions, read.accounts)].map(([id, transactionId]) => ({ id, transactionId })),
    learned: learnAccounts(prep, read),
    learnedMerchants: learnMerchants(prep.learnFrom, merchants, read.categories),
    aiCalls, aiSkipped, aiDropped, notes, processed,
    unread: unread.length, fetched: fresh.length, retryAt: retry.map((m) => m.receivedAt), aiCapped,
    // a check starts the look-back before syncedUpTo: hold it back so the mail skipped this time is in
    // the next window (where this one started, when older mail still waits)
    syncedUpTo: Math.min(startedAt, ...retry.map((m) => m.receivedAt + spanMs(c.lookbackDays)), ...(waiting ? [windowFrom + spanMs(c.lookbackDays)] : [])),
  };
}

/** One user's check, if none is running. Failures are recorded on the connection and never throw out of the cron. */
export const syncUser = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<{ ran: boolean; found?: number; error?: string }> => {
    const startedAt = Date.now();
    const prep: Prep | null = await ctx.runMutation(internal.gmail.claimSync, { userId, startedAt });
    if (!prep) return { ran: false };
    try {
      const got = await collect(ctx, prep, startedAt);
      await ctx.runMutation(internal.gmail.writeSync, {
        userId, startedAt,
        inserts: got.inserts, updates: got.updates, matches: got.matches, learned: got.learned, learnedMerchants: got.learnedMerchants,
        aiCalls: got.aiCalls, scanned: got.scanned, note: got.notes.join(" · ") || undefined,
        processed: got.processed, syncedUpTo: got.syncedUpTo, learnedRev: prep.rev, whole: got.whole,
      });
      return { ran: true, found: got.inserts.length };
    } catch (e) {
      const message = failureText(e);
      console.error("gmail sync failed", { userId, message: e instanceof Error ? e.message : message });
      // an expired Google grant is the user's to reconnect, not a bug
      if (!(e instanceof GmailAuthError)) await reportServerError("gmail.syncUser", e);
      await ctx.runMutation(internal.gmail.failSync, { userId, startedAt, error: message, reauth: e instanceof GmailAuthError });
      return { ran: true, error: message };
    }
  },
});

/**
 * One slice of reading back to a year: the newest unread mail between the slice's start and the
 * backfill's cursor, up to a check's SYNC_MAX. Once a slice is read the cursor moves to its start;
 * the next step follows a few seconds later, so the backfill runs on the server whether or not the
 * app is open. Gmail is fetched at the usual pace (half its per-user quota), one slice at a time,
 * and the AI reads only what the month leaves above BACKFILL_AI_RESERVE: when that runs out it
 * waits for next month (syncAll carries on).
 */
export const backfillStep = internalAction({
  args: { userId: v.id("users"), run: v.string() },
  handler: async (ctx, { userId, run }): Promise<void> => {
    const c = await ctx.runQuery(internal.gmail.connectionOf, { userId });
    if (!c?.backfill || c.backfill.run !== run || c.backfill.state !== "running" || c.status !== "ok") return;
    // new mail first, on time: the hourly check would mostly find a slice holding the connection
    if (!c.lastSyncAt || Date.now() - c.lastSyncAt >= HOUR_MS) await ctx.runAction(internal.gmail.syncUser, { userId });
    const startedAt = Date.now();
    if (!(await ctx.runMutation(internal.gmail.claimSync, { userId, startedAt }))) {
      // another check holds the connection, or it stopped being live (the next step ends above)
      await ctx.scheduler.runAfter(STEP_BUSY_MS, internal.gmail.backfillStep, { userId, run });
      return;
    }
    try {
      const prep = await ctx.runQuery(internal.gmail.prepareSync, { userId });
      const b = prep?.connection.backfill;
      if (!prep || !b) { await ctx.runMutation(internal.gmail.releaseSync, { userId }); return; }
      const used = prep.connection.aiMonth === monthOf(startedAt) ? prep.connection.aiCalls : 0;
      if (used >= BACKFILL_AI_CAP) {
        await ctx.runMutation(internal.gmail.releaseSync, { userId, run, waitingAi: true });
        return;
      }
      const token = await gmailApi.accessToken(await decryptText(prep.connection.refreshTokenEnc, prep.connection.iv));
      // once, for the progress bar: everything left to read
      const total = b.total ?? await countUnread(ctx, token, prep.connection, b.from, b.cursor);
      // the pace for time left starts after the count, which happens once
      const readingFrom = Date.now();
      const spanDays = Math.min(b.spanDays, MAX_SPAN_DAYS);
      const sliceStart = Math.max(b.from, b.cursor - spanDays * DAY_MS);
      const got = await collect(ctx, prep, startedAt, {
        token, afterMs: sliceStart, beforeMs: b.cursor + 1000, aiCap: BACKFILL_AI_CAP, savedSince: sliceStart - SAVED_SLACK_MS,
      });
      // a slice that held more than one check reads is read again (what was read is skipped), smaller next time
      let cursor = got.unread <= SYNC_MAX ? sliceStart : b.cursor;
      // mail the AI could not read stays ahead of the cursor, to be read again
      if (got.retryAt.length) cursor = Math.min(b.cursor, Math.max(cursor, Math.max(...got.retryAt) + 1000));
      const done = cursor <= b.from && !got.retryAt.length;
      const state = done ? "done" : got.aiCapped ? "waiting-ai" : "running";
      const retrying = got.retryAt.length > 0;
      await ctx.runMutation(internal.gmail.writeBackfill, {
        userId, run, startedAt,
        inserts: got.inserts, updates: got.updates, matches: got.matches, learned: got.learned, learnedMerchants: got.learnedMerchants,
        aiCalls: got.aiCalls, processed: got.processed, learnedRev: prep.rev,
        step: {
          cursor, spanDays: nextSpanDays(spanDays, got.unread, SYNC_MAX), total, read: got.fetched, state,
          // with the pause before the next step, which is part of the pace; a retry's longer wait isn't
          timedMs: Date.now() - readingFrom + (state === "running" && !retrying ? STEP_GAP_MS : 0),
        },
      });
      // the AI failed for a moment: give it time before asking again
      if (state === "running") await ctx.scheduler.runAfter(retrying ? STEP_RETRY_MS : STEP_GAP_MS, internal.gmail.backfillStep, { userId, run });
    } catch (e) {
      const message = failureText(e);
      console.error("gmail backfill failed", { userId, message: e instanceof Error ? e.message : message });
      if (!(e instanceof GmailAuthError)) await reportServerError("gmail.backfillStep", e);
      // a few failures in a row pause the connection, and the next step stops
      await ctx.runMutation(internal.gmail.failSync, { userId, startedAt, error: message, reauth: e instanceof GmailAuthError });
      if (!(e instanceof GmailAuthError)) await ctx.scheduler.runAfter(STEP_RETRY_MS, internal.gmail.backfillStep, { userId, run });
    }
  },
});

/** A backfill step that read nothing: let go of the connection, and say when it waits for next month's AI reads. */
export const releaseSync = internalMutation({
  args: { userId: v.id("users"), run: v.optional(v.string()), waitingAi: v.optional(v.boolean()) },
  handler: async (ctx, { userId, run, waitingAi }) => {
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c) return;
    const wait = waitingAi && c.backfill && c.backfill.run === run ? { backfill: { ...c.backfill, state: "waiting-ai" as const, lastStepAt: Date.now() } } : {};
    await ctx.db.patch(c._id, { syncingSince: undefined, ...wait });
  },
});

/**
 * One-off, after the folding rules change: let the next check read again the mails folded into a
 * user's open drafts. Receipts fold straight back into their alert; alerts that were wrongly
 * merged come back as drafts of their own. Open drafts with no amount (a currency with no rate)
 * are removed, so their mail is read again and converted. Drafts the user saved or dismissed are left alone.
 * `npx convex run gmail:releaseFolded '{"userId":"…"}'` (add --prod for production).
 */
export const releaseFolded = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<{ drafts: number; mails: number; unpriced: number }> => {
    const open = await ctx.db.query("drafts").withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "open")).collect();
    let drafts = 0, mails = 0, unpriced = 0;
    for (const d of open) {
      if (d.proposal.amount === 0) {
        await deleteSynced(ctx, userId, "drafts", d._id);
        await forgetSeen(ctx, userId, [d.messageId, ...d.extraMessageIds]);
        unpriced++;
        continue;
      }
      // a paired transfer's other side is folded in on purpose, and pairs again the same way: leave it
      if (!d.extraMessageIds.length || d.proposal.description?.includes(PAIRED_NOTE)) continue;
      mails += d.extraMessageIds.length;
      drafts++;
      await patchSynced(ctx, userId, d._id, { extraMessageIds: [] });
      await forgetSeen(ctx, userId, d.extraMessageIds);
    }
    // the mail forgotten here is anywhere in the look-back: the next check searches all of it
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (c) await ctx.db.patch(c._id, { searchedAllAt: undefined });
    return { drafts, mails, unpriced };
  },
});

/**
 * One-off, after the reading rules change: rebuild a user's waiting drafts under the current
 * rules. Open drafts are removed (except ones the user said are new) and the list of mails read
 * as "not money" is cleared, so the next check reads them all again. Saved and dismissed drafts,
 * and the entries made from them, are left alone, so nothing is offered twice.
 * `npx convex run gmail:rebuildOpenDrafts '{"userId":"…"}'` (add --prod for production).
 */
export const rebuildOpenDrafts = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<{ removed: number; forgotten: number }> => {
    const open = await ctx.db.query("drafts").withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "open")).collect();
    let removed = 0;
    for (const d of open) {
      if (d.keptNew) continue;
      await deleteSynced(ctx, userId, "drafts", d._id);
      await forgetSeen(ctx, userId, [d.messageId, ...d.extraMessageIds]);
      removed++;
    }
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    let forgotten = c?.processed?.length ?? 0;
    // and the next check searches the whole look-back for them, not only the last day
    if (c) await ctx.db.patch(c._id, { processed: undefined, searchedAllAt: undefined });
    // the first page here (its count is what is reported), any more scheduled
    const firstPage = await ctx.db.query("gmailSeen").withIndex("by_user_message", (q) => q.eq("userId", userId)).paginate({ numItems: 1000, cursor: null });
    for (const r of firstPage.page) {
      if (!r.processed) continue;
      await ctx.db.delete(r._id);
      forgotten++;
    }
    if (!firstPage.isDone) await ctx.scheduler.runAfter(0, internal.gmail.forgetAllSeen, { userId, before: Date.now(), processedOnly: true, cursor: firstPage.continueCursor });
    return { removed, forgotten };
  },
});

/**
 * One-off, after rebuildOpenDrafts: a check reads back one look-back from where the last one
 * ended, so mail between the look-back's start and that is never read again. This moves the end
 * back so the next check reads the whole look-back; what already has a draft is skipped as usual.
 * `npx convex run gmail:rereadLookback '{"userId":"…"}'` (add --prod for production).
 */
export const rereadLookback = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c?.syncedUpTo || c.readsFrom === undefined) return { moved: false };
    const syncedUpTo = Math.min(c.syncedUpTo, c.readsFrom + spanMs(c.lookbackDays));
    await ctx.db.patch(c._id, { syncedUpTo, searchedAllAt: undefined });
    return { moved: syncedUpTo !== c.syncedUpTo };
  },
});

/**
 * Dev: the text UnMoney reads from one of a user's mails and what the rules make of it, for
 * fixing a rule. `npx convex run gmail:readMail '{"userId":"…","messageId":"…","reason":"…"}'`
 */
export const readMail = internalAction({
  args: { userId: v.id("users"), reason: v.string(), messageId: v.string() },
  handler: async (ctx, { userId, reason, messageId }) => {
    await logBeforeReading(ctx, "readMail", userId, reason);
    const prep = await ctx.runQuery(internal.gmail.prepareSync, { userId });
    if (!prep) return { error: "not connected" };
    const token = await gmailApi.accessToken(await decryptText(prep.connection.refreshTokenEnc, prep.connection.iv));
    const mail = await gmailApi.getMail(token, messageId);
    return { from: mail.from, subject: mail.subject, text: mail.text, triage: triage(mail), parsed: parseMail(mail) };
  },
});

/**
 * Dev: every mail a Gmail search finds and what triage and the rules make of each, for finding
 * the money mail no rule reads. The text comes back only for mail kept but not read, and the
 * start of it for mail dropped. `npx convex run gmail:auditMail '{"userId":"…","reason":"…","q":"newer_than:30d (debited OR credited)"}'`
 */
export const auditMail = internalAction({
  args: { userId: v.id("users"), reason: v.string(), q: v.string(), max: v.optional(v.number()) },
  handler: async (ctx, { userId, reason, q, max = 500 }) => {
    await logBeforeReading(ctx, "auditMail", userId, reason);
    const prep = await ctx.runQuery(internal.gmail.prepareSync, { userId });
    if (!prep) return { error: "not connected" };
    const token = await gmailApi.accessToken(await decryptText(prep.connection.refreshTokenEnc, prep.connection.iv));
    const ids: string[] = [];
    for await (const page of gmailApi.listMessageIds(token, q)) {
      ids.push(...page);
      if (ids.length >= max) break;
    }
    const out = [];
    for (let i = 0; i < Math.min(ids.length, max); i += FETCH_AT_ONCE) {
      const started = Date.now();
      for (const mail of await Promise.all(ids.slice(i, i + FETCH_AT_ONCE).map((id) => gmailApi.getMail(token, id)))) {
        const verdict = triage(mail);
        const parsed = verdict.keep ? parseMail(mail) : null;
        out.push({
          id: mail.id, from: mail.from, subject: mail.subject, receivedAt: mail.receivedAt, triage: verdict.keep ? "keep" : verdict.reason,
          parsed: parsed && { rule: parsed.rule, type: parsed.type, amount: parsed.amount, currency: parsed.currency, merchant: parsed.merchantRaw },
          text: !verdict.keep ? cutText(mail.text, 300) : parsed ? undefined : cutText(mail.text, 1500),
        });
      }
      const wait = FETCH_BATCH_MS - (Date.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    return out;
  },
});

/** Dev: what a check would create for a user, without writing anything. `npx convex run gmail:dryRun '{"userId":"…","reason":"…"}'` */
export const dryRun = internalAction({
  args: { userId: v.id("users"), reason: v.string() },
  handler: async (ctx, { userId, reason }) => {
    await logBeforeReading(ctx, "dryRun", userId, reason);
    const prep = await ctx.runQuery(internal.gmail.prepareSync, { userId });
    if (!prep) return { error: "not connected" };
    const got = await collect(ctx, prep, Date.now());
    return { ...got, inserts: got.inserts.map((d) => ({ from: d.from, subject: d.subject, how: d.how, confidence: d.confidence, matched: !!d.matchedTransactionId, proposal: d.proposal })) };
  },
});

const draftFields = schema.tables.drafts.validator.fields;
const insertArg = v.object({
  source: draftFields.source, messageId: draftFields.messageId, extraMessageIds: draftFields.extraMessageIds, threadId: draftFields.threadId,
  receivedAt: draftFields.receivedAt, from: draftFields.from, subject: draftFields.subject, proposal: draftFields.proposal, merchant: draftFields.merchant,
  confidence: draftFields.confidence, how: draftFields.how, summary: draftFields.summary, matchedTransactionId: v.optional(v.id("transactions")),
});
const matchArg = v.object({ id: v.id("drafts"), transactionId: v.id("transactions") });
const updateArg = v.object({
  id: v.id("drafts"), extraMessageIds: v.array(v.string()), note: v.optional(v.string()), categoryId: v.optional(v.id("categories")), subcategoryId: v.optional(v.id("categories")),
  transfer: v.optional(v.object({ accountId: v.id("accounts"), toAccountId: v.id("accounts") })),
});
const merchantArg = schema.tables.gmailConnections.validator.fields.merchantMap;

/**
 * The outcome of a check: new drafts (once each), folded mails, open drafts that now match an
 * entry, what was learned, and the connection's bookkeeping.
 */
export const writeSync = internalMutation({
  args: {
    userId: v.id("users"), startedAt: v.number(), inserts: v.array(insertArg), updates: v.array(updateArg), matches: v.array(matchArg),
    learned: v.record(v.string(), v.id("accounts")), learnedMerchants: merchantArg, aiCalls: v.number(), scanned: v.number(), note: v.optional(v.string()),
    processed: v.optional(v.array(v.object({ id: v.string(), receivedAt: v.number() }))),
    /** Defaults to startedAt; earlier when some mail is to be retried. */
    syncedUpTo: v.optional(v.number()),
    /** The change number the check learned up to (prepareSync). */
    learnedRev: v.optional(v.number()),
    /** The check searched the whole look-back (wholeWindow). */
    whole: v.optional(v.boolean()),
  },
  handler: async (ctx, { userId, startedAt, inserts, updates, matches, learned, learnedMerchants = {}, aiCalls, scanned, note, processed = [], syncedUpTo = startedAt, learnedRev, whole }) => {
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c) return;
    const found = await writeDrafts(ctx, userId, startedAt, { inserts, updates, matches, processed });
    // rows no window can reach any more: well before where the next one starts, even when held back;
    // none while reading back to a year, whose slices skip what they find here
    if (!c.backfill || c.backfill.state === "done") {
      const reach = Math.min(startedAt, windowStart({ ...c, syncedUpTo }, startedAt)) - SEEN_KEEP_MS;
      for (const r of await ctx.db.query("gmailSeen").withIndex("by_user_received", (q) => q.eq("userId", userId).lt("receivedAt", reach)).take(200)) await ctx.db.delete(r._id);
    }
    const month = monthOf(startedAt);
    const entry = { at: startedAt, scanned, found, ...(note ? { note } : {}) };
    await ctx.db.patch(c._id, {
      lastSyncAt: startedAt, lastError: undefined, syncedUpTo, syncingSince: undefined, ...(learnedRev !== undefined ? { learnedRev } : {}), ...(whole ? { searchedAllAt: startedAt } : {}),
      ...learning(c, month, aiCalls, learned),
      log: [entry, ...c.log].slice(0, LOG_KEEP),
    });
    if (Object.keys(learnedMerchants).length) await rememberMerchants(ctx, c, learnedMerchants);
  },
});

/** The methods a check or a backfill slice learned, and the AI reads it used, as a patch to the connection. Merchants go to gmailMemory (rememberMerchants). */
function learning(c: Connection, month: string, aiCalls: number, learned: Record<string, Id<"accounts">>) {
  return {
    aiMonth: month, aiCalls: (c.aiMonth === month ? c.aiCalls : 0) + aiCalls,
    accountMap: { ...c.accountMap, ...learned },
  };
}

/**
 * A backfill slice's outcome: its drafts as a check writes them, and the backfill moved on. Its
 * slices stay out of the log; finishing adds one line for the whole read.
 */
export const writeBackfill = internalMutation({
  args: {
    userId: v.id("users"), run: v.string(), startedAt: v.number(), inserts: v.array(insertArg), updates: v.array(updateArg), matches: v.array(matchArg),
    learned: v.record(v.string(), v.id("accounts")), learnedMerchants: merchantArg, aiCalls: v.number(),
    processed: v.array(v.object({ id: v.string(), receivedAt: v.number() })), learnedRev: v.number(),
    step: v.object({ cursor: v.number(), spanDays: v.number(), total: v.number(), read: v.number(), timedMs: v.optional(v.number()), state: v.union(v.literal("running"), v.literal("waiting-ai"), v.literal("done")) }),
  },
  handler: async (ctx, { userId, run, startedAt, inserts, updates, matches, learned, learnedMerchants = {}, aiCalls, processed, learnedRev, step }) => {
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c) return;
    const found = await writeDrafts(ctx, userId, startedAt, { inserts, updates, matches, processed });
    const now = Date.now();
    // stopped or started again meanwhile: the drafts stand, the backfill is the newer one's
    const b = c.backfill && c.backfill.run === run ? c.backfill : undefined;
    const next = b && {
      ...b, cursor: step.cursor, spanDays: step.spanDays, total: step.total, read: b.read + step.read, found: b.found + found, state: step.state, lastStepAt: now,
      timedMs: (b.timedMs ?? 0) + (step.timedMs ?? 0), timedRead: (b.timedRead ?? 0) + (step.timedMs === undefined ? 0 : step.read),
      ...(step.state === "done" ? { finishedAt: now } : {}),
    };
    const finished = next?.state === "done" ? { at: startedAt, scanned: next.read, found: next.found, note: `Read back to 1 Jan ${next.year}` } : undefined;
    await ctx.db.patch(c._id, {
      syncingSince: undefined, learnedRev,
      ...learning(c, monthOf(startedAt), aiCalls, learned),
      ...(next ? { backfill: next } : {}),
      ...(finished ? { log: [finished, ...c.log].slice(0, LOG_KEEP) } : {}),
    });
    if (Object.keys(learnedMerchants).length) await rememberMerchants(ctx, c, learnedMerchants);
  },
});

/**
 * New drafts (once each), folded mails and open drafts that now match an entry; every mail
 * remembered as dealt with, and a running SIP's debits saved into it. How many drafts are new.
 */
async function writeDrafts(ctx: MutationCtx, userId: Id<"users">, startedAt: number, { inserts, updates, matches, processed }: { inserts: (typeof insertArg.type)[]; updates: (typeof updateArg.type)[]; matches: (typeof matchArg.type)[]; processed: { id: string; receivedAt: number }[] }): Promise<number> {
  let found = 0;
  const seen: SeenRow[] = processed.map((p) => ({ messageId: p.id, receivedAt: p.receivedAt, processed: true }));
  const fresh: { id: Id<"drafts">; date: string }[] = [];
  for (const d of inserts) {
    const dup = await ctx.db.query("drafts").withIndex("by_user_message", (q) => q.eq("userId", userId).eq("messageId", d.messageId)).first();
    if (dup) continue;
    // Already an entry. Its draft is pruned 90 days after it was saved and its seen row not long after, so
    // without this, reading the same year again would offer the mail a second time and double the entry.
    const saved = await ctx.db.query("transactions").withIndex("by_user_source", (q) => q.eq("userId", userId).eq("source.messageId", d.messageId)).first();
    if (saved) { seen.push(...seenOfDraft(d)); continue; }
    const id = await insertSynced(ctx, userId, "drafts", { ...d, status: "open" });
    if (d.proposal.type === "expense" && !d.matchedTransactionId) fresh.push({ id, date: d.proposal.date });
    seen.push(...seenOfDraft(d));
    found++;
  }
  for (const u of updates) {
    const d = await ctx.db.get(u.id);
    if (!d || d.userId !== userId || d.status !== "open") continue;
    const proposal = { ...d.proposal };
    if (u.note) proposal.note = u.note;
    if (u.categoryId) { proposal.categoryId = u.categoryId; proposal.subcategoryId = u.subcategoryId; }
    // the other side of a move between the user's own methods arrived: the draft is that transfer now
    if (u.transfer) {
      Object.assign(proposal, { type: "transfer" as const, accountId: u.transfer.accountId, toAccountId: u.transfer.toAccountId, categoryId: undefined, subcategoryId: undefined });
      if (!proposal.description?.includes(PAIRED_NOTE)) proposal.description = [proposal.description, PAIRED_NOTE].filter(Boolean).join(" · ");
    }
    await patchSynced(ctx, userId, u.id, { extraMessageIds: [...new Set([...d.extraMessageIds, ...u.extraMessageIds])], proposal });
    seen.push(...u.extraMessageIds.map((messageId) => ({ messageId, receivedAt: d.receivedAt })));
  }
  // the user may have saved, linked or said "it's new" while the check ran
  for (const m of matches) {
    const d = await ctx.db.get(m.id);
    if (!d || d.userId !== userId || d.status !== "open" || d.matchedTransactionId || d.keptNew) continue;
    const tx = await ctx.db.get(m.transactionId);
    if (!tx || tx.userId !== userId || tx.source) continue;
    await patchSynced(ctx, userId, m.id, { matchedTransactionId: m.transactionId });
  }
  await markSeen(ctx, userId, seen);
  // a debit of a SIP the user set goes straight into it, through the same op the app runs (docs/specs/sips.md)
  if (fresh.length) {
    const settings = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (settings?.sips?.some((x) => !x.stoppedAt)) {
      await runOps(ctx, userId, [{ id: `gmail-sips-${userId}-${startedAt}`, kind: "sips.saveDrafts", args: { draftIds: fresh.map((f) => f.id), draftDates: fresh.map((f) => f.date) }, at: startedAt }]);
    }
  }
  return found;
}

/**
 * What a failed check says in the app (Recent checks, the toast): Google's refusals and Gmail's rate
 * limit as they are worded here, anything else in plain words. The detail goes to the error report.
 */
const failureText = (e: unknown): string =>
  e instanceof GmailAuthError || e instanceof GmailSetupError || (e instanceof Error && e.message.startsWith("Gmail rate limit"))
    ? e.message
    : "Something went wrong on UnMoney's side. The next check will try again.";

/** A failed check: logged, and after a few in a row the connection pauses itself (or asks to reconnect when the grant is dead). */
export const failSync = internalMutation({
  args: { userId: v.id("users"), startedAt: v.number(), error: v.string(), reauth: v.boolean() },
  handler: async (ctx, { userId, startedAt, error, reauth }) => {
    const c = await ctx.db.query("gmailConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!c) return;
    const log = [{ at: startedAt, scanned: 0, found: 0, error }, ...c.log].slice(0, LOG_KEEP);
    let streak = 0;
    for (const l of log) { if (!l.error) break; streak++; }
    const status = reauth ? "reauth" : streak >= PAUSE_AFTER_FAILURES ? "paused" : c.status;
    await ctx.db.patch(c._id, { lastSyncAt: startedAt, lastError: error, status, log, syncingSince: undefined });
  },
});
