/**
 * Tidy, from the "From Gmail" list: the waiting entries clubbed by merchant (then by sender), biggest
 * group first, so a long list is decided a group at a time. A group imports in one tap, with one
 * category for all of it if picked here, or is dismissed, or its sender muted. Every action has Undo,
 * and a decided group leaves the sheet as its entries leave the list.
 *
 * So nothing is counted twice, a mail that looks like an entry the user typed in themselves
 * (shared/gmail/lookAlike.ts) is shown beside that entry, can be linked to it, and is left out of
 * Import. "Ask AI" (shared/gmail/reviewAi.ts) puts a verdict on each group: import, check first or
 * skip, with why, and the category it would use.
 */
import { useMemo, useState } from "react";
import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import { BellOff, ChevronDown, Sparkles } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { tidyGroups, type TidyGroup } from "../../../shared/gmail/tidy";
import { senderAddress } from "../../../shared/gmail/mail";
import { REVIEW_MAX_GROUPS, type GroupReview } from "../../../shared/gmail/reviewAi";
import type { Importable } from "../../../shared/gmail/importable";
import { useApp } from "@/lib/app";
import { useStore } from "@/lib/store";
import { dateLabel } from "@/lib/format";
import { BottomSheet } from "@/components/shell/BottomSheet";
import { EntryMoney } from "@/components/shell/Money";
import { Button } from "@/components/ui/button";
import { CategoryPicker } from "@/components/tx/pickers";
import { cn } from "@/lib/utils";

type Item = { draft: Doc<"drafts">; ready: Importable | null };
/** A category for a whole group; `ai`: AI suggested it and the user hasn't changed it. */
export type Category = { categoryId: Id<"categories">; subcategoryId?: Id<"categories">; ai?: boolean };

const FIRST_GROUPS = 40;
const SHOWN_ENTRIES = 50;

const VERDICT: Record<GroupReview["verdict"], { label: string; className: string }> = {
  import: { label: "Import", className: "text-income" },
  check: { label: "Check first", className: "text-amber-700 dark:text-amber-400" },
  skip: { label: "Skip", className: "text-expense" },
};

