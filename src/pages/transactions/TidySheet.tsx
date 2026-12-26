/**
 * Tidy, from the "From Gmail" list: the waiting entries clubbed by merchant (then by sender), biggest
 * group first, so a long list is decided a group at a time. A group imports in one tap, with one
 * category for all of it if picked here, or is dismissed, or its sender muted. Every action has Undo,
 * and a decided group leaves the sheet as its entries leave the list.
 */
import { useMemo, useState } from "react";
import { BellOff, ChevronDown } from "lucide-react";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { tidyGroups, type TidyGroup } from "../../../shared/gmail/tidy";
import { senderAddress } from "../../../shared/gmail/mail";
import type { Importable } from "../../../shared/gmail/importable";
import { useApp } from "@/lib/app";
import { dateLabel } from "@/lib/format";
import { BottomSheet } from "@/components/shell/BottomSheet";
import { EntryMoney } from "@/components/shell/Money";
import { Button } from "@/components/ui/button";
import { CategoryPicker } from "@/components/tx/pickers";
import { cn } from "@/lib/utils";

type Item = { draft: Doc<"drafts">; ready: Importable | null };
export type Category = { categoryId: Id<"categories">; subcategoryId?: Id<"categories"> };

const FIRST_GROUPS = 40;
const SHOWN_ENTRIES = 50;

export function TidySheet<T extends Item>({ items, open, onOpenChange, onImport, onDismiss, onMute, busy }: {
  items: T[]; open: boolean; onOpenChange: (o: boolean) => void; busy: boolean;
  onImport: (items: T[], category?: Category) => Promise<void>;
  onDismiss: (items: T[]) => Promise<void>;
  onMute: (d: Doc<"drafts">) => Promise<void>;
}) {
  const groups = useMemo(() => tidyGroups(items), [items]);
  const [drawn, setDrawn] = useState(FIRST_GROUPS);
  // a category picked for a group, by group key, until it is imported
  const [picked, setPicked] = useState<Record<string, Category>>({});
  const [picking, setPicking] = useState<TidyGroup<T> | null>(null);
  const clubbed = groups.reduce((n, g) => n + g.items.length, 0);
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title={groups.length ? `Tidy · ${groups.length} group${groups.length === 1 ? "" : "s"}` : "Tidy"}
      description={groups.length ? `${clubbed} of ${items.length} entries clubbed by merchant or sender. Decide a group at once; the rest stay in the list.` : "Nothing left to club together. What is left is one of a kind, so check it in the list."}>
      <div className="space-y-2 px-2">
        {groups.slice(0, drawn).map((g) => (
          <GroupCard key={g.key} group={g} busy={busy} category={picked[g.key]} onPick={() => setPicking(g)}
            onImport={() => onImport(g.items, picked[g.key])} onDismiss={() => onDismiss(g.items)} onMute={() => onMute(g.items[0].draft)} />
        ))}
        {groups.length > drawn ? <Button variant="ghost" className="w-full" onClick={() => setDrawn((n) => n + FIRST_GROUPS)}>Show {Math.min(FIRST_GROUPS, groups.length - drawn)} more groups</Button> : null}
      </div>
      {picking && picking.type !== "transfer" ? (
        <CategoryPicker open onOpenChange={(o) => !o && setPicking(null)} type={picking.type}
          onPick={(categoryId, subcategoryId) => { setPicked((p) => ({ ...p, [picking.key]: { categoryId, subcategoryId } })); setPicking(null); }} />
      ) : null}
    </BottomSheet>
  );
}

function GroupCard<T extends Item>({ group: g, busy, category, onPick, onImport, onDismiss, onMute }: {
  group: TidyGroup<T>; busy: boolean; category?: Category; onPick: () => void; onImport: () => void; onDismiss: () => void; onMute: () => void;
}) {
  const { categoryLabel } = useApp();
  const [open, setOpen] = useState(false);
  const ready = g.items.filter((i) => i.ready);
  const total = g.items.reduce((s, i) => s + i.draft.proposal.amount, 0);
  const dates = g.items.map((i) => i.draft.proposal.date).sort();
  const span = dates[0] === dates[dates.length - 1] ? dateLabel(dates[0], { year: true }) : `${dateLabel(dates[0], { year: true })} – ${dateLabel(dates[dates.length - 1], { year: true })}`;
  const senders = new Set(g.items.map((i) => senderAddress(i.draft.from)));
  const cats = new Set(ready.map((i) => categoryLabel(i.ready!.fields)));
  const anyFilled = ready.some((i) => i.ready!.filled.includes("category"));
  const catText = category ? categoryLabel(category) : cats.size === 1 ? [...cats][0] : `${cats.size} categories`;
  return (
    <div className="rounded-lg border text-sm">
      <button type="button" className="flex w-full items-start gap-3 px-3 pt-2.5 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="min-w-0 flex-1">
          {/* the name gives way, the count never does */}
          <span className="flex min-w-0 gap-1 font-medium"><span className="truncate">{g.label}</span><span className="shrink-0 tabular font-normal text-muted-foreground">· {g.items.length}</span></span>
          <span className="block truncate text-xs text-muted-foreground">{span} · {g.by === "sender" ? "different merchants" : senders.size === 1 ? [...senders][0] : `${senders.size} senders`}</span>
        </span>
        <EntryMoney type={g.type} amount={total} />
        <ChevronDown className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="mx-3 mt-2 max-h-64 divide-y overflow-y-auto rounded-md border">
          {g.items.slice(0, SHOWN_ENTRIES).map((i) => (
            <div key={i.draft._id} className="flex items-center gap-3 px-2 py-1.5 text-xs">
              <span className="w-20 shrink-0 text-muted-foreground">{dateLabel(i.draft.proposal.date, { year: true })}</span>
              <span className="min-w-0 flex-1 truncate">{i.draft.proposal.note}{i.draft.summary ? <span className="text-muted-foreground"> · {i.draft.summary}</span> : null}</span>
              <EntryMoney type={i.draft.proposal.type} amount={i.draft.proposal.amount} />
            </div>
          ))}
          {g.items.length > SHOWN_ENTRIES ? <div className="px-2 py-1.5 text-xs text-muted-foreground">and {g.items.length - SHOWN_ENTRIES} more</div> : null}
        </div>
      ) : null}
      {g.type !== "transfer" && ready.length ? (
        <div className="flex items-center gap-2 px-3 pt-2 text-xs">
          <span className="text-muted-foreground">Imports as</span>
          <span className={cn("min-w-0 truncate", !category && anyFilled && "text-amber-700 dark:text-amber-400")}>{catText}</span>
          <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onPick}>Change</Button>
        </div>
      ) : null}
      {ready.length < g.items.length ? <div className="px-3 pt-1 text-xs text-muted-foreground">{g.items.length - ready.length} need opening in the list to fill in a method; Import skips them.</div> : null}
      <div className="flex gap-2 p-3 pt-2">
        <Button size="sm" className="flex-1" disabled={busy || !ready.length} onClick={onImport}>Import {ready.length}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onDismiss}>Dismiss {g.items.length}</Button>
        {senders.size === 1 ? <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={busy} aria-label="Not money mail from this sender" title="Not money mail from this sender" onClick={onMute}><BellOff className="size-4" /></Button> : null}
      </div>
    </div>
  );
}
