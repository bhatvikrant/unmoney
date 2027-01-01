/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { Op } from "../shared/ops";

const modules = import.meta.glob("./**/*.ts");

process.env.JWT_PRIVATE_KEY = "test key";
process.env.CONVEX_SITE_URL = "https://test.convex.site";

async function twoUsers() {
  const t = convexTest(schema, modules);
  const [a, b] = await t.run(async (ctx) => [await ctx.db.insert("users", { email: "a@x" }), await ctx.db.insert("users", { email: "b@x" })]);
  const store = () => t.run((ctx) => ctx.storage.store(new Blob(["receipt"], { type: "image/jpeg" })));
  return { t, a, b, asA: t.withIdentity({ subject: `${a}|s` }), asB: t.withIdentity({ subject: `${b}|s` }), store };
}

test("a claimed photo is served to its owner only", async () => {
  const { asA, asB, store } = await twoUsers();
  const id = await store();
  await asA.mutation(api.files.claim, { storageId: id });
  expect((await asA.action(api.files.links, { ids: [id] }))[id]).toBeTruthy();
  expect((await asB.action(api.files.links, { ids: [id] }))[id]).toBeNull();
});

test("owned names the caller's own files and no one else's", async () => {
  const { asA, asB, store } = await twoUsers();
  const [mine, theirs, nobodys] = [await store(), await store(), await store()];
  await asA.mutation(api.files.claim, { storageId: mine });
  await asB.mutation(api.files.claim, { storageId: theirs });
  expect(await asA.query(api.files.owned, { ids: [mine, theirs, nobodys] })).toEqual([mine]);
});

test("nobody can claim or delete another user's photo", async () => {
  const { t, asA, asB, store } = await twoUsers();
  const id = await store();
  await asA.mutation(api.files.claim, { storageId: id });
  await expect(asB.mutation(api.files.claim, { storageId: id })).rejects.toThrow(/someone else/);
  await expect(asB.mutation(api.files.remove, { id })).rejects.toThrow();
  expect(await t.run((ctx) => ctx.storage.getUrl(id))).toBeTruthy();
  await asA.mutation(api.files.remove, { id });
  expect(await t.run((ctx) => ctx.storage.getUrl(id))).toBeNull();
});

test("an upload nobody claimed is served to no one", async () => {
  const { asA, store } = await twoUsers();
  const id = await store();
  expect((await asA.action(api.files.links, { ids: [id] }))[id]).toBeNull();
});

test("the backfill gives photos from before owners existed to the user whose entry holds them", async () => {
  vi.useFakeTimers();
  // uploaded before owners were recorded
  vi.setSystemTime(new Date("2026-09-01T00:00:00Z"));
  const { t, a, asA, asB, store } = await twoUsers();
  const id = await store();
  await t.run(async (ctx) => {
    const groupId = await ctx.db.insert("accountGroups", { userId: a, name: "Cash", kind: "cash", order: 0 });
    const accountId = await ctx.db.insert("accounts", { userId: a, groupId, name: "Cash", initialBalance: 0, includeInTotals: true, hidden: false, order: 0, transferAsExpense: false });
    await ctx.db.insert("transactions", { userId: a, type: "expense", date: "2026-01-01", accountId, amount: 1, note: "", tags: [], photoIds: [id] });
  });
  // no owner yet: still served, so existing receipts keep showing until the backfill runs
  expect((await asB.action(api.files.links, { ids: [id] }))[id]).toBeTruthy();
  await t.mutation(internal.files.backfillOwners, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await asA.action(api.files.links, { ids: [id] }))[id]).toBeTruthy();
  expect((await asB.action(api.files.links, { ids: [id] }))[id]).toBeNull();
  vi.useRealTimers();
});

test("a file from before owners were recorded cannot be claimed by someone else", async () => {
  vi.useFakeTimers();
  const { asB, store } = await twoUsers();
  const id = await store();
  vi.advanceTimersByTime(2 * 60 * 60 * 1000);
  await expect(asB.mutation(api.files.claim, { storageId: id })).rejects.toThrow(/no longer be claimed/);
  vi.useRealTimers();
});

const path = (link: string | null) => link!.slice("https://test.convex.site".length);
const DAY = 24 * 60 * 60 * 1000;

