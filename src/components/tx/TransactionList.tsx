import { Fragment, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLocation } from "react-router";
import { useOpenEntry } from "@/lib/nav";
import { ArrowRight, Camera, Mail, Merge, Repeat, Star, Users } from "lucide-react";
import type { Doc } from "../../../convex/_generated/dataModel";
import { useApp } from "@/lib/app";
import { useView } from "@/lib/store";
import { kindsOf, sumKinds } from "../../../shared/ledger";
import { WEEKDAY_SHORT, parts, weekday } from "../../../shared/dates";
import { happenedAt } from "../../../shared/views";
import { EntryMoney, Money } from "@/components/shell/Money";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { useSettleIn } from "@/lib/useSettleIn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SwipeToDelete, useSwipedRow } from "@/components/shell/SwipeToDelete";
import { useConfirm } from "@/components/ConfirmDialog";
import { useUndoableDelete } from "@/lib/undo";
import { DeleteSeriesEntryDialog } from "./DeleteSeriesEntryDialog";
import { UpcomingRow, UpcomingSheet } from "./Upcoming";
import type { Occurrence } from "../../../shared/upcoming";
import { MethodName, MethodRoute } from "@/components/BankLogo";

export type Tx = Doc<"transactions">;
export type Draft = Doc<"drafts">;

/** Ids of the entries that have been bookmarked, for the star in each row. */
function useBookmarkedIds(): Set<string> {
  const { bookmarks } = useView();
  return useMemo(() => new Set(bookmarks.flatMap((b) => (b.transactionId ? [b.transactionId as string] : []))), [bookmarks]);
}

export function TransactionRow({ tx, onClick, onLongPress, selected, onSelect, showDate, bookmarked, active, className }: {
  tx: Tx; onClick?: () => void; onLongPress?: () => void; selected?: boolean; onSelect?: (v: boolean) => void; showDate?: boolean; bookmarked?: boolean; className?: string;
  /** This entry is open in the panel beside the list. */
  active?: boolean;
}) {
  // Holding a row down starts selection; the click that follows the release must not also open the entry.
  const press = useRef<{ timer: number; fired: boolean }>({ timer: 0, fired: false });
  const cancelPress = () => window.clearTimeout(press.current.timer);
  const pressProps = onLongPress ? {
    onPointerDown: () => { press.current.fired = false; cancelPress(); press.current.timer = window.setTimeout(() => { press.current.fired = true; navigator.vibrate?.(10); onLongPress(); }, 450); },
    onPointerUp: cancelPress, onPointerLeave: cancelPress, onPointerCancel: cancelPress, onPointerMove: cancelPress,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  } : {};
  const { categoryLabel, ledger, fmtSub } = useApp();
  const k = kindsOf(tx, ledger);
  const isTransfer = tx.type === "transfer";
  const kind = tx.type === "income" ? "income" : tx.type === "expense" ? "expense" : k.expense - (tx.feeAmount ?? 0) > 0 ? "expense" : "transfer";
  const label = isTransfer ? "Transfer" : categoryLabel(tx) || "—";
  const route = <MethodRoute from={tx.accountId} to={isTransfer ? tx.toAccountId : undefined} />;
  // a transfer without a note: from on the first line, to on the second, so a long "from" never hides where it went
  const title = tx.note || (isTransfer ? <MethodName id={tx.accountId} /> : label);
  const sub = isTransfer ? (tx.note ? route : <>→ <MethodName id={tx.toAccountId} /></>) : route;
  const amount = isTransfer ? tx.amount : tx.amount;
  return (
    <div className={cn("flex items-center gap-3 px-4 py-2.5 border-b last:border-b-0 text-sm", onClick && "cursor-pointer hover:bg-accent/40 active:bg-accent", onLongPress && "select-none [-webkit-touch-callout:none]", selected && "bg-primary/8", active && "bg-accent", className)}
      aria-current={active || undefined}
      role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onClick(); } } : undefined}
      onClick={() => { if (press.current.fired) { press.current.fired = false; return; } onClick?.(); }} {...pressProps}>
      {onSelect ? <Checkbox checked={!!selected} onCheckedChange={(v) => onSelect(!!v)} onClick={(e) => e.stopPropagation()} aria-label="Select this entry" /> : null}
      <div className="w-20 shrink-0 text-xs text-muted-foreground leading-tight line-clamp-2 wrap-anywhere">
        {showDate ? <div className="text-foreground">{tx.date.slice(5).replace("-", "/")}</div> : null}
        {label}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate flex items-center gap-1.5">
          {bookmarked ? <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" aria-label="Bookmarked" /> : null}
          <span className="truncate">{title}</span>
          {tx.installmentIndex ? <Badge variant="secondary" className="text-[10px] px-1 py-0">{tx.installmentIndex}/{tx.installmentCount}</Badge> : null}
          {tx.repeatId && !tx.installmentIndex ? <Repeat className="size-3 text-muted-foreground shrink-0" /> : null}
          {tx.photoIds.length ? <Camera className="size-3 text-muted-foreground shrink-0" /> : null}
          {tx.split ? <Users className="size-3 text-muted-foreground shrink-0" aria-label="Split on UnSplit" /> : null}
          {tx.merged ? <Merge className="size-3 text-muted-foreground shrink-0" aria-label="Merged" /> : null}
          {tx.type === "expense" && tx.amount < 0 ? <Badge variant="secondary" className="text-[10px] px-1 py-0">Refund</Badge> : null}
          {tx.type === "expense" && tx.sipId ? <Badge variant="secondary" className="text-[10px] px-1 py-0">SIP</Badge> : null}
        </div>
        <div className="text-xs text-muted-foreground truncate flex items-center gap-1">
          {sub ? <span className="truncate">{sub}</span> : null}
          {tx.tags.length ? <span className="truncate">{tx.tags.map((t) => `#${t}`).join(" ")}</span> : null}
        </div>
      </div>
      <div className="text-right shrink-0">
        {isTransfer ? <Money amount={amount} kind={kind} /> : <EntryMoney type={tx.type} amount={amount} />}
        {tx.subAmount && tx.subCurrency ? <div className="text-[11px] text-muted-foreground">{fmtSub(Math.abs(tx.subAmount), tx.subCurrency)}</div> : null}
        {isTransfer && tx.feeAmount ? <div className="text-[11px] text-expense">fee <Money amount={tx.feeAmount} kind="expense" /></div> : null}
      </div>
    </div>
  );
}

