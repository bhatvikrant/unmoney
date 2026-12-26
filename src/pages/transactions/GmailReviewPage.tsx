/**
 * /gmail: the entries Gmail found, as a list to pick from before anything is imported. Every one
 * starts ticked, except those that look like an entry the user already has and ones the AI read
 * from a sender not on the allowlist; the bar at the bottom
 * says how many are ticked and what they add up to, and imports them in one go. A gap the mail
 * left (no payment method, no category) is filled with the default method and "Other", and the
 * row says so; tapping a row opens it in the entry form to change anything first. Unticked ones
 * stay here, and in the ledger as grey rows, until they are imported or dismissed.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { BellOff, Link2, Mail, Settings, Sparkles, X } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { matchesSender } from "../../../shared/gmail/query";
import { senderAddress } from "../../../shared/gmail/mail";
import { toast } from "sonner";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { useOp, useStore, useView } from "@/lib/store";
import { useApp } from "@/lib/app";
import { useOpenEntry } from "@/lib/nav";
import { offerUndo } from "@/lib/undo";
import { useShortcuts } from "@/lib/shortcuts";
import { dateLabel } from "@/lib/format";
import { budgetImpact, draftMatches, draftsOpen } from "../../../shared/views";
import { progressOf } from "../../../shared/gmail/backfill";
import { sipFor, sipsOf } from "../../../shared/sips";
import { useBudgetLabel } from "@/components/tx/entryBudgets";
import { useOverText } from "@/lib/budgetText";
import { importable, type Importable } from "../../../shared/gmail/importable";
import { suggestMethods } from "../../../shared/gmail/suggest";
import { PageHeader, Page } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { useBottomBar } from "@/components/shell/SplitLayout";
import { EmptyState, LiveDot, Section } from "@/components/shell/misc";
import { EntryMoney } from "@/components/shell/Money";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirm } from "@/components/ConfirmDialog";
import { cn } from "@/lib/utils";
import { MethodName, MethodRoute } from "@/components/BankLogo";
import { TidySheet } from "./TidySheet";
import type { ImportFields } from "../../../shared/gmail/fieldsAi";
import { tidyGroups } from "../../../shared/gmail/tidy";
import { lookAlikes } from "../../../shared/gmail/lookAlike";

type Draft = Doc<"drafts">;
type Item = { draft: Draft; ready: Importable | null; matched?: Doc<"transactions"> };
type Kind = "credit" | "debit" | "transfer";
type Show = "all" | Kind;

/** Which way a draft moves money: income and refunds (a negative expense) are credits. */
const kindOf = (d: Draft): Kind => (d.proposal.type === "transfer" ? "transfer" : d.proposal.type === "income" || d.proposal.amount < 0 ? "credit" : "debit");
const SHOW_LABEL: Record<Show, string> = { all: "All", credit: "Credits", debit: "Debits", transfer: "Transfers" };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Rows drawn at first, and added each time the end of the list scrolls near. Reading back a year
 * of mail leaves well over a thousand, and drawing them all at once kept the page from opening.
 */
const FIRST_ROWS = 60;
const MORE_ROWS = 200;

// shortcut: a suggestion the person closed is remembered on this device only; move it to settings if it should follow them
const HIDDEN_HINTS = "unmoney.gmail.methodHints.hidden";
const readHidden = (): string[] => { try { return JSON.parse(localStorage.getItem(HIDDEN_HINTS) ?? "[]") as string[]; } catch { return []; } };

