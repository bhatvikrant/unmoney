# UnMoney design system

UnMoney is a dense ledger on neutral grey surfaces. Colour is reserved for three things: the one accent (`--primary`), money (income, expense, transfer) and chart series. It is built for a phone first: a tab bar and bottom sheets below 768px, a sidebar from 768px, a side panel beside lists from 1024px.

The user restyles the app in Settings: accent, page tint, pattern, corner radius, true black, and which of blue and red means income. Every rule below exists so those settings keep working.

## Rules that apply to every change

1. **Semantic tokens only.** Colour comes from Tailwind utilities backed by the tokens in `src/index.css`: `bg-card`, `text-muted-foreground`, `text-expense`, `border`. Never a primitive (`--money-blue`, `--money-red`), never a raw value (`#2a78d6`, `oklch(...)`, `rgb(...)`), never a Tailwind palette class (`text-red-500`, `bg-gray-100`). A raw colour ignores dark mode, the tint and the colour set. The one exception is amber for warnings; the exact classes are in [colors.md](docs/design/colors.md).
2. **Radius comes from the scale.** `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-full`. Never `rounded-[12px]`: a fixed pixel radius ignores the user's Corners setting.
3. **Shared components before markup.** Check `src/components/ui/` and `src/components/shell/` first. A hand-built dialog, button or amount is a bug even when it looks the same.
4. **Variant sets are closed.** Each topic file lists every variant that exists. An unlisted variant is a bug, not an option. A new variant is a change to the `cva` call in `src/components/ui/`, never a `className` at the call site.
5. **Amounts render through `Money`.** It sets the colour, the tabular digits and the screen-reader label. See [money.md](docs/design/money.md).
6. **Destructive actions ask first** with `useConfirm()`. See [feedback.md](docs/design/feedback.md).
7. **Every tappable thing is 44px on a touch screen.** `Button`, `Input`, `Switch`, `Checkbox` and `SelectTrigger` already are. A raw `<button>` adds `tap-target` or `pointer-coarse:min-h-11`.
8. **Only `transform` and `opacity` animate**, and every animation has a reduced-motion form. See [motion.md](docs/design/motion.md).

## Index

Load only the file the task needs.

| File | Load it when |
| --- | --- |
| [colors.md](docs/design/colors.md) | choosing any background, text, border or chart colour; touching dark mode or the style settings |
| [typography.md](docs/design/typography.md) | setting a font size, weight or number formatting |
| [surfaces.md](docs/design/surfaces.md) | radius, shadow, border, spacing, z-index, touch targets, safe areas |
| [motion.md](docs/design/motion.md) | adding or changing any animation or transition |
| [buttons.md](docs/design/buttons.md) | adding a `Button`, a `Fab` or a raw `<button>` |
| [forms.md](docs/design/forms.md) | choosing a control: inputs, labels, selects, switches, checkboxes |
| [saving.md](docs/design/saving.md) | building a form that is saved: validation, errors, submit, the full-page form |
| [overlays.md](docs/design/overlays.md) | anything that opens over the page: dialog, confirm, bottom sheet, popover, hint |
| [feedback.md](docs/design/feedback.md) | toasts, confirms, badges, empty states, loading, sync status |
| [layout.md](docs/design/layout.md) | building or changing a page: header, sections, rows, tabs, month navigation, split view |
| [money.md](docs/design/money.md) | showing amounts, entries, budgets, avatars, cards, charts, pickers |

## Installed but unused

These files exist in `src/components/ui/` and have 0 call sites in `src/pages` and `src/components`. The app has no pattern for them, so use the alternative.

| Unused | Use instead |
| --- | --- |
| `Tabs`, `Toggle`, `ToggleGroup` | `SegmentedTabs` ([layout.md](docs/design/layout.md)) |
| `DropdownMenu`, `Command` | `BottomSheet` ([overlays.md](docs/design/overlays.md)) |
| `Separator` | `border-b` on the row, or a new `Section` |
| `ScrollArea` | `overflow-y-auto` on the container |
| `InputGroup` | `Input` on its own ([forms.md](docs/design/forms.md)) |

## Where things live

- Tokens, keyframes, utility classes: `src/index.css`
- Primitives (shadcn `radix-nova`, edited): `src/components/ui/`
- App building blocks: `src/components/shell/`, `src/components/motion/`, `src/components/tx/`
- Style settings applied to `<html>`: `src/lib/theme.ts`
- Class merging: `cn` from `@/lib/utils`
- Icons: `lucide-react` only
