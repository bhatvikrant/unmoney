# Forms

Form controls live in `src/components/ui/`. Settings that apply at once are a `Row` in a `Section` ([layout.md](layout.md)); a form that is saved lives in a `Dialog` ([overlays.md](overlays.md)) or on its own page. Validation, errors, the submit button and the full-page form are in [saving.md](saving.md).

## Which control?

```
Does the change apply the moment it is made (a setting)?
 ├── On or off → Switch, in a Row's right side
 └── One of a list → Select, in a Row's right side
Is it saved later with the rest of a form?
 ├── Free text, one line → Input
 ├── Free text, several lines → Textarea
 ├── An amount or a number → Input with inputMode
 ├── A date or a time → Input type="date" / type="time"
 ├── One of a list → Select  (a search box appears at 6 items)
 ├── A payment method or a category → AccountPicker / CategoryPicker (money.md)
 └── On or off → Switch, in a <label> (see Switch)
Is it picking items from a list, or an option for a one-off run (an import)?
 └── Checkbox
Is it switching what the page shows (Expenses / Income)?
 └── Not a form control. SegmentedTabs (layout.md)
```

## Input

`src/components/ui/input.tsx`. Use for one line of text or a number. Several lines is `Textarea`. A value from a fixed list is `Select`.

No variants and no sizes. It is 32px tall with a mouse and 44px on a touch screen.

- Under a `Label` in a form, never set a height or a text size on it. 16px text on touch is what stops iOS zooming the page.
- An input that sits inline (in a `Row`'s right side, a table cell, the entry editor's field rows, beside a button) passes `h-8` so it lines up with the `h-8` `SelectTrigger` next to it (`src/pages/settings/CurrencySettings.tsx:105`, `src/pages/transactions/TransactionEditor.tsx:711`). All 14 call sites that set a height are inline ones.
- A date is `<Input type="date">` and a time is `<Input type="time">` (`src/pages/settings/RepeatSettings.tsx:131`). There is no date picker component; never add one.
- An amount is `inputMode="decimal"`; a whole number is `inputMode="numeric"`. This picks the phone's number pad.
- An invalid field sets `aria-invalid`. The red border comes from that attribute, never from a class.
- Beside a `Label`, `placeholder` is an example of the value (`"XAU"`, `"Gold"`), never a repeat of the label. A field with no visible label carries `aria-label` (`src/pages/transactions/TransactionEditor.tsx:859`).

```tsx
// Correct — src/pages/settings/RepeatSettings.tsx:146
<div className="space-y-1.5"><Label>Amount</Label><Input inputMode="decimal" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></div>

// Incorrect — no Label and no aria-label, so the field has no name; text-sm makes iOS zoom
<Input className="text-sm" placeholder="Amount" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} />
```

## Label

`src/components/ui/label.tsx`. Every control has a name: a `Label`, or `aria-label` when the design has no visible one.

Write `<Label>` directly before its control. It finds the next `input`, `select`, `textarea` or `[role="combobox"]` and wires `htmlFor` itself (`src/components/ui/label.tsx:14`). Pass `htmlFor` only when the control is not the next element.

The field wrapper is always `<div className="space-y-1.5">`. Two fields side by side sit in a `grid grid-cols-2 gap-3`; a full-width one adds `col-span-2`.

## Textarea

`src/components/ui/textarea.tsx`. No variants. It grows with its content from a minimum of `min-h-16`. Raise the minimum with `min-h-24` for a field that is the point of the dialog (`src/pages/transactions/NotesPage.tsx:86`).

## Select

`src/components/ui/select.tsx`. Use for one choice from a fixed list. Choices that switch what the page shows are `SegmentedTabs`. On or off is `Switch`. A payment method or category is `AccountPicker` or `CategoryPicker`, never a `Select`.

This is the app's own select with the Radix `Select` API: `Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`. It adds a search box when the list has 6 or more items. Never build a searchable list by hand.

