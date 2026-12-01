import { useMemo, useState } from "react";
import { Bookmark, CalendarDays, Merge, Sprout, StickyNote, Tag, Trash2, Users, WalletCards, X } from "lucide-react";
import { useLocation } from "react-router";
import { toast } from "sonner";
import type { Id } from "../../../convex/_generated/dataModel";
import { useOp, useView } from "@/lib/store";
import { offerUndo, useUndoableDelete } from "@/lib/undo";
import { useApp } from "@/lib/app";
import { sumKinds } from "../../../shared/ledger";
import { Money } from "@/components/shell/Money";
import { AccountPicker, CategoryPicker } from "@/components/tx/pickers";
import type { Draft, Tx } from "@/components/tx/TransactionList";
import type { BulkSelect } from "@/components/tx/useBulkSelect";
import { SplitDialog } from "@/components/tx/SplitDialog";
import { MergeDialog, type MergePair } from "@/components/tx/MergeDialog";
import { canSplit } from "@/lib/unSplit";
import { MarkSipSheet, pickOf } from "@/components/tx/MarkSipSheet";
import { fromGmail } from "../../../shared/sips";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ConfirmDialog";
import { cn } from "@/lib/utils";
import { useBottomBar } from "@/components/shell/SplitLayout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Edit = null | "date" | "note" | "delete";
/** What a bulk edit replaced on one entry: what Undo sets again. */
type Was = { date?: string; note?: string; categoryId?: Id<"categories">; subcategoryId?: Id<"categories">; accountId?: Id<"accounts"> };

/**
 * Action bar (plus the pickers and dialogs it opens) for the entries ticked in `bulk`. Gmail `drafts`
 * shown in the same list can be ticked too, but only to merge one with an entry: every other action
 * is for entries.
 */
