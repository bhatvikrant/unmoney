# Overlays

Anything that opens over the page. Pick with the tree, then read the component's section.

```
Is it confirming a delete, or something else hard to undo?
 ├── A title, one sentence, Cancel and one action are enough
 │    └── useConfirm()  (feedback.md)
 └── It needs more: a typed word, a list of what will be lost, three choices
      └── AlertDialog
Is it picking one item from a list, or one action from a short set?
 └── BottomSheet
Is it a form of 1 to 6 fields that creates or edits one thing,
or a short explanation with its own content (install steps, a merge preview)?
 └── Dialog
Is it explaining a label or a setting?
 └── InfoHint  (or Row's info prop)
Is it a small panel that belongs to the control that opened it (a month grid)?
 └── Popover
Is it a whole record (an entry, a category's detail)?
 └── Not an overlay. A route, shown beside the list by SplitLayout (layout.md)
```

All of them set their own background, ring, shadow, z-index and animation. Never pass classes for those.

## Dialog

`src/components/ui/dialog.tsx`. Use for a short form, or a short explanation with its own content (`src/pages/settings/InstallRow.tsx:35`). A pick list is `BottomSheet`. A confirmation is `useConfirm()`. More than 6 fields is a page: the largest dialog form has 6 controls (`src/pages/settings/RepeatSettings.tsx:122`), and the entry and payment-method editors are routes.

No variants. `DialogContent` is 384px wide from 640px (`sm:max-w-sm`), full width minus 1rem margins below, and scrolls itself when taller than the screen. `showCloseButton` defaults to `true`; all 16 call sites leave it on.

- Always include `DialogTitle` inside `DialogHeader`. Radix reports a dialog with no title as an accessibility error.
- The body is a `<form>` and the submit button sits in `DialogFooter` ([saving.md](saving.md)).
- Close by setting the state that opened it: `onOpenChange={(o) => !o && setDialog(null)}`.
- Never widen it with `sm:max-w-lg` or similar. A form that needs more width is a page.

```tsx
// Correct — src/pages/settings/AccountGroupSettings.tsx:57
<Dialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)}>
  <DialogContent>
    <DialogHeader><DialogTitle>{dialog?.id ? "Rename group" : "New group"}</DialogTitle></DialogHeader>

// Incorrect — a delete confirmation hand-built in a Dialog: Escape and a tap outside dismiss it, and it has no Cancel
<Dialog open={!!deleting}><DialogContent><p>Delete {deleting?.name}?</p><Button variant="destructive">Delete</Button></DialogContent></Dialog>
```

## AlertDialog

`src/components/ui/alert-dialog.tsx`. Use only when `useConfirm()` cannot hold the content. `useConfirm()` covers 24 files; hand-written `AlertDialog` covers 7.

`AlertDialogContent` sizes: `default`, `sm`. Nothing else exists. All 10 call sites use `default`; never pass `size`.

`AlertDialogAction` and `AlertDialogCancel` take `Button`'s `variant` and `size`. `AlertDialogCancel` defaults to `outline`. `AlertDialogAction` defaults to the filled button.

- The action that deletes is `<AlertDialogAction variant="destructive">`.
- Cancel comes first in the footer, the action last.
- The title is a question that names the thing: "Delete Savings?". The description says what else changes, in one sentence.

```tsx
// Correct — src/pages/settings/AccountGroupSettings.tsx:74
<AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={async () => { try { await remove({ id: deleting!._id }); } catch (e) { toast.error(e instanceof Error ? e.message : "Failed"); } }}>Delete</AlertDialogAction></AlertDialogFooter>

// Incorrect — the default variant makes the delete the filled, most inviting button
<AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={remove}>Delete</AlertDialogAction></AlertDialogFooter>
```

## BottomSheet

`src/components/shell/BottomSheet.tsx`. Use for picking one thing from a list or a grid: a currency, a repeat rule, a payment method. It is a bottom sheet on every screen size, capped at 576px wide from 768px. A form with typed fields is `Dialog`.

No variants. Props: `open`, `onOpenChange`, `title`, `description`, `className`, `children`.

- `title` is required and is the sheet's accessible name.
- The body scrolls at 70% of the screen height and pads for the home indicator. Never add your own scroll container or bottom padding inside.
- Picking an item closes the sheet in the same handler: `onPick(a._id); onOpenChange(false);` (`src/components/tx/pickers.tsx:33`).
- Never import `Drawer` from `src/components/ui/drawer.tsx` in a page. `BottomSheet` is its wrapper, and the only other user is the recap's drill-down.

```tsx
// Correct — src/pages/settings/SubCurrencySettings.tsx:139
<BottomSheet open={adding} onOpenChange={setAdding} title="Add currency">

// Incorrect — a menu component with no call sites, for a job every other screen does with a sheet
<DropdownMenu><DropdownMenuTrigger>Add currency</DropdownMenuTrigger>
```

## InfoHint

`src/components/shell/misc.tsx:26`. The small (i) that explains a label. It shows a tooltip on hover and a popover on tap, because a touch screen has no hover. Never use `Tooltip` on its own: on a phone it cannot be opened.

Props: `text`, `label` (its `aria-label`, default "What does this do?").

- In a settings row, pass `info` to `Row` instead; it renders the `InfoHint` beside the label.
- `text` is 1 to 3 sentences. Longer explanations are a page.
- Use `hint` on a `Row` for the one line everyone needs, and `info` for the explanation only some people need.

```tsx
// Correct — src/pages/admin/charts.tsx:21
<h2 className="flex items-center gap-1.5 text-sm font-medium">{title}{info ? <InfoHint text={info} /> : null}</h2>

// Incorrect — hover-only, so unreachable on a phone
<Tooltip><TooltipTrigger><Info /></TooltipTrigger><TooltipContent>{info}</TooltipContent></Tooltip>
```

## Popover

`src/components/ui/popover.tsx`. Use for a small panel anchored to its trigger. It has 2 call sites: the month grid in `MonthPicker` and `InfoHint`. A list to pick from is `BottomSheet`.

No variants. Props on `PopoverContent`: `align` (default `center`), `sideOffset` (default 4), `side`.

- On a phone, size it to the screen: `w-[calc(100vw-2rem)] max-w-sm` (`src/components/shell/MonthNav.tsx:60`).
- Give it a visible Close button when it holds more than text. Tapping outside is not obvious on a phone.

## Sheet

`src/components/ui/sheet.tsx`. A panel from a screen edge. It has 1 call site, the admin user panel (`src/pages/admin/UserSheet.tsx:23`). Never add one to a user-facing page: a record beside a list is `SplitLayout`, and a pick list is `BottomSheet`.

`side`: `top`, `right`, `bottom`, `left`. Nothing else exists. Default `right`.

## Unused

`DropdownMenu` (item variants `default`, `destructive`) and `Command` / `CommandDialog` have 0 call sites. Use `BottomSheet` for a set of actions and `Select` for a searchable list.