test("a photo link opens the photo for an hour, and not once it is altered", async () => {
  vi.useFakeTimers();
  const { t, b, asA, store } = await twoUsers();
  const [id, other] = [await store(), await store()];
  await asA.mutation(api.files.claim, { storageId: id });
  await asA.mutation(api.files.claim, { storageId: other });
  const link = (await asA.action(api.files.links, { ids: [id] }))[id]!;
  expect(link).not.toContain("/api/storage/");
  const ok = await t.fetch(path(link));
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe("receipt");
  expect(ok.headers.get("content-type")).toBe("image/jpeg");
  const bad = [
    path(link).replace(id, other),
    path(link).replace(/u=[^&]+/, `u=${b}`),
    path(link).replace(/exp=\d+/, `exp=${Date.now() + 99 * DAY}`),
    path(link).replace(/sig=.*/, "sig="),
    `/photo/${id}`,
  ];
  for (const p of bad) expect((await t.fetch(p)).status, p).toBe(404);
  vi.advanceTimersByTime(60 * 60 * 1000 + 1);
  expect((await t.fetch(path(link))).status).toBe(404);
  vi.useRealTimers();
});

test("a link stops at once when the photo or the account is gone", async () => {
  const { t, a, asA, store } = await twoUsers();
  const [id, kept] = [await store(), await store()];
  for (const storageId of [id, kept]) await asA.mutation(api.files.claim, { storageId });
  const links = await asA.action(api.files.links, { ids: [id, kept] });
  await asA.mutation(api.files.remove, { id });
  expect((await t.fetch(path(links[id]))).status).toBe(404);
  await t.run((ctx) => ctx.db.delete(a));
  expect((await t.fetch(path(links[kept]))).status).toBe(404);
});

test("links need sign-in, and a file that is not a picture is a download", async () => {
  const { t, asA } = await twoUsers();
  const id = await t.run((ctx) => ctx.storage.store(new Blob(["<script>"], { type: "text/html" })));
  await expect(t.action(api.files.links, { ids: [id] })).rejects.toThrow(/Not signed in/);
  await asA.mutation(api.files.claim, { storageId: id });
  const res = await t.fetch(path((await asA.action(api.files.links, { ids: [id] }))[id]));
  expect(res.headers.get("content-type")).toBe("application/octet-stream");
  expect(res.headers.get("content-disposition")).toBe("attachment");
});

test("the old query hands out no links", async () => {
  const { asA, store } = await twoUsers();
  const id = await store();
  await asA.mutation(api.files.claim, { storageId: id });
  expect(await asA.query(api.files.urls, { ids: [id] })).toEqual({ [id]: null });
});