/** `totals: false` for a day with nothing saved yet (only drafts or upcoming rows): there is nothing to add up. */
export function DayHeader({ date, income, expense, totals = true, style, className }: { date: string; income: number; expense: number; totals?: boolean; style?: CSSProperties; className?: string }) {
  const { d, y, m } = parts(date);
  return (
    <div className={cn("flex items-center gap-2 px-4 py-1.5 bg-muted/40 border-b text-sm", className)} style={style}>
      <span className="text-xl font-semibold tabular w-8">{d}</span>
      <span className="text-[11px] text-muted-foreground">{String(m).padStart(2, "0")}/{y}</span>
      <span className="text-[10px] rounded bg-muted-foreground text-background px-1.5 py-0.5">{WEEKDAY_SHORT[weekday(date)]}</span>
      <span className="flex-1" />
      {totals ? (
        <>
          <Money amount={income} kind="income" label="Income" className="text-xs" />
          <Money amount={expense} kind="expense" label="Expenses" className="text-xs w-24 text-right" />
        </>
      ) : null}
    </div>
  );
}

/**
 * A draft read from Gmail, on its day in the ledger: the same shape of row, in grey, until it is
 * saved (grey rather than faded: at 55% its small text was under 4.5:1). Not swipeable (that would read as deleting an entry); dismissing happens in the form or on
 * the review page. While selecting it can be ticked, to link it to the entry it already is.
 */
