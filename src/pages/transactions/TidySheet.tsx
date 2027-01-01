/**
 * Tidy, from the "From Gmail" list: the waiting entries clubbed by merchant (then by sender), biggest
 * group first, so a long list is decided a group at a time. A group imports in one tap, with one
 * category and payment method for all of it if picked here, or is dismissed, or its sender muted. Every action has Undo,
 * and a decided group leaves the sheet as its entries leave the list.
 *
 * So nothing is counted twice, a mail that looks like an entry the user typed in themselves
 * (shared/gmail/lookAlike.ts) is shown beside that entry, can be linked to it, and is left out of
 * Import. "Ask AI" (shared/gmail/reviewAi.ts) puts a verdict on each group: import, check first or
 * skip, with why, and the category it would use. Once it has, the groups can be narrowed to one
 * verdict and all of them imported or dismissed at once, and each card's main button is the advice.
 *
 * Each entry imports with its own category and payment method (shared/gmail/fieldsAi.ts): what the
 * mail said, else what the person's saved entries under that name say, else, after "Pick with AI",
 * the AI's pick. Tapping an entry in an opened group shows all of it: the mail, the entry it may be,
 * and the two it imports with, each of which can be changed for just that entry.
 */
import { useEffect, useMemo, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { BellOff, Check, ChevronDown, ExternalLink, History, Sparkles } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { merchantName, tidyGroups, type TidyGroup } from "../../../shared/gmail/tidy";
import { senderAddress } from "../../../shared/gmail/mail";
import { sameDayAmounts } from "../../../shared/gmail/lookAlike";
import { REVIEW_MAX_GROUPS, type GroupReview, type Verdict } from "../../../shared/gmail/reviewAi";
import type { Importable } from "../../../shared/gmail/importable";
import { FIELDS_MAX_ENTRIES, guessFromHistory, resolveFields, type Fields, type ImportFields, type Resolved, type Source } from "../../../shared/gmail/fieldsAi";
import { useApp } from "@/lib/app";
import { useStore } from "@/lib/store";
import { clearLeaveGuard, setLeaveGuard } from "@/lib/nav";
import { useConfirm } from "@/components/ConfirmDialog";
import { dateLabel } from "@/lib/format";
import { BottomSheet } from "@/components/shell/BottomSheet";
import { EntryMoney } from "@/components/shell/Money";
import { Button } from "@/components/ui/button";
import { AccountPicker, CategoryPicker } from "@/components/tx/pickers";
import { cn } from "@/lib/utils";
import { gmailUrl } from "@/lib/gmail";

type Item = { draft: Doc<"drafts">; ready: Importable | null };
type Field = "category" | "method";
/** A category and payment method for a whole group, either or both; `ai`: AI suggested the category and the user hasn't changed it. */
export type Category = { categoryId?: Id<"categories">; subcategoryId?: Id<"categories">; accountId?: Id<"accounts">; ai?: boolean };

const FIRST_GROUPS = 40;
/** Entries an opened group lists at first, and adds each time "Show more" is tapped. */
const ENTRY_PAGE = 50;

const VERDICT: Record<Verdict, { label: string; text: string; chip: string }> = {
  import: { label: "Import", text: "text-income", chip: "border-income/40 bg-income/10" },
  check: { label: "Check first", text: "text-amber-700 dark:text-amber-400", chip: "border-amber-500/40 bg-amber-500/10" },
  skip: { label: "Skip", text: "text-expense", chip: "border-expense/40 bg-expense/10" },
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const unfiled = (r: Resolved) => r.category === "fallback" || r.method === "fallback";
const SOURCE: Record<Source, string> = { mail: "From the mail", fallback: "Not filed by the mail: your default", history: "Like your saved entries", ai: "AI’s pick", group: "Picked for the group", you: "Your pick" };

export function TidySheet<T extends Item>({ items, alike, taken, transactions, open, onOpenChange, onImport, onDismiss, onMute, onLink, busy }: {
  items: T[]; open: boolean; onOpenChange: (o: boolean) => void; busy: boolean;
  /** Draft id → the entry the user saved that it may be. */
  alike: Map<string, Doc<"transactions">>;
  /** Entries the strict "already added?" check gave to other drafts: not counted again in the hint. */
  taken: ReadonlySet<string>;
  /** The ledger, for the "same amount, same day" hint. */
  transactions: Doc<"transactions">[];
  /** Imports these, each with the category and method picked for it here. */
  onImport: (items: T[], fieldsOf: (i: T) => ImportFields | undefined) => Promise<void>;
  onDismiss: (items: T[]) => Promise<void>;
  onMute: (d: Doc<"drafts">) => Promise<void>;
  /** "Same entry": each draft is linked to the entry it looks like, and not imported. */
  onLink: (items: T[]) => Promise<void>;
}) {
  const groups = useMemo(() => tidyGroups(items), [items]);
  const [drawn, setDrawn] = useState(FIRST_GROUPS);
  // a category or method picked for a group, by group key, until it is imported
  const [picked, setPicked] = useState<Record<string, Category>>({});
  // `selected`: what the whole group imports with now, when it is one, for the picker to tick
  const [picking, setPicking] = useState<{ group: TidyGroup<T>; pick: Field; selected?: ImportFields } | null>(null);
  const clubbed = groups.reduce((n, g) => n + g.items.length, 0);
  const claimed = useMemo(() => new Set([...taken, ...[...alike.values()].map((t) => t._id as string)]), [alike, taken]);

  // ---- Ask AI: only for someone AI works for: enabled by the superadmin, and agreed to (convex/lib/auth.ts aiAccess) ----
  const { user } = useStore();
  const reviewGmail = useAction(api.ai.reviewGmail);
  const [reviews, setReviews] = useState<Record<string, GroupReview>>({});
  const [ai, setAi] = useState<{ kind: "idle" | "running" | "error"; text?: string }>({ kind: "idle" });
  // the groups it hasn't looked at yet, biggest first
  const toAsk = groups.filter((g) => !reviews[g.key]).slice(0, REVIEW_MAX_GROUPS);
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
        for (const [key, r] of Object.entries(got)) if (!n[key]?.categoryId && r.categoryId) n[key] = { ...n[key], categoryId: r.categoryId, subcategoryId: r.subcategoryId, ai: true };
        return n;
      });
      setAi({ kind: "idle" });
    } catch (e) {
      setAi({ kind: "error", text: e instanceof ConvexError ? String(e.data) : "Couldn’t get AI advice. Try again in a minute." });
    }
  }

  // ---- narrowing to one verdict, and deciding all of it at once ----
  const [only, setOnly] = useState<Verdict | null>(null);
  const counts = { import: 0, check: 0, skip: 0 };
  for (const g of groups) { const r = reviews[g.key]; if (r) counts[r.verdict]++; }
  // a verdict with nothing left goes back to all
  const filter = only && counts[only] ? only : null;
  const shown = filter ? groups.filter((g) => reviews[g.key]?.verdict === filter) : groups;
  const importable = (g: TidyGroup<T>) => g.items.filter((i) => i.ready && !alike.has(i.draft._id));
  const bulkImport = shown.flatMap(importable);
  const bulkDismiss = shown.flatMap((g) => g.items);
  const groupOf = useMemo(() => new Map(groups.flatMap((g) => g.items.map((i) => [i.draft._id as string, g.key] as const))), [groups]);

  // ---- each entry's category and method ----
  const { categories, accounts } = useApp();
  const history = useMemo(() => guessFromHistory(items.map((i) => i.draft), transactions, categories, accounts), [items, transactions, categories, accounts]);
  // AI's picks by draft id; null: asked, and it had none
  const [aiFields, setAiFields] = useState<Record<string, Fields | null>>({});
  const tried = (i: T) => i.draft._id in aiFields;
  // what the person picked for one entry, by draft id
  const [mine, setMine] = useState<Record<string, ImportFields>>({});
  const [editing, setEditing] = useState<{ item: T; pick: Field } | null>(null);
  // the connected mailbox, so "Open in Gmail" opens there
  const email = useQuery(api.gmail.status)?.email;
  const resolve = (i: T): Resolved => resolveFields(i.ready!, { mine: mine[i.draft._id], ai: aiFields[i.draft._id] ?? undefined, history: history.get(i.draft._id), group: picked[groupOf.get(i.draft._id) ?? ""] });
  const suggestFields = useAction(api.ai.suggestGmailFields);
  // a run of picks, by group key, or "all" for every group at once
  const [filing, setFiling] = useState<Record<string, { running?: boolean; error?: string; done?: number; of?: number }>>({});
  async function pickWithAi(key: string, all: T[]) {
    const list = all.filter((i) => !tried(i));
    if (!list.length) return;
    const chunks: T[][] = [];
    for (let k = 0; k < list.length; k += FIELDS_MAX_ENTRIES) chunks.push(list.slice(k, k + FIELDS_MAX_ENTRIES));
    let next = 0, done = 0, error: string | undefined;
    setFiling((f) => ({ ...f, [key]: { running: true, done: 0, of: list.length } }));
    // a few calls at a time, each one's picks shown as it lands; the first error (the month's limit, say) stops the rest
    const work = async () => {
      while (next < chunks.length && !error) {
        const c = chunks[next++];
        try {
          const res = await suggestFields({ ids: c.map((i) => i.draft._id as string) });
          setAiFields((a) => { const n = { ...a }; c.forEach((i, j) => { n[i.draft._id] = res[j] ?? null; }); return n; });
        } catch (e) {
          error ??= e instanceof ConvexError ? String(e.data) : "Couldn’t get AI picks. Try again in a minute.";
        }
        done += c.length;
        setFiling((f) => ({ ...f, [key]: { running: true, done, of: list.length } }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, work));
    setFiling((f) => ({ ...f, [key]: error ? { error } : {} }));
  }
  // every group's entries still on a fallback that AI hasn't been asked about
  const toFileAll = groups.flatMap(importable).filter((i) => !tried(i) && unfiled(resolve(i)));

  // Picks live only while this page is open (closing the sheet keeps them): leaving the page or
  // reloading with some on entries still waiting asks first, like an unsaved entry form
  const confirm = useConfirm();
  const unsaved = items.filter((i) => { const g = picked[groupOf.get(i.draft._id) ?? ""]; return !!mine[i.draft._id] || (!!g && (!g.ai || !!g.accountId)); }).length;
  useEffect(() => {
    if (!unsaved) return;
    const guard = () => confirm({ title: "Leave without importing?", description: `Your picks for ${plural(unsaved, "entry", "entries")} in Tidy haven’t been imported, and will be lost.`, action: "Leave" });
    setLeaveGuard(guard);
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", unload);
    return () => { clearLeaveGuard(guard); window.removeEventListener("beforeunload", unload); };
  }, [unsaved, confirm]);
  const allRun = filing.all;

  const asked = Object.keys(reviews).length;
  const pinned = groups.length ? (
    <div className="space-y-2 pb-2">
      {user?.ai ? (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <Sparkles className={cn("size-4 shrink-0 text-muted-foreground", ai.kind === "running" && "animate-pulse")} />
          <span className={cn("min-w-0 flex-1", ai.kind === "error" ? "text-expense" : "text-muted-foreground")}>
            {ai.kind === "error" ? ai.text : ai.kind === "running" ? `Checking ${plural(toAsk.length, "group")} against what you’ve already saved…`
              : asked ? `AI has advice on ${asked} of ${plural(groups.length, "group")}.` : "AI can say which groups to import, check or skip, given what you’ve already saved."}
          </span>
          {toAsk.length ? <Button size="sm" variant={asked ? "outline" : "default"} disabled={ai.kind === "running"} onClick={() => void askAi()}>{ai.kind === "running" ? "Asking…" : asked ? `Ask about ${toAsk.length} more` : "Ask AI"}</Button> : null}
        </div>
      ) : null}
      {user?.ai && (toFileAll.length || allRun) ? (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <Sparkles className={cn("size-4 shrink-0 text-muted-foreground", allRun?.running && "animate-pulse")} />
          <span className={cn("min-w-0 flex-1", allRun?.error ? "text-expense" : "text-muted-foreground")}>
            {allRun?.error ?? (allRun?.running ? `Picking a category and method for each… ${allRun.done} of ${allRun.of}`
              : toFileAll.length ? `${plural(toFileAll.length, "entry", "entries")} in ${plural(new Set(toFileAll.map((i) => groupOf.get(i.draft._id))).size, "group")} aren’t filed by the mail or your saved entries.`
              : "AI picked for the rest. Open a group and tap an entry to change its pick.")}
          </span>
          {toFileAll.length ? <Button size="sm" variant="outline" disabled={!!allRun?.running} onClick={() => void pickWithAi("all", toFileAll)}>{allRun?.running ? "Picking…" : "Pick with AI for all"}</Button> : null}
        </div>
      ) : null}
      {asked ? (
        <div role="radiogroup" aria-label="Show" className="flex gap-1.5 overflow-x-auto [scrollbar-width:none]">
          {([null, "import", "check", "skip"] as const).map((v) => (
            <button key={v ?? "all"} type="button" role="radio" aria-checked={filter === v} disabled={!!v && !counts[v]} onClick={() => setOnly(v)}
              className={cn("tap-target flex h-7 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs transition-colors disabled:opacity-40",
                filter === v ? "border-primary bg-accent/40 text-foreground" : "text-muted-foreground hover:bg-accent/40")}>
              {v ? VERDICT[v].label : "All"}<span className={cn("tabular", v && VERDICT[v].text)}>{v ? counts[v] : groups.length}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ) : null;
  const footer = filter === "import" && bulkImport.length ? (
    <Button className="h-11 w-full" disabled={busy} onClick={() => void onImport(bulkImport, resolve)}>Import all {plural(shown.length, "group")} · {plural(bulkImport.length, "entry", "entries")}</Button>
  ) : filter === "skip" ? (
    <Button variant="outline" className="h-11 w-full" disabled={busy} onClick={() => void onDismiss(bulkDismiss)}>Dismiss all {plural(shown.length, "group")} · {plural(bulkDismiss.length, "entry", "entries")}</Button>
  ) : undefined;

  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title={groups.length ? `Tidy · ${plural(groups.length, "group")}` : "Tidy"} pinned={pinned} footer={footer}
      description={groups.length ? `${clubbed} of ${items.length} entries clubbed by merchant or sender. Decide a group at once; the rest stay in the list.` : undefined}>
      {groups.length ? (
        <div className="space-y-2 px-2">
          {shown.slice(0, drawn).map((g) => (
            <GroupCard key={g.key} group={g} busy={busy} category={picked[g.key]} review={reviews[g.key]} alike={alike} transactions={transactions} claimed={claimed}
              resolve={resolve} filing={allRun?.running ? { running: true } : filing[g.key]} canAi={!!user?.ai} tried={tried} onPickAi={(list) => void pickWithAi(g.key, list)} onEdit={(item, pick) => setEditing({ item, pick })}
              email={email} onPick={(pick, selected) => setPicking({ group: g, pick, selected })} onImport={(list) => onImport(list, resolve)} onDismiss={() => onDismiss(g.items)}
              onMute={() => onMute(g.items[0].draft)} onLink={onLink} />
          ))}
          {shown.length > drawn ? <Button variant="ghost" className="w-full" onClick={() => setDrawn((n) => n + FIRST_GROUPS)}>Show {Math.min(FIRST_GROUPS, shown.length - drawn)} more groups</Button> : null}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
          <span className="flex size-10 items-center justify-center rounded-full bg-income/10 text-income"><Check className="size-5" /></span>
          <div className="font-medium">All tidy</div>
          <p className="text-sm text-muted-foreground">{items.length ? `The ${plural(items.length, "entry", "entries")} left are one of a kind. Check ${items.length === 1 ? "it" : "them"} in the list.` : "Nothing from Gmail is waiting."}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => onOpenChange(false)}>Back to the list</Button>
        </div>
      )}
      {picking?.pick === "category" && picking.group.type !== "transfer" ? (
        <CategoryPicker open onOpenChange={(o) => !o && setPicking(null)} type={picking.group.type} selected={picking.selected}
          onPick={(categoryId, subcategoryId) => { const key = picking.group.key; setPicked((p) => ({ ...p, [key]: { ...p[key], categoryId, subcategoryId, ai: undefined } })); setPicking(null); }} />
      ) : null}
      {picking?.pick === "method" ? (
        <AccountPicker open onOpenChange={(o) => !o && setPicking(null)} selected={picking.selected?.accountId}
          onPick={(accountId) => { const key = picking.group.key; setPicked((p) => ({ ...p, [key]: { ...p[key], accountId } })); setPicking(null); }} />
      ) : null}
      {/* one entry's own pick, over the group's: the same pickers, the same path to Import (resolveFields' `mine`) */}
      {editing?.pick === "category" && editing.item.draft.proposal.type !== "transfer" ? (
        <CategoryPicker open onOpenChange={(o) => !o && setEditing(null)} type={editing.item.draft.proposal.type} selected={resolve(editing.item)}
          onPick={(categoryId, subcategoryId) => { const id = editing.item.draft._id; setMine((m) => ({ ...m, [id]: { ...m[id], categoryId, subcategoryId } })); setEditing(null); }} />
      ) : null}
      {editing?.pick === "method" && editing.item.draft.proposal.type !== "transfer" ? (
        <AccountPicker open onOpenChange={(o) => !o && setEditing(null)} selected={resolve(editing.item).accountId}
          onPick={(accountId) => { const id = editing.item.draft._id; setMine((m) => ({ ...m, [id]: { ...m[id], accountId } })); setEditing(null); }} />
      ) : null}
    </BottomSheet>
  );
}

function GroupCard<T extends Item>({ group: g, busy, category, review, alike, transactions, claimed, resolve, filing, canAi, tried, email, onPickAi, onEdit, onPick, onImport, onDismiss, onMute, onLink }: {
  group: TidyGroup<T>; busy: boolean; category?: Category; review?: GroupReview; alike: Map<string, Doc<"transactions">>;
  transactions: Doc<"transactions">[]; claimed: ReadonlySet<string>;
  resolve: (i: T) => Resolved; filing?: { running?: boolean; error?: string }; canAi: boolean; tried: (i: T) => boolean; email?: string | null; onPickAi: (list: T[]) => void;
  /** Change one entry's category or payment method. */
  onEdit: (i: T, pick: Field) => void;
  /** Change the category or the payment method every entry in the group imports with; `selected`: what they all import with now, when it is one. */
  onPick: (pick: Field, selected?: ImportFields) => void; onImport: (list: T[]) => void; onDismiss: () => void; onMute: () => void; onLink: (list: T[]) => void;
}) {
  const { categoryLabel, accountName, fmt } = useApp();
  const [open, setOpen] = useState(false);
  // the entry opened to show all of it
  const [shownRow, setShownRow] = useState<string | null>(null);
  const [drawnRows, setDrawnRows] = useState(ENTRY_PAGE);
  const twins = g.items.filter((i) => alike.has(i.draft._id));
  // a look-alike is never imported from here: link it, or import it from the list if it really is new
  const ready = g.items.filter((i) => i.ready && !alike.has(i.draft._id));
  const total = g.items.reduce((s, i) => s + i.draft.proposal.amount, 0);
  const dates = g.items.map((i) => i.draft.proposal.date).sort();
  const span = dates[0] === dates[dates.length - 1] ? dateLabel(dates[0], { year: true }) : `${dateLabel(dates[0], { year: true })} – ${dateLabel(dates[dates.length - 1], { year: true })}`;
  const senders = new Set(g.items.map((i) => senderAddress(i.draft.from)));
  // a sender's group: the merchants in it, the most frequent first
  const merchants = useMemo(() => {
    if (g.by !== "sender") return [];
    const n = new Map<string, { note: string; count: number }>();
    for (const i of g.items) { const k = merchantName(i.draft.proposal.note); const e = n.get(k); if (e) e.count++; else n.set(k, { note: i.draft.proposal.note, count: 1 }); }
    return [...n.values()].sort((a, b) => b.count - a.count).map((e) => e.note);
  }, [g]);
  const sameDay = useMemo(() => sameDayAmounts(g.items.filter((i) => !alike.has(i.draft._id)).map((i) => i.draft), transactions, claimed), [g, alike, transactions, claimed]);
  const resolved = new Map(ready.map((i) => [i.draft._id as string, resolve(i)]));
  const cats = new Set([...resolved.values()].map((r) => categoryLabel(r)));
  const methods = new Set([...resolved.values()].map((r) => r.accountId as string));
  const toFile = ready.filter((i) => unfiled(resolved.get(i.draft._id)!));
  const catText = cats.size === 1 ? [...cats][0] : `${cats.size} categories`;
  const methodText = methods.size === 1 ? accountName([...methods][0]) : `${methods.size} methods`;
  const notReady = g.items.filter((i) => !i.ready && !alike.has(i.draft._id)).length;
  // the look-alikes first, so the entries they may be are what an opened group shows
  const listed = [...twins, ...g.items.filter((i) => !alike.has(i.draft._id))].slice(0, drawnRows);
  // the main button is what AI advised; without advice, Import
  const lead = review?.verdict ?? "import";
  return (
    <div className={cn("rounded-lg border text-sm", review && VERDICT[review.verdict].chip.split(" ")[0])}>
      <button type="button" className="flex w-full items-start gap-3 px-3 pt-2.5 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="min-w-0 flex-1">
          {/* the name gives way, the count never does */}
          <span className="flex min-w-0 items-center gap-1 font-medium">
            <span className="truncate">{g.label}</span><span className="shrink-0 tabular font-normal text-muted-foreground">· {g.items.length}</span>
            {review ? <span className={cn("ml-1 shrink-0 rounded border px-1.5 py-px text-[11px] font-medium", VERDICT[review.verdict].chip, VERDICT[review.verdict].text)}>{VERDICT[review.verdict].label}</span> : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {span} · {g.by === "sender" ? `${merchants.slice(0, 2).join(", ")}${merchants.length > 2 ? ` +${merchants.length - 2}` : ""}` : senders.size === 1 ? [...senders][0] : `${senders.size} senders`}
          </span>
        </span>
        <EntryMoney type={g.type} amount={total} />
        <ChevronDown className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {review ? (
        <div className="flex gap-1.5 px-3 pt-1.5 text-xs text-muted-foreground">
          <Sparkles className="mt-px size-3.5 shrink-0" /><span>{review.reason}</span>
        </div>
      ) : null}
      {twins.length ? (
        <div className="mx-3 mt-2 flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs">
          <span className="min-w-0 flex-1 text-amber-700 dark:text-amber-400">
            {twins.length === g.items.length ? (twins.length === 1 ? "This looks" : "All of these look") : `${twins.length} of these ${twins.length === 1 ? "looks" : "look"}`} already saved by you, so Import leaves {twins.length === 1 ? "it" : "them"} out.
            {!open ? <> <button type="button" className="underline underline-offset-2" onClick={() => setOpen(true)}>See {twins.length === 1 ? "it" : "them"}</button></> : null}
          </span>
          <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs" disabled={busy} onClick={() => onLink(twins)}>Link {twins.length}</Button>
        </div>
      ) : null}
      {/* a hint, not a match: a common amount under another name, the same day */}
      {sameDay.count >= 2 && sameDay.count * 4 >= g.items.length ? (
        <div className="px-3 pt-1.5 text-xs text-muted-foreground">{sameDay.count} have an entry of the same amount the same day{sameDay.note ? `, like “${sameDay.note}”` : ""}. Check they aren’t the same.</div>
      ) : null}
      {open ? (
        <div className="mx-3 mt-2 max-h-96 divide-y overflow-y-auto rounded-md border">
          {listed.map((i) => {
            const t = alike.get(i.draft._id);
            const r = resolved.get(i.draft._id);
            const shown = shownRow === i.draft._id;
            const saved = t ? `You saved ${dateLabel(t.date, { year: true })}: ${t.note ? `${t.note} · ` : ""}${categoryLabel(t)} · ${fmt(Math.abs(t.amount))} · ${accountName(t.accountId)}` : "";
            const fields = r ? `${r.categoryId ? `${categoryLabel(r)} · ` : ""}${accountName(r.accountId)}` : "";
            const what = `${i.draft.proposal.note}${i.draft.summary ? ` · ${i.draft.summary}` : ""}`;
            return (
              <div key={i.draft._id} className={cn(shown && "bg-accent/20")}>
                {/* a tap opens it (touch has no hover); the title gives the whole line on hover */}
                <button type="button" aria-expanded={shown} title={shown ? undefined : [what, saved || fields].filter(Boolean).join("\n")} className="block w-full px-2 py-1.5 text-left text-xs hover:bg-accent/40" onClick={() => setShownRow(shown ? null : i.draft._id)}>
                  <div className="flex items-center gap-3">
                    <span className="w-20 shrink-0 text-muted-foreground">{dateLabel(i.draft.proposal.date, { year: true })}</span>
                    <span className={cn("min-w-0 flex-1", shown ? "break-words" : "truncate")}>{i.draft.proposal.note}{i.draft.summary && !shown ? <span className="text-muted-foreground"> · {i.draft.summary}</span> : null}</span>
                    <EntryMoney type={i.draft.proposal.type} amount={i.draft.proposal.amount} />
                  </div>
                  {shown ? null : t ? <div className="mt-0.5 truncate pl-[5.75rem] text-amber-700 dark:text-amber-400">{saved}</div> : r ? (
                    <span className="mt-0.5 flex items-center gap-1 pl-[5.75rem] text-muted-foreground">
                      {r.category === "ai" || r.method === "ai" ? <Sparkles className="size-3 shrink-0" aria-label="AI’s pick" /> : r.category === "history" || r.method === "history" ? <History className="size-3 shrink-0" aria-label="Like your saved entries" /> : null}
                      <span className={cn("min-w-0 truncate", unfiled(r) && "text-amber-700 dark:text-amber-400")}>{fields}</span>
                      <ChevronDown className="ml-auto size-3.5 shrink-0" />
                    </span>
                  ) : null}
                </button>
                {shown ? <EntryDetails item={i} saved={t ? saved : undefined} r={r} email={email} onChoose={(pick) => onEdit(i, pick)} /> : null}
              </div>
            );
          })}
          {g.items.length > drawnRows ? (
            <button type="button" className="block w-full px-2 py-2 text-left text-xs text-primary hover:bg-accent/40" onClick={() => setDrawnRows((n) => n + ENTRY_PAGE)}>
              Show {Math.min(ENTRY_PAGE, g.items.length - drawnRows)} more · <span className="tabular">{g.items.length - drawnRows}</span> left
            </button>
          ) : null}
        </div>
      ) : null}
      {g.type !== "transfer" && ready.length ? (
        <>
          <div className="flex items-center gap-2 px-3 pt-2 text-xs">
            <span className="shrink-0 text-muted-foreground">Imports as</span>
            {/* each half changes for the whole group: the category, or the payment method */}
            <span className="flex min-w-0 items-center gap-1">
              <Button variant="link" size="sm" className="h-auto min-w-0 shrink p-0 text-xs" aria-label={`Category: ${catText}. Change it for the group`} onClick={() => onPick("category", cats.size === 1 ? [...resolved.values()][0] : undefined)}><span className="truncate">{catText}</span></Button>
              <span className="text-muted-foreground">·</span>
              <Button variant="link" size="sm" className="h-auto min-w-0 shrink p-0 text-xs" aria-label={`Payment method: ${methodText}. Change it for the group`} onClick={() => onPick("method", methods.size === 1 ? { accountId: [...resolved.values()][0].accountId } : undefined)}><span className="truncate">{methodText}</span></Button>
            </span>
            {category?.ai && cats.size === 1 ? <span className="shrink-0 text-muted-foreground">· AI’s pick</span> : null}
          </div>
          {toFile.length ? (
            <div className="flex items-center gap-2 px-3 pt-1 text-xs">
              <span className={cn("min-w-0 flex-1", filing?.error ? "text-expense" : "text-amber-700 dark:text-amber-400")}>
                {filing?.error ?? `${toFile.length === ready.length ? (toFile.length === 1 ? "It isn’t" : "None are") : `${toFile.length} aren’t`} filed by the mail or your saved entries, so ${toFile.length === 1 ? "it goes" : "they go"} under your defaults. ${open ? "Tap one to change it." : ""}`}
              </span>
              {canAi && toFile.some((i) => !tried(i)) ? <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs" disabled={busy || filing?.running} onClick={() => onPickAi(toFile)}><Sparkles className={cn("size-3.5", filing?.running && "animate-pulse")} />{filing?.running ? "Picking…" : `Pick with AI`}</Button> : null}
            </div>
          ) : null}
        </>
      ) : null}
      {notReady ? <div className="px-3 pt-1 text-xs text-muted-foreground">{notReady} need opening in the list to fill in a method; Import skips them.</div> : null}
      <div className="flex gap-2 p-3 pt-2">
        {lead === "check" && !open ? <Button size="sm" className="flex-1" onClick={() => setOpen(true)}>Look through {g.items.length}</Button> : null}
        <Button size="sm" variant={lead === "import" ? "default" : "outline"} className={cn((lead === "import" || (lead === "check" && open)) && "flex-1")} disabled={busy || !ready.length} onClick={() => onImport(ready)}>Import {ready.length}</Button>
        <Button size="sm" variant={lead === "skip" ? "default" : "outline"} className={cn(lead === "skip" && "flex-1")} disabled={busy} onClick={onDismiss}>Dismiss {g.items.length}</Button>
        {senders.size === 1 ? <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={busy} aria-label="Not money mail from this sender" title="Not money mail from this sender" onClick={onMute}><BellOff className="size-4" /></Button> : null}
      </div>
    </div>
  );
}

/**
 * All of one entry, under its row: the mail it came from, the entry the user saved that it may be,
 * and the category and payment method it imports with, each with where it came from and a way to
 * change it for just this entry.
 */
function EntryDetails<T extends Item>({ item, saved, r, email, onChoose }: { item: T; saved?: string; r?: Resolved; email?: string | null; onChoose: (pick: Field) => void }) {
  const { categoryLabel, accountName } = useApp();
  const d = item.draft;
  const p = d.proposal;
  const who = d.from.replace(/<[^>]*>/, "").replace(/"/g, "").trim() || senderAddress(d.from);
  const when = new Date(d.receivedAt).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const why = (s: Source) => (s === "history" && r?.like ? `Like your “${r.like.note}” on ${dateLabel(r.like.date, { year: true })}` : SOURCE[s]);
  // a transfer imports with the mail's accounts: Import takes no pick for it (shared/gmail/fieldsAi.ts withFields)
  const row = (label: string, value: string, s: Source, pick: Field) => (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1">
        <span className="text-muted-foreground">{label}</span> <span className="font-medium">{value}</span>
        <span className={cn("flex items-center gap-1", s === "fallback" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
          {s === "ai" ? <Sparkles className="size-3 shrink-0" /> : s === "history" ? <History className="size-3 shrink-0" /> : null}{why(s)}
        </span>
      </span>
      {p.type !== "transfer" ? <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs" aria-label={`Change the ${label.toLowerCase()} for this entry`} onClick={() => onChoose(pick)}>Change</Button> : null}
    </div>
  );
  return (
    <div className="space-y-2 px-2 pb-2 text-xs">
      <div className="space-y-0.5 rounded-md border bg-muted/40 px-2.5 py-1.5 break-words">
        <div>From <span className="font-medium">{who}</span><span className="text-muted-foreground"> · {when}</span></div>
        {d.subject ? <div className="text-muted-foreground">{d.subject}</div> : null}
        {d.summary ? <div>{d.summary}</div> : null}
        {p.description ? <div className="text-muted-foreground">{p.description}</div> : null}
        <a href={gmailUrl(d.messageId, email)} target="_blank" rel="noopener" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">Open in Gmail <ExternalLink className="size-3" /></a>
      </div>
      {saved ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 break-words text-amber-700 dark:text-amber-400">
          {saved}. Import leaves this one out: link it with the group’s Link, or import it from the list if it’s new.
        </div>
      ) : r ? (
        <>
          {p.type !== "transfer" ? row("Category", categoryLabel(r), r.category, "category") : null}
          {row(p.type === "transfer" ? "From" : "Payment method", accountName(r.accountId), r.method, "method")}
          {p.type !== "transfer" ? <p className="text-muted-foreground">A change here is only for this entry, over the group’s pick.</p> : null}
        </>
      ) : (
        <p className="text-muted-foreground">It needs opening in the list to fill in a method, so Import skips it.</p>
      )}
    </div>
  );
}