/** A ledger with a cash account, and the nightly jobs run on a given day. */
async function ledger() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T00:00:00Z"));
  const u = await twoUsers();
  const { t, a, asA } = u;
  const { accountId, categoryId } = await t.run(async (ctx) => {
    const groupId = await ctx.db.insert("accountGroups", { userId: a, name: "Cash", kind: "cash", order: 0 });
    return {
      accountId: await ctx.db.insert("accounts", { userId: a, groupId, name: "Cash", initialBalance: 0, includeInTotals: true, hidden: false, order: 0, transferAsExpense: false }),
      categoryId: await ctx.db.insert("categories", { userId: a, type: "expense", name: "Food", order: 0 }),
    };
  });
  let n = 0;
  const op = async (kind: string, args: unknown) => {
    const [r] = await asA.mutation(api.sync.apply, { ops: [{ id: `op${++n}`, kind, args, at: Date.now() } as Op] });
    if (r.status !== "applied") throw new Error(r.error);
    return Object.values(r.idMap)[0] as Id<"transactions">;
  };
  const photo = async () => { const id = await u.store(); await asA.mutation(api.files.claim, { storageId: id }); return id; };
  const add = (photoIds: Id<"_storage">[], amount = 100) => op("transactions.create", { type: "expense", date: "2027-01-01", accountId, categoryId, amount, note: "", tags: [], photoIds });
  const night = async (days: number) => {
    vi.advanceTimersByTime(days * DAY);
    await t.mutation(internal.files.sweepUnused, {});
    await t.mutation(internal.files.sweepUnclaimed, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const exists = (id: Id<"_storage">) => t.run(async (ctx) => !!(await ctx.db.system.get(id)));
  const owners = () => t.run(async (ctx) => (await ctx.db.query("fileOwners").collect()).length);
  return { ...u, op, photo, add, night, exists, owners };
}

test("a deleted entry's photo is kept for Undo, then deleted", async () => {
  const { op, photo, add, night, exists, owners } = await ledger();
  const [id, kept] = [await photo(), await photo()];
  const tx = await add([id]);
  await add([kept]);
  await op("transactions.remove", { id: tx });
  await night(13);
  expect(await exists(id)).toBe(true);
  await night(2);
  expect(await exists(id)).toBe(false);
  expect(await exists(kept)).toBe(true);
  expect(await owners()).toBe(1);
  await night(60);
  expect(await exists(kept)).toBe(true);
  vi.useRealTimers();
});

test("Undo keeps the photo", async () => {
  const { t, op, photo, add, night, exists } = await ledger();
  const id = await photo();
  const tx = await add([id]);
  const row = await t.run((ctx) => ctx.db.get(tx));
  await op("transactions.remove", { id: tx });
  await op("transactions.restoreRows", { rows: [{ ...row, fromBackupId: tx }] });
  await night(30);
  expect(await exists(id)).toBe(true);
  vi.useRealTimers();
});

test("a photo another entry still holds is kept, and one taken off an entry goes", async () => {
  const { t, op, photo, add, night, exists } = await ledger();
  const [shared, dropped] = [await photo(), await photo()];
  const one = await add([shared, dropped]);
  await op("transactions.copy", { id: one, useToday: false });
  const row = (await t.run((ctx) => ctx.db.get(one)))!;
  // the copy holds both; take `dropped` off each, and delete the first
  const all = await t.run((ctx) => ctx.db.query("transactions").collect());
  for (const e of all) await op("transactions.update", { id: e._id, type: "expense", date: row.date, accountId: row.accountId, categoryId: row.categoryId, amount: row.amount, note: "", tags: [], photoIds: [shared] });
  await op("transactions.remove", { id: one });
  await night(15);
  expect(await exists(dropped)).toBe(false);
  expect(await exists(shared)).toBe(true);
  vi.useRealTimers();
});

test("a photo only a merge record still names is kept, as unmerge puts it back", async () => {
  const { t, op, photo, add, night, exists } = await ledger();
  const id = await photo();
  const [keepId, removeId] = [await add([]), await add([id])];
  await op("transactions.merge", { keepId, removeId });
  const e = (await t.run((ctx) => ctx.db.get(keepId)))!;
  await op("transactions.update", { id: keepId, type: "expense", date: e.date, accountId: e.accountId, categoryId: e.categoryId, amount: e.amount, note: "", tags: [], photoIds: [] });
  await night(15);
  expect(await exists(id)).toBe(true);
  vi.useRealTimers();
});

test("naming someone else's photo neither keeps nor deletes it", async () => {
  const { asB, store, op, add, night, exists } = await ledger();
  const theirs = await store();
  await asB.mutation(api.files.claim, { storageId: theirs });
  const tx = await add([theirs]);
  const marked = await add([]);
  await op("transactions.remove", { id: tx });
  await op("transactions.remove", { id: marked });
  await night(10);
  expect(await exists(theirs)).toBe(true);
  // no entry of B's holds it: gone on B's own clock, whatever A's entries say
  await add([theirs]);
  await night(5);
  expect(await exists(theirs)).toBe(false);
  vi.useRealTimers();
});

test("an upload never claimed goes after a day; one from before owners were recorded stays", async () => {
  const { store, night, exists } = await ledger();
  const fresh = await store();
  await night(0);
  expect(await exists(fresh)).toBe(true);
  await night(2);
  expect(await exists(fresh)).toBe(false);
  vi.useRealTimers();
});

test("recheckAll finds photos orphaned before marks, and spares held ones and waiting imports", async () => {
  const { t, a, store, photo, add, night, exists } = await ledger();
  const [orphan, held] = [await photo(), await photo()];
  await add([held]);
  await t.run(async (ctx) => { for (const o of await ctx.db.query("fileOwners").collect()) await ctx.db.patch(o._id, { unusedSince: undefined }); });
  const file = await store();
  await t.mutation(internal.imports.addPending, { userId: a, storageId: file, name: "x.xlsx", size: 1 });
  await night(30);
  expect(await exists(orphan)).toBe(true);
  await t.mutation(internal.files.recheckAll, {});
  await night(15);
  expect(await exists(orphan)).toBe(false);
  expect(await exists(held)).toBe(true);
  expect(await exists(file)).toBe(true);
  vi.useRealTimers();
});

test("wiping a ledger with many photos marks them all", async () => {
  const { t, op, photo, add, night, owners } = await ledger();
  const ids: Id<"transactions">[] = [];
  for (let i = 0; i < 45; i++) ids.push(await add([await photo(), await photo(), await photo()], 100 + i));
  await op("transactions.bulkRemove", { ids });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  await night(15);
  expect(await owners()).toBe(0);
  vi.useRealTimers();
});