export function TidySheet<T extends Item>({ items, alike, open, onOpenChange, onImport, onDismiss, onMute, onLink, busy }: {
  items: T[]; open: boolean; onOpenChange: (o: boolean) => void; busy: boolean;
  /** Draft id → the entry the user saved that it may be. */
  alike: Map<string, Doc<"transactions">>;
  onImport: (items: T[], category?: Category) => Promise<void>;
  onDismiss: (items: T[]) => Promise<void>;
  onMute: (d: Doc<"drafts">) => Promise<void>;
  /** "Same entry": each draft is linked to the entry it looks like, and not imported. */
  onLink: (items: T[]) => Promise<void>;
}) {
  const groups = useMemo(() => tidyGroups(items), [items]);
  const [drawn, setDrawn] = useState(FIRST_GROUPS);
  // a category picked for a group, by group key, until it is imported
  const [picked, setPicked] = useState<Record<string, Category>>({});
  const [picking, setPicking] = useState<TidyGroup<T> | null>(null);
  const clubbed = groups.reduce((n, g) => n + g.items.length, 0);

  // ---- Ask AI: only for someone the superadmin turned AI on for (convex/lib/auth.ts aiAllowed) ----
  const { user } = useStore();
  const reviewGmail = useAction(api.ai.reviewGmail);
  const [reviews, setReviews] = useState<Record<string, GroupReview>>({});
  const [ai, setAi] = useState<{ kind: "idle" | "running" | "error"; text?: string }>({ kind: "idle" });
  // the groups on screen it hasn't looked at yet, biggest first
  const toAsk = groups.slice(0, drawn).filter((g) => !reviews[g.key]).slice(0, REVIEW_MAX_GROUPS);
  async function askAi() {
    setAi({ kind: "running" });
    try {
      const res = await reviewGmail({ groups: toAsk.map((g) => g.items.map((i) => i.draft._id as string)) });
      const got: Record<string, GroupReview> = {};
      toAsk.forEach((g, i) => { if (res[i]) got[g.key] = res[i]; });
      setReviews((r) => ({ ...r, ...got }));
      // its category goes on a group the user hasn't picked one for; Change still changes it
      setPicked((p) => {
        const n = { ...p };
        for (const [key, r] of Object.entries(got)) if (!n[key] && r.categoryId) n[key] = { categoryId: r.categoryId, subcategoryId: r.subcategoryId, ai: true };
        return n;
      });
      setAi({ kind: "idle" });
    } catch (e) {
      setAi({ kind: "error", text: e instanceof ConvexError ? String(e.data) : "Couldn’t get AI advice. Check your connection and try again." });
    }
  }
  const asked = Object.keys(reviews).length;
  const aiRow = user?.ai && groups.length ? (
    <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
      <Sparkles className="size-4 shrink-0 text-muted-foreground" />
      <span className={cn("min-w-0 flex-1", ai.kind === "error" ? "text-expense" : "text-muted-foreground")}>
        {ai.kind === "error" ? ai.text : ai.kind === "running" ? `Looking over ${toAsk.length} groups against what you’ve saved…`
          : asked ? `AI looked at ${asked} group${asked === 1 ? "" : "s"}. Its advice is on each card.` : "Ask AI which groups to import, check or skip, given what you’ve already saved."}
      </span>
      {toAsk.length ? <Button size="sm" variant="outline" disabled={ai.kind === "running"} onClick={() => void askAi()}>{ai.kind === "running" ? "Asking…" : asked ? `Ask about ${toAsk.length} more` : "Ask AI"}</Button> : null}
    </div>
  ) : null;

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title={groups.length ? `Tidy · ${groups.length} group${groups.length === 1 ? "" : "s"}` : "Tidy"} pinned={aiRow}
      description={groups.length ? `${clubbed} of ${items.length} entries clubbed by merchant or sender. Decide a group at once; the rest stay in the list.` : "Nothing left to club together. What is left is one of a kind, so check it in the list."}>
      <div className="space-y-2 px-2 pt-2">
        {groups.slice(0, drawn).map((g) => (
          <GroupCard key={g.key} group={g} busy={busy} category={picked[g.key]} review={reviews[g.key]} alike={alike} onPick={() => setPicking(g)}
            onImport={(list) => onImport(list, picked[g.key])} onDismiss={() => onDismiss(g.items)} onMute={() => onMute(g.items[0].draft)} onLink={onLink} />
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

function GroupCard<T extends Item>({ group: g, busy, category, review, alike, onPick, onImport, onDismiss, onMute, onLink }: {
  group: TidyGroup<T>; busy: boolean; category?: Category; review?: GroupReview; alike: Map<string, Doc<"transactions">>;
  onPick: () => void; onImport: (list: T[]) => void; onDismiss: () => void; onMute: () => void; onLink: (list: T[]) => void;
}) {
  const { categoryLabel, accountName, fmt } = useApp();
  const [open, setOpen] = useState(false);
  const twins = g.items.filter((i) => alike.has(i.draft._id));
  // a look-alike is never imported from here: link it, or import it from the list if it really is new
  const ready = g.items.filter((i) => i.ready && !alike.has(i.draft._id));
  const total = g.items.reduce((s, i) => s + i.draft.proposal.amount, 0);
  const dates = g.items.map((i) => i.draft.proposal.date).sort();
  const span = dates[0] === dates[dates.length - 1] ? dateLabel(dates[0], { year: true }) : `${dateLabel(dates[0], { year: true })} – ${dateLabel(dates[dates.length - 1], { year: true })}`;
  const senders = new Set(g.items.map((i) => senderAddress(i.draft.from)));
  const cats = new Set(ready.map((i) => categoryLabel(i.ready!.fields)));
  const anyFilled = ready.some((i) => i.ready!.filled.includes("category"));
  const catText = category ? categoryLabel(category) : cats.size === 1 ? [...cats][0] : `${cats.size} categories`;
  const notReady = g.items.filter((i) => !i.ready && !alike.has(i.draft._id)).length;
  // the look-alikes first, so the entries they may be are what an opened group shows
  const listed = [...twins, ...g.items.filter((i) => !alike.has(i.draft._id))].slice(0, SHOWN_ENTRIES);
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
      {review ? (
        <div className="mx-3 mt-2 flex gap-2 rounded-md bg-muted/40 px-2 py-1.5 text-xs">
          <Sparkles className="mt-px size-3.5 shrink-0 text-muted-foreground" />
          <span><span className={cn("font-medium", VERDICT[review.verdict].className)}>{VERDICT[review.verdict].label}</span><span className="text-muted-foreground"> · {review.reason}</span></span>
        </div>
      ) : null}
      {twins.length ? (
        <div className="flex items-start gap-2 px-3 pt-2 text-xs">
          <span className="min-w-0 flex-1 text-amber-700 dark:text-amber-400">
            {twins.length === g.items.length ? (twins.length === 1 ? "This looks" : "All of these look") : `${twins.length} of these ${twins.length === 1 ? "looks" : "look"}`} like {twins.length === 1 ? "an entry" : "entries"} you already saved, so Import leaves {twins.length === 1 ? "it" : "them"} out.
            {!open ? <> <button type="button" className="underline underline-offset-2" onClick={() => setOpen(true)}>See {twins.length === 1 ? "it" : "them"}</button></> : null}
          </span>
          <Button variant="link" size="sm" className="h-auto shrink-0 p-0 text-xs" disabled={busy} onClick={() => onLink(twins)}>Same entr{twins.length === 1 ? "y" : "ies"}: link</Button>
        </div>
      ) : null}
      {open ? (
        <div className="mx-3 mt-2 max-h-64 divide-y overflow-y-auto rounded-md border">
          {listed.map((i) => {
            const t = alike.get(i.draft._id);
            return (
              <div key={i.draft._id} className="px-2 py-1.5 text-xs">
                <div className="flex items-center gap-3">
                  <span className="w-20 shrink-0 text-muted-foreground">{dateLabel(i.draft.proposal.date, { year: true })}</span>
                  <span className="min-w-0 flex-1 truncate">{i.draft.proposal.note}{i.draft.summary ? <span className="text-muted-foreground"> · {i.draft.summary}</span> : null}</span>
                  <EntryMoney type={i.draft.proposal.type} amount={i.draft.proposal.amount} />
                </div>
                {t ? <div className="mt-0.5 truncate pl-[5.75rem] text-amber-700 dark:text-amber-400">You saved {dateLabel(t.date, { year: true })}: {t.note || categoryLabel(t)} · {fmt(Math.abs(t.amount))} · {accountName(t.accountId)}</div> : null}
              </div>
            );
          })}
          {g.items.length > SHOWN_ENTRIES ? <div className="px-2 py-1.5 text-xs text-muted-foreground">and {g.items.length - SHOWN_ENTRIES} more</div> : null}
        </div>
      ) : null}
      {g.type !== "transfer" && ready.length ? (
        <div className="flex items-center gap-2 px-3 pt-2 text-xs">
          <span className="text-muted-foreground">Imports as</span>
          <span className={cn("min-w-0 truncate", !category && anyFilled && "text-amber-700 dark:text-amber-400")}>{catText}</span>
          {category?.ai ? <span className="shrink-0 text-muted-foreground">· AI’s pick</span> : null}
          <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onPick}>Change</Button>
        </div>
      ) : null}
      {notReady ? <div className="px-3 pt-1 text-xs text-muted-foreground">{notReady} need opening in the list to fill in a method; Import skips them.</div> : null}
      <div className="flex gap-2 p-3 pt-2">
        <Button size="sm" className="flex-1" disabled={busy || !ready.length} onClick={() => onImport(ready)}>Import {ready.length}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onDismiss}>Dismiss {g.items.length}</Button>
        {senders.size === 1 ? <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={busy} aria-label="Not money mail from this sender" title="Not money mail from this sender" onClick={onMute}><BellOff className="size-4" /></Button> : null}
      </div>
    </div>
  );
}
