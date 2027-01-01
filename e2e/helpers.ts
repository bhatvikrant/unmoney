import { expect, test as base, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";
import { writeFileSync } from "node:fs";
import type { FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Op } from "../shared/ops";
import { BACKEND_URL } from "./ports.ts";
import { convex } from "./stack.ts";

/** Set by src/pages/auth/SignIn.tsx in builds made for these tests. */
type SignIn = { __e2eSignIn?: (params: Record<string, string>) => Promise<void> };
type Entry = FunctionReturnType<typeof api.sync.transactionsPage>["page"][number];
type Cat = Id<"categories">;
type Method = Id<"accounts">;

/** Today where the browser is (playwright.config.ts), so every entry falls in the month the screens open on. */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

/** One phone: its own storage, its own offline queue, and the network switched on and off on its own. */
export class Device {
  readonly page: Page;
  readonly context: BrowserContext;
  /** Everything the app said in a toast, as they are gone again after a few seconds. */
  readonly said: string[] = [];
  readonly crashed: string[] = [];
  constructor(context: BrowserContext, page: Page) { this.context = context; this.page = page; }

  static async open(browser: Browser, email: string, flow: "signUp" | "signIn"): Promise<Device> {
    const context = await browser.newContext();
    const page = await context.newPage();
    const d = new Device(context, page);
    page.on("pageerror", (e) => d.crashed.push(e.message));
    await page.exposeFunction("__said", (t: string) => { d.said.push(t); });
    await page.addInitScript(() => {
      const seen = new WeakMap<Element, string>();
      new MutationObserver(() => {
        for (const el of document.querySelectorAll("[data-sonner-toast]")) {
          const t = (el as HTMLElement).innerText;
          if (t && seen.get(el) !== t) { seen.set(el, t); (window as unknown as { __said(t: string): void }).__said(t); }
        }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto("/");
    await page.waitForFunction(() => !!(window as unknown as SignIn).__e2eSignIn);
    await page.evaluate(([email, flow]) => (window as unknown as SignIn).__e2eSignIn!({ email, password: "any-8-chars", flow, name: "Tester" }), [email, flow] as const);
    await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith("__convexAuthJWT")));
    return d;
  }

  token() { return this.page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith("__convexAuthJWT"))![1] as string); }

  /**
   * Everything the server has shown and kept on the phone, and the whole app kept by its service worker, so both open
   * offline. The copy is written a moment after the download (src/lib/store.tsx): cutting the network sooner tests nothing real.
   */
  async ready(user: User, ...notes: string[]) {
    await this.page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await this.page.goto("/");
    await this.page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await this.sees(...notes);
    const rev = await user.latest();
    await expect.poll(() => this.page.evaluate(() => new Promise<unknown>((resolve, reject) => {
      const open = indexedDB.open("unmoney");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const get = open.result.transaction("meta").objectStore("meta").get("rev");
        get.onsuccess = () => { open.result.close(); resolve(get.result ?? 0); };
      };
    }))).toBeGreaterThanOrEqual(rev);
  }
  async sees(...notes: string[]) { for (const n of notes) await expect(this.page.getByRole("main").getByText(n, { exact: true }).first()).toBeVisible(); }
  async offline() { await this.context.setOffline(true); }
  async online() { await this.context.setOffline(false); }

  /** Opens the form filled in from a bookmark and saves it. */
  async add(bookmark: string) {
    await this.page.goto(`/t/new?bookmark=${bookmark}`);
    await this.page.getByRole("button", { name: "Save", exact: true }).click();
  }
  async added(bookmark: string) { await this.add(bookmark); await expect(this.page).not.toHaveURL(/\/t\/new/); }
  async rename(entry: string, note: string) {
    await this.page.goto(`/t/${entry}`);
    await this.page.getByLabel("Note", { exact: true }).fill(note);
    await this.page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(this.page).not.toHaveURL(/\/t\//);
  }

  /** Settings › Categories: gives a category another parent, or none. */
  async move(category: string, to: string | null) {
    await this.page.goto("/settings/categories");
    await this.page.getByRole("button", { name: `Delete ${category}`, exact: true }).locator("xpath=..").getByRole("button", { name: /^(Edit|Rename)$/ }).click();
    const dialog = this.page.getByRole("dialog");
    await dialog.getByRole("combobox").click();
    await this.page.getByRole("option", { name: to ? `Under ${to}` : "Main category", exact: true }).click();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
  }

  /**
   * Stats for this month shows exactly these main categories, and each one's own page agrees with its row
   * in the header, its subcategories and its entries: the figures that came apart when a category was moved.
   */
  async stats(expected: Record<string, { total: string; subs?: Record<string, string> }>) {
    const main = this.page.getByRole("main");
    await this.page.goto("/stats");
    await expect.poll(async () => Object.fromEntries((await main.getByRole("button", { name: /^(<1|\d+)%\s.+\s₹\s[\d,.]+$/ }).allInnerTexts()).map(row)))
      .toEqual(Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, v.total])));
    for (const [name, { total, subs = {} }] of Object.entries(expected)) {
      await this.page.goto("/stats");
      await main.getByRole("button", { name: new RegExp(`%\\s${name}\\s₹`) }).click();
      await expect(this.page.getByRole("heading", { name, level: 1 })).toBeVisible();
      await expect(main.getByText(monthLabel(), { exact: true }).last().locator("xpath=..")).toHaveText(new RegExp(`₹\\s?${total.replace(".", "\\.")}$`));
      await expect(main.getByText(/^Expenses/).last().locator("xpath=..")).toContainText(total);
      for (const [sub, amount] of Object.entries(subs)) await expect(main.getByRole("button", { name: new RegExp(`^${sub} (<1|\\d+)%\\s₹\\s${amount.replace(".", "\\.")}$`) })).toBeVisible();
    }
  }
}
const row = (t: string): [string, string] => { const m = /^(?:<1|\d+)%\s+(.+?)\s+₹\s*([\d,.]+)$/s.exec(t.trim())!; return [m[1], m[2]]; };
const monthLabel = () => new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", month: "short", year: "numeric" }).format(new Date());

