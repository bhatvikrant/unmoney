# Money and app components

The pieces that are specific to a ledger: amounts, entries, budgets, cards, avatars, pickers, charts.

## Money

`src/components/shell/Money.tsx`. Every amount in JSX renders through `Money`. It formats with the user's currency, symbol position and decimals, sets tabular digits, never wraps, and colours by kind. Use `fmt()` from `useApp()` only where a string is required: `RollingNumber`'s `value`, an `aria-label`, a toast.

`amount` is in minor units (paise, cents), as stored. Never divide by 100 first.

`kind`: `plain`, `income`, `expense`, `transfer`, `auto`. Nothing else exists.

- `plain` — no colour. **The default**, and 58 of 135 call sites: limits, balances in a sentence, totals that are neither income nor expense.
- `income`, `expense`, `transfer` — the amount is that kind of money. The colour follows the user's colour set, so never say "red" or "blue" in code or copy.
- `auto` — colours by sign: above zero income, below zero expense, zero plain. 0 call sites; the code writes the condition out, because most balances colour only one side.

Other props: `sign` (show `+`), `muted` (grey, for an inactive or secondary amount), `label` (read to screen readers before the amount, where only colour tells income from expense), `className`.

```
Is it one entry's amount, with the entry's type at hand?
 └── <EntryMoney type={…} amount={…} />  (it handles refunds and the screen-reader label)
Is it a total of income, expenses or transfers?
 └── kind="income" | "expense" | "transfer"
Is it a balance or a remainder that is only notable when negative?
 └── kind={x < 0 ? "expense" : "plain"}
Is it a net figure where both directions matter?
 └── kind={net >= 0 ? "income" : "expense"}
Is it inactive, or a detail inside a muted line?
 └── muted
Default → no kind
```

```tsx
// Correct — src/pages/settings/ColumnMapping.tsx:252
<Money amount={minor} kind={income ? "income" : "expense"} sign={income} className="shrink-0" />

// Incorrect — hand-formatted, hand-coloured: wrong currency, wrong colour under colour set B, digits that jump
<span className="text-red-500">₹{(minor / 100).toFixed(2)}</span>
```

`text-income`, `text-expense` and `text-transfer` appear outside `Money` only to colour something that is not an amount but belongs to one: a bar, a dot, a percentage. Never use them for general good and bad news ([colors.md](colors.md)).

### EntryMoney and SummaryBar

- `EntryMoney` (`src/components/shell/Money.tsx:40`): props `type`, `amount`, `className`. An expense below zero is a refund; it shows as `+` in the income colour. Never re-implement that rule.
- `SummaryBar` (`src/components/shell/Money.tsx:28`): the Income / Expenses / Total strip under a period. Props `income`, `expense`, `total`, `totalLabel`. 1 call site; reuse it for any period summary.

## RollingNumber

`src/components/motion/RollingNumber.tsx`. A formatted number whose digits roll when the value changes. Use for the one headline figure that changes in place when the person switches period or filter. A row in a list is `Money`: 135 call sites against 6.

No variants. Props: `value` (an already formatted string), `className`, `ticks`.

- `value` is a string: `value={fmt(shown.amount)}`. It does not format.
- `ticks` plays a sound per changed digit. Pass it only where the change follows the person's own tap. Never on a value that changes on load or on sync.
- It does not colour. Add `text-expense` through `className` when the figure is negative (`src/pages/stats/BudgetPage.tsx:97`).

```tsx
// Correct — src/pages/stats/charts.tsx:110
<RollingNumber value={fmt(shown.amount)} className="text-xl font-semibold tracking-tight" />

// Incorrect — every row animating at once is noise, and each one mounts 10 digit columns per digit
{txs.map((t) => <RollingNumber key={t._id} value={fmt(t.amount)} />)}
```

## Lists of entries

`src/components/tx/TransactionList.tsx`. `TransactionList` renders entries grouped by day with `DayHeader`, swipe to delete, selection and the empty line. Use it wherever entries are listed: 6 call sites, from the month view to search. Never map over entries into hand-built rows.

