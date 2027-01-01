import { defineSchema, defineTable } from "convex/server";
import { authTables } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { AI_FEATURE_KEYS } from "../shared/aiCost";
import { ACCESS_ACTIONS, type AccessAction } from "../shared/accessLog";

const ACCESS_KEYS = Object.keys(ACCESS_ACTIONS) as AccessAction[];

export const txType = v.union(v.literal("income"), v.literal("expense"), v.literal("transfer"));
/** What a payment method is. Decides behaviour: credit cards get billing cycles, debit cards (and linked UPIs) draw from a bank account. */
export const accountKind = v.union(
  v.literal("cash"),
  v.literal("bank"),
  v.literal("card"),
  v.literal("debitCard"),
  v.literal("upi"),
  v.literal("savings"),
  v.literal("prepaid"),
  v.literal("investment"),
  v.literal("overdraft"),
  v.literal("loan"),
  v.literal("insurance"),
  v.literal("other"),
);
export const frequency = v.union(
  v.literal("daily"),
  v.literal("weekly"),
  v.literal("biweekly"),
  v.literal("monthly"),
  v.literal("yearly"),
);
/**
 * On every document the app syncs: the user's change number (syncState.rev) when it was last
 * written, so a device asks only for what changed since it last looked (sync.changes). Unset on
 * documents not written since this was added; a device loading everything still gets those.
 */
const synced = { rev: v.optional(v.number()) };
/**
 * A SIP (or other regular investment) the user accepted (docs/specs/sips.md). An expense whose note is
 * one of `keys` and whose amount is near `amount` is filed under it as it is saved. Kept on settings
 * rather than in a table of its own, so a device still running an older version of the app, which
 * knows no such table, is never sent one.
 */
export const sip = v.object({
  /** Made from the id of the op that created it, so the device and the server agree on it. */
  id: v.string(),
  name: v.string(),
  /** Normalised notes (shared/sips.ts sipKey) its payments are saved with. */
  keys: v.array(v.string()),
  /** What one payment usually is, in minor units; follows the latest payment (a yearly step-up). */
  amount: v.number(),
  /** Date of the latest payment filed under it: only a payment on or after it moves `amount`. */
  lastDate: v.optional(v.string()),
  accountId: v.optional(v.id("accounts")),
  /** How often it is debited (shared/sips.ts rhythmOf); monthly when unset. */
  rhythm: v.optional(v.union(v.literal("weekly"), v.literal("fortnightly"), v.literal("twiceMonthly"), v.literal("monthly"), v.literal("quarterly"))),
  /** The day of the month a monthly or quarterly SIP is due: it takes only debits on that day (or the next working day). Several SIPs of one name and amount are told apart by it. */
  day: v.optional(v.number()),
  /** When the user marked it cancelled: it keeps its payments and takes no new ones. A pause needs nothing: the next payment just goes in. */
  stoppedAt: v.optional(v.number()),
});
export const budgetPeriod = v.union(v.literal("weekly"), v.literal("monthly"), v.literal("yearly"));
const earlierAmounts = v.array(v.object({ until: v.string(), amount: v.number() }));

/** [categoryId, subcategoryId] of an entry or template, null where unset. */
const catPair = v.array(v.union(v.id("categories"), v.null()));
/** Merchant (as mail names it, shared/gmail/learn.ts merchantKey) → the note and category the user saves it with. */
const merchantMap = v.record(v.string(), v.object({ note: v.string(), categoryId: v.optional(v.id("categories")), subcategoryId: v.optional(v.id("categories")) }));

/** Shape shared by bookmarks and repeat schedules. */
export const template = v.object({
  type: txType,
  accountId: v.id("accounts"),
  toAccountId: v.optional(v.id("accounts")),
  categoryId: v.optional(v.id("categories")),
  subcategoryId: v.optional(v.id("categories")),
  amount: v.number(),
  note: v.string(),
  description: v.optional(v.string()),
  tags: v.array(v.string()),
  feeAmount: v.optional(v.number()),
});

