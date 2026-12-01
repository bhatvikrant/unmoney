# Colors

All tokens are defined in `src/index.css`. Components use the Tailwind utility of a semantic token. They never use a primitive and never a raw value.

| Layer | Example | Allowed in components |
| --- | --- | --- |
| Raw value | `oklch(0.52 0.19 255)`, `#2a78d6` | Never |
| Primitive | `--money-blue`, `--money-red` | Never. `data-colorset="B"` swaps which one is income (`src/index.css:204`), so `--money-red` is not "expense" |
| Semantic token | `--expense`, `--card`, `--muted-foreground` | Yes, through its utility: `text-expense`, `bg-card` |

Opacity modifiers on a token are allowed: `bg-muted/50`, `bg-primary/10`, `bg-destructive/10`.

## Surface tokens

| Utility | Light | Dark | Use |
| --- | --- | --- | --- |
| `bg-background` | `oklch(1 0 0)` | `oklch(0.145 0 0)` | The page. `AppShell` sets it |
| `bg-card` | `oklch(1 0 0)` | `oklch(0.205 0 0)` | Groups of rows and tiles on the page |
| `bg-popover` | `oklch(1 0 0)` | `oklch(0.205 0 0)` | Dialogs, sheets, popovers. The ui components set it |
| `bg-muted` | `oklch(0.97 0 0)` | `oklch(0.269 0 0)` | Chips, icon squares, tracks, placeholders |
| `bg-accent` | `oklch(0.97 0 0)` | `oklch(0.269 0 0)` | Hover, pressed and current-row states |
| `bg-secondary` | `oklch(0.97 0 0)` | `oklch(0.269 0 0)` | Only inside `Button` and `Badge` |
| `bg-sidebar` | `oklch(0.985 0 0)` | `oklch(0.205 0 0)` | The desktop sidebar in `AppShell`, nowhere else |
| `bg-primary` | `oklch(0.205 0 0)` | `oklch(0.922 0 0)` | The filled main action, the selected month |
| `border` | `oklch(0.922 0 0)` | white at 10% | Every border. Write `border` with no colour class: the base layer applies `border-border` to all elements |

In the light theme `--card` and `--background` are the same white. A card separates from the page by its border, never by its fill.

`--primary` is not always near-black. The user picks one of 6 accents (`ACCENTS` in `src/lib/theme.ts`). Text on `bg-primary` is always `text-primary-foreground`.

### What background do I use?

```
Is it the page itself?
 └── Nothing. AppShell paints bg-background and the pattern
Does it float over the page (dialog, sheet, popover)?
 └── Nothing. The ui component sets bg-popover
Is it a group of rows or a tile on the page?
 └── bg-card  (Section does this for you)
Is it a hover, pressed or current-row state?
 └── hover:bg-accent/50 active:bg-accent, current row bg-accent
Is it a chip, icon square, track or placeholder?
 └── bg-muted
Is it a filled action?
 └── Use Button. Don't write bg-primary on a div
```

## Text tokens

| Utility | Use |
| --- | --- |
| `text-foreground` | Default. `body` sets it, so write it only to undo a muted parent |
| `text-muted-foreground` | Hints, captions, section titles, placeholders, inactive tabs |
| `text-primary` | The current item: active tab, "this month", a link |
| `text-destructive` | Errors and destructive labels |
| `text-income`, `text-expense`, `text-transfer` | Money only, and only through `Money` |
| `text-budget-left` | What a budget has left. Green in both colour sets |
| `text-good`, `bg-good` | "This is fine": a live connection, a finished step. The same green, in both colour sets |

Text on `bg-primary` is `text-primary-foreground`. Text on `bg-card`, `bg-muted` and `bg-accent` takes no class: it inherits `text-foreground` (`text-card-foreground` has 0 uses). `--input` (control borders) and `--ring` (focus) are used inside `src/components/ui/` and by `focus-visible:ring-ring` on a raw `<button>`; nowhere else.

### What text colour do I use?

```
Is it an amount of money?
 └── Don't pick a colour. Render <Money> (money.md)
Is it an error or a destructive label?
 └── text-destructive
Is it a warning: something needs a look, nothing is lost?
 └── text-amber-700 dark:text-amber-400
Is it the current or selected item?
 └── text-primary
Is it secondary: hint, caption, label above a value?
 └── text-muted-foreground
Default → no class
```

## Warning (amber)

Amber has no token. These two class strings are the only palette classes allowed, and they are always written in full:

- Text and icons: `text-amber-700 dark:text-amber-400`
- A boxed notice: `border border-amber-500/40 bg-amber-500/10`

```tsx
// Correct — src/pages/transactions/SipsPage.tsx:227
late: "text-amber-700 dark:text-amber-400", stale: "text-destructive",

// Incorrect — one shade for both themes fails contrast in dark
late: "text-yellow-500"
```

The success colour is `good`: `bg-good` on a status dot (`src/pages/settings/GmailSettings.tsx:335`), `text-good` on a status icon (`src/pages/settings/GmailBackfill.tsx:59`). It marks a dot or an icon, never a line of text or a filled button; in text, say success with a `Check` icon in `text-muted-foreground` (`src/components/shell/SyncStatus.tsx:12`) or with `toast.success`. Never use `text-income` to mean "good": under colour set B income is red.

## Chart colours

`--chart-1` to `--chart-8` are a fixed, colourblind-checked order, re-stepped for dark. `--chart-rest` is the neutral for everything past them.

Never pick a `--chart-N` by hand for a category. Call `colorAt(i, count)` from `src/lib/theme.ts` with the item's rank: it returns the slot, and folds ranks past the coloured ones into `--chart-rest`.

```tsx
// Correct — src/pages/recap/cards.tsx:183
style={{ width: pct(c.pct), background: colorAt(i, strip.length + 1) }}

// Incorrect — the ninth category gets no colour, and the order is no longer the checked one
style={{ background: `var(--chart-${i + 1})` }}
```

## Style settings

`src/lib/theme.ts` sets these on `<html>`. Each rewrites tokens, so a component that uses tokens needs no code for any of them.

| Attribute | Rewrites |
| --- | --- |
| `.dark` | Every colour token |
| `data-colorset="B"` | Swaps `--income` and `--expense` |
| `data-tint` with `--tint-h` | `--background`, `--secondary`, `--muted`, `--accent`; also `--border` in light, `--card` and `--popover` in dark |
| `data-black` | Dark `--background` becomes `oklch(0 0 0)`, surfaces step down |
| `data-corners` | `--radius`: `sharp` 0.2rem, default 0.625rem, `round` 1rem |
| `data-pattern` | The `page-pattern` drawn behind cards |
| inline `--primary`, `--primary-foreground` | The accent |

## Files that own raw colours

These hold colour data that cannot be a theme token. No new file joins this list.

- `src/components/shell/Avatar.tsx` — the generated avatar's `PALETTES`
- `src/components/CardFace.tsx` — the card colour the user picked, and ink computed from it
- `src/lib/theme.ts` — the accent definitions
- `src/pages/auth/SignIn.tsx`, `src/pages/features/FeaturesPage.tsx` — public pages' tile hues
- `src/components/ui/sonner.tsx` — toast success and error text

`text-white` on `bg-black/60` is allowed only on top of a photo (`src/components/tx/fields.tsx:84`, `src/components/PhotoViewer.tsx`), where no theme token can promise contrast.
