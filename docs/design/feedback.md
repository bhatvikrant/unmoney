# Feedback

Confirmations, toasts, tags, empty and loading states, sync status.

## useConfirm

`src/components/ConfirmDialog.tsx`. Use before every delete and every action as final as one. It returns a promise, so the handler reads top to bottom. A confirmation that needs custom content is `AlertDialog` ([overlays.md](overlays.md)). An action that can be undone needs no confirmation: do it and offer Undo in a toast.

Options: `title`, `description`, `action`, `destructive`, `alternative`. Nothing else exists.

- `action` — the confirming button's label. Default `"Delete"`. Name the action: "Restore", "Delete all entries". Never "OK" or "Yes".
- `destructive` — default `true`: the button is red. Pass `false` only when the action loses nothing.
- `alternative` — a third, milder choice between Cancel and the action ("Archive instead"). The promise then resolves `"alternative"`.
- `title` is a question naming the thing. `description` is one sentence on what else changes or is lost.

```
Can the action be undone in one tap afterwards?
 ├── Yes → no confirm. Do it, then toast with an Undo action
 └── No
      ├── Does it destroy data? → confirm({ title, description })
      └── Is it big but loses nothing (a restore)? → confirm({ ..., action: "Restore", destructive: false })
```

```tsx
// Correct — src/pages/settings/DeletedAccounts.tsx:24
if (await confirm({ title, description, action: "Restore", destructive: false })) await run();

// Incorrect — the browser's dialog ignores the theme and cannot be styled or tested
if (window.confirm("Restore?")) await run();
```

## Toasts

`toast` from `sonner`. The `Toaster` is mounted once in `src/main.tsx:37`, top centre, with a close button. Never mount another.

Kinds in use: `toast()`, `toast.error()`, `toast.success()`, `toast.warning()`. `toast.loading()` and `toast.promise()` have 1 call site each; never add more.

```
Did the save of a form that keeps an inline `error` state fail?
 └── No toast. The form shows it (saving.md)
Did any other save, delete or sync fail?
 └── toast.error(e instanceof Error ? e.message : "Failed")
Did the action work, and the screen already shows the result (a new row, a closed dialog)?
 └── No toast
Did it work, but with something missing or skipped?
 └── toast.warning(what is missing and what to do about it)
Did it work, and the result is not on this screen (a download, a connection made)?
 └── toast.success(what happened)
Is it neutral news, or an action that can be undone?
 └── toast(text, { duration: 8000, action: { label: "Undo", onClick } })
```

- **A successful save that the screen already shows gets no toast.** `save()` in `src/pages/settings/AccountGroupSettings.tsx:31` closes the dialog and toasts only in `catch`. 104 of the toasts are errors and 23 are successes for that reason.
- **Validation is never a toast.** It goes inline ([saving.md](saving.md)).
- **A toast with Undo stays 8 seconds** (`duration: 8000`), long enough to read the line and reach the button.
- **A toast is a full sentence saying what happened**, not "Success" or "Done".

```tsx
// Correct — src/pages/transactions/SipsPage.tsx:74
toast(`${s.sip.name} is running again`, { duration: 8000, action: { label: "Undo", onClick: () => void undo({ sipId: s.sip!.id, created: false, payments: s.payments })() } });

// Incorrect — a toast for something the list already shows, with no content
toast.success("Saved!");
```

## Badge

`src/components/ui/badge.tsx`. Use for a short tag on a row: Refund, SIP, 2/12, Cancelled. A count on a nav item is not a `Badge` (`AppShell` draws its own). A status line under a row is plain `text-xs` text in the right colour.

Variants: `default`, `secondary`, `destructive`, `outline`, `ghost`, `link`. Nothing else exists.

- `secondary` — the default in practice: 6 of 7 call sites. **Write this.**
- `outline` — a status that needs attention, with the tone on the border and text (`src/pages/transactions/SipsPage.tsx:234`). 1 call site.
- `default`, `destructive`, `ghost`, `link` — 0 call sites. Never use them: a filled or red tag on every row outweighs the amount beside it.

Every call site shrinks it with `className="px-1 py-0 text-[10px]"`. A badge at its stock 12px is too heavy beside 14px row text. Always pass that class.

```tsx
// Correct — src/components/tx/TransactionList.tsx:74
{tx.type === "expense" && tx.amount < 0 ? <Badge variant="secondary" className="text-[10px] px-1 py-0">Refund</Badge> : null}

// Incorrect — no variant gives the filled primary badge, at full size
<Badge>Refund</Badge>
```

## EmptyState

`src/components/shell/misc.tsx:55`. Use when a list or page has nothing to show. A list that is empty inside a `Section` with other content uses one muted line instead (`src/pages/settings/AccountGroupSettings.tsx:53`).

No variants. Props: `title`, `hint`, `action`, `className`.

- `title` says what is missing in 2 to 4 words: "No schedules", "Nothing deleted".
- `hint` says how something gets here. Leave it out when there is nothing the person can do.
- `action` is one `Button`: no `variant` when it adds the missing thing from this screen (3 call sites), `variant="outline"` when it leads somewhere else or closes (3 call sites).
- No illustration and no icon. 0 of the 15 call sites have one.

```tsx
// Correct — src/pages/settings/RepeatSettings.tsx:98
{list && !list.length ? <EmptyState title="No schedules" hint="Set a repeat or installment from the Repeat button on an entry’s date." /> : null}

// Incorrect — hand-built, with an icon the other 15 don't have
<div className="py-20 text-center"><Inbox className="mx-auto size-12" /><p>No schedules</p></div>
```

## Loading

Ledger and settings pages read from the on-device store and render at once. No page outside `src/pages/admin` shows a `Skeleton`.

```
Is the data on the device (entries, accounts, categories, settings)?
 └── No loading state. Render nothing while the value is undefined,
     then the rows, or the EmptyState once the list is defined and empty
Does it come from the server and take time (admin data)?
 └── Skeleton, sized like what it replaces: <Skeleton className="h-32" />
Is it a long job with a known length (reading old mail)?
 └── Progress, with aria-label  (1 call site, src/pages/settings/GmailBackfill.tsx:153)
Is it a job running on this screen with no known length (an AI pass)?
 └── <Loader2 className="size-4 shrink-0 animate-spin text-primary" /> beside the line that names it
     (src/pages/settings/CategoryTidyUp.tsx:390)
Is it work going on out of sight (mail being read on the server)?
 └── LiveDot beside the text that names it
Is one field waiting on something (a photo being read)?
 └── <span className="text-xs text-muted-foreground animate-pulse">Reading the photo…</span>
```

- `Skeleton` has no variants. Give it the height of the real content so nothing jumps when it arrives.
- `Progress` has no variants. A budget bar is `BudgetBar` ([money.md](money.md)), never `Progress`.
- `LiveDot` (`src/components/shell/misc.tsx:160`) has no props but `className`. It is `aria-hidden`: the text beside it carries the meaning.
- A page never shows a full-page spinner. Route code loading is the 3px bar at the top (`src/App.tsx:70`).

## Sync status

`src/components/shell/SyncStatus.tsx` exports `SyncLine` (sidebar), `SyncStrip` (under the header on phones) and `SyncBadge` (Settings). `PageHeader` already renders `SyncStrip`. Never build another offline or syncing indicator, and never block a screen because the device is offline: changes are saved on the device first.

A control that does need a connection is disabled while offline, with one line saying why (`src/pages/settings/DeleteAccount.tsx:53`).

## Errors

`ErrorBoundary` wraps the app in `src/main.tsx:30`. A page never renders its own crash screen.
