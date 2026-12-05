# Surfaces

Radius, borders, shadows, spacing, stacking, touch targets and safe areas.

## Radius

`--radius` is `0.625rem` (10px). The user's Corners setting changes it to `0.2rem` or `1rem`, and the whole scale follows (`src/index.css:55`).

| Class | Multiple of `--radius` | Used for |
| --- | --- | --- |
| `rounded-md` | 0.8 | Tappable tiles, chips, thumbnails, icon squares, sidebar links |
| `rounded-lg` | 1 | Controls (`Button`, `Input`, `SelectTrigger`), a `Section` from 768px, popovers |
| `rounded-xl` | 1.4 | Dialogs. `rounded-t-xl` on bottom sheets |
| `rounded-full` | — | Avatars, dots, pills, the `Fab`, the remove button on a photo |

Never write `rounded-[Npx]` for a surface. It ignores the Corners setting. The existing pixel radii are chart bars (`rounded-[2px]`, `rounded-[3px]`) and recap artwork, which are not surfaces.

```tsx
// Correct — src/components/tx/pickers.tsx:33
className="rounded-md border px-2 py-2 text-sm text-left truncate hover:bg-accent active:bg-accent pointer-coarse:min-h-11"

// Incorrect — stays 8px when the user picks Sharp or Round
className="rounded-[8px] border px-2 py-2 text-sm"
```

## Borders

Write `border`, `border-b`, `border-y` with no colour class. The base layer gives every element `border-border`.

- A group of rows: `Section` draws `border-y`, and a full border from 768px.
- Rows inside a group: `border-b last:border-b-0`. `Row` does this.
- A dashed border means "add something here" (`src/components/tx/fields.tsx:88`). Never use dashed as decoration.

## Shadows

Inside the app shell, content separates from the page with a border, never a shadow. 0 of the `Section` and `Row` call sites carry one.

```
Is it a ui overlay (Dialog, Popover, Sheet, BottomSheet)?
 └── Nothing. The component carries its own ring and shadow
Is it a group of rows or a tile inside the app shell?
 └── No shadow. Section, or bg-card with border
Is it a standalone card on a page outside the lists (recap, sign-in, features)?
 ├── The page's one focal object → shadow-pop
 └── Otherwise → shadow-card
```

`shadow-card` and `shadow-pop` (`src/index.css:211`) are a hairline ring plus a soft drop, with separate dark values. Never use Tailwind's `shadow-sm`, `shadow-md`, `shadow-lg` or `shadow-xl` on a new surface: they have no dark-theme form. The `Fab` and the ui overlays already carry the ones they need.

## Spacing

Spacing uses Tailwind's 4px scale. These values recur; match them.

| Where | Classes |
| --- | --- |
| Page content width | `Page`: `mx-auto max-w-3xl` |
| Bottom of a scrolling page | `pb-8` on `Page` |
| Gap above a section | `mt-4` (built into `Section`) |
| Row padding | `px-4 py-3` (built into `Row`) |
| Section title | `px-4 pb-1` (built into `Section`) |
| Label above its field | `space-y-1.5` on the wrapper |
| Dialog body | `p-4`, `gap-4` (built into `DialogContent`) |
| Icon beside text | `gap-1.5` in a button, `gap-3` in a row |

Icons are `size-4` (16px) by default. `size-5` in a `PageHeader` or `MonthNav` button. `size-3.5` and `size-3` beside `text-xs`.

## Touch targets

Every tappable element answers taps over at least 44px on a touch screen, without changing its drawn size.

- `Button`, `Switch`, `Checkbox`: an unseen `::after` extends the hit area. Nothing to add.
- `Input`: 44px tall under `pointer-coarse`, 32px otherwise.
- A raw `<button>` smaller than 44px: add `tap-target` (`src/index.css:351`).
- A raw `<button>` that is a full tile or tab: add `pointer-coarse:min-h-11`.

Size for touch with `pointer-coarse:` and `pointer-fine:`, never with `sm:` or `md:`. A narrow desktop window is not a touch screen and a tablet is not a mouse.

## Stacking

| Layer | z-index |
| --- | --- |
| Inside a component | `z-10`, `z-20` |
| Sticky `PageHeader`, `Fab` | `z-30` |
| Phone tab bar | `z-40` |
| Overlays (set by the ui components) | `z-50` |

Never write a z-index above 50 in a page. `z-[100]` exists only for the route loading bar (`src/App.tsx:71`) and `ForcedUpdate`, which must cover overlays.

## Safe areas and the tab bar

- `--tabbar-h` is the phone tab bar's height including the home-indicator area. `AppShell` already pads `main` by it. A page never adds its own tab-bar padding.
- An action bar pinned to the bottom takes its position from `useBottomBar()` ([layout.md](layout.md)), never from a hand-written `fixed bottom-0`.
- `safe-bottom` pads by the home-indicator area. Use it on a bar that touches the bottom edge.

## The page pattern

`page-pattern` draws the user's chosen pattern on `AppShell` and on the `SplitLayout` side panel, behind the cards. A page puts its content in `bg-card` groups with gaps between them. A full-width `bg-background` wrapper inside a page paints over the pattern.
