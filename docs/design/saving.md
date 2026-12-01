# Saving a form

How a form validates, reports an error and submits, in a dialog and on its own page. Which control to put in it is [forms.md](forms.md).

## Dialog or page?

```
Does the form have 6 controls or fewer?
 ├── Yes → Dialog (overlays.md)
 └── No, or its fields change with a choice made in it → its own page (below)
```

## Validation and errors

```
Did the person leave a required field empty or unusable?
 └── Disable the submit button until it is valid. No message
Is one field wrong among several?
 └── aria-invalid on that field
Can the save be refused by a rule that needs words (a duplicate, a rate that can't be read, 4 digits)?
 └── Yes → the form keeps an `error` state. `catch` sets it, and every failure of
           that form shows inline, never also as a toast
Otherwise, did the save fail (server, network)?
 └── toast.error in `catch`  (feedback.md)
```

The inline message is always this line. In a dialog it sits directly above the `DialogFooter`; on a full-page form it is the first child of the `<form>`, because the Save button is in the header and the bottom of a long form is off screen.

```tsx
// Correct — src/pages/settings/SubCurrencySettings.tsx:160
{error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}

// Incorrect — a validation message in a toast is gone before the field is fixed
if (!readRate(custom.rate)) toast.error("Enter a rate");
```

A form with no such rule has no `error` state and toasts in `catch`:

```tsx
// Correct — src/pages/settings/AccountGroupSettings.tsx:35
} catch (e) { toast.error(e instanceof Error ? e.message : "Failed"); }
```

Clear the error when the dialog closes (`setError("")` in `onOpenChange`) and at the start of every `save()`.

## Submitting from a dialog

The fields sit in a `<form id="…" onSubmit>` so Enter saves. The button sits in the `DialogFooter` with `type="submit" form="…"`. It is disabled while the form is invalid and while it saves (`useOnce`, see [buttons.md](buttons.md)).

```tsx
// Correct — src/pages/settings/AccountGroupSettings.tsx:65
<DialogFooter><Button type="submit" form="group-form" disabled={!dialog?.name.trim() || saving}>Save</Button></DialogFooter>
```

A form dialog has no Cancel button: 0 of the 16 `DialogContent` call sites add one. The close button and a tap outside both cancel. A dialog that edits an existing thing puts its `destructive` Delete before Save in the same footer (`src/pages/settings/RepeatSettings.tsx:154`).

A successful save closes the dialog and shows no toast: the list behind it already shows the change.

## A full-page form

One page in the app is the model: `src/pages/accounts/AccountEditor.tsx`. Copy its frame.

- Save is in the `PageHeader`'s `right`, `size="sm"` with no variant, wired to the form by `form="…"`. Never a second Save at the bottom.
- The form is `<form id="…" className="p-4 space-y-4 pb-10">` directly inside `Page`. Fields are the same `space-y-1.5` and `grid grid-cols-2 gap-3` wrappers as in a dialog. Never wrap the fields in `Section` or `Row`: those are for settings that apply at once.
- Every other `Button` inside the form says `type="button"`. Enter presses the first submit button it finds, so an untyped button would save.
- A block of fields that belongs to one choice sits in `<div className="rounded-lg border p-3 space-y-3">` with a `text-sm font-medium` heading (`src/pages/accounts/AccountEditor.tsx:181`).
- A field that does not apply is not rendered. Never show it disabled: `{kind === "card" ? (…) : null}` (`src/pages/accounts/AccountEditor.tsx:180`).
- After a successful save, call `goBack("/the-list")` from `useGoBack()` (`src/lib/nav.ts:43`). The path is where Back lands when the page was opened by a link or a reload. No toast.
- Actions on the same thing that are not Save (archive, delete, reset) sit at the end of the form in `<div className="space-y-2">`, each `type="button" variant="outline" className="w-full"`. The destructive one is last, adds `text-destructive`, and asks before it acts ([feedback.md](feedback.md)). Never `variant="destructive"` here: a filled red bar at the foot of a form outweighs Save (`src/pages/accounts/AccountEditor.tsx:201`).

```tsx
// Correct — src/pages/accounts/AccountEditor.tsx:116
<PageHeader back title={id ? "Edit payment method" : "New payment method"} right={<Button size="sm" type="submit" form="payment-method-form" disabled={!f.name.trim() || saving}>Save</Button>} />
<Page>
  <form id="payment-method-form" className="p-4 space-y-4 pb-10" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
  {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}

// Incorrect — Section and Row make a saved form look like settings that already applied
<Page><form id="payment-method-form"><Section title="Details"><Row label="Hide from lists" right={<Switch … />} /></Section></form></Page>
```
