# Layout

How a page is put together. Shell components live in `src/components/shell/`.

## A page

Every page inside the app is a `PageHeader` followed by a `Page`, in a fragment. 35 pages do this.

```tsx
// Correct — src/pages/settings/PeriodSettings.tsx:19
<PageHeader back="/settings/preferences" title="Period" />
<Page>
  <Section>

// Incorrect — a hand-built header loses the sticky bar, the tab title, Back and the sync strip
<div className="p-4"><h1 className="text-xl font-bold">Period</h1>
```

- `Page` is `mx-auto max-w-3xl`. Add `pb-8` when the page scrolls. Never set another max width.
- `AppShell` owns the sidebar (224px, from 768px), the phone tab bar (4 tabs, below 768px) and the room under the content for the tab bar and a `Fab`. A page never adds padding for any of them.
- The tab bar has exactly 4 tabs (`grid-cols-4` in `src/components/shell/AppShell.tsx`). A new destination goes in `shortcuts` in the same file, or under More; never a fifth tab.

## PageHeader

`src/components/shell/PageHeader.tsx`. The sticky 48px bar at the top of every page. It also sets the browser tab's title and renders `SyncStrip`.

No variants. Props: `title`, `back`, `left`, `right`, `sub`, `hideTitle`, `className`.

- `title` — always pass it. With `hideTitle` it is not drawn but still names the page for the tab and screen readers.
- `back` — `true` returns to the screen this one was opened from. Pass a path (`back="/settings"`) on any page that can be opened by a link or a reload, so Back has somewhere to land. Top-level tab pages pass nothing.
- `right` — `ghost` `icon` buttons with `size-5` icons. A full-page editor puts its Save here as `size="sm"` with no variant (`src/pages/accounts/AccountEditor.tsx:116`). At most one labelled button: the title is cut when the sides fill the row.
- `sub` — a second row inside the sticky header: `MonthNav` or `SegmentedTabs`, wrapped in `<div className="mx-auto max-w-3xl">`.

```tsx
// Correct — src/pages/settings/AccountGroupSettings.tsx:39
<PageHeader back title="Groups" right={<Button variant="ghost" size="icon" aria-label="Add group" onClick={() => setDialog({ name: "" })}><Plus className="size-5" /></Button>} />
```

## Section and Row

`src/components/shell/misc.tsx`. `Section` is a titled card of rows; `Row` is one line in it. Use them for every settings screen and every list of labelled values. A list of entries is `TransactionList` ([money.md](money.md)).

`Section` props: `title`, `className`. It draws `bg-card`, edge to edge on a phone and a rounded bordered card from 768px. Never rebuild that with a `div`.

`Row` props: `label`, `hint`, `info`, `value`, `right`, `onClick`, `icon`, `iconClassName`, `active`, `className`. No variants.

```
What sits at the right of the row?
 ├── A control (Switch, Select) → right={(id) => <Switch aria-labelledby={id} … />}
 ├── A button → right={<Button size="sm" variant="outline">…</Button>}
 ├── The current value, and tapping opens a page or sheet → value="…" with onClick
 └── Nothing, the row is a link → onClick only
```

- `right` as a function receives the label's id. A control always uses it for `aria-labelledby`; otherwise the control has no name.
- `hint` is the one line everyone needs. `info` is the longer explanation behind an (i).
- `onClick` makes the whole row a button with hover, pressed and focus states. Never wrap a `Row` in a `<button>` or a link.
- `icon` is for a menu of pages (the More screen). Never add icons to rows of settings.
- `active` marks the row whose page is open beside the list on a wide screen.

```tsx
// Correct — src/pages/settings/DeleteAccount.tsx:42
<Row label="Delete account" hint="Your entries, accounts, photos and sign-in, for good" right={<Button size="sm" variant="destructive" onClick={() => { setTyped(""); setOpen(true); }}>Delete</Button>} />

// Incorrect — hand-built: no border rhythm, no label id, drifts from the other 64 rows
<div className="flex justify-between p-3"><span>Delete account</span><Button variant="destructive">Delete</Button></div>
```

## SegmentedTabs

