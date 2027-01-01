/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { AI_CONSENT_VERSION } from "../shared/aiConsent";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";

const modules = import.meta.glob("./**/*.ts");

/** A user who has finished setup (rupees), with a payment method and an expense category to send fill-ups to. */
async function setup(currency = "INR") {
  process.env.CONVEX_SITE_URL = "https://example.convex.site";
  process.env.SITE_URL = "https://app.test";
  const t = convexTest(schema, modules);
  const user = async (email: string) => {
    const userId = await t.run((ctx) => ctx.db.insert("users", { email }));
    const as = t.withIdentity({ subject: `${userId}|s` });
    await as.mutation(api.sync.apply, { ops: [{ id: `${email}-onboard`, kind: "settings.completeOnboarding", args: { currency }, at: 1 }] });
    const [account] = (await as.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[];
    const categories = (await as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[];
    const category = categories.find((c) => c.type === "expense" && !c.parentId)!;
    const income = categories.find((c) => c.type === "income" && !c.parentId)!;
    const entries = () => t.run((ctx) => ctx.db.query("transactions").withIndex("by_user_date", (q) => q.eq("userId", userId)).collect());
    return { userId, as, account, category, income, entries };
  };
  const post = (url: string, body: unknown) => t.fetch(new URL(url).pathname, { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { t, user, post };
}

/** What UnFuel's server sends (its convex/unMoney.ts). */
const fillUp = (over: Record<string, unknown> = {}) => ({
  v: 1, source: "unfuel", ref: "k971t4mbtx298d31bnmzv6hcns8k17n5", amount: "1000.00", currency: "INR", date: "2026-11-27", time: "18:04",
  note: "Fuel", description: "9.72 L petrol · My vehicle · Indian Oil · Sri Sai Fuel Station", category: "Fuel", ...over,
});

test("a fill-up posted to the link becomes an expense where the link says, once", async () => {
  const { user, post } = await setup();
  const a = await user("a@x");
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  expect(url).toMatch(/^https:\/\/example\.convex\.site\/unfuel\/[A-Za-z0-9_-]{43}$/);

  const res = await post(url, fillUp());
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("Added to UnMoney.");
  const [entry] = await a.entries();
  // where it is in the app, for UnFuel to link to: the same for a post of one already in
  expect(res.headers.get("X-UnMoney-Url")).toBe(`https://app.test/t/${entry._id}`);
  expect(entry).toMatchObject({
    type: "expense", date: "2026-11-27", time: "18:04", amount: 100_000, accountId: a.account._id, categoryId: a.category._id,
    note: "Fuel", description: "9.72 L petrol · My vehicle · Indian Oil · Sri Sai Fuel Station", tags: [], photoIds: [],
  });
  // the entry has a change number, so every device's copy picks it up like any other
  expect(entry.rev).toBeGreaterThan(0);

  // UnFuel retries a post whose reply it never got: the same fill-up adds nothing
  const again = await post(url, fillUp({ amount: "1200.00" }));
  expect(again.status).toBe(200);
  expect(await again.text()).toBe("Already in UnMoney.");
  expect(again.headers.get("X-UnMoney-Url")).toBe(`https://app.test/t/${entry._id}`);
  expect(await a.entries()).toHaveLength(1);
  expect(await a.as.query(api.unFuel.linkStatus, {})).toMatchObject({ received: 1, accountId: a.account._id, categoryId: a.category._id });

  // another fill-up is another entry
  expect((await post(url, fillUp({ ref: "another_fill-up", amount: "550.5", time: null }))).status).toBe(200);
  const entries = await a.entries();
  expect(entries).toHaveLength(2);
  expect(entries.find((e) => e.amount === 55_050)?.time).toBeUndefined();
});

test("a link that was never made, was turned off or was replaced adds nothing", async () => {
  const { user, post } = await setup();
  const a = await user("a@x");
  const where = { accountId: a.account._id, categoryId: a.category._id };
  expect((await post("https://example.convex.site/unfuel/not-a-real-token-at-all", fillUp())).status).toBe(401);
  expect((await post("https://example.convex.site/unfuel/", fillUp())).status).toBe(401);

  const first = await a.as.action(api.unFuel.createLink, where);
  const second = await a.as.action(api.unFuel.createLink, where);
  expect((await post(first.url, fillUp())).status).toBe(401);
  expect((await post(second.url, fillUp())).status).toBe(200);

  await a.as.mutation(api.unFuel.revokeLink, {});
  expect(await a.as.query(api.unFuel.linkStatus, {})).toBeNull();
  expect((await post(second.url, fillUp({ ref: "after" }))).status).toBe(401);
  expect(await a.entries()).toHaveLength(1);
});

test("a body that is not a fill-up is refused whole", async () => {
  const { user, post } = await setup();
  const a = await user("a@x");
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  const bad: unknown[] = [
    "not json", "[]", "null", fillUp({ v: 2 }), fillUp({ source: "someone-else" }), fillUp({ ref: "" }), fillUp({ ref: "has spaces" }), fillUp({ ref: "x".repeat(65) }),
    fillUp({ amount: 1000 }), fillUp({ amount: "-5" }), fillUp({ amount: "1,000.00" }), fillUp({ amount: "abc" }), fillUp({ currency: "rupees" }),
    fillUp({ date: "27/11/2026" }), fillUp({ date: "2026-02-31" }), fillUp({ date: "2026-27-11" }),
  ];
  for (const body of bad) expect((await post(url, body)).status, JSON.stringify(body)).toBe(400);
  expect((await post(url, fillUp({ amount: "0" }))).status).toBe(400);
  expect((await post(url, "x".repeat(10_001))).status).toBe(413);
  expect(await a.entries()).toEqual([]);
});

test("long or odd text is cut and cleaned, never trusted", async () => {
  const { user, post } = await setup();
  const a = await user("a@x");
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  await post(url, fillUp({ note: `  ${"n".repeat(100)}  `, description: `line one\nline two ${"d".repeat(300)}`, time: "25:99" }));
  const [entry] = await a.entries();
  expect(entry.note).toHaveLength(60);
  expect(entry.description).toHaveLength(200);
  expect(entry.description).not.toContain("\n");
  expect(entry.time).toBeUndefined();
  // no note at all still files under something
  await post(url, fillUp({ ref: "no-note", note: 42, description: null }));
  expect((await a.entries()).find((e) => e.note === "Fuel" && !e.description)).toBeDefined();
});

test("a fill-up in another currency is refused with the reason, not guessed at a rate", async () => {
  const { user, post } = await setup("USD");
  const a = await user("a@x");
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  const res = await post(url, fillUp());
  expect(res.status).toBe(422);
  expect(await res.text()).toBe("This fill-up is in INR and your UnMoney is in USD.");
  expect(await a.entries()).toEqual([]);
  // dollars and cents land as cents
  expect((await post(url, fillUp({ currency: "USD", amount: "45.5" }))).status).toBe(200);
  expect((await a.entries())[0].amount).toBe(4550);
});

test("the link's entries can only go to the user's own payment method and expense category", async () => {
  const { user } = await setup();
  const a = await user("a@x"), b = await user("b@x");
  await expect(a.as.action(api.unFuel.createLink, { accountId: b.account._id, categoryId: a.category._id })).rejects.toThrow(/payment method/);
  await expect(a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: b.category._id })).rejects.toThrow(/expense category/);
  await expect(a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.income._id })).rejects.toThrow(/expense category/);
  expect(await a.as.query(api.unFuel.linkStatus, {})).toBeNull();

  await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  await expect(a.as.mutation(api.unFuel.setTarget, { accountId: b.account._id, categoryId: a.category._id })).rejects.toThrow(/payment method/);
  await expect(b.as.mutation(api.unFuel.setTarget, { accountId: b.account._id, categoryId: b.category._id })).rejects.toThrow(/Make a link first/);
});