`SelectTrigger` sizes: `default` (32px), `sm`. Nothing else exists. `default` is the only one in use across 45 call sites; never pass `size`.

- In a form: `<SelectTrigger className="w-full">`.
- In a `Row`: a fixed width that fits the longest option, `className="h-8 w-36"`, and `aria-labelledby={id}` from the row.

```tsx
// Correct — src/pages/settings/PasscodeSettings.tsx:52
<Row label="Require again after" right={(id) => <Select value={s.lockAfter} onValueChange={(v) => update({ patch: { lockAfter: v as "always" | "5m" | "1h" } })}><SelectTrigger aria-labelledby={id} className="h-8 w-36"><SelectValue /></SelectTrigger>

// Incorrect — a native select ignores the theme and has no search
<select value={s.lockAfter} onChange={(e) => update({ patch: { lockAfter: e.target.value } })}>
```

## Switch

`src/components/ui/switch.tsx`. Use for every on/off value, whether it applies the moment it flips or is saved with a form. Ticking items in a list is `Checkbox`.

Sizes: `default`, `sm`. Nothing else exists. All 25 call sites use `default`; never pass `size`.

A switch has two homes. Nothing else exists.

- **A setting that applies at once** lives in a `Row`, and takes its name from the row's label through `aria-labelledby`.
- **A field of a saved form** (a dialog or a full-page editor) is wrapped with its text in one `<label className="flex items-center justify-between text-sm">`, so the text names it and is tappable. Never a `Row` there: a `Row` reads as a setting that has already been applied. Two or more in a run sit in `<div className="rounded-lg border divide-y">`, each label adding `px-3 py-2.5` (`src/pages/accounts/AccountEditor.tsx:191`).

```tsx
// Correct — src/pages/settings/PeriodSettings.tsx:28
<Row label="Carry-over" hint="Add the previous balance to each month’s total on the Transactions tab" right={(id) => <Switch aria-labelledby={id} checked={s.carryOver} onCheckedChange={(v) => update({ patch: { carryOver: v } })} />} />

// Correct — src/pages/settings/RepeatSettings.tsx:149 (inside the dialog's form)
<label className="flex items-center justify-between text-sm"><span>Active</span><Switch checked={edit.active} onCheckedChange={(v) => setEdit({ ...edit, active: v })} /></label>

// Incorrect — a nameless switch beside loose text: a screen reader says "switch, off" and nothing else
<div className="flex justify-between"><span>Carry-over</span><Switch checked={carry} onCheckedChange={setCarry} /></div>
```

A switch that stands outside a `Row` (a table of switches) carries `aria-label` naming the row and the column (`src/pages/settings/TransferExpenseSettings.tsx:30`).

## Checkbox

`src/components/ui/checkbox.tsx`. Use for selecting items in a list, and for an option of a one-off run such as an import. An on/off value of a thing that is saved or a setting is `Switch`, in a form too: all 17 call sites tick list items or run options, none is a saved field.

No variants. Wrap it and its text in one `<label>`, so the text is tappable too:

```tsx
// Correct — src/pages/settings/ImportPage.tsx:627
<label className="flex items-center gap-3 px-4 py-3 border-b text-sm"><Checkbox checked={createMissing} onCheckedChange={(v) => setCreateMissing(!!v)} />Create categories that don’t exist yet</label>

// Incorrect — the text is not part of the control, so only the 16px box answers taps
<Checkbox checked={createMissing} onCheckedChange={setCreateMissing} /> <span>Create categories that don’t exist yet</span>
```

`onCheckedChange` can pass `"indeterminate"`; coerce with `!!v`.

## One-screen controls

`TagInput` and `PhotoField` (`src/components/tx/fields.tsx`) and `AmountKeypad` (`src/components/tx/AmountKeypad.tsx`) each have 1 call site, in the entry editor. Reuse them for tags, receipt photos and a calculator keypad; never rebuild them.
