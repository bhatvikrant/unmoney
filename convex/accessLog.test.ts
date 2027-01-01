/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { SUPERADMIN_EMAIL } from "../shared/admin";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 3_600_000;
const RANGE = { from: "2026-01-01", to: "2026-12-31" };
const FIRST = { paginationOpts: { numItems: 50, cursor: null } };
const WHY = "They asked about a missed draft";

afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const [admin, user, other] = await t.run(async (ctx) => [
    await ctx.db.insert("users", { email: SUPERADMIN_EMAIL }),
    await ctx.db.insert("users", { email: "someone@example.com", name: "Some One" }),
    await ctx.db.insert("users", { email: "other@example.com" }),
  ]);
  const rows = () => t.run((ctx) => ctx.db.query("accessLog").collect());
  return { t, user, other, rows, asAdmin: t.withIdentity({ subject: `${admin}|s` }), asUser: t.withIdentity({ subject: `${user}|s` }) };
}

test("the dashboard, a person's sessions and the log itself stay shut until the visit is logged", async () => {
  const { asAdmin, user, other, rows } = await setup();
  await expect(asAdmin.query(api.admin.overview, RANGE)).rejects.toThrow(/access log/);
  await expect(asAdmin.query(api.admin.accessLog, FIRST)).rejects.toThrow(/access log/);
  await asAdmin.mutation(api.admin.open, {});
  expect((await asAdmin.query(api.admin.overview, RANGE)).users).toHaveLength(3);
  // opening the dashboard opens nobody, and opening one person opens only them
  await expect(asAdmin.query(api.admin.userSessions, { userId: user, limit: 5 })).rejects.toThrow(/access log/);
  await asAdmin.mutation(api.admin.openUser, { userId: user });
  expect(await asAdmin.query(api.admin.userSessions, { userId: user, limit: 5 })).toEqual([]);
  await expect(asAdmin.query(api.admin.userSessions, { userId: other, limit: 5 })).rejects.toThrow(/access log/);
  expect((await rows()).map((r) => [r.action, r.userId])).toEqual([["dashboard", undefined], ["sessions", user]]);
});

test("nobody else can open, read or write the log", async () => {
  const { t, asUser, user, rows } = await setup();
  for (const as of [asUser, t]) {
    await expect(as.mutation(api.admin.open, {})).rejects.toThrow(/Not allowed/);
    await expect(as.mutation(api.admin.openUser, { userId: user })).rejects.toThrow(/Not allowed/);
    await expect(as.query(api.admin.accessLog, FIRST)).rejects.toThrow(/Not allowed/);
  }
  expect(await rows()).toEqual([]);
});

test("the dashboard is logged at most once an hour, and a visit runs out", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { asAdmin, rows } = await setup();
  await asAdmin.mutation(api.admin.open, {});
  await asAdmin.mutation(api.admin.open, {});
  expect(await rows()).toHaveLength(1);
  vi.setSystemTime(Date.now() + 2 * HOUR);
  await expect(asAdmin.query(api.admin.overview, RANGE)).rejects.toThrow(/access log/);
  await asAdmin.mutation(api.admin.open, {});
  expect(await rows()).toHaveLength(2);
  await asAdmin.query(api.admin.overview, RANGE);
});

test("changing who has AI is logged per person, only when it changes something", async () => {
  const { asAdmin, user, other, rows } = await setup();
  await asAdmin.mutation(api.admin.setAi, { userIds: [user, other], on: true });
  await asAdmin.mutation(api.admin.setAi, { userIds: [user, other], on: true });
  await asAdmin.mutation(api.admin.setAi, { userIds: [user], on: false });
  expect((await rows()).map((r) => [r.action, r.userId])).toEqual([["aiOn", user], ["aiOn", other], ["aiOff", user]]);
});

test("the Gmail commands need a real reason, and are logged even when the read then fails", async () => {
  const { t, user, rows } = await setup();
  const run = (reason: string, userId: Id<"users"> = user) => [
    () => t.action(internal.gmail.readMail, { userId, reason, messageId: "m1" }),
    () => t.action(internal.gmail.auditMail, { userId, reason, q: "newer_than:1d" }),
    () => t.action(internal.gmail.dryRun, { userId, reason }),
  ];
  for (const reason of ["", "debug", " ".repeat(40), "x".repeat(501)]) for (const cmd of run(reason)) await expect(cmd()).rejects.toThrow(/Say why/);
  await expect(t.action(internal.gmail.dryRun, { userId: user } as never)).rejects.toThrow();
  expect(await rows()).toEqual([]);
  // no mailbox is connected here, so whatever they return or throw, nothing was read; the row is there all the same
  for (const cmd of run(WHY)) await cmd().catch(() => {});
  expect((await rows()).map((r) => [r.action, r.userId, r.reason])).toEqual([["readMail", user, WHY], ["auditMail", user, WHY], ["dryRun", user, WHY]]);
});

test("the log names people as they are now, newest first, and never one who deleted their account", async () => {
  const { t, asAdmin, asUser, user, rows } = await setup();
  await asAdmin.mutation(api.admin.open, {});
  await t.action(internal.gmail.dryRun, { userId: user, reason: "Some One asked about a draft" }).catch(() => {});
  expect((await asAdmin.query(api.admin.accessLog, FIRST)).page).toMatchObject([
    { action: "dryRun", person: "Some One", reason: "Some One asked about a draft" }, { action: "dashboard", person: null, reason: null },
  ]);
  vi.useFakeTimers();
  await asUser.mutation(api.account.deleteMyAccount, { confirm: "DELETE" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(JSON.stringify(await rows())).not.toMatch(new RegExp(`${user}|Some One`));
  // running the deletion's timers moved the clock past the visit
  await asAdmin.mutation(api.admin.open, {});
  expect((await asAdmin.query(api.admin.accessLog, FIRST)).page).toContainEqual(expect.objectContaining({ action: "dryRun", person: "Deleted account", reason: null }));
});

test("rows go after a year, not before", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { t, asAdmin, rows } = await setup();
  await asAdmin.mutation(api.admin.open, {});
  vi.setSystemTime(Date.now() + 364 * 24 * HOUR);
  await t.mutation(internal.accessLog.prune, {});
  expect(await rows()).toHaveLength(1);
  vi.setSystemTime(Date.now() + 2 * 24 * HOUR);
  await t.mutation(internal.accessLog.prune, {});
  expect(await rows()).toHaveLength(0);
});