test("one user's link never touches another's ledger, and changing where entries go keeps the link", async () => {
  const { user, post } = await setup();
  const a = await user("a@x"), b = await user("b@x");
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  await b.as.action(api.unFuel.createLink, { accountId: b.account._id, categoryId: b.category._id });
  await post(url, fillUp());
  expect(await a.entries()).toHaveLength(1);
  expect(await b.entries()).toEqual([]);

  const other = ((await a.as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[]).find((c) => c.type === "expense" && !c.parentId && c._id !== a.category._id)!;
  await a.as.mutation(api.unFuel.setTarget, { accountId: a.account._id, categoryId: other._id });
  expect((await post(url, fillUp({ ref: "second" }))).status).toBe(200);
  expect((await a.entries()).map((e) => e.categoryId).sort()).toEqual([a.category._id, other._id].sort());
});

test("a deleted payment method refuses the fill-up with what to do; once fixed, the same fill-up goes through", async () => {
  const { user, post } = await setup();
  const a = await user("a@x");
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  await a.as.mutation(api.sync.apply, { ops: [{ id: "del", kind: "accounts.remove", args: { id: a.account._id }, at: 2 }] });
  const res = await post(url, fillUp());
  expect(res.status).toBe(422);
  expect(await res.text()).toMatch(/could not add it: .*More › UnFuel/);
  expect(await a.entries()).toEqual([]);

  const next = ((await a.as.query(api.sync.table, { table: "accounts" })) as Doc<"accounts">[]).find((x) => !x.deletedAt && x._id !== a.account._id)!;
  await a.as.mutation(api.unFuel.setTarget, { accountId: next._id, categoryId: a.category._id });
  expect((await post(url, fillUp())).status).toBe(200);
  expect((await a.entries())[0].accountId).toBe(next._id);
});

test("signed out, there is no link to see or make", async () => {
  const { t, user } = await setup();
  const a = await user("a@x");
  expect(await t.query(api.unFuel.linkStatus, {})).toBeNull();
  await expect(t.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id })).rejects.toThrow(/Not signed in/);
  await expect(t.mutation(api.unFuel.revokeLink, {})).rejects.toThrow(/Not signed in/);
});