export function DraftRow({ draft, onClick, selected, onSelect, className }: { draft: Draft; onClick?: () => void; selected?: boolean; onSelect?: (v: boolean) => void; className?: string }) {
  // not an entry yet: its note and amount are in the secondary grey (a ticked one shows as an entry would)
  const muted = !selected;
  const { categoryLabel, fmtSub } = useApp();
  const p = draft.proposal;
  const isTransfer = p.type === "transfer";
  const label = isTransfer ? "Transfer" : categoryLabel(p) || "—";
  const method = p.accountId ? <MethodRoute from={p.accountId} to={isTransfer ? p.toAccountId : undefined} /> : null;
  return (
    <div
      className={cn("flex items-center gap-3 px-4 py-2.5 border-b last:border-b-0 text-sm", onClick && "cursor-pointer hover:bg-accent/40 active:bg-accent", selected && "bg-primary/8", className)}
      role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined} aria-label={`Unsaved entry from Gmail: ${p.note || label}`}
      onClick={onClick} onKeyDown={onClick ? (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onClick(); } } : undefined}
    >
      {onSelect ? <Checkbox checked={!!selected} onCheckedChange={(v) => onSelect(!!v)} onClick={(e) => e.stopPropagation()} aria-label="Select this draft" /> : null}
      <div className="w-20 shrink-0 text-xs text-muted-foreground leading-tight line-clamp-2 wrap-anywhere">{label}</div>
      <div className="min-w-0 flex-1">
        <div className="truncate flex items-center gap-1.5">
          <Mail className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className={cn("truncate", muted && "text-muted-foreground")}>{p.note || label}</span>
          {p.type === "expense" && p.amount < 0 ? <Badge variant="secondary" className="text-[10px] px-1 py-0">Refund</Badge> : null}
        </div>
        <div className="text-xs text-muted-foreground truncate">
          Unsaved{method ? <> · {method}</> : null}{!p.accountId ? <span className="text-amber-700 dark:text-amber-400"> · Pick payment method</span> : null}
        </div>
      </div>
      <div className="text-right shrink-0">
        <EntryMoney type={p.type} amount={p.amount} className={muted ? "text-muted-foreground" : undefined} />
        {p.subAmount && p.subCurrency ? <div className="text-[11px] text-muted-foreground">{fmtSub(Math.abs(p.subAmount), p.subCurrency)}</div> : null}
      </div>
    </div>
  );
}

/** A row's key: a draft and the entry it becomes share one, so the row fades up in place instead of remounting. */
const rowKey = (t: Tx) => (t.source ? `g:${t.source.messageId}` : t._id);

/**
 * How many rows the list draws at first, and how many more each "Show more" adds. A year of a busy payment
 * method or category is thousands of rows, each with its own swipe wrapper: drawn at once, the screen takes
 * seconds to open on a phone.
 */
const PAGE = 300;

/** What a day lists, in order: entries and drafts by time, then the coming dates. */
type Row = { kind: "tx"; t: Tx; at: number } | { kind: "draft"; d: Draft; at: number } | { kind: "upcoming"; o: Occurrence; at: number };




/**
 * Entries grouped by day, with any drafts from Gmail and coming dates of repeats (`upcoming`) at the
 * end of their day, faded. Every entry row
 * slides left to uncover Delete (off while selecting), wherever the list is shown: the month, a
 * day, a search, a payment method, a category. Day totals count entries only.
 */