export function BulkBar({ bulk, txs, drafts = [] }: { bulk: BulkSelect; txs: Tx[]; drafts?: Draft[] }) {
  const bar = useBottomBar();
  const { ledger } = useApp();
  const view = useView();
  const bulkUpdate = useOp("transactions.bulkUpdate");
  const undoable = useUndoableDelete();
  const { pathname } = useLocation();
  const addBookmark = useOp("bookmarks.create");
  const removeBookmark = useOp("bookmarks.remove");
  const [edit, setEdit] = useState<Edit>(null);
  const [val, setVal] = useState("");
  const [sheet, setSheet] = useState<null | "category" | "account">(null);
  const [split, setSplit] = useState(false);
  const [merge, setMerge] = useState<MergePair | null>(null);
  const [sip, setSip] = useState(false);
  const [busy, setBusy] = useState(false);

  const chosen = useMemo(() => txs.filter((t) => bulk.selected.has(t._id)), [txs, bulk.selected]);
  const totals = useMemo(() => sumKinds(chosen, ledger), [chosen, ledger]);
  const n = chosen.length;
  const chosenDrafts = useMemo(() => drafts.filter((d) => bulk.selected.has(d._id)), [drafts, bulk.selected]);
  // exactly two rows: two entries, or an entry and a draft (which links it to the mail); two drafts are not one entry yet
  const pair: MergePair | null = n + chosenDrafts.length !== 2 ? null
    : n === 2 ? { kind: "entries", a: chosen[0], b: chosen[1] }
    : n === 1 ? { kind: "link", tx: chosen[0], draft: chosenDrafts[0] } : null;
  // The category picker lists one type at a time; entries of the other type (and transfers) are left alone.
  const catType = chosen.some((t) => t.type === "expense") ? "expense" : "income";
  const ids = () => chosen.map((t) => t._id as Id<"transactions">);
  const splittable = chosen.some(canSplit);
  // a SIP is made of payments Gmail read: every ticked row an expense from mail (an entry or a draft)
  const sipPicks = useMemo(() => [...chosen, ...chosenDrafts.map((d) => d.proposal)].map(pickOf), [chosen, chosenDrafts]);
  const sipable = n + chosenDrafts.length > 0 && chosen.every((t) => t.type === "expense" && t.amount > 0 && fromGmail(t))
    && chosenDrafts.every((d) => d.proposal.type === "expense" && d.proposal.amount > 0);

  async function run(fn: () => Promise<string | null | void>) {
    if (busy) return;
    setBusy(true);
    try {
      // Only a partial result (some entries left alone) is worth saying out loud; the list itself shows the rest.
      const msg = await fn();
      if (msg) toast(msg);
      bulk.exit(); setEdit(null); setVal("");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Failed"); }
    finally { setBusy(false); }
  }

  /** Undo for a bulk edit, taken before it runs: each entry gets back what it had, one update per old value. */
  const undoOf = (hit: Tx[], old: (t: Tx) => Was | null) => {
    const groups = new Map<string, { ids: Id<"transactions">[]; was: Was }>();
    for (const t of hit) {
      const was = old(t);
      if (!was) continue;
      const g = groups.get(JSON.stringify(was)) ?? { ids: [], was };
      g.ids.push(t._id as Id<"transactions">);
      groups.set(JSON.stringify(was), g);
    }
    return async () => { for (const g of groups.values()) await bulkUpdate({ ids: g.ids, ...g.was }); };
  };
  const entries = (k: number) => `${k} ${k === 1 ? "entry" : "entries"}`;

  const applyDialog = () => run(async () => {
    if (edit === "delete") { await undoable.entries(ids()); return null; } // its own toast offers Undo
    if (edit === "date") {
      const undo = undoOf(chosen, (t) => ({ date: t.date }));
      await bulkUpdate({ ids: ids(), date: val });
      offerUndo(`Date changed on ${entries(n)}`, undo);
    }
    if (edit === "note") {
      const undo = undoOf(chosen, (t) => ({ note: t.note ?? "" }));
      await bulkUpdate({ ids: ids(), note: val });
      offerUndo(`Note changed on ${entries(n)}`, undo);
    }
  });

  // One tap in a picker changes every ticked entry, so each of these can be taken back.
  const pickCategory = (categoryId: Id<"categories">, subcategoryId?: Id<"categories">) => run(async () => {
    const hit = chosen.filter((t) => t.type === catType);
    const undo = undoOf(hit, (t) => (t.categoryId ? { categoryId: t.categoryId as Id<"categories">, subcategoryId: t.subcategoryId as Id<"categories"> | undefined } : null));
    await bulkUpdate({ ids: hit.map((t) => t._id as Id<"transactions">), categoryId, subcategoryId });
    const skipped = n - hit.length;
    offerUndo(skipped ? `Category set on ${hit.length}; ${skipped} ${catType === "expense" ? "income/transfer" : "expense/transfer"} skipped` : `Category set on ${entries(hit.length)}`, undo);
  });

  const pickAccount = (accountId: Id<"accounts">) => run(async () => {
    const undo = undoOf(chosen, (t) => (t.accountId ? { accountId: t.accountId as Id<"accounts"> } : null));
    await bulkUpdate({ ids: ids(), accountId });
    const skipped = chosen.filter((t) => t.type === "transfer" && t.toAccountId === accountId).length;
    offerUndo(skipped ? `Payment method set on ${n - skipped}; ${skipped} transfer${skipped === 1 ? "" : "s"} to it skipped` : `Payment method set on ${entries(n)}`, undo);
  });

  // Bookmark every selected entry; if they are all bookmarked already, this removes those bookmarks instead.
  const bookmarkOf = useMemo(() => new Map(view.bookmarks.flatMap((b) => (b.transactionId ? [[b.transactionId as string, b._id] as const] : []))), [view.bookmarks]);
  const allMarked = n > 0 && chosen.every((t) => bookmarkOf.has(t._id));
  const confirm = useConfirm();
  const toggleBookmarks = async () => {
    if (allMarked && !(await confirm({ title: `Remove ${n === 1 ? "the bookmark" : `${n} bookmarks`}?`, description: `${n === 1 ? "This entry is" : "These entries are"} no longer kept as ${n === 1 ? "a bookmark" : "bookmarks"} to add again from.`, action: "Remove" }))) return;
    await toggleBookmarksNow();
  };
  const toggleBookmarksNow = () => run(async () => {
    if (allMarked) {
      for (const t of chosen) await removeBookmark({ id: bookmarkOf.get(t._id)! });
      return;
    }
    const todo = chosen.filter((t) => !bookmarkOf.has(t._id));
    for (const t of todo) {
      await addBookmark({
        transactionId: t._id,
        template: { type: t.type, accountId: t.accountId, toAccountId: t.toAccountId, categoryId: t.categoryId, subcategoryId: t.subcategoryId, amount: t.amount, note: t.note, description: t.description, tags: t.tags, feeAmount: t.feeAmount },
      });
    }
  });

  if (!bulk.active) return null;
  const entryOpen = pathname.startsWith("/t/");
  const off = n === 0 || busy || chosenDrafts.length > 0;
  return (
    <>
      {/* beside an open entry (wide screens) it spans the list only, not the entry's own bar */}
      <div className={cn(bar, "z-30 bg-background border-t md:safe-bottom", entryOpen && bar.startsWith("fixed") && "lg:right-[440px]")}>
        <div className="mx-auto max-w-3xl">
          <div className="flex items-center gap-2 px-3 pt-2 text-sm">
            <Button variant="outline" size="sm" onClick={() => (n === txs.length ? bulk.clear() : bulk.selectAll(txs))}>{n === txs.length && n > 0 ? "Clear" : "Select all"}</Button>
            <span className="text-muted-foreground">{n + chosenDrafts.length} selected</span>
            <span className="flex-1" />
            {n ? <Money amount={totals.income - totals.expense} className="text-xs" /> : null}
            <Button variant="ghost" size="icon" aria-label="Exit selection" onClick={bulk.exit}><X className="size-4" /></Button>
          </div>
          <div className="flex items-center gap-2 p-3 pt-1 overflow-x-auto">
            {/* first, where a phone shows it without scrolling: two rows ticked, or a draft (which can only be merged) */}
            {pair || chosenDrafts.length ? (
              <Button variant="outline" size="sm" disabled={busy || !pair} title={pair ? undefined : "Tick one entry and one email draft to merge them"} onClick={() => setMerge(pair)}>
                <Merge className="size-4" />Merge
              </Button>
            ) : null}
            <Button variant="outline" size="sm" disabled={busy || !sipable} title={sipable ? "Make a SIP of these and the earlier payments like them" : "Only expenses read from Gmail can be SIPs"} onClick={() => setSip(true)}><Sprout className="size-4" />Mark as SIP</Button>
            <Button variant="outline" size="sm" disabled={off} onClick={() => setEdit("date")}><CalendarDays className="size-4" />Date</Button>
            <Button variant="outline" size="sm" disabled={off} onClick={() => setSheet("category")}><Tag className="size-4" />Category</Button>
            <Button variant="outline" size="sm" disabled={off} onClick={() => setSheet("account")}><WalletCards className="size-4" />Payment method</Button>
            <Button variant="outline" size="sm" disabled={off} onClick={() => setEdit("note")}><StickyNote className="size-4" />Note</Button>
            <Button variant="outline" size="sm" disabled={off} onClick={toggleBookmarks}><Bookmark className="size-4" />{allMarked ? "Unbookmark" : "Bookmark"}</Button>
            <Button variant="outline" size="sm" disabled={off || !splittable} title={splittable ? "Split with others on UnSplit" : "Only expenses can be split"} onClick={() => setSplit(true)}><Users className="size-4" />Split</Button>
            <Button variant="destructive" size="sm" disabled={off} onClick={() => setEdit("delete")}><Trash2 className="size-4" />Delete</Button>
          </div>
        </div>
      </div>
      <CategoryPicker open={sheet === "category"} onOpenChange={(o) => !o && setSheet(null)} type={catType} onPick={pickCategory} />
      <AccountPicker open={sheet === "account"} onOpenChange={(o) => !o && setSheet(null)} onPick={pickAccount} title="Move to payment method" />
      <MergeDialog pair={merge} onOpenChange={(o) => !o && setMerge(null)} onDone={() => { setMerge(null); bulk.exit(); }} />
      <SplitDialog open={split} onOpenChange={(o) => !o && setSplit(false)} txs={chosen} />
      {sip ? <MarkSipSheet picked={sipPicks} open onOpenChange={setSip} onDone={bulk.exit} /> : null}
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{edit === "delete" ? `Delete ${n} ${n === 1 ? "entry" : "entries"}?` : edit === "date" ? `Set a new date for ${n}` : `Set a new note for ${n}`}</DialogTitle>
            {edit === "delete" ? <DialogDescription>You can undo this for a few seconds afterwards.</DialogDescription> : null}
          </DialogHeader>
          {/* `contents`: the form adds no box of its own, so the dialog lays the field out as before (and nothing at all for Delete) */}
          <form id="bulk-form" className="contents" onSubmit={(e) => { e.preventDefault(); void applyDialog(); }}>
            {edit === "date" ? <div className="space-y-1.5"><Label>Date</Label><Input type="date" value={val} onChange={(e) => setVal(e.target.value)} /></div> : null}
            {edit === "note" ? <div className="space-y-1.5"><Label>Note</Label><Input value={val} onChange={(e) => setVal(e.target.value)} /></div> : null}
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
            <Button type="submit" form="bulk-form" variant={edit === "delete" ? "destructive" : "default"} disabled={busy || (edit === "date" && !val)}>{edit === "delete" ? "Delete" : "Apply"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