Props: `txs`, `drafts`, `upcoming`, `selectable`, `selected`, `onToggle`, `onLongPress`, `emptyText` (default "No transactions"), `settleKey`, `className`.

- Pass `emptyText` that fits the context: "Nothing on this day", "Nothing came in".
- A single entry outside a list is `TransactionRow`. A scheduled one is `UpcomingRow` (`src/components/tx/Upcoming.tsx`).

```tsx
// Correct — src/pages/transactions/TransactionsPage.tsx:250
<TransactionList txs={byDay.get(day)?.list ?? []} emptyText="Nothing on this day" />
```

## Pickers

`src/components/tx/pickers.tsx`. `AccountPicker` and `CategoryPicker` are bottom sheets for choosing a payment method or a category. Use them everywhere those are chosen. Never put accounts or categories in a `Select`: the pickers handle groups, hidden methods, subcategories and what each budget has left.

- `AccountPicker` props: `open`, `onOpenChange`, `onPick`, `title` (default "Payment method"), `exclude`.
- `CategoryPicker` props: `open`, `onOpenChange`, `type` (`income` or `expense`), `onPick`, `budgets`.

In everything a person reads, a ledger account is a "payment method". "Account" means the sign-in (`src/pages/settings/DeleteAccount.tsx:42`).

```tsx
// Correct — src/pages/settings/RepeatSettings.tsx:161
<AccountPicker open={sheet === "to"} onOpenChange={(o) => !o && setSheet(null)} onPick={(a) => setEdit((p) => p && { ...p, toAccountId: a })} title="To" exclude={edit?.accountId} />
```

## Budgets

`src/components/BudgetBars.tsx` exports `BudgetBar` (the full bar with limit, spent, left and pace marker), `BudgetPill` (the small bar beside a category while entering), `BudgetFlag` and `BudgetProjection`. A budget is never drawn with `Progress` or a hand-built bar.

Over budget is the expense colour. What is left is `text-budget-left`, which stays green in both colour sets.

## Avatar

`src/components/shell/Avatar.tsx`. The user's photo, or a generated face that is the same on every device for the same seed. Never draw initials in a circle.

Props: `seed`, `src`, `alt`, `size` (px, default 40), `className`. Sizes in use: 24, 28, 32, 36, 48.

```tsx
// Correct — src/pages/settings/SettingsPage.tsx:72
<Avatar seed={user?.email || user?.name || ""} src={user?.image} size={48} />
```

`seed` is the email first, then the name. A different seed order gives the same person two faces.

## Cards

`src/components/CardFace.tsx`. `CardFace` draws a payment card in the colour the user picked; `CardThumb` is its 40×26px form for list rows; `CardColorPicker` is the swatch row. The card colour is user data, so this file owns raw colours ([colors.md](colors.md)). Never tint anything else with the card's colour.

## Charts

`ChartContainer`, `ChartTooltip` and `ChartTooltipContent` from `src/components/ui/chart.tsx` wrap Recharts. They have 3 call sites, `src/pages/stats/charts.tsx`, `src/pages/stats/MoneyFlow.tsx` and `src/pages/admin/charts.tsx`. Follow those two files for a new chart.

- Series colours come from `colorAt(i, count)` ([colors.md](colors.md)).
- At most 8 coloured series; the rest fold into one neutral "rest" slice (`colouredCount` in `src/lib/theme.ts`).
- Bars enter with `bar-grow-x` or `bar-grow-y` ([motion.md](motion.md)).
- `MoneyFlow` (Stats > Flow) draws income into categories and what was saved. Its sums are in `shared/flow.ts`: both sides add up to the same, and agree with the "Saved" line above it. It uses the `Sankey` in Recharts; never add a chart library for one.

## Bell

`src/components/motion/Bell.tsx`. A small bell beside a good-news line. Props: `once` (a storage key: it wobbles the first time this device shows the line), `className`. 1 call site. Never use it for warnings or as a notification icon.