export default defineSchema({
  ...authTables,
  /** The auth library's users table (same fields and indexes), plus who may use AI. */
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    /** The superadmin enabled AI for this user (admin.setAi). Not enough by itself: the person must also agree to it (aiConsents). */
    aiEnabled: v.optional(v.boolean()),
  })
    .index("email", ["email"])
    .index("phone", ["phone"]),

  /** Each time a user agreed to AI, and when they took it back (convex/aiConsent.ts). The newest row is the one that counts. */
  aiConsents: defineTable({
    userId: v.id("users"),
    /** Which text they agreed to (shared/aiConsent.ts AI_CONSENT_VERSION). */
    version: v.string(),
    agreedAt: v.number(),
    withdrawnAt: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  /** When the superadmin looked at, or changed something for, other people (convex/accessLog.ts). Kept a year. */
  accessLog: defineTable({
    /** A key of ACCESS_ACTIONS (shared/accessLog.ts). */
    action: v.union(...ACCESS_KEYS.map((a) => v.literal(a))),
    /** Whose data; unset for the dashboard as a whole, and once that person deletes their account. */
    userId: v.optional(v.id("users")),
    accountDeleted: v.optional(v.boolean()),
    /** Why, for a read of someone's Gmail. */
    reason: v.optional(v.string()),
  }).index("by_user_action", ["userId", "action"]),

  settings: defineTable({
    userId: v.id("users"),
    ...synced,
    onboarded: v.boolean(),
    mainCurrency: v.string(),
    symbol: v.string(),
    symbolPosition: v.union(v.literal("before"), v.literal("after")),
    decimals: v.number(),
    monthStartDay: v.number(),
    weekStartDay: v.number(),
    carryOver: v.boolean(),
    startScreen: v.union(v.literal("daily"), v.literal("calendar")),
    theme: v.union(v.literal("system"), v.literal("light"), v.literal("dark")),
    accent: v.string(),
    colorSet: v.union(v.literal("A"), v.literal("B")),
    /** Style page extras, each a key of TINTS / PATTERNS / CORNERS in src/lib/theme.ts. Unset or unknown: the stock look. */
    tint: v.optional(v.string()),
    pattern: v.optional(v.string()),
    corners: v.optional(v.string()),
    /** Dark mode on a pure black page instead of near-black (index.css, [data-black]). */
    trueBlack: v.optional(v.boolean()),
    /** The "N entries found in Gmail" line on the Transactions tab was closed; Settings › Preferences shows it again. */
    gmailNudgeHidden: v.optional(v.boolean()),
    subcategoryEnabled: v.boolean(),
    autocompleteEnabled: v.boolean(),
    /** The person asked for attached photos to be read by Claude (shared/receiptAi.ts). Unset: read on the device only. */
    receiptAiEnabled: v.optional(v.boolean()),
    timeInputEnabled: v.boolean(),
    repeatDisplay: v.union(v.literal("onDate"), v.literal("firstOfMonth")),
    cardExpenseDisplay: v.union(v.literal("atTime"), v.literal("lumpSum")),
    passcodeHash: v.optional(v.string()),
    /** "Forgot passcode" was asked for at this time; a sign-in after it removes the passcode (convex/passcode.ts). */
    passcodeResetRequestedAt: v.optional(v.number()),
    passcodeSalt: v.optional(v.string()),
    lockAfter: v.union(v.literal("always"), v.literal("5m"), v.literal("1h")),
    /** Account a new entry starts on; falls back to the first visible account when unset or gone. */
    defaultAccountId: v.optional(v.id("accounts")),
    /** Notes (normalised) the user said are not bills, so the Bills & subscriptions page stops suggesting them; and the price rises and double charges dismissed there ("PRICE|…", "TWICE|…": shared/chargeSignals.ts). */
    dismissedRecurring: v.optional(v.array(v.string())),
    /** Merchants (normalised notes) the user said are not SIPs, so the SIPs page stops suggesting them. */
    dismissedSips: v.optional(v.array(v.string())),
    /** The user's SIPs, oldest first. */
    sips: v.optional(v.array(sip)),
    /** The last imports (newest first, at most 10), so one can be undone: its entries carry its id as importId. */
    recentImports: v.optional(v.array(v.object({ id: v.string(), name: v.string(), at: v.number(), count: v.number(), undoneAt: v.optional(v.number()) }))),
    /**
     * The answers to a recap card's "A one-off?" about a category's jump in a month ("2026-10"). A month
     * answered yes is left out of what is usual for that category in later recaps (shared/recapAi.ts);
     * a no is kept so the card shows it was answered. Newest last, at most RECAP_ONE_OFFS_MAX.
     */
    recapOneOffs: v.optional(v.array(v.object({ categoryId: v.id("categories"), month: v.string(), yes: v.boolean() }))),
  }).index("by_user", ["userId"]).index("by_user_rev", ["userId", "rev"]),

  /** Folders that organise payment methods. They have no behaviour of their own. */
  accountGroups: defineTable({
    userId: v.id("users"),
    ...synced,
    name: v.string(),
    /**
     * Legacy: groups used to carry the type of every account in them. The type now lives on each
     * account (the "accounts.adoptKinds" op and migrations:accountKinds copy it over); this is only
     * read as a fallback for accounts that have not been migrated yet.
     */
    kind: v.optional(accountKind),
    order: v.number(),
    deletedAt: v.optional(v.number()),
  }).index("by_user", ["userId"]).index("by_user_rev", ["userId", "rev"]),

  /** Payment methods. The table keeps its old name to avoid a data migration. */
  accounts: defineTable({
    userId: v.id("users"),
    ...synced,
    /** Unset when the method sits outside any group. */
    groupId: v.optional(v.id("accountGroups")),
    /** Optional only until every account has been migrated; every write sets it. */
    kind: v.optional(accountKind),
    name: v.string(),
    initialBalance: v.number(),
    includeInTotals: v.boolean(),
    hidden: v.boolean(),
    order: v.number(),
    transferAsExpense: v.boolean(),
    description: v.optional(v.string()),
    billingAccountId: v.optional(v.id("accounts")),
    settlementDay: v.optional(v.number()),
    paymentDay: v.optional(v.number()),
    linkedAccountId: v.optional(v.id("accounts")),
    /** Cards only (credit and debit): what is printed on the card, for telling cards apart. */
    bankName: v.optional(v.string()),
    last4: v.optional(v.string()),
    /** Cards only: background of the card in the app, "#rrggbb". */
    color: v.optional(v.string()),
    /** Cards only: the network whose logo the card shows, one of CARD_NETWORKS ("visa", "mastercard"…). */
    network: v.optional(v.string()),
    /** Credit cards only: the most the card can owe, for "available credit" and how much of it is used. */
    creditLimit: v.optional(v.number()),
    /** Credit cards only: true when the user pays this card outside UnMoney, so no due date, "Overdue" or bill reminder is shown. */
    noDueTracking: v.optional(v.boolean()),
    /**
     * Set when the user archives a method they no longer use. It drops out of pickers and the
     * grouped list, but its balance and every entry on it stay exactly as they were.
     */
    archivedAt: v.optional(v.number()),
    deletedAt: v.optional(v.number()),
    /**
     * Permanently deleted (deletedAt stays set). Its entries and details are gone and no screen lists it; what is left
     * lets a device that was offline meanwhile still save an entry on it, which clears this (shared/ops.ts Work.reopen).
     */
    purgedAt: v.optional(v.number()),
    /** Methods merged into this one: a device that had not heard yet still names them (shared/ops.ts followMerges). */
    mergedIds: v.optional(v.array(v.id("accounts"))),
    /** The day the user last checked this balance against the bank's (accounts.adjustBalance). */
    reconciledAt: v.optional(v.string()),
    /**
     * Made by the app, not the user: "adjustments" is the hidden, left-out-of-totals account that
     * balance adjustments are transfers from, so they never count as income or spending.
     */
    system: v.optional(v.literal("adjustments")),
  })
    .index("by_user", ["userId"])
    .index("by_group", ["groupId"])
    .index("by_user_rev", ["userId", "rev"]),

  categories: defineTable({
    userId: v.id("users"),
    ...synced,
    type: v.union(v.literal("income"), v.literal("expense")),
    name: v.string(),
    parentId: v.optional(v.id("categories")),
    order: v.number(),
    /** Set when the user archives a category they no longer use: it leaves the pickers (with its subcategories), entries keep it. */
    archivedAt: v.optional(v.number()),
    deletedAt: v.optional(v.number()),
  })
    .index("by_user_type", ["userId", "type"])
    .index("by_parent", ["parentId"])
    .index("by_user_rev", ["userId", "rev"]),

  transactions: defineTable({
    userId: v.id("users"),
    ...synced,
    type: txType,
    date: v.string(),
    time: v.optional(v.string()),
    accountId: v.id("accounts"),
    toAccountId: v.optional(v.id("accounts")),
    categoryId: v.optional(v.id("categories")),
    subcategoryId: v.optional(v.id("categories")),
    amount: v.number(),
    subAmount: v.optional(v.number()),
    subCurrency: v.optional(v.string()),
    exchangeRate: v.optional(v.number()),
    note: v.string(),
    description: v.optional(v.string()),
    tags: v.array(v.string()),
    feeAmount: v.optional(v.number()),
    photoIds: v.array(v.id("_storage")),
    repeatId: v.optional(v.id("repeats")),
    installmentIndex: v.optional(v.number()),
    installmentCount: v.optional(v.number()),
    installmentTotal: v.optional(v.number()),
    /** The shared expense this entry was handed to UnSplit as (src/lib/unSplit.ts). */
    split: v.optional(v.object({ app: v.literal("unsplit"), expenseId: v.string() })),
    /** The import this entry came in with (settings.recentImports), so the whole import can be undone. */
    importId: v.optional(v.string()),
    /** The mail this entry was read from (Gmail sync), so its detail screen can link back to it. */
    source: v.optional(v.object({ app: v.literal("gmail"), messageId: v.string() })),
    /**
     * Set when this entry was made by merging (transactions.merge, or drafts.link with a Gmail draft): what it
     * was made of, shown on the entry, and what transactions.unmerge puts back. `kept` and `removed` are whole
     * entries without their ids (shared/ops.ts EntrySnapshot), each with its own `merged` when it was merged before.
     */
    merged: v.optional(v.object({
      at: v.number(),
      /** This entry just before the merge. */
      kept: v.any(),
      /** The entry merged into it, which the merge deleted. */
      removed: v.optional(v.any()),
      /** Or the Gmail draft it was merged with, which the merge closed. */
      draftId: v.optional(v.id("drafts")),
      /** Bookmarks and drafts that pointed at `removed` and point here now, so an unmerge points them back. */
      bookmarkIds: v.optional(v.array(v.id("bookmarks"))),
      draftIds: v.optional(v.array(v.id("drafts"))),
    })),
    /** The SIP this expense pays into: it leaves the ledger and every spending total, but still leaves its payment method (docs/specs/sips.md). */
    sipId: v.optional(v.string()),
  })
    .index("by_user_date", ["userId", "date"])
    .index("by_user_account", ["userId", "accountId"])
    .index("by_user_to_account", ["userId", "toAccountId"])
    .index("by_user_category", ["userId", "categoryId"])
    .index("by_user_subcategory", ["userId", "subcategoryId"])
    .index("by_repeat", ["repeatId"])
    .index("by_sip", ["sipId"])
    /** The entry made from a mail, so reading that mail again (a second backfill) does not draft it twice. */
    .index("by_user_source", ["userId", "source.messageId"])
    .searchIndex("search_note", { searchField: "note", filterFields: ["userId"] })
    .index("by_user_rev", ["userId", "rev"]),

  repeats: defineTable({
    userId: v.id("users"),
    ...synced,
    kind: v.union(v.literal("repeat"), v.literal("installment")),
    frequency: frequency,
    startDate: v.string(),
    endDate: v.optional(v.string()),
    nextDate: v.string(),
    /** Switched off because its account or category was deleted; restoring that switches it back on. */
    pausedForDeleted: v.optional(v.boolean()),
    installmentCount: v.optional(v.number()),
    template: template,
    active: v.boolean(),
  })
    .index("by_user", ["userId"])
    .index("by_active_next", ["active", "nextDate"])
    .index("by_user_rev", ["userId", "rev"]),

  bookmarks: defineTable({
    userId: v.id("users"),
    ...synced,
    order: v.number(),
    template: template,
    /** The entry it was bookmarked from, so that entry can show a star. */
    transactionId: v.optional(v.id("transactions")),
  }).index("by_user", ["userId"]).index("by_user_rev", ["userId", "rev"]),

  budgets: defineTable({
    userId: v.id("users"),
    ...synced,
    categoryId: v.optional(v.id("categories")),
    period: budgetPeriod,
    amount: v.number(),
    overrides: v.record(v.string(), v.number()),
    /** What the default amount was before, oldest first: each ran up to, not including, the period `until` (shared/budgetAmounts.ts). */
    earlier: v.optional(earlierAmounts),
    /** The period the budget was first set in; missing on budgets older than this record. */
    since: v.optional(v.string()),
    /** Carrying over is on from this period key: each period's leftover (or overspend) adds to the next one. */
    rolloverFrom: v.optional(v.string()),
    /** A total budget's main categories that aren't counted in it (investments, savings…). Unset: shared/budgetAi.ts guessLeftOut decides. */
    exclude: v.optional(v.array(v.id("categories"))),
  }).index("by_user", ["userId"]).index("by_user_rev", ["userId", "rev"]),

  notes: defineTable({
    userId: v.id("users"),
    ...synced,
    date: v.string(),
    text: v.string(),
    color: v.string(),
  }).index("by_user_date", ["userId", "date"]).index("by_user_rev", ["userId", "rev"]),

  /**
   * The secret link the iPhone "Send to UnMoney" shortcut posts files to. Only a SHA-256 of the
   * token is kept; one link per user, and making a new one turns the old one off.
   */
  importLinks: defineTable({
    userId: v.id("users"),
    tokenHash: v.string(),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_hash", ["tokenHash"]),

  /**
   * The link UnFuel posts fuel fill-ups to (convex/unFuel.ts), and where they go: a fill-up carries an
   * amount and a date and nothing about this ledger, so the payment method and category are picked
   * when the link is made. Only the hash of the token is kept; one link per user.
   */
  unFuelLinks: defineTable({
    userId: v.id("users"),
    tokenHash: v.string(),
    createdAt: v.number(),
    accountId: v.id("accounts"),
    categoryId: v.id("categories"),
    subcategoryId: v.optional(v.id("categories")),
    /** Where an upkeep entry from UnFuel (a service, insurance, a repair) goes. None: where fill-ups go. */
    upkeepCategoryId: v.optional(v.id("categories")),
    upkeepSubcategoryId: v.optional(v.id("categories")),
    /** How many entries (fill-ups and upkeep) have come through, and when the last one did. */
    received: v.number(),
    lastReceivedAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_hash", ["tokenHash"]),

  /** The old name of unFuelLinks, emptied by migrations:unFuelLinks. Delete this table once that has run in production. */
  unfuelLinks: defineTable({
    userId: v.id("users"), tokenHash: v.string(), createdAt: v.number(), accountId: v.id("accounts"), categoryId: v.id("categories"),
    subcategoryId: v.optional(v.id("categories")), received: v.number(), lastReceivedAt: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  /** Files that arrived through an import link, waiting for the user to review them in the app. */
  pendingImports: defineTable({
    userId: v.id("users"),
    storageId: v.id("_storage"),
    name: v.string(),
    size: v.number(),
  }).index("by_user", ["userId"]),

  /** Who uploaded each stored file (receipt photos, import inbox), so nobody else can read or delete it. */
  fileOwners: defineTable({
    userId: v.id("users"),
    storageId: v.id("_storage"),
    /** When the last entry holding this photo let go of it (lib/photos.ts). files.sweepUnused deletes it once that is long enough ago. */
    unusedSince: v.optional(v.number()),
  })
    .index("by_storage", ["storageId"])
    .index("by_user", ["userId"])
    .index("by_user_unused", ["userId", "unusedSince"])
    .index("by_unused", ["unusedSince"]),

  /**
   * The last "Tidy up" of a user's categories, with what it changed, so it can be undone for 30
   * days. Only the most recent one is kept. Missing subcategories are null (arrays cannot hold
   * undefined).
   */
  categoryCleanups: defineTable({
    userId: v.id("users"),
    ...synced,
    at: v.number(),
    /** One line per change that went through, e.g. "Merged Cafe into Coffee". */
    label: v.array(v.string()),
    undoneAt: v.optional(v.number()),
    createdCategoryIds: v.array(v.id("categories")),
    categoriesBefore: v.array(v.object({
      id: v.id("categories"),
      name: v.string(),
      parentId: v.optional(v.id("categories")),
      deletedAt: v.optional(v.number()),
      order: v.number(),
    })),
    budgetsBefore: v.array(v.object({
      id: v.id("budgets"),
      categoryId: v.optional(v.id("categories")),
      period: budgetPeriod,
      amount: v.number(),
      overrides: v.record(v.string(), v.number()),
      earlier: v.optional(earlierAmounts),
      since: v.optional(v.string()),
    })),
    entries: v.array(v.object({ id: v.id("transactions"), from: catPair, to: catPair })),
    templates: v.array(v.object({ table: v.union(v.literal("repeats"), v.literal("bookmarks")), id: v.string(), from: catPair, to: catPair })),
  }).index("by_user", ["userId"]).index("by_user_rev", ["userId", "rev"]),

  /**
   * The change history shown on the Payment methods and Categories pages: one plain sentence per
   * change, written by the op that made it (shared/history.ts). Capped per user.
   */
  history: defineTable({
    userId: v.id("users"),
    ...synced,
    at: v.number(),
    scope: v.union(v.literal("accounts"), v.literal("categories")),
    text: v.string(),
  }).index("by_user", ["userId"]).index("by_user_rev", ["userId", "rev"]),

  /**
   * A user's last AI run for Tidy up: when (runs are limited to one a month), a fingerprint of the
   * summary it saw (an unchanged summary reuses the answer), and the checked suggestions.
   */
  aiUsage: defineTable({
    userId: v.id("users"),
    lastRunAt: v.number(),
    summaryHash: v.string(),
    result: v.array(v.object({
      kind: v.union(v.literal("merge"), v.literal("rename"), v.literal("nest")),
      type: v.union(v.literal("income"), v.literal("expense")),
      ids: v.array(v.id("categories")),
      targetId: v.optional(v.id("categories")),
      newName: v.optional(v.string()),
      parentId: v.optional(v.id("categories")),
      reason: v.string(),
      confidence: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
    })),
    /** Runs started on `attemptDay` (UTC), counted before Claude is asked (ai.claim); a run that worked clears them. */
    attemptDay: v.optional(v.string()),
    attempts: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  /**
   * Claude's checked answer for one recap (convex/recapAi.ts): one row per user per period, `key` a
   * month "2026-10" or a year "2026". `hash` is a fingerprint of the facts it saw: while they are the
   * same the answer is shown again and Claude is not asked. Money inside a sentence is {m:<minor units>}.
   */
  recapInsights: defineTable({
    userId: v.id("users"),
    key: v.string(),
    hash: v.string(),
    at: v.number(),
    insights: v.array(v.string()),
    budgets: v.array(v.object({ categoryId: v.id("categories"), amount: v.number(), why: v.string() })),
    /** The name Claude gave the period, and the findings it chose to show as cards, each with the chart the code made (shared/recapFindings.ts). */
    title: v.optional(v.string()),
    cards: v.optional(v.array(v.object({
      type: v.string(),
      headline: v.string(),
      text: v.string(),
      chart: v.union(
        v.object({ kind: v.literal("bars"), unit: v.union(v.literal("money"), v.literal("count")), bars: v.array(v.object({ label: v.string(), value: v.number(), on: v.boolean() })) }),
        v.object({ kind: v.literal("split"), part: v.number(), total: v.number(), items: v.array(v.object({ label: v.string(), amount: v.number() })) }),
        v.object({ kind: v.literal("line"), now: v.array(v.number()), usual: v.array(v.number()) }),
      ),
      drill: v.optional(v.string()),
    }))),
  }).index("by_user_key", ["userId", "key"]),

  /**
   * A user's change number: every mutation that writes their synced documents adds one and stamps
   * what it wrote with it (convex/lib/changes.ts). `prunedRev` is the newest delete whose tombstone
   * has been dropped; a device that last looked before it has to load everything again.
   */
  syncState: defineTable({
    userId: v.id("users"),
    rev: v.number(),
    prunedRev: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  /** A synced document that was deleted, so devices that hold it hear about it. Dropped after a while (sync.pruneTombstones). */
  tombstones: defineTable({
    userId: v.id("users"),
    table: v.string(),
    docId: v.string(),
    rev: v.number(),
  }).index("by_user_rev", ["userId", "rev"]),

  /** Ops the client has synced, for idempotent retries. */
  syncOps: defineTable({
    userId: v.id("users"),
    opId: v.string(),
    kind: v.string(),
    status: v.union(v.literal("applied"), v.literal("rejected")),
    error: v.optional(v.string()),
    idMap: v.optional(v.record(v.string(), v.string())),
  })
    .index("by_user_op", ["userId", "opId"])
    // newest last: a user's latest change, for the superadmin dashboard (admin.overview)
    .index("by_user", ["userId"]),

  /**
   * A user's Gmail connection (docs/specs/gmail-sync.md). Server-only: the refresh token is
   * encrypted with GMAIL_TOKEN_KEY and the app reads a safe projection through gmail.status.
   */
  gmailConnections: defineTable({
    userId: v.id("users"),
    email: v.string(),
    refreshTokenEnc: v.string(),
    iv: v.string(),
    /** The last check covered mail received up to this instant; the next one starts the look-back before it (shared/gmail/query.ts windowStart). Unset until the first check. */
    syncedUpTo: v.optional(v.number()),
    /** A check is running since this instant (gmail.ts syncUser claims it, the check's write or failure clears it): one check at a time. */
    syncingSince: v.optional(v.number()),
    lastSyncAt: v.optional(v.number()),
    /** When a check last searched the whole look-back; the others search only the last day (gmail.ts wholeWindow). Cleared to ask the next check for the whole of it. */
    searchedAllAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    status: v.union(v.literal("ok"), v.literal("reauth"), v.literal("paused")),
    lookbackDays: v.number(),
    /** Mail received before this is never read: when the user connected, minus the look-back they chose. */
    readsFrom: v.optional(v.number()),
    /** Sender allowlist, editable; seeded with known bank, UPI and shop senders. */
    senders: v.array(v.string()),
    /** Also scan mail Gmail files under Purchases. */
    scanPurchases: v.boolean(),
    /** "hdfcbank.net|1234" → the card; learned from what the user picked when saving. */
    accountMap: v.record(v.string(), v.id("accounts")),
    /** Per-user monthly cap on model calls. */
    aiMonth: v.string(),
    aiCalls: v.number(),
    /** Drafts written after this change number (syncState.rev) have not been learned from yet (prepareSync). */
    learnedRev: v.optional(v.number()),
    /** gmailSeen holds this user's drafts and `processed` (which then moves there too): set by the first check after it was added. */
    seenFilled: v.optional(v.boolean()),
    /** The last 10 checks. */
    log: v.array(v.object({ at: v.number(), scanned: v.number(), found: v.number(), error: v.optional(v.string()), note: v.optional(v.string()) })),
    /**
     * Mails read that made no draft (triage dropped them, or the AI said they are not a payment), so
     * a later check's overlap does not fetch them and ask the AI again. Kept while a window can still reach them.
     */
    processed: v.optional(v.array(v.object({ id: v.string(), receivedAt: v.number() }))),
    /** From before gmailMemory, which holds this now: a connection's first check after the change moves it there (gmail.ts claimSync). */
    merchantMap: v.optional(merchantMap),
    /** Senders the user said send no money mail: left out of the search and never read. */
    muted: v.optional(v.array(v.string())),
    /**
     * Reading back to a year the user picked (shared/gmail/backfill.ts): the mailbox from `from` to
     * `cursor` is still to read, newest first, a slice at a time (gmail.ts backfillStep). Kept once
     * done, to say how far back the mailbox was read.
     */
    backfill: v.optional(v.object({
      year: v.number(),
      /** 1 January of `year`, midnight on the device that chose it. */
      from: v.number(),
      /** The chain of steps this belongs to: a step from an older one stops. */
      run: v.string(),
      state: v.union(v.literal("running"), v.literal("waiting-ai"), v.literal("done")),
      startedAt: v.number(),
      cursor: v.number(),
      spanDays: v.number(),
      /** Unread money mail between `from` and when it started, counted by the first step (at most COUNT_MAX). */
      total: v.optional(v.number()),
      /** Mails fetched and read so far, and the drafts they made. */
      read: v.number(),
      found: v.number(),
      /** Time the steps spent reading (not counting, not waiting) and the mails they read in it: the pace for time left. */
      timedMs: v.optional(v.number()),
      timedRead: v.optional(v.number()),
      lastStepAt: v.optional(v.number()),
      finishedAt: v.optional(v.number()),
    })),
  }).index("by_user", ["userId"]),

  /**
   * A Gmail grant back from Google, waiting for the app to claim it with the one-time `claim` it was
   * sent back with. Only the account that started connecting can, so a connect link someone sends
   * to another person attaches nothing. Dropped after 10 minutes.
   */
  gmailPending: defineTable({
    userId: v.id("users"),
    claim: v.string(),
    email: v.string(),
    refreshTokenEnc: v.string(),
    iv: v.string(),
    lookbackDays: v.number(),
    /** Read back to this year once attached (1 January, on the device that asked). */
    backfillFrom: v.optional(v.object({ year: v.number(), from: v.number() })),
  }).index("by_claim", ["claim"]).index("by_user", ["userId"]),

  /**
   * Entries read from mail, waiting for the user to check and save them. Never counted anywhere:
   * saving one creates a real entry through the drafts.accept op.
   */
  drafts: defineTable({
    userId: v.id("users"),
    ...synced,
    source: v.literal("gmail"),
    /** The primary Gmail message. */
    messageId: v.string(),
    /** The merchant as the mail named it (cleaned), before what the user taught replaced the note: the key merchant memory learns under. */
    merchant: v.optional(v.string()),
    /** Mails folded into this one: the receipt that went with the bank alert, etc. */
    extraMessageIds: v.array(v.string()),
    threadId: v.string(),
    receivedAt: v.number(),
    from: v.string(),
    /** Trimmed to 120 characters. */
    subject: v.string(),
    proposal: v.object({
      type: txType,
      date: v.string(),
      time: v.optional(v.string()),
      /** Minor units of the main currency. */
      amount: v.number(),
      /** When the mail was in another currency. */
      subAmount: v.optional(v.number()),
      subCurrency: v.optional(v.string()),
      /** The merchant, cleaned ("Swiggy", not "SWIGGY*ORDER 8812-BLR"). */
      note: v.string(),
      /** One line of provenance: "HDFC alert · card ending 1234". */
      description: v.optional(v.string()),
      accountId: v.optional(v.id("accounts")),
      toAccountId: v.optional(v.id("accounts")),
      categoryId: v.optional(v.id("categories")),
      subcategoryId: v.optional(v.id("categories")),
      accountHint: v.optional(v.object({
        bankName: v.optional(v.string()),
        last4: v.optional(v.string()),
        channel: v.optional(v.union(v.literal("upi"), v.literal("card"), v.literal("netbanking"), v.literal("wallet"))),
      })),
    }),
    confidence: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
    how: v.union(v.literal("rule"), v.literal("ai")),
    /** Read by the AI: its one line on what the mail says happened, at most 80 characters, shown on the draft's row. */
    summary: v.optional(v.string()),
    /** An entry the user already typed in that looks like this one ("already added?"). */
    matchedTransactionId: v.optional(v.id("transactions")),
    /** The user said "No, it's new": the draft is never matched to an entry again. */
    keptNew: v.optional(v.boolean()),
    status: v.union(v.literal("open"), v.literal("accepted"), v.literal("dismissed")),
    transactionId: v.optional(v.id("transactions")),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_user_status", ["userId", "status"])
    /** The waiting drafts around the days a check read (gmail.ts openDraftsBetween). */
    .index("by_user_status_date", ["userId", "status", "proposal.date"])
    .index("by_user_message", ["userId", "messageId"])
    .index("by_user_rev", ["userId", "rev"]),

  /**
   * What a user taught Gmail reading about merchants, one row per user. Apart from the connection
   * because every check reads and rewrites the connection, and this, by far its largest part (up to
   * 400 merchants), is only wanted when there is mail to read. Removed with the connection.
   */
  gmailMemory: defineTable({
    userId: v.id("users"),
    merchantMap,
  }).index("by_user", ["userId"]),

  /**
   * Every Gmail message a check has dealt with: the mail of a draft (its own and the ones folded
   * into it) and mail read that made none. A check skips these, so it reads only these small rows,
   * never the drafts. Kept a little longer than the longest look-back can reach.
   */
  gmailSeen: defineTable({
    userId: v.id("users"),
    messageId: v.string(),
    receivedAt: v.number(),
    /** No draft came of it (triage dropped it, or the AI said it is not a payment): "Read again" forgets these. */
    processed: v.optional(v.boolean()),
  })
    .index("by_user_message", ["userId", "messageId"])
    .index("by_user_received", ["userId", "receivedAt"]),

  /**
   * Usage counts for the superadmin dashboard (convex/usage.ts, shared/admin.ts). Server-only and
   * never synced to devices: one row per browser or installed app a user signs in on.
   */
  usageDevices: defineTable({
    userId: v.id("users"),
    /** Random, kept in the device's localStorage. */
    deviceId: v.string(),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    os: v.string(),
    browser: v.string(),
    formFactor: v.union(v.literal("phone"), v.literal("tablet"), v.literal("desktop")),
    /** Opened as the installed app rather than in a browser tab. */
    standalone: v.boolean(),
    appVersion: v.string(),
    /** Minutes east of UTC, as the device last reported it: local days and hours are counted with it. */
    tzOffset: v.number(),
    sessions: v.number(),
  }).index("by_user_device", ["userId", "deviceId"]),

  /** One device's use on one of its local days. Sums of what its sessions reported (usage.ping). */
  usageDaily: defineTable({
    userId: v.id("users"),
    deviceId: v.string(),
    day: v.string(),
    opens: v.number(),
    /** Time the app was on screen. */
    activeMs: v.number(),
    /** Sync data received and sent, as measured on the device (JSON size, so an estimate). */
    bytesDown: v.number(),
    bytesUp: v.number(),
    /** Receipt photos fetched from the network (not the device's cache). */
    photoFetches: v.number(),
    opsSent: v.number(),
    /** Opens by local hour: "h0" … "h23". */
    hours: v.record(v.string(), v.number()),
    /** Visits by screen (shared/admin.ts screenKey). */
    screens: v.record(v.string(), v.number()),
    /** Sessions begun this day, by how long they lasted (shared/admin.ts LENGTH_BUCKETS). */
    lengths: v.record(v.string(), v.number()),
  })
    .index("by_day", ["day"])
    .index("by_user_day", ["userId", "day"]),

  /**
   * One user's Claude calls on one of their local days, per feature (usage.recordAi): how many, the
   * tokens, and what they cost in USD at the price of the day (shared/aiCost.ts).
   */
  aiDaily: defineTable({
    userId: v.id("users"),
    day: v.string(),
    feature: v.union(...AI_FEATURE_KEYS.map((k) => v.literal(k))),
    calls: v.number(),
    inputTokens: v.number(),
    outputTokens: v.number(),
    cacheWriteTokens: v.number(),
    cacheReadTokens: v.number(),
    costUsd: v.number(),
  })
    .index("by_day", ["day"])
    .index("by_user_day", ["userId", "day", "feature"]),

  /** One opening of the app, with running totals; what usage.ping last stored, so the next one adds only the difference. */
  usageSessions: defineTable({
    userId: v.id("users"),
    deviceId: v.string(),
    sessionId: v.string(),
    day: v.string(),
    startedAt: v.number(),
    lastSeenAt: v.number(),
    activeMs: v.number(),
    bytesDown: v.number(),
    bytesUp: v.number(),
    photoFetches: v.number(),
    opsSent: v.number(),
    screens: v.record(v.string(), v.number()),
    appVersion: v.string(),
  })
    .index("by_session", ["sessionId"])
    .index("by_user_started", ["userId", "startedAt"]),

  /**
   * What each user keeps on the server, counted by admin.refreshStats (weekly, or when the dashboard
   * asks): document counts and sizes per table, files, which features are in use. Counts only,
   * never amounts, notes or names.
   */
  adminStats: defineTable({
    userId: v.id("users"),
    computedAt: v.number(),
    tables: v.record(v.string(), v.object({ count: v.number(), bytes: v.number() })),
    files: v.object({ count: v.number(), bytes: v.number() }),
    /** Entries by how they came in. */
    entries: v.object({ manual: v.number(), gmail: v.number(), imported: v.number(), repeat: v.number(), split: v.number(), withPhotos: v.number(), transfers: v.number() }),
    /** Entries created per local day (last 365), and by local hour "h0" … "h23". */
    createdByDay: v.record(v.string(), v.number()),
    createdByHour: v.record(v.string(), v.number()),
    /** Oldest entry date the user has (they may have imported years back). */
    firstEntryDate: v.optional(v.string()),
    features: v.record(v.string(), v.boolean()),
    /** Settings worth a chart: main currency, theme, accent, start screen. */
    prefs: v.record(v.string(), v.string()),
    accountKinds: v.record(v.string(), v.number()),
    gmail: v.optional(v.object({
      status: v.string(),
      aiCalls: v.number(),
      aiMonth: v.string(),
      lastSyncAt: v.optional(v.number()),
      hasError: v.boolean(),
      senders: v.number(),
      drafts: v.object({ open: v.number(), accepted: v.number(), dismissed: v.number(), rule: v.number(), ai: v.number() }),
    })),
    syncOps: v.object({ applied: v.number(), rejected: v.number() }),
    signIns: v.number(),
    lastSignInAt: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  currencies: defineTable({
    userId: v.id("users"),
    ...synced,
    code: v.string(),
    name: v.string(),
    symbol: v.string(),
    rate: v.number(),
    decimals: v.number(),
    symbolPosition: v.union(v.literal("before"), v.literal("after")),
    isCustom: v.boolean(),
    order: v.number(),
  }).index("by_user", ["userId"]).index("by_user_rev", ["userId", "rev"]),
});