export default function GmailReviewPage() {
  const nav = useNavigate();
  const view = useView();
  const { settings, currencies, fmt } = useApp();
  const openEntry = useOpenEntry();
  const confirm = useConfirm();
  const bar = useBottomBar();
  const acceptMany = useOp("drafts.acceptMany");
  const dismiss = useOp("drafts.dismiss");
  const link = useOp("drafts.link");
  const gmail = useQuery(api.gmail.status);
  const muteSender = useMutation(api.gmail.muteSender);
  const reopen = useOp("drafts.reopen");
  const { pathname, search } = useLocation();
  const entryOpen = /\/t\//.test(pathname);
  // the draft open in the form beside the list (wide screens): Import must not save it from under the user's edits
  const openDraft = entryOpen ? new URLSearchParams(search).get("draft") : null;
  const [busy, setBusy] = useState(false);
  const [tidy, setTidy] = useState(false);
  const { user } = useStore();
  // what the mail saved to a payment method says it is, where it has no type, bank or digits; closed ones stay closed until the mail says something else
  const [hidden, setHidden] = useState(readHidden);
  const hints = useMemo(() => suggestMethods(view).filter((s) => !hidden.includes(`${s.accountId}|${s.looks}`)), [view, hidden]);
  const hideHint = (key: string) => {
    const next = [...hidden, key].slice(-50);
    setHidden(next);
    try { localStorage.setItem(HIDDEN_HINTS, JSON.stringify(next)); } catch { /* private mode: it shows again next time */ }
  };

  const matches = useMemo(() => draftMatches(view), [view]);
  const items = useMemo<Item[]>(() => {
    const txById = new Map(view.transactions.map((t) => [t._id as string, t]));
    const ctx = { accounts: view.accounts, categories: view.categories, currencies, decimals: settings.decimals, defaultAccountId: settings.defaultAccountId };
    return draftsOpen(view).map((draft) => {
      const txId = matches.get(draft._id);
      return { draft, ready: importable(draft, ctx), matched: txId ? txById.get(txId) : undefined };
    });
  }, [view, matches, currencies, settings.decimals, settings.defaultAccountId]);
  // the filter narrows everything below it: the list, select all, the totals and what Import takes
  const [picked, setShow] = useState<Show>("all");
  const counts = useMemo(() => {
    const c: Record<Show, number> = { all: items.length, credit: 0, debit: 0, transfer: 0 };
    for (const i of items) c[kindOf(i.draft)]++;
    return c;
  }, [items]);
  // once the last credit (say) is imported or dismissed, the list goes back to all
  const show: Show = picked !== "all" && !counts[picked] ? "all" : picked;
  const shown = useMemo(() => (show === "all" ? items : items.filter((i) => kindOf(i.draft) === show)), [items, show]);
  const fresh = useMemo(() => shown.filter((i) => !i.matched), [shown]);
  const maybeAdded = useMemo(() => shown.filter((i) => i.matched), [shown]);
  // Tidy only clubs new entries: an "already added?" one needs a look of its own
  const canTidy = useMemo(() => tidyGroups(fresh).length > 0, [fresh]);
  // what the strict check missed: a new one that may still be an entry typed in by hand (rounded, a day or two off, another card)
  const taken = useMemo(() => new Set<string>([...matches.values()]), [matches]);
  const alike = useMemo(() => {
    const txById = new Map(view.transactions.map((t) => [t._id as string, t]));
    const found = lookAlikes(items.filter((i) => !i.matched).map((i) => i.draft), view.transactions, taken);
    return new Map([...found].map(([d, t]) => [d as string, txById.get(t)!]));
  }, [items, view.transactions, taken]);

  // A guess by the AI from a sender the user never listed (Purchases, a money word in the subject) is
  // the likeliest to be wrong: it starts unticked, like an "already added?" one.
  const unknownSender = (d: Draft) => d.how === "ai" && !!gmail && !matchesSender(d.from, gmail.senders);
  const defaultOn = (i: Item) => !i.matched && !unknownSender(i.draft);
  // Rows the user flipped away from their default. Keeping the flips (not the ticks) means mail
  // that arrives while the page is open shows up as its default too.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const isOn = (i: Item) => !!i.ready && i.draft._id !== openDraft && (defaultOn(i) !== flipped.has(i.draft._id));
  const toggle = (i: Item) => setFlipped((s) => { const n = new Set(s); if (n.has(i.draft._id)) n.delete(i.draft._id); else n.add(i.draft._id); return n; });
  const selected = shown.filter(isOn);
  // "Select all" is about the new entries: the "maybe already added" ones keep their own ticks
  const selectable = fresh.filter((i) => i.ready);
  const allOn = selectable.length > 0 && selectable.every(isOn);
  const setAll = (on: boolean) => setFlipped((s) => {
    const ids = new Set(selectable.map((i) => i.draft._id as string));
    const n = new Set([...s].filter((id) => !ids.has(id)));
    for (const i of selectable) if (defaultOn(i) !== on) n.add(i.draft._id);
    return n;
  });
  let out = 0, inn = 0;
  // a refund (a negative expense) is money in, as the Credits filter has it
  for (const i of selected) {
    const k = kindOf(i.draft);
    if (k === "debit") out += i.draft.proposal.amount;
    else if (k === "credit") inn += Math.abs(i.draft.proposal.amount);
  }

  // what importing the ticked ones does to the budgets: the ones it takes over, or past 80%
  const budgetLabel = useBudgetLabel();
  const overText = useOverText();
  const selectedKey = selected.map((i) => i.draft._id).join(",");
  const budgetHits = useMemo(
    () => budgetImpact(view, selected.map((i) => i.ready!.fields)).filter((x) => x.after < 0 || x.after < x.item.limit * 0.2),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, selectedKey],
  );

  /** Imports what is ticked, or groups from Tidy (each with the category picked for its group there). */
  async function importItems(list: Item[], fieldsOf?: (i: Item) => ImportFields | undefined) {
    setBusy(true);
    try {
      // Tidy's picks for the entry: a category (with its subcategory, or none) and a method
      const fields = (i: Item) => {
        const f = i.ready!.fields.type !== "transfer" ? fieldsOf?.(i) : undefined;
        return { ...i.ready!.fields, ...(f?.categoryId ? { categoryId: f.categoryId, subcategoryId: f.subcategoryId } : {}), ...(f?.accountId ? { accountId: f.accountId } : {}) };
      };
      // one op for the lot: applied, synced and re-rendered once, not once per row
      const { ids: made, accepted, failed } = await acceptMany({ items: list.filter((i) => i.ready && i.draft._id !== openDraft).map((i) => ({ id: i.draft._id, ...fields(i) })) });
      // imported rows leave the list; the ones the user unticked stay unticked
      if (accepted.length) offerUndo(`Imported ${plural(accepted.length, "entry", "entries")}`, () => reopen({ ids: accepted, transactionIds: made }));
      if (failed) toast.error(`${plural(failed, "entry", "entries")} could not be imported. Open ${failed === 1 ? "it" : "them"} to check.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not import");
    } finally {
      setBusy(false);
    }
  }
  async function dismissSelected() {
    const n = selected.length;
    if (!(await confirm({ title: `Dismiss ${plural(n, "entry", "entries")}?`, description: "They won’t be imported, and these mails won’t be offered again.", action: "Dismiss" }))) return;
    const ids = selected.map((i) => i.draft._id);
    await dismiss({ ids });
    offerUndo(`Dismissed ${plural(n, "entry", "entries")}`, () => reopen({ ids }));
  }
  // Tidy's Dismiss: no confirm, a group is one tap to decide and Undo brings it back
  async function dismissGroup(list: Item[]) {
    const ids = list.map((i) => i.draft._id);
    await dismiss({ ids });
    offerUndo(`Dismissed ${plural(ids.length, "entry", "entries")}`, () => reopen({ ids }));
  }
  async function dismissOne(d: Draft) {
    if (!(await confirm({ title: "Dismiss this entry?", description: "It won’t be imported, and this mail won’t be offered again.", action: "Dismiss" }))) return;
    await dismiss({ ids: [d._id] });
    offerUndo("Dismissed. This mail won’t be offered again.", () => reopen({ ids: [d._id] }));
  }
  /** Tidy's "Same entry: link": each look-alike is joined to the entry the user typed in, instead of becoming a second one. */
  async function linkGroup(list: Item[]) {
    setBusy(true);
    try {
      const ids = list.map((i) => i.draft._id);
      for (const i of list) await link({ id: i.draft._id, transactionId: alike.get(i.draft._id)!._id });
      offerUndo(`Linked ${plural(ids.length, "entry", "entries")} to the ones you saved`, () => reopen({ ids }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not link them");
    } finally {
      setBusy(false);
    }
  }
  /** "Not money mail from this sender": it is never read again, and what it sent that is still waiting goes. */
  async function mute(d: Draft) {
    const address = senderAddress(d.from);
    const theirs = items.filter((i) => senderAddress(i.draft.from) === address).map((i) => i.draft._id);
    const ok = await confirm({
      title: `Stop reading mail from ${address}?`,
      description: `${theirs.length > 1 ? `Its ${theirs.length} entries waiting here are dismissed, and n` : "This entry is dismissed, and n"}ew mail from it is never read. Bring it back in Settings › Gmail.`,
      action: "Stop reading",
    });
    if (!ok) return;
    try {
      await muteSender({ from: d.from, muted: true });
      await dismiss({ ids: theirs });
      offerUndo(`Muted ${address}`, () => Promise.all([muteSender({ from: d.from, muted: false }), reopen({ ids: theirs })]));
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not mute it. Check your connection."); }
  }
  async function sameEntry(d: Draft, txId: Id<"transactions">) {
    await link({ id: d._id, transactionId: txId });
    toast("Linked to the entry you already had");
  }

  // keyboard: j/k move, space ticks, Enter opens, x dismisses
  const order = [...fresh, ...maybeAdded];
  const [cursor, setCursor] = useState<string | null>(null);
  const at = cursor ? order.find((i) => i.draft._id === cursor) : undefined;
  const [drawn, setDrawn] = useState(FIRST_ROWS);
  const end = useRef<HTMLDivElement>(null);
  const more = drawn < order.length;
  useEffect(() => {
    const el = end.current;
    if (!el || !more) return;
    // a screen or so before the end comes into view, so scrolling never meets a gap
    const io = new IntersectionObserver((seen) => { if (seen.some((e) => e.isIntersecting)) setDrawn((n) => n + MORE_ROWS); }, { rootMargin: "1200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [more, drawn]);
  const move = (step: number) => {
    if (!order.length) return;
    const idx = at ? order.indexOf(at) : -1;
    const next = Math.min(order.length - 1, Math.max(0, idx + step));
    // j past the last row drawn draws more
    if (next >= drawn - 1) setDrawn((n) => n + MORE_ROWS);
    setCursor(order[next].draft._id);
  };
  useShortcuts({
    j: () => move(1), k: () => move(-1),
    " ": () => { if (at?.ready) toggle(at); },
    Enter: () => { if (at) openEntry("new", { draft: at.draft._id }); },
    x: () => { if (at) void dismissOne(at.draft); },
  }, !entryOpen);

  const row = (i: Item) => (
    <ReviewRow key={i.draft._id} item={i} selected={isOn(i)} focused={cursor === i.draft._id}
      onToggle={() => toggle(i)} onOpen={() => openEntry("new", { draft: i.draft._id })} onFocus={() => setCursor(i.draft._id)}
      onDismiss={() => void dismissOne(i.draft)} onSame={i.matched ? () => void sameEntry(i.draft, i.matched!._id) : undefined}
      onMute={() => void mute(i.draft)} unknown={unknownSender(i.draft)} />
  );
  const importLabel = busy ? "Importing…" : selected.length > 1 && selected.length === shown.length ? `Import all ${selected.length}` : selected.length ? `Import ${selected.length}` : "Import";

  return (
    <>
      <PageHeader back="/" title="From Gmail" right={<Button variant="ghost" size="icon" aria-label="Gmail settings" onClick={() => nav("/settings/gmail")}><Settings className="size-5" /></Button>} />
      <Page className={cn(items.length ? "pb-40" : "pb-10")}>
        {gmail ? <StillReading gmail={gmail} onDetails={() => nav("/settings/gmail")} /> : null}
        {hints.map((s) => (
          <div key={s.accountId} className="mx-4 mt-4 flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm" role="status">
            <span className="min-w-0 flex-1"><span className="font-medium"><MethodName id={s.accountId} /></span> looks like {s.looks}.</span>
            <Button variant="outline" size="sm" onClick={() => nav(`/payment-methods/${s.accountId}/edit`, { state: { fill: true } })}>Fill in</Button>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Not now" title="Not now" onClick={() => hideHint(`${s.accountId}|${s.looks}`)}><X className="size-4" /></Button>
          </div>
        ))}
        {!items.length ? (
          <EmptyState title="Nothing from Gmail to import" hint="New money mail is checked every hour while you use the app. What it finds shows up here to pick from, and as faded rows on their days." action={<Button variant="outline" size="sm" onClick={() => nav("/settings/gmail")}><Mail className="size-4" />Gmail settings</Button>} />
        ) : (
          <>
            <div className="px-4 pt-4 text-sm">
              <div className="flex items-center gap-2">
                <div className="flex-1 font-medium">{plural(items.length, "entry", "entries")} found in your Gmail</div>
                {canTidy ? <Button variant="outline" size="sm" onClick={() => setTidy(true)}><Sparkles className="size-4" />{user?.ai ? "Tidy up with AI" : "Tidy"}</Button> : null}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">{items.some((i) => !i.matched) ? "Untick any you don’t want, then import the rest." : "Tick any you still want to import, or link them to the entries you have."} Tap a row to check or change it first.</div>
            </div>
            <div role="radiogroup" aria-label="Show" className="-mb-1.5 flex gap-2 overflow-x-auto px-4 pt-3 pb-1.5 [scrollbar-width:none]">
              {(["all", "credit", "debit", "transfer"] as const).filter((k) => k !== "transfer" || counts.transfer).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={show === k} disabled={k !== "all" && !counts[k]} onClick={() => setShow(k)}
                  className={cn("tap-target flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-3 text-sm transition-colors disabled:opacity-50",
                    show === k ? "border-primary bg-accent/40 text-foreground" : "text-muted-foreground hover:bg-accent/40 active:bg-accent")}>
                  {SHOW_LABEL[k]}<span className={cn("tabular text-xs", k === "credit" ? "text-income" : k === "debit" ? "text-expense" : "text-muted-foreground")}>{counts[k]}</span>
                </button>
              ))}
            </div>
            {/* "Select all" only covers new entries, so with none left it would just sit there disabled */}
            {selectable.length ? <label className="mt-3 flex cursor-pointer items-center gap-3 border-y bg-muted/40 px-4 py-2 text-sm md:mx-4 md:rounded-lg md:border">
              <Checkbox checked={allOn} disabled={!selectable.length} onCheckedChange={(v) => setAll(!!v)} aria-label="Select all" />
              <span className="flex-1">{allOn ? "All selected" : "Select all"}</span>
              <span className="tabular text-xs text-muted-foreground">{selected.length} of {shown.length} to import</span>
            </label> : <div className="mt-3" />}

            {fresh.length ? <Section title={`New · ${fresh.length}`}>{fresh.slice(0, drawn).map(row)}</Section> : null}
            {maybeAdded.length ? (
              <Section title={`Maybe already added · ${maybeAdded.length}`}>
                <div className="border-b px-4 py-2 text-xs text-muted-foreground">Each of these looks like an entry you typed in, so it starts unticked. Tick it to import it as a new entry anyway, or link it to the one you have.</div>
                {maybeAdded.slice(0, Math.max(0, drawn - fresh.length)).map(row)}
              </Section>
            ) : null}
            {more ? <div ref={end} className="px-4 py-6 text-center text-xs text-muted-foreground">Showing {drawn} of {order.length}…</div> : null}
          </>
        )}
      </Page>

      {items.length ? (
        <div className={cn(bar, "z-30 border-t bg-background md:safe-bottom", entryOpen && bar.startsWith("fixed") && "lg:right-[440px]")}>
          <div className="mx-auto max-w-3xl space-y-2 p-3">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{selected.length ? `${plural(selected.length, "entry", "entries")} to import` : "Nothing selected"}</span>
              <span className="tabular">
                {out ? <span className="text-expense">{fmt(out)} out</span> : null}
                {out && inn ? " · " : null}
                {inn ? <span className="text-income">{fmt(inn)} in</span> : null}
              </span>
            </div>
            {budgetHits.length ? (
              <div className="space-y-0.5 text-xs">
                {budgetHits.slice(0, 2).map((x, n) => {
                  const { name } = budgetLabel(x.item);
                  return (
                    <div key={`${x.item.budget._id}|${x.item.range.from}`} className="truncate">
                      {x.after < 0
                        ? <span className="text-expense">{x.item.remaining < 0 ? `${name}: ${overText({ spent: x.item.limit - x.after, limit: x.item.limit })} after import` : `Takes ${name} to ${overText({ spent: x.item.limit - x.after, limit: x.item.limit })}`}</span>
                        : <span className="text-muted-foreground">{name}: <span className="text-budget-left">{fmt(x.after)} left</span> after import</span>}
                      {n === 1 && budgetHits.length > 2 ? <span className="text-muted-foreground"> · and {budgetHits.length - 2} more</span> : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            <div className="flex gap-2">
              <Button className="h-11 flex-1 text-base" disabled={busy || !selected.length} onClick={() => void importItems(selected)}>{importLabel}</Button>
              <Button variant="outline" className="h-11 text-base" disabled={busy || !selected.length} onClick={() => void dismissSelected()}>Dismiss</Button>
            </div>
          </div>
        </div>
      ) : null}
      <TidySheet items={fresh} alike={alike} taken={taken} transactions={view.transactions} open={tidy} onOpenChange={setTidy} busy={busy}
        onImport={importItems} onDismiss={dismissGroup} onMute={mute} onLink={linkGroup} />
    </>
  );
}

type Status = NonNullable<FunctionReturnType<typeof api.gmail.status>>;

/**
 * While Gmail is still being read (back to a year, or the hourly check running now), a pulsing
 * dot and how far it has got: what is listed isn't all there will be, and more turns up on its own.
 */
function StillReading({ gmail, onDetails }: { gmail: Status; onDetails: () => void }) {
  if (!gmail.connected || gmail.status !== "ok") return null;
  const b = gmail.backfill?.state === "running" ? gmail.backfill : null;
  if (!b && !gmail.syncing) return null;
  const pct = b && b.total !== null ? Math.min(99, Math.floor(progressOf(b) * 100)) : null;
  return (
    <button type="button" onClick={onDetails} role="status"
      className="mx-4 mt-4 flex w-[calc(100%-2rem)] items-start gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-left text-sm active:bg-muted">
      <LiveDot className="mt-1.5" />
      <span className="min-w-0 flex-1">
        <span className="block font-medium tabular">{b ? `Still reading Gmail back to ${b.year}${pct !== null ? ` · ${pct}%` : "…"}` : "Checking Gmail for new mail…"}</span>
        <span className="block text-xs text-muted-foreground">{b ? "More entries show up here as it finds them. You can close the app meanwhile." : "Anything new shows up here in a moment."}</span>
      </span>
      {b ? <span className="mt-0.5 shrink-0 text-xs text-muted-foreground">Details</span> : null}
    </button>
  );
}

function ReviewRow({ item, selected, focused, onToggle, onOpen, onFocus, onDismiss, onSame, onMute, unknown }: {
  item: Item; selected: boolean; focused: boolean; onToggle: () => void; onOpen: () => void; onFocus: () => void; onDismiss: () => void; onSame?: () => void;
  onMute: () => void;
  /** Read by the AI from a sender not on the allowlist: it starts unticked, and says why. */
  unknown?: boolean;
}) {
  const { categoryLabel, fmt } = useApp();
  const { draft: d, ready, matched } = item;
  const p = d.proposal;
  // a running SIP takes it once it is saved: it goes to the SIPs page, not the daily list
  const sip = sipFor(sipsOf(useView()), p);
  const f = ready?.fields;
  const isTransfer = p.type === "transfer";
  const label = isTransfer ? "Transfer" : f?.categoryId ? categoryLabel(f) : "No category";
  const method = isTransfer ? (p.accountId && p.toAccountId ? <MethodRoute from={p.accountId} to={p.toAccountId} /> : null) : f ? <MethodName id={f.accountId} /> : null;
  const filled = ready?.filled ?? [];
  // who sent it: the main reason to trust a row, above all one read by AI
  const domain = senderAddress(d.from).split("@")[1] ?? "";
  const guess = (what: "method" | "category") => filled.includes(what) && "text-amber-700 dark:text-amber-400";
  return (
    <div className={cn("flex items-start gap-3 border-b px-4 py-2.5 text-sm last:border-b-0", focused && "bg-accent/40")} onPointerEnter={(e) => { if (e.pointerType === "mouse") onFocus(); }}>
      <Checkbox className="mt-1" checked={selected} disabled={!ready} onCheckedChange={onToggle} aria-label={`Import ${p.note || label}`} />
      <div role="button" tabIndex={0} className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 pointer-coarse:min-h-11" onClick={onOpen} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(); } }}>
        <div className="w-16 shrink-0 text-xs leading-tight text-muted-foreground">
          {/* an unticked row is in the secondary grey throughout (date, note, amount): faded to 60% its small text was under 4.5:1 */}
          <div className={selected ? "text-foreground" : undefined}>{dateLabel(p.date)}</div>
          <div className={cn("line-clamp-2", guess("category"))}>{label}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5"><span className={cn("truncate", !selected && "text-muted-foreground")}>{p.note || label}</span>{sip ? <Badge variant="secondary" className="shrink-0 px-1 py-0 text-[10px]" title={`Saves to ${sip.name}`}>SIP</Badge> : null}</div>
          <div className="truncate text-xs text-muted-foreground">
            {domain ? <span title={d.from}>{domain} · </span> : null}
            {method ? <span className={cn(guess("method"))}>{method}</span> : <span className="text-amber-700 dark:text-amber-400">Open it to pick both methods</span>}
            {p.description ? ` · ${p.description}` : ""}
          </div>
          {d.summary ? <div className="truncate text-xs text-muted-foreground" title={d.summary}>{d.summary}</div> : null}
          {filled.length ? <div className="text-[11px] text-amber-700 dark:text-amber-400">{filled.length === 2 ? "Method and category" : filled[0] === "method" ? "Method" : "Category"} filled in; tap to change</div> : null}
          {unknown ? <div className="mt-0.5 truncate text-xs text-muted-foreground" title={senderAddress(d.from)}>Sender not on your list, so unticked</div> : null}
          {matched ? <div className="mt-0.5 truncate text-xs text-muted-foreground">Looks like: {matched.note || categoryLabel(matched) || "an entry"} · {fmt(matched.amount)} · {dateLabel(matched.date)}</div> : null}
        </div>
        <div className="shrink-0 text-right">
          <EntryMoney type={p.type} amount={p.amount} className={selected ? undefined : "text-muted-foreground"} />
          {d.confidence !== "high" ? <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{d.confidence}</div> : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Dismiss" title="Dismiss (x)" onClick={onDismiss}><X className="size-4" /></Button>
        {onSame ? <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Same entry: link it" title="Same entry: link it" onClick={onSame}><Link2 className="size-4" /></Button> : null}
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Not money mail from this sender" title="Not money mail from this sender" onClick={onMute}><BellOff className="size-4" /></Button>
      </div>
    </div>
  );
}
