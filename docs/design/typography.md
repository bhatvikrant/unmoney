# Typography

One family: Geist Variable, set as `--font-sans` in `src/index.css:20` and applied to `html`, with a metric-matched Arial (`Geist Fallback`, `src/index.css:6`) so the swap moves no text. `--font-heading` points at the same family. There is no serif and no display face. `font-mono` appears once, for a paper-receipt mock on the public features page; never use it in the app.

`body` is `antialiased`, and `h1`, `h2`, `h3` get `text-wrap: balance` from the base layer. Don't repeat either.

## Scale

Seven sizes. Nothing else exists in app screens.

| Role | Classes | Size |
| --- | --- | --- |
| Headline figure (a period total, what a budget has left) | `text-2xl font-semibold` or `text-xl font-semibold tracking-tight` | 24px, 20px |
| Page title | Set by `PageHeader`: `font-semibold` at the inherited size | 16px |
| Dialog title | Set by `DialogTitle`: `text-base font-medium` | 16px |
| Body, row label, button, tab | `text-sm` | 14px |
| Hint, caption, section title, meta line | `text-xs` | 12px |
| Tab-bar label, dense meta under a row | `text-[11px]` | 11px |
| Tag on a row, count bubble | `text-[10px]` | 10px |

Rules:

- **Never go below 10px.** `text-[9px]` and `text-[8px]` exist in 3 places, inside the recap poster and a SIP figure's superscript. They are artwork, not a size to copy.
- **`text-sm` is the default for anything a person reads or taps.** `text-xs` is for text that supports something else on the same row. If a line stands alone, it is `text-sm`.
- **`text-[13px]`, `text-[15px]`, `text-[17px]` and sizes above 24px belong to the recap, admin, sign-in and features pages and the logo.** Never use them in a ledger or settings screen.
- **Text inputs are 16px on touch screens.** `Input` and `Textarea` are `text-base` and drop to `text-sm` only under `pointer-fine`. Never add `text-sm` to an `Input`: iOS zooms the page when a focused field is under 16px.

### What size do I use?

```
Is it typed into (input, textarea)?
 └── No size class. Input sets it
Is it the one figure the screen is about?
 └── text-2xl font-semibold  (text-xl when it shares a row with a label)
Is it a title?
 └── Pass it to PageHeader, DialogTitle or Section. Don't style it
Is it a tag sitting on a row (Refund, SIP, 2/12)?
 └── Badge with text-[10px]  (feedback.md)
Does it support another line in the same row (hint, date, account name)?
 └── text-xs text-muted-foreground
Default → text-sm
```

## Weight

Three weights: `font-normal` (400), `font-medium` (500), `font-semibold` (600). `font-bold` has 0 uses; never add it.

- `font-medium` — the default emphasis: amounts in a summary, the selected month, button labels (built into `Button`).
- `font-semibold` — page titles and headline figures only.
- `font-normal` — only to undo a heavier parent.

```tsx
// Correct — src/pages/stats/charts.tsx:110
<RollingNumber value={fmt(shown.amount)} className="text-xl font-semibold tracking-tight" />

// Incorrect — bold is not in the system, and 30px is not in the scale
<RollingNumber value={fmt(shown.amount)} className="text-3xl font-bold" />
```

## Numbers

Any number that sits in a column or changes in place uses tabular digits, so digits don't shift sideways as values change.

- Amounts: `Money` and `RollingNumber` already apply it.
- Anything else numeric (a count, a year, a percentage in a list): add the `tabular` class (`src/index.css:342`).

`tabular` and Tailwind's `tabular-nums` do the same thing. `tabular` is the app's class with 70 uses against 24; write `tabular` in new code.

## Section titles

A section title is `text-xs uppercase tracking-wide text-muted-foreground`. `Section` writes it when given `title` (`src/components/shell/misc.tsx:153`). Never write that class string by hand in a page: pass `title`.

```tsx
// Correct — src/pages/settings/DeletedAccounts.tsx:32
<Section title="Payment methods">

// Incorrect — a hand-built heading drifts from the other 77 sections
<h2 className="px-4 text-sm font-semibold uppercase">Payment methods</h2>
```

`uppercase` is used for section titles and for nothing else in app screens. `tracking-tight` is used only on headline figures and the wordmark.

## Truncation

A label beside a value or an amount gets `min-w-0 truncate`, and the amount gets `shrink-0` or `whitespace-nowrap` (`Money` sets `whitespace-nowrap`). An amount is never the part that is cut.