`src/components/shell/misc.tsx:89`. The underlined tabs that switch what a page shows: Expenses / Income, Weekly / Monthly / Annual. Use for 2 to 5 views of the same page. `Tabs`, `Toggle` and `ToggleGroup` from `src/components/ui/` have 0 call sites; never use them. A choice inside a form is `Select`.

No variants. Props: `value`, `onChange`, `items` (`{ value, label }[]`), `className`. The row scrolls sideways and fades at the cut edge when the labels don't fit.

```tsx
// Correct — src/pages/settings/CategoriesSettings.tsx:96
<SegmentedTabs value={type} onChange={setType} items={[{ value: "expense", label: "Expenses" }, { value: "income", label: "Income" }]} />

// Incorrect — a second tab component with a different look, for the same job
<Tabs value={type} onValueChange={setType}><TabsList><TabsTrigger value="expense">Expenses</TabsTrigger></TabsList></Tabs>
```

## MonthNav

`src/components/shell/MonthNav.tsx`. Previous, label, next, for any page that shows one period at a time. Tapping the label opens `MonthPicker`. Never build period arrows by hand.

No variants. Props: `label`, `onPrev`, `onNext`, `month`, `onPick`, `withData`, `spent`.

- Leave `onPrev` or `onNext` out when there is nothing that way. The arrow disables itself. Never hide an arrow: the label would shift.
- Pass `withData` so empty months are greyed out in the picker.
- It goes in `PageHeader`'s `sub`, so it stays in view while the list scrolls.

```tsx
// Correct — src/pages/transactions/TransactionsPage.tsx:143
<MonthNav label={monthLabel(month)} onPrev={nb.prev ? prev : undefined} onNext={nb.next ? next : undefined} month={month} onPick={setMonth} withData={monthsWithData.months} spent={monthsWithData.spent} />
```

## SplitLayout

`src/components/shell/SplitLayout.tsx`. A list and the item opened from it. Below 1024px they are separate screens; from 1024px the item opens in a panel beside the list. Use it for any list whose rows open a full record. It is set on the route in `src/App.tsx`, not inside a page.

Props: `list`, `label`, `width` (default 480), `keyParams`. Widths in use: 480 and 440.

- A page shown in the panel reads `useColumn()`: `"full"`, `"list"` or `"detail"`.
- A bar pinned to the bottom takes its classes from `useBottomBar()`. It returns a fixed bar above the tab bar on a full screen and a sticky one inside a column. A hand-written `fixed bottom-0` covers the neighbouring column.

```tsx
// Correct — src/App.tsx:248
<Route path="search" element={<SplitLayout list={<SearchPage />} label="Entry" width={440} />}>
```

## SwipeToDelete

`src/components/shell/SwipeToDelete.tsx`. Wraps a row so a left swipe reveals Delete. Use it on rows a person removes often. It is a shortcut, never the only way: the row or its editor also has a visible delete (`src/pages/settings/AccountGroupSettings.tsx:49`), because a mouse cannot swipe.

Props: `open`, `onOpenChange`, `onDelete`, `disabled`, `label` (default "Delete"), `className`.

- Take `open` and `onOpenChange` from `useSwipedRow()`: `{...swipe.row(id)}`. It keeps one row open at a time.
- `onDelete` asks first ([feedback.md](feedback.md)), then calls `swipe.close()`.
- Put the row's border on the wrapper: `className="border-b last:border-b-0"`.

```tsx
// Correct — src/pages/settings/AccountGroupSettings.tsx:43
<SwipeToDelete key={g._id} className="border-b last:border-b-0" {...swipe.row(g._id)} onDelete={() => setDeleting(g)}>
```

## Breakpoints

| At | What changes |
| --- | --- |
| 640px (`sm:`) | Dialog footers go from stacked to a row |
| 768px (`md:`) | Sidebar replaces the tab bar. `Section` gets a border and radius |
| 1024px (`WIDE` in `src/lib/media.ts`) | `SplitLayout` shows the side panel |

Design the phone layout first; add `md:` only for what changes. Touch sizing uses `pointer-coarse:`, never a width breakpoint ([surfaces.md](surfaces.md)).

## Logo

`src/components/shell/Logo.tsx`. Props: `size` (default 28), `wordmark` (default `true`), `className`. It follows the foreground colour. Never recolour it, and never place the mark from an image file.