test("migrations:unFuelLinks moves a link from the old table, where it works as before; a link made in between wins", async () => {
  const { t, user, post } = await setup();
  const [a, b] = [await user("a@x"), await user("b@x")];
  const urls: string[] = [];
  // as production holds them before the rename: each link in the old table
  for (const u of [a, b]) {
    urls.push((await u.as.action(api.unFuel.createLink, { accountId: u.account._id, categoryId: u.category._id })).url);
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...link } = (await ctx.db.query("unFuelLinks").withIndex("by_user", (q) => q.eq("userId", u.userId)).unique())!;
      await ctx.db.insert("unfuelLinks", { ...link, received: 3 });
      await ctx.db.delete(_id);
    });
  }
  expect((await post(urls[0], fillUp())).status).toBe(401);
  const again = (await b.as.action(api.unFuel.createLink, { accountId: b.account._id, categoryId: b.category._id })).url;

  expect(await t.mutation(internal.migrations.unFuelLinks, {})).toBe(1);
  expect(await t.run((ctx) => ctx.db.query("unfuelLinks").collect())).toEqual([]);
  expect(await a.as.query(api.unFuel.linkStatus, {})).toMatchObject({ received: 3, accountId: a.account._id });
  expect(await (await post(urls[0], fillUp())).text()).toBe("Added to UnMoney.");
  expect(await a.entries()).toHaveLength(1);
  expect((await post(urls[1], fillUp({ ref: "bOld" }))).status).toBe(401);
  expect((await post(again, fillUp({ ref: "bNew" }))).status).toBe(200);
  expect(await b.as.query(api.unFuel.linkStatus, {})).toMatchObject({ received: 1 });

  // again: nothing left to move
  expect(await t.mutation(internal.migrations.unFuelLinks, {})).toBe(0);
  expect(await t.run((ctx) => ctx.db.query("unFuelLinks").collect())).toHaveLength(2);
});

