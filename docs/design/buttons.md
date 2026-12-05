# Buttons

## Button

`src/components/ui/button.tsx`. Use for actions. An action in a list of settings is a `Row` with `onClick` ([layout.md](layout.md)). A link that looks like a button is `<Button asChild>` around an `<a>` (`src/pages/settings/ImportPage.tsx:355`). The floating add action is `Fab`.

Variants: `default`, `outline`, `ghost`, `destructive`, `secondary`, `link`. Nothing else exists — an unlisted variant is a bug, not an option.

- `outline` — every labelled action that is not the main one: Restore, How?, Share, Cancel. **Write this unless the tree below says otherwise.** 104 of 270 call sites.
- `ghost` — icon-only buttons, and anything inside a `PageHeader`, a row or a toolbar. 97 call sites.
- `default` (no `variant` prop) — the one action that completes the screen or dialog: Save, Add, Continue. One per view. Two filled buttons means the screen has no main action.
- `destructive` — deletes and anything as final. A tinted red, not a solid one. 9 call sites.
- `secondary` — the "on" state of an `outline` button that toggles a panel (`src/pages/transactions/SearchPage.tsx:143`). Never for a plain action.
- `link` — a text action inside a caption. 1 call site.

The `cva` default is `default`, the filled button. Leaving `variant` off is a decision, not a shortcut.

```
Does it delete, or do something hard to undo?
 ├── Yes → variant="destructive", and ask first with useConfirm (feedback.md)
 └── No
      ├── Is it icon-only, or inside a PageHeader, a row or a toolbar?
      │    └── Yes → variant="ghost"
      ├── Is it the one action that completes this screen or dialog?
      │    └── Yes → no variant prop
      ├── Does it switch a panel on and off?
      │    └── Yes → variant={on ? "secondary" : "outline"}
      ├── Does it read as part of a sentence or caption?
      │    └── Yes → variant="link" size="sm" className="h-auto p-0 text-xs"
      └── Default → variant="outline"
```

```tsx
// Correct — src/pages/settings/InstallRow.tsx:32
<Button size="sm" variant="outline" onClick={() => setOpen(true)}>How?</Button>

// Incorrect — no variant makes a secondary action the filled main one
<Button size="sm" onClick={() => setOpen(true)}>How?</Button>
```

A delete that sits in a row as an icon is `ghost` with red ink, not `destructive`, so a list of rows is not a column of red tiles:

```tsx
// Correct — src/pages/settings/AccountGroupSettings.tsx:49
<Button variant="ghost" size="icon" className="size-7 text-destructive" aria-label={`Delete ${g.name}`} onClick={() => setDeleting(g)}><Trash2 className="size-4" /></Button>
```

### Sizes

Sizes: `default`, `sm`, `lg`, `xs`, `icon`, `icon-sm`, `icon-lg`, `icon-xs`. Nothing else exists.

| Size | Height | Use |
| --- | --- | --- |
| `default` (no prop) | 32px | In a `DialogFooter`, a form, an `EmptyState` |
| `sm` | 28px | In a `Row`'s right side, a toolbar, beside other text. 103 call sites |
| `lg` | 36px | Full-screen moments only: `ForcedUpdate`, the recap's share bar. 5 call sites |
| `icon` | 32px square | Icon-only in a `PageHeader` or `MonthNav`, with a `size-5` icon |
| `icon-sm` | 28px square | Icon-only inside a row or a popover header, with a `size-4` icon |
| `icon-lg` | 36px square | The recap's previous and next. 2 call sites |
| `xs`, `icon-xs` | 24px | 0 call sites. Never use: 28px is the smallest button in the app |

```
Is it icon-only?
 ├── Yes
 │    ├── In a PageHeader or MonthNav → size="icon"
 │    └── In a row, a card or a popover → size="icon-sm"
 └── No
      ├── In a DialogFooter, a form or an EmptyState → no size prop
      └── Anywhere else (row, toolbar, inline) → size="sm"
```

```tsx
// Correct — src/components/shell/MonthNav.tsx:64
<Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => setOpen(false)}><X className="size-4" /></Button>

// Incorrect — overrides one size to make another that already exists
<Button variant="ghost" size="icon" className="size-7" aria-label="Close" onClick={() => setOpen(false)}><X className="size-4" /></Button>
```

13 older call sites use `size="icon" className="size-7"`. Don't copy them.

### Rules

- **An icon-only button always has `aria-label`.** Without it a screen reader says "button".
- **Never change a button's height or background with `className`.** Width (`w-full`, `flex-1`) and layout classes are fine. The one colour override in use is ink on a `ghost` or `outline` button: `text-destructive` or `text-muted-foreground`.
- **Icons inside a labelled button take no size and no margin.** `Button` sizes them to 16px and sets the gap. Icon first, then the label.
- **`Button` is `type="button"`.** A submit button says `type="submit"`, and `form="id"` when it sits in a `DialogFooter` outside its form (`src/pages/settings/AccountGroupSettings.tsx:65`).
- **A save button is disabled while it saves.** `const [saving, once] = useOnce()` from `src/lib/once.ts`, then `once(save)` and `disabled={saving}`. A second tap otherwise saves twice.
- **A slow destructive button changes its label while it runs**, through `ButtonLabel` so it keeps the width of its longest label: `<ButtonLabel current={busy ? "Deleting…" : "Delete account"} labels={["Delete account", "Deleting…"]} />` (`src/pages/settings/DeleteAccount.tsx:56`).

## Fab

`src/components/shell/misc.tsx:66`. The floating add button of a main list. Use it on a page that is a list a person adds to all day (Transactions, Notes). On a settings sub-page the add action is a `ghost` `icon` button with `Plus` in the `PageHeader`'s `right`.

No variants. Props: `onClick`, `onHold`, `label` (default "Add"), `icon` (default `Plus`), `title`, `className`.

- One primary `Fab` per page. `AppShell` reserves room under the list when one is present, so never add bottom padding for it.
- `label` is its `aria-label`. Change it when the page adds something more specific than "Add".
- `onHold` is for a second, faster way to do the same thing. It must also be reachable some other way: a mouse has no hold.

```tsx
// Correct — src/pages/transactions/NotesPage.tsx:79
<Fab label="Add note" onClick={() => setEditing({ date: todayISO() >= range.from && todayISO() <= range.to ? todayISO() : range.from, text: "", color: NOTE_COLORS[5] })} />

// Incorrect — a hand-placed button ignores the tab bar height and the room AppShell reserves
<Button className="fixed bottom-4 right-4 rounded-full" size="icon"><Plus /></Button>
```

## Raw `<button>`

A raw `<button>` is for a tappable tile, tab, chip or grid cell that is not a button in looks: an account in a picker, a month in the grid. Never use one for something that should look like a `Button`.

Every raw `<button>` has all four:

1. `type="button"`
2. `tap-target`, or `pointer-coarse:min-h-11` when it is a full tile
3. A hover and a pressed state: `hover:bg-accent active:bg-accent`. Touch screens have no hover, so `active:` is the only feedback there
4. A focus ring, when it removes the browser's outline: `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`

```tsx
// Correct — src/components/shell/MonthNav.tsx:31
<button type="button" className="tap-target text-sm font-medium px-3 py-1 rounded-md hover:bg-accent active:bg-accent data-[state=open]:bg-accent" aria-label={`${label}. Pick a month`}>{label}</button>

// Incorrect — no type, no touch target, no pressed state
<button className="text-sm px-3 py-1 hover:bg-accent">{label}</button>
```