export function TransactionList({ txs, drafts, upcoming, selectable, selected, onToggle, onLongPress, emptyText = "No transactions", className, settleKey }: {
  txs: Tx[]; drafts?: Draft[]; upcoming?: Occurrence[]; selectable?: boolean; selected?: Set<string>; onToggle?: (id: string, v: boolean) => void; onLongPress?: (id: string) => void;
  emptyText?: string; className?: string;
  /** The rows on screen rise into place, a beat apart, each time this changes (the month on Transactions). */
  settleKey?: string;
}) {
  const undoable = useUndoableDelete();
  const confirm = useConfirm();
  /** The row swiped open, and an entry of a series waiting on "only this one / this and future". */
  const swipe = useSwipedRow();
  const [series, setSeries] = useState<Tx | null>(null);
  const [occ, setOcc] = useState<Occurrence | null>(null);
  // Deletes like the editor does: at once with Undo in the toast, or asking first for an entry in a series.
  const remove = (t: Tx) => {
    if (t.repeatId) setSeries(t);
    else void confirm({ title: "Delete this entry?", description: "You can undo this for a few seconds afterwards." })
      .then((ok) => (ok ? undoable.entry(t._id) : undefined)).finally(swipe.close);
  };
  const openEntry = useOpenEntry();
  // From the path (/t/:id, /search/t/:id): a list in a parent route does not get its child route's params.
  const openId = useLocation().pathname.match(/\/t\/([^/]+)$/)?.[1];
  const { ledger } = useApp();
  const bookmarked = useBookmarkedIds();
  // One list per day with entries and drafts sorted together by time (then the coming dates), so a
  // draft and the entry it becomes are the same keyed row in the same list: React keeps the node and
  // the fade runs, instead of unmounting the draft and mounting the entry.
  const groups = useMemo(() => {
    const map = new Map<string, { txs: Tx[]; rows: Row[] }>();
    const day = (date: string) => {
      let g = map.get(date);
      if (!g) { g = { txs: [], rows: [] }; map.set(date, g); }
      return g;
    };
    for (const t of txs) { const g = day(t.date); g.txs.push(t); g.rows.push({ kind: "tx", t, at: happenedAt(t.date, t.time, t._creationTime) }); }
    for (const d of drafts ?? []) day(d.proposal.date).rows.push({ kind: "draft", d, at: happenedAt(d.proposal.date, d.proposal.time, d.receivedAt) });
    for (const g of map.values()) g.rows.sort((a, b) => b.at - a.at);
    for (const o of upcoming ?? []) day(o.date).rows.push({ kind: "upcoming", o, at: 0 });
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [txs, drafts, upcoming]);
  // Whole days up to the limit, so every day drawn has all its rows and its totals are right.
  const [limit, setLimit] = useState(PAGE);
  const { days, left } = useMemo(() => {
    let rows = 0, i = 0;
    while (i < groups.length && rows < limit) rows += groups[i++][1].rows.length;
    return { days: groups.slice(0, i), left: groups.slice(i).reduce((n, g) => n + g[1].rows.length, 0) };
  }, [groups, limit]);
  const listRef = useRef<HTMLDivElement>(null);
  useSettleIn(listRef, ":scope > *", settleKey);
  if (!txs.length && !drafts?.length && !upcoming?.length) return <div className="py-12 text-center text-sm text-muted-foreground">{emptyText}</div>;
  return (
    <div ref={listRef} className={className}>
      {days.map(([date, { txs: list, rows }]) => {
        const k = sumKinds(list, ledger);
        return (
          <Fragment key={date}>
            <DayHeader date={date} income={k.income} expense={k.expense} totals={list.length > 0} />
            {rows.map((r) => r.kind === "tx" ? (
              <div key={rowKey(r.t)}>
                <SwipeToDelete className="border-b last:border-b-0" disabled={selectable} {...swipe.row(r.t._id)} onDelete={() => remove(r.t)}>
                  <TransactionRow
                    tx={r.t}
                    onClick={selectable ? () => onToggle?.(r.t._id, !selected?.has(r.t._id)) : () => openEntry(r.t._id)}
                    active={r.t._id === openId}
                    onLongPress={!selectable && onLongPress ? () => onLongPress(r.t._id) : undefined}
                    selected={selected?.has(r.t._id)}
                    bookmarked={bookmarked.has(r.t._id)}
                    onSelect={selectable ? (v) => onToggle?.(r.t._id, v) : undefined}
                    className="border-b-0"
                  />
                </SwipeToDelete>
              </div>
            ) : r.kind === "draft" ? (
              // a ticked draft shows as an entry would, so it reads as picked rather than greyed out
              <div key={`g:${r.d.messageId}`}>
                <DraftRow draft={r.d} onClick={selectable ? () => onToggle?.(r.d._id, !selected?.has(r.d._id)) : () => openEntry("new", { draft: r.d._id })}
                  selected={selected?.has(r.d._id)} onSelect={selectable ? (v) => onToggle?.(r.d._id, v) : undefined} />
              </div>
            ) : (
              <div key={`r:${r.o.repeat._id}:${r.o.date}`}>
                <UpcomingRow occ={r.o} muted onClick={selectable ? undefined : () => setOcc(r.o)} />
              </div>
            ))}
          </Fragment>
        );
      })}
      {left ? <div className="p-4 text-center"><Button variant="outline" onClick={() => setLimit(limit + PAGE)}>Show more ({left} left)</Button></div> : null}
      <DeleteSeriesEntryDialog open={!!series} onOpenChange={(o) => { if (!o) { setSeries(null); swipe.close(); } }}
        onPick={(scope) => { if (series) void undoable.entry(series._id, scope); }} />
      <UpcomingSheet occ={occ} onOpenChange={(o) => { if (!o) setOcc(null); }} />
    </div>
  );
}

export function TransferArrow() {
  return <ArrowRight className="size-3 inline" />;
}