/** A new user with made-up data, and the server as another of their devices would write to it and read it. */
export class User {
  private n = 0;
  private rev = 0;
  readonly email: string;
  private readonly client: ConvexHttpClient;
  constructor(email: string, client: ConvexHttpClient) { this.email = email; this.client = client; }

  async op(kind: Op["kind"], args: unknown): Promise<string> {
    const [r] = await this.client.mutation(api.sync.apply, { ops: [{ id: `${this.email}-${++this.n}`, kind, args, at: Date.now() }] });
    if (r.status !== "applied") throw new Error(`${kind}: ${JSON.stringify(r)}`);
    this.rev = r.rev;
    return Object.values(r.idMap)[0] as string;
  }
  category(name: string, parentId?: Cat) { return this.op("categories.create", { type: "expense", name, parentId }) as Promise<Cat>; }
  method(name: string, over: object = {}) { return this.op("accounts.create", { name, kind: "bank", initialBalance: 100_000, includeInTotals: true, hidden: false, transferAsExpense: false, ...over }) as Promise<Method>; }
  entry(x: object) { return this.op("transactions.create", { type: "expense", date: today(), tags: [], photoIds: [], ...x }); }
  bookmark(x: object) { return this.op("bookmarks.create", { template: { type: "expense", tags: [], ...x } }); }
  /** The server's newest change number. */
  async latest(): Promise<number> { return (await this.client.query(api.sync.changes, { since: 0 }))!.rev; }
  async cash(): Promise<Method> { return (await this.client.query(api.sync.table, { table: "accounts" }) as { _id: Method; name: string }[]).find((a) => a.name === "Cash")!._id; }
  async entries(): Promise<Entry[]> {
    const out: Entry[] = [];
    for (let cursor: string | null = null; ;) {
      const r: FunctionReturnType<typeof api.sync.transactionsPage> = await this.client.query(api.sync.transactionsPage, { paginationOpts: { numItems: 200, cursor } });
      out.push(...r.page);
      if (r.isDone) return out;
      cursor = r.continueCursor;
    }
  }
  /** Waits until the server holds exactly these entries: no more, no fewer. By note, as [amount, what it is filed under]. */
  async holds(expected: Record<string, unknown[]>, of: (e: Entry) => unknown[]) {
    await expect.poll(async () => (await this.entries()).map((e) => [e.note, of(e)]).sort(), { timeout: 20_000 }).toEqual(Object.entries(expected).sort());
  }
  /** Entries as an older version of the app left them, stored exactly as given: no version since would write them. */
  async asOldAppLeft(rows: object[], file: string) {
    const rev = this.rev + 1;
    const { userId } = (await this.entries())[0];
    writeFileSync(file, rows.map((x) => JSON.stringify({ userId, rev, type: "expense", date: today(), tags: [], photoIds: [], ...x })).join("\n"));
    convex("import", "--table", "transactions", "--append", file);
    await this.category("Anything"); // the next change, numbered like the rows, so devices ask for them
  }
}

export const test = base.extend<{ phone: Device; user: User; another: () => Promise<Device> }>({
  // the browser the user signed up in
  phone: async ({ browser }, provide, info) => {
    const d = await Device.open(browser, emailOf(info), "signUp");
    await provide(d);
    expect(d.crashed).toEqual([]);
    await d.context.close();
  },
  user: async ({ phone }, provide, info) => {
    const client = new ConvexHttpClient(BACKEND_URL);
    client.setAuth(await phone.token());
    const u = new User(emailOf(info), client);
    await u.op("settings.completeOnboarding", { currency: "INR" });
    await provide(u);
  },
  // the same user's other devices
  another: async ({ browser, user }, provide) => {
    const open: Device[] = [];
    await provide(async () => { const d = await Device.open(browser, user.email, "signIn"); open.push(d); return d; });
    for (const d of open) { expect(d.crashed).toEqual([]); await d.context.close(); }
  },
});
const emailOf = (info: { testId: string; retry: number; repeatEachIndex: number }) => `${info.testId}-${info.repeatEachIndex}-${info.retry}@example.com`;
export { expect };

/** What the app says when it could not keep something the user saved. */
export const LOST = /couldn|undone/i;