test("the first upkeep entry picks a category of the user's that fits, or makes one named like theirs; the user can change it, and a new link keeps it", async () => {
  const { t, user, post } = await setup();
  const a = await user("a@x");
  const categories = (await a.as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[];
  const transport = categories.find((c) => c.type === "expense" && c.name === "Transport")!;
  const other = categories.find((c) => c.type === "expense" && !c.parentId && c._id !== a.category._id && c._id !== transport._id)!;
  await expect(a.as.mutation(api.unFuel.setUpkeepTarget, { categoryId: other._id })).rejects.toThrow("Make a link first");
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  const service = (ref: string) => fillUp({ ref, kind: "upkeep", note: "Second free service", description: "Service · My vehicle · 5,362 km", time: null });
  const named = (id?: string) => t.run(async (ctx) => (id ? (await ctx.db.get(id as Doc<"categories">["_id"]))?.name : undefined));

  // UnMoney's starting categories have no service one: one is made under Transport, in their Title Case
  const r1 = await post(url, service("service_1")); expect(await r1.text()).toBe("Added to UnMoney.");
  const first = (await a.as.query(api.unFuel.linkStatus, {}))!;
  expect(first.upkeepCategoryId).toBe(transport._id);
  expect(await named(first.upkeepSubcategoryId)).toBe("Vehicle Service");
  // the next goes to the same one, and makes nothing more
  expect((await post(url, service("service_2"))).status).toBe(200);
  expect((await a.entries()).filter((e) => e.subcategoryId === first.upkeepSubcategoryId)).toHaveLength(2);
  expect(await t.run((ctx) => ctx.db.query("categories").collect()).then((cs) => cs.filter((c) => c.name === "Vehicle Service"))).toHaveLength(1);
  // a fill-up still goes where fill-ups go
  expect((await post(url, fillUp({ ref: "fill_1" }))).status).toBe(200);
  expect((await a.entries()).find((e) => e.note === "Fuel")?.categoryId).toBe(a.category._id);

  // changed by the user: theirs from then on; only their own expense categories
  await a.as.mutation(api.unFuel.setUpkeepTarget, { categoryId: other._id });
  await expect(a.as.mutation(api.unFuel.setUpkeepTarget, { categoryId: a.income._id })).rejects.toThrow("Pick an expense category");
  expect((await post(url, service("service_3"))).status).toBe(200);
  // a new link keeps it
  const { url: url2 } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  expect(await a.as.query(api.unFuel.linkStatus, {})).toMatchObject({ upkeepCategoryId: other._id });
  expect((await post(url2, service("service_4"))).status).toBe(200);
  expect((await a.entries()).filter((e) => e.categoryId === other._id)).toHaveLength(2);
});

test("an upkeep entry goes to a service category the user already has", async () => {
  const { user, post } = await setup();
  const a = await user("b@x");
  const categories = (await a.as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[];
  const transport = categories.find((c) => c.type === "expense" && c.name === "Transport")!;
  await a.as.mutation(api.sync.apply, { ops: [{ id: "b-sub", kind: "categories.create", args: { type: "expense", name: "Bike servicing", parentId: transport._id }, at: 2 }] });
  const sub = ((await a.as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[]).find((c) => c.name === "Bike servicing")!;
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
  expect((await post(url, fillUp({ kind: "upkeep", note: "Service" }))).status).toBe(200);
  expect((await a.entries())[0]).toMatchObject({ categoryId: transport._id, subcategoryId: sub._id });
});

test("with AI on, Claude reads the category names and its pick is used when it holds up; when it does not, the rules decide", async () => {
  const { t, user, post } = await setup();
  process.env.ANTHROPIC_API_KEY = "test-key";
  const asked: unknown[] = [];
  let answer: unknown = { use: null, create: { name: "Bike upkeep", parent: 4 } };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 300, output_tokens: 20 } }), { status: 200, headers: { "content-type": "application/json" } });
  });
  try {
    const a = await user("ai@x");
    await t.run(async (ctx) => { await ctx.db.patch(a.userId, { aiEnabled: true }); await ctx.db.insert("aiConsents", { userId: a.userId, version: AI_CONSENT_VERSION, agreedAt: 1 }); });
    const cats = ((await a.as.query(api.sync.table, { table: "categories" })) as Doc<"categories">[]).filter((c) => c.type === "expense" && !c.parentId).sort((x, y) => x.order - y.order);
    const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id });
    expect((await post(url, fillUp({ ref: "s1", kind: "upkeep", note: "Service" }))).status).toBe(200);
    // the names only, by number
    const sent = JSON.parse((asked[0] as { messages: { content: string }[] }).messages[0].content);
    expect(sent.categories.slice(0, 4).map((c: { name: string }) => c.name)).toEqual(cats.slice(0, 4).map((c) => c.name));
    expect(JSON.stringify(sent)).not.toContain(a.category._id);
    const status = (await a.as.query(api.unFuel.linkStatus, {}))!;
    expect(status.upkeepCategoryId).toBe(cats[3]._id);
    expect(await t.run(async (ctx) => (await ctx.db.get(status.upkeepSubcategoryId!))?.name)).toBe("Bike upkeep");
    // once picked, Claude is not asked again
    expect((await post(url, fillUp({ ref: "s2", kind: "upkeep", note: "Service" }))).status).toBe(200);
    expect(asked).toHaveLength(1);

    // an answer that points at nothing of theirs: the rules decide
    const b = await user("ai2@x");
    await t.run(async (ctx) => { await ctx.db.patch(b.userId, { aiEnabled: true }); await ctx.db.insert("aiConsents", { userId: b.userId, version: AI_CONSENT_VERSION, agreedAt: 1 }); });
    answer = { use: 999, create: null };
    const { url: url2 } = await b.as.action(api.unFuel.createLink, { accountId: b.account._id, categoryId: b.category._id });
    expect((await post(url2, fillUp({ ref: "s3", kind: "upkeep", note: "Service" }))).status).toBe(200);
    const s2 = (await b.as.query(api.unFuel.linkStatus, {}))!;
    expect(await t.run(async (ctx) => (await ctx.db.get(s2.upkeepSubcategoryId!))?.name)).toBe("Vehicle Service");
  } finally {
    vi.unstubAllGlobals();
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test("fill-ups and upkeep keep arriving in the right place after their category moved, whatever became of its old main one", async () => {
  const { t, user, post } = await setup();
  const a = await user("a@x");
  const add = async (name: string, parentId?: Doc<"categories">["_id"]) => t.run((ctx) => ctx.db.insert("categories", { userId: a.userId, type: "expense", name, parentId, order: 90 }));
  const [old, next] = [await add("Old"), await add("Next")];
  const petrol = await add("Petrol", old);
  let n = 0;
  const op = async (kind: string, args: unknown) => {
    const [r] = await a.as.mutation(api.sync.apply, { ops: [{ id: `mv${++n}`, kind, args, at: 10 + n }] });
    expect(r.status).toBe("applied");
  };
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: old, subcategoryId: petrol });
  await a.as.mutation(api.unFuel.setUpkeepTarget, { categoryId: old, subcategoryId: petrol });
  const arrives = async (categoryId: string, subcategoryId?: string) => {
    for (const kind of [undefined, "upkeep"]) {
      const res = await post(url, fillUp({ ref: `ref${++n}aaaaaaaaaaaaaaaaaaaaaaaaaa`, kind }));
      expect([res.status, await res.text()]).toEqual([200, "Added to UnMoney."]);
      const last = (await a.entries()).sort((x, y) => x._creationTime - y._creationTime).at(-1)!;
      expect([last.categoryId, last.subcategoryId]).toEqual([categoryId, subcategoryId]);
    }
    expect(await a.as.query(api.unFuel.linkStatus)).toMatchObject({ categoryId, upkeepCategoryId: categoryId });
  };
  await arrives(old, petrol);
  await op("categories.update", { id: petrol, parentId: null });
  await op("categories.remove", { id: old });
  await arrives(petrol);
  await op("categories.update", { id: petrol, parentId: next });
  await arrives(next, petrol);
});

test("a fill-up for a category that was deleted is refused with what to do, rather than filed where the user no longer looks", async () => {
  const { t, user, post } = await setup();
  const a = await user("a@x");
  const sub = await t.run((ctx) => ctx.db.insert("categories", { userId: a.userId, type: "expense", name: "Petrol", parentId: a.category._id, order: 90 }));
  const { url } = await a.as.action(api.unFuel.createLink, { accountId: a.account._id, categoryId: a.category._id, subcategoryId: sub });
  for (const id of [sub, a.category._id]) {
    await a.as.mutation(api.sync.apply, { ops: [{ id: `del${id}`, kind: "categories.remove", args: { id }, at: 5 }] });
    const res = await post(url, fillUp());
    expect([res.status, await res.text()]).toEqual([422, expect.stringContaining("category has been deleted")]);
  }
  expect(await a.entries()).toEqual([]);
});
