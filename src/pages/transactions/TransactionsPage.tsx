import { useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { Search, Star, SlidersHorizontal, StickyNote, Download, X, CheckSquare, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { useView } from "@/lib/store";
import { budgetStatus, draftsRange, notesRange, txCarryBefore, txCsvRows, txListRange } from "../../../shared/views";
import { upcomingOccurrences } from "../../../shared/upcoming";
import { budgetPace } from "../../../shared/budgetPace";
import { isSip, sipDrafts } from "../../../shared/sips";
import { toggleCategory } from "../../../shared/catFilter";
import { useToday } from "@/lib/today";
import { useApp } from "@/lib/app";
import { primeKeyboard } from "@/lib/keyboard";
import { useShortcuts, useSwipe } from "@/lib/shortcuts";
import { useOpenEntry } from "@/lib/nav";
import { useMonthParam, useMonthsWithData, usePeriodNeighbours } from "@/lib/period-hooks";
import { monthLabel, dateLabel } from "@/lib/format";
import { addDays, parts, todayISO, weekday, MONTH_SHORT } from "../../../shared/dates";
import { formatNumber } from "../../../shared/money";
import { monthKey, monthKeyForDate, monthRange, parseMonthKey, weekRange, weeksInRange, yearRange } from "../../../shared/period";
import { kindsOf, sumKinds } from "../../../shared/ledger";
import { PageHeader, Page } from "@/components/shell/PageHeader";
import { MonthNav } from "@/components/shell/MonthNav";
import { Money, SummaryBar } from "@/components/shell/Money";
import { Fab, SegmentedTabs } from "@/components/shell/misc";
import { TransactionList, type Tx } from "@/components/tx/TransactionList";
import { BulkBar } from "@/components/tx/BulkActions";
import { useBulkSelect } from "@/components/tx/useBulkSelect";
import { BottomSheet } from "@/components/shell/BottomSheet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { BudgetBar } from "@/components/BudgetBars";
import { RecapNudge } from "@/pages/recap/RecapNudge";
import { GmailNudge } from "@/pages/transactions/GmailNudge";
import { SipNudge } from "@/pages/transactions/SipNudge";
import { QuickAddSheet } from "@/components/tx/QuickAdd";
import { cn } from "@/lib/utils";
import { kindLabel } from "../../../shared/defaults";
import { MethodLogo } from "@/components/BankLogo";

type View = "daily" | "calendar" | "weekly" | "monthly" | "summary";

const SWIPE_HINT_KEY = "unmoney.swipeHintSeen";
/**
 * Once: a left swipe on an entry opens its Delete rather than the next month, so say where that
 * swipe still works. Kept per device (cleared with the rest on sign-out).
 */
function swipeHintOnce() {
  try {
    if (localStorage.getItem(SWIPE_HINT_KEY)) return;
    localStorage.setItem(SWIPE_HINT_KEY, "1");
  } catch {
    return;
  }
  toast("Swiping left on an entry shows Delete. For the next month, swipe on a date row or tap the › arrow.", { duration: 6000 });
}

export default function TransactionsPage() {
  const nav = useNavigate();
  const { settings, ledger } = useApp();
  const { month, range, setMonth: putMonth } = useMonthParam();
  // A month reached with the arrow keys just shows: keys repeat, and the rows' rise is for a tap or a swipe.
  const [keyed, setKeyed] = useState<string | null>(null);
  const setMonth = (m: Parameters<typeof putMonth>[0]) => { setKeyed(null); putMonth(m); };
  const byKey = (m: Parameters<typeof putMonth>[0] | null | undefined) => { if (m) { setKeyed(m); putMonth(m); } };
  const monthsWithData = useMonthsWithData("transactions");
  const openEntry = useOpenEntry();
  const entryOpen = useLocation().pathname.startsWith("/t/");
  const thisMonth = monthKeyForDate(todayISO(), settings.monthStartDay);
  const goToday = () => setMonth(thisMonth);
  // Only months with an entry (and the current one) can be shown: the arrows, shortcuts and swipes skip the rest.
  const nb = usePeriodNeighbours("monthly", month, monthsWithData.dates);
  const reachable = (m: string) => m === thisMonth || monthsWithData.months.has(m);
  const prev = () => { if (nb.prev) setMonth(nb.prev); };
  const next = () => { if (nb.next) setMonth(nb.next); };
  // not while an entry is open beside the list: they would replace it and lose unsaved edits
  useShortcuts({ n: () => openEntry("new", { date: addDate() }), q: () => setQuickOpen(true), "/": () => nav("/search"), ArrowLeft: () => byKey(nb.prev), ArrowRight: () => byKey(nb.next), t: goToday }, !entryOpen);
  const [sp, setSp] = useSearchParams();
  const view = (sp.get("view") as View) || settings.startScreen;
  const setView = (v: View) => { const n = new URLSearchParams(sp); n.set("view", v); setSp(n, { replace: true }); };
  const [filterOpen, setFilterOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  // a fresh sheet on every open, so it starts from the filter in the URL (not ticks a Clear removed)
  const [filterKey, setFilterKey] = useState(0);
  const bulk = useBulkSelect();
  const swipe = useSwipe(next, prev, !bulk.active, swipeHintOnce);

  const snap = useView();
  // payments filed under a SIP live on the SIPs page, not here (a line under the summary says how much)
  const raw = useMemo(() => txListRange(snap, range.from, range.to).filter((t) => !isSip(t)), [snap, range.from, range.to]);
  const carry = useMemo(() => (settings.carryOver ? txCarryBefore(snap, range.from) : 0), [snap, settings.carryOver, range.from]);

  const filterAcc = useMemo(() => new Set((sp.get("acc") ?? "").split(",").filter(Boolean)), [sp]);
  const filterCat = useMemo(() => new Set((sp.get("cat") ?? "").split(",").filter(Boolean)), [sp]);
  const filterType = sp.get("ftype") as "income" | "expense" | null;
  const filtered = filterAcc.size > 0 || filterCat.size > 0 || !!filterType;

  const txs = useMemo(() => {
    const list = raw ?? [];
    if (!filtered) return list;
    return list.filter((t) => {
      if (t.type === "transfer" && !kindsOf(t, ledger).expense) return false;
      if (filterType && t.type !== filterType) return false;
      if (filterAcc.size && !filterAcc.has(t.accountId)) return false;
      if (filterCat.size && !(t.categoryId && filterCat.has(t.categoryId)) && !(t.subcategoryId && filterCat.has(t.subcategoryId))) return false;
      return true;
    });
  }, [raw, filtered, filterType, filterAcc, filterCat, ledger]);

  // Transfers never show in a filtered list; when only payment methods are filtered, say how many touch them.
  const hiddenTransfers = useMemo(() => (filterAcc.size && !filterType && !filterCat.size
    ? (raw ?? []).filter((t) => t.type === "transfer" && !kindsOf(t, ledger).expense && (filterAcc.has(t.accountId) || (!!t.toAccountId && filterAcc.has(t.toAccountId)))).length
    : 0), [raw, filterAcc, filterType, filterCat, ledger]);

  // drafts from Gmail sit on their days as grey rows, never in the sums; a filtered list hides them
  // and so do drafts a SIP will take once saved
  const drafts = useMemo(() => {
    if (filtered) return [];
    const toSips = sipDrafts(snap);
    return draftsRange(snap, range.from, range.to).filter((d) => !toSips.has(d._id));
  }, [snap, filtered, range.from, range.to]);
  // and so do the coming dates of repeats (bills, salary), until they are added
  const today = useToday();
  const upcoming = useMemo(() => (filtered ? [] : upcomingOccurrences(snap, range.from, range.to, today)), [snap, filtered, range.from, range.to, today]);
  const totals = useMemo(() => sumKinds(txs, ledger), [txs, ledger]);
  const total = totals.income - totals.expense + (settings.carryOver ? carry : 0);

  const clearFilter = () => { const n = new URLSearchParams(sp); n.delete("acc"); n.delete("cat"); n.delete("ftype"); setSp(n, { replace: true }); };
  const addDate = () => { const t = todayISO(); return t >= range.from && t <= range.to ? t : range.from; };

  return (
    <>
      <PageHeader
        title="Transactions"
        left={<Button variant="ghost" size="icon" aria-label="Search" title="Search (/)" onClick={() => nav("/search")}><Search className="size-5" /></Button>}
        right={
          <>
            {view === "daily" ? <Button variant="ghost" size="icon" aria-label="Select entries" className={cn(bulk.active && "text-primary")} onClick={() => (bulk.active ? bulk.exit() : bulk.start())}><CheckSquare className="size-5" /></Button> : null}
            <Button variant="ghost" size="icon" aria-label="Bookmarks" onClick={() => nav("/bookmarks")}><Star className="size-5" /></Button>
            <Button variant="ghost" size="icon" aria-label="Filter" className={cn(filtered && "text-primary")} onClick={() => { setFilterKey((k) => k + 1); setFilterOpen(true); }}><SlidersHorizontal className="size-5" /></Button>
          </>
        }
        sub={
          <div className="mx-auto max-w-3xl">
            <MonthNav label={monthLabel(month)} onPrev={nb.prev ? prev : undefined} onNext={nb.next ? next : undefined} month={month} onPick={setMonth} withData={monthsWithData.months} spent={monthsWithData.spent} />
            <SegmentedTabs value={view} onChange={setView} items={[
              { value: "daily", label: "Daily" }, { value: "calendar", label: "Calendar" }, { value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }, { value: "summary", label: "Summary" },
            ]} />
            {view !== "monthly" ? <SummaryBar income={totals.income} expense={totals.expense} total={total} totalLabel={settings.carryOver ? "Total (carried)" : "Total"} /> : null}
            {filtered ? (
              <div className="flex items-center gap-2 px-4 py-1.5 text-xs bg-muted/50 border-b">
                <span className="text-muted-foreground">Filtered{filterType ? ` · ${filterType}` : ""}{filterAcc.size ? ` · ${filterAcc.size} payment method${filterAcc.size === 1 ? "" : "s"}` : ""}{filterCat.size ? ` · ${filterCat.size} categories` : ""}{hiddenTransfers ? ` · ${hiddenTransfers} transfer${hiddenTransfers === 1 ? "" : "s"} hidden` : ""}</span>
                <button type="button" className="tap-target ml-auto flex items-center gap-1 underline-offset-4 hover:underline" onClick={clearFilter}><X className="size-3" />Clear</button>
              </div>
            ) : null}
          </div>
        }
      />
      {/* swipe sideways to change month, like Money Manager */}
      <div {...swipe} className="min-h-[70svh]">
      <Page className={cn(bulk.active && view === "daily" && "pb-40")}>
        {/* first week of the month: last month's recap, under the summary bar */}
        <RecapNudge month={month} />
        <GmailNudge from={range.from} to={range.to} />
        <SipNudge from={range.from} to={range.to} />
        {raw === undefined ? <div className="p-8 text-center text-sm text-muted-foreground">Loading…</div> : null}
        {raw && view === "daily" ? <TransactionList txs={txs} drafts={drafts} upcoming={upcoming} selectable={bulk.active} selected={bulk.selected} onToggle={bulk.toggle} onLongPress={bulk.start} settleKey={month === keyed ? undefined : month} emptyText="No transactions this month. Tap + to add one." /> : null}
        {raw && view === "calendar" ? <CalendarView txs={txs} range={range} /> : null}
        {raw && view === "weekly" ? <WeeklyView txs={txs} range={range} /> : null}
        {view === "monthly" ? <MonthlyView month={month} reachable={reachable} onPick={(m) => { setMonth(m); setView("daily"); }} /> : null}
        {raw && view === "summary" ? <SummaryView txs={txs} month={month} range={range} /> : null}
      </Page>
      </div>
      {view === "calendar" ? <Fab label="Notes" icon={<StickyNote className="size-5" />} className="bottom-[calc(var(--tabbar-h)+6rem)] md:bottom-28 size-12 bg-card text-foreground border hover:bg-accent" onClick={() => nav(`/notes?month=${month}`)} /> : null}
      {/* beside an open entry (wide screens) the + would sit on the panel */}
      {(bulk.active && view === "daily") || entryOpen ? null : <Fab title="New entry (N) · hold for quick add (Q)" onHold={() => setQuickOpen(true)} onClick={(e) => { primeKeyboard(e.currentTarget); openEntry("new", { date: addDate() }); }} />}
      <QuickAddSheet open={quickOpen} onOpenChange={setQuickOpen} onNew={() => openEntry("new", { date: addDate() })} />
      {view === "daily" ? <BulkBar bulk={bulk} txs={txs} drafts={drafts} /> : null}
      <FilterSheet key={filterKey} open={filterOpen} onOpenChange={setFilterOpen} txs={raw ?? []} />
    </>
  );
}

function CalendarView({ txs, range }: { txs: Tx[]; range: { from: string; to: string } }) {
  const nav = useNavigate();
  const openEntry = useOpenEntry();
  const { settings, ledger } = useApp();
  const snap = useView();
  const notes = useMemo(() => notesRange(snap, range.from, range.to), [snap, range.from, range.to]);
  // the day sheet belongs to the screen it was opened on: opening an entry (beside the list on a
  // wide screen, where this screen stays mounted) closes it
  const { pathname } = useLocation();
  const [opened, setOpened] = useState<{ day: string; at: string } | null>(null);
  const day = opened?.at === pathname ? opened.day : null;
  const setDay = (d: string | null) => setOpened(d ? { day: d, at: pathname } : null);
  const byDay = useMemo(() => {
    const m = new Map<string, { income: number; expense: number; list: Tx[] }>();
    for (const t of txs) {
      const d = m.get(t.date) ?? { income: 0, expense: 0, list: [] };
      const k = kindsOf(t, ledger);
      d.income += k.income; d.expense += k.expense; d.list.push(t);
      m.set(t.date, d);
    }
    return m;
  }, [txs, ledger]);
  const noteByDay = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const n of notes) m.set(n.date, [...(m.get(n.date) ?? []), n.color]);
    return m;
  }, [notes]);
  const start = weekRange(range.from, settings.weekStartDay).from;
  const end = weekRange(range.to, settings.weekStartDay).to;
  const days: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  const today = todayISO();
  const labels = [0, 1, 2, 3, 4, 5, 6].map((i) => (settings.weekStartDay + i) % 7);
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  // amounts without the symbol, keeping the sign (a refund day is negative)
  const { settings: st } = useApp();
  // a phone-width cell holds about 6 characters: past that, "987.7M" rather than a cut-off "987,6…" (the day opens with the full amounts)
  const short = (n: number) => { const s = formatNumber(n, st.decimals); return s.length <= 6 ? s : COMPACT.format(n / 10 ** st.decimals); };
  return (
    <>
      <div className="grid grid-cols-7 text-center text-[11px] text-muted-foreground border-b">
        {labels.map((w) => <div key={w} className={cn("py-1", w === 0 && "text-expense", w === 6 && "text-income")}>{names[w]}</div>)}
      </div>
      <div className="grid grid-cols-7 border-l">
        {days.map((d) => {
          const inMonth = d >= range.from && d <= range.to;
          const data = byDay.get(d);
          const w = weekday(d);
          const dots = noteByDay.get(d);
          return (
            <button
              key={d}
              type="button"
              onClick={() => inMonth && setDay(d)}
              className={cn("min-h-[4.6rem] border-r border-b p-1 text-left flex flex-col text-[10px] leading-tight", !inMonth && "bg-muted/40 text-muted-foreground", d === today && "bg-primary/6")}
            >
              <span className={cn("text-xs", w === 0 && "text-expense", w === 6 && "text-income", d === today && "font-semibold")}>{parts(d).d === 1 || d === range.from ? `${String(parts(d).m).padStart(2, "0")}/${String(parts(d).d).padStart(2, "0")}` : parts(d).d}</span>
              {dots?.length ? <span className="flex gap-0.5 mt-0.5">{dots.slice(0, 4).map((c, i) => <span key={i} className="size-1.5 rounded-full" style={{ background: c }} />)}</span> : null}
              <span className="flex-1" />
              {data?.income ? <span className="text-income tabular truncate">{short(data.income)}</span> : null}
              {data?.expense ? <span className="text-expense tabular truncate">{short(data.expense)}</span> : null}
            </button>
          );
        })}
      </div>
      <BottomSheet open={!!day} onOpenChange={(o) => !o && setDay(null)} title={day ? dateLabel(day, { weekday: true, year: true }) : ""}>
        {day ? (
          <>
            <TransactionList txs={byDay.get(day)?.list ?? []} emptyText="Nothing on this day" />
            <div className="flex gap-2 px-2 pt-3">
              <Button className="flex-1" onClick={(e) => { primeKeyboard(e.currentTarget); openEntry("new", { date: day }); }}>Add entry</Button>
              <Button variant="outline" className="flex-1" onClick={() => nav(`/notes?date=${day}&month=${monthKeyForDate(day, settings.monthStartDay)}`)}>Add note</Button>
            </div>
          </>
        ) : null}
      </BottomSheet>
    </>
  );
}

// One grid for the whole table: each row is a subgrid, so headers, rows and the total share column widths. Amounts sit right-aligned.
// scrolls on its own when the amounts are wider than a phone, instead of pushing the page sideways
const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const PERIOD_TABLE = "grid grid-cols-[1fr_auto_auto_auto] gap-x-4 overflow-x-auto";
const PERIOD_ROW = "col-span-4 grid grid-cols-subgrid items-center [&>:not(:first-child)]:text-right";

function WeeklyView({ txs, range }: { txs: Tx[]; range: { from: string; to: string } }) {
  const { settings, ledger } = useApp();
  const [open, setOpen] = useState<{ from: string; to: string } | null>(null);
  const weeks = weeksInRange(range, settings.weekStartDay);
  const rows = weeks.map((w) => {
    const list = txs.filter((t) => t.date >= w.from && t.date <= w.to);
    const k = sumKinds(list, ledger);
    return { ...w, list, ...k };
  });
  const tot = sumKinds(txs, ledger);
  return (
    <div>
      <div className={PERIOD_TABLE}>
      <div className={cn(PERIOD_ROW, "px-4 py-1.5 text-[11px] text-muted-foreground border-b")}><span>Week</span><span>Income</span><span>Expenses</span><span>Total</span></div>
      {rows.map((r) => (
        <button key={r.from} type="button" onClick={() => setOpen(r)} className={cn(PERIOD_ROW, "px-4 py-3 border-b text-sm w-full text-left hover:bg-accent/40 active:bg-accent pointer-coarse:min-h-11")}>
          <span className="text-xs">{dateLabel(r.from)} – {dateLabel(r.to)}</span>
          <Money amount={r.income} kind="income" className="text-xs" />
          <Money amount={r.expense} kind="expense" className="text-xs" />
          <Money amount={r.income - r.expense} className="text-xs" />
        </button>
      ))}
      <div className={cn(PERIOD_ROW, "px-4 py-3 text-sm font-medium")}><span>Total</span><Money amount={tot.income} kind="income" className="text-xs" /><Money amount={tot.expense} kind="expense" className="text-xs" /><Money amount={tot.income - tot.expense} className="text-xs" /></div>
      </div>
      <BottomSheet open={!!open} onOpenChange={(o) => !o && setOpen(null)} title={open ? `${dateLabel(open.from)} – ${dateLabel(open.to)}` : ""}>
        {open ? <TransactionList txs={txs.filter((t) => t.date >= open.from && t.date <= open.to)} /> : null}
      </BottomSheet>
    </div>
  );
}

function MonthlyView({ month, reachable, onPick }: { month: string; reachable: (m: string) => boolean; onPick: (m: string) => void }) {
  const { settings, ledger } = useApp();
  const { y } = parseMonthKey(month);
  const yr = yearRange(y, settings.monthStartDay);
  const snap = useView();
  const txs = useMemo(() => txListRange(snap, yr.from, yr.to), [snap, yr.from, yr.to]);
  const rows = Array.from({ length: 12 }, (_, i) => {
    const key = monthKey(y, i + 1);
    const r = monthRange(key, settings.monthStartDay);
    const k = sumKinds(txs.filter((t) => t.date >= r.from && t.date <= r.to), ledger);
    return { key, label: MONTH_SHORT[i], ...k };
  });
  const tot = sumKinds(txs, ledger);
  return (
    <div className={PERIOD_TABLE}>
      <div className={cn(PERIOD_ROW, "px-4 py-1.5 text-[11px] text-muted-foreground border-b")}><span>{y}</span><span>Income</span><span>Expenses</span><span>Total</span></div>
      {rows.map((r) => (
        <button key={r.key} type="button" disabled={!reachable(r.key)} title={reachable(r.key) ? undefined : "Nothing this month"} onClick={() => onPick(r.key)} className={cn(PERIOD_ROW, "px-4 py-3 border-b text-sm w-full text-left hover:bg-accent/40 active:bg-accent disabled:pointer-events-none disabled:opacity-40 pointer-coarse:min-h-11", r.key === month && "bg-accent/30")}>
          <span>{r.label}</span>
          <Money amount={r.income} kind="income" className="text-xs" />
          <Money amount={r.expense} kind="expense" className="text-xs" />
          <Money amount={r.income - r.expense} className="text-xs" />
        </button>
      ))}
      <div className={cn(PERIOD_ROW, "px-4 py-3 text-sm font-medium")}><span>Total</span><Money amount={tot.income} kind="income" className="text-xs" /><Money amount={tot.expense} kind="expense" className="text-xs" /><Money amount={tot.income - tot.expense} className="text-xs" /></div>
    </div>
  );
}

function SummaryView({ txs, month, range }: { txs: Tx[]; month: string; range: { from: string; to: string } }) {
  const nav = useNavigate();
  const snap = useView();
  const { ledger, accountById, categoryById } = useApp();
  const status = useMemo(() => budgetStatus(snap, "monthly", month), [snap, month]);
  const today = useToday();
  const paces = useMemo(() => (status ? budgetPace(snap, "monthly", status, today) : null), [snap, status, today]);
  const byGroup = useMemo(() => {
    const exp = new Map<string, number>();
    const tr = new Map<string, number>();
    for (const t of txs) {
      const k = kindsOf(t, ledger);
      const g = accountById.get(t.accountId)?.kind ?? "other";
      if (k.expense) exp.set(g, (exp.get(g) ?? 0) + k.expense);
      if (k.transfer) tr.set(g, (tr.get(g) ?? 0) + k.transfer);
    }
    const name = kindLabel;
    return {
      expenses: [...exp.entries()].map(([g, a]) => ({ name: name(g), amount: a })).sort((a, b) => b.amount - a.amount),
      transfers: [...tr.entries()].map(([g, a]) => ({ name: name(g), amount: a })).sort((a, b) => b.amount - a.amount),
    };
  }, [txs, ledger, accountById]);

  async function exportMonth() {
    try {
      const { downloadText, toCSV } = await import("@/lib/csv");
      const csv = toCSV(txCsvRows(snap, range.from, range.to));
      downloadText(`UnMoney-${month}.csv`, csv, "text/csv");
    } catch { toast.error("Export failed"); }
  }

  return (
    <div className="pb-8">
      <div className="flex items-center justify-between px-4 py-3">
        <div>
          <div className="text-xs text-muted-foreground">Budget remaining</div>
          <div className="text-xl font-semibold tabular">{status?.total ? <Money amount={status.total.remaining} kind={status.total.remaining < 0 ? "expense" : "plain"} /> : "—"}</div>
        </div>
        <Button variant="outline" size="sm" onClick={() => nav("/budget/settings")}>Budget settings ›</Button>
      </div>
      {status?.total ? <div className="border-y bg-card"><BudgetBar item={status.total} label="Monthly" elapsed={status.elapsed} pace={paces?.get(status.total.budget._id)} onClick={() => nav("/budget")} /></div> : null}
      {status?.perCategory.length ? (
        <div className="border-y bg-card mt-2">
          {status.perCategory.map((it, i) => <BudgetBar key={it.budget._id} index={i + 1} item={it} label={categoryById.get(it.budget.categoryId!)?.name ?? ""} elapsed={status.elapsed} pace={paces?.get(it.budget._id)} onClick={() => nav("/budget")} />)}
        </div>
      ) : !status?.total ? <div className="px-4 text-xs text-muted-foreground">No budgets yet.</div> : null}

      <div className="px-4 pt-5 pb-1 text-xs uppercase tracking-wide text-muted-foreground">Expenses by payment method type</div>
      <div className="border-y bg-card">
        {byGroup.expenses.length ? byGroup.expenses.map((r) => <div key={r.name} className="flex justify-between px-4 py-2.5 border-b last:border-b-0 text-sm"><span>{r.name}</span><Money amount={r.amount} kind="expense" /></div>) : <div className="px-4 py-3 text-sm text-muted-foreground">None</div>}
      </div>
      <div className="px-4 pt-5 pb-1 text-xs uppercase tracking-wide text-muted-foreground">Transfers by payment method type</div>
      <div className="border-y bg-card">
        {byGroup.transfers.length ? byGroup.transfers.map((r) => <div key={r.name} className="flex justify-between px-4 py-2.5 border-b last:border-b-0 text-sm"><span>{r.name}</span><Money amount={r.amount} kind="transfer" /></div>) : <div className="px-4 py-3 text-sm text-muted-foreground">None</div>}
      </div>
      <div className="p-4"><Button variant="outline" className="w-full" onClick={exportMonth}><Download className="size-4" />Export this month to CSV</Button></div>
    </div>
  );
}

function FilterSheet({ open, onOpenChange, txs }: { open: boolean; onOpenChange: (o: boolean) => void; txs: Tx[] }) {
  const { accountGroups, archivedAccounts, categories, ledger, settings } = useApp();
  // Archived methods can still be filtered on, to look back at their entries.
  const sections = archivedAccounts.length ? [...accountGroups, { id: "archived", name: "Archived", accounts: archivedAccounts }] : accountGroups;
  const [sp, setSp] = useSearchParams();
  const [tab, setTab] = useState<"income" | "expense" | "account">("expense");
  const [acc, setAcc] = useState<Set<string>>(() => new Set((sp.get("acc") ?? "").split(",").filter(Boolean)));
  const [cat, setCat] = useState<Set<string>>(() => new Set((sp.get("cat") ?? "").split(",").filter(Boolean)));
  // a category with a subcategory ticked on its own opens showing it
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(categories.flatMap((c) => (c.parentId && cat.has(c._id) ? [c.parentId] : []))));
  const totals = useMemo(() => {
    const byCat = new Map<string, number>();
    const byAcc = new Map<string, { income: number; expense: number }>();
    for (const t of txs) {
      const k = kindsOf(t, ledger);
      for (const id of [t.categoryId, t.subcategoryId]) if (id) byCat.set(id, (byCat.get(id) ?? 0) + k.income + k.expense);
      const a = byAcc.get(t.accountId) ?? { income: 0, expense: 0 };
      a.income += k.income; a.expense += k.expense; byAcc.set(t.accountId, a);
    }
    return { byCat, byAcc };
  }, [txs, ledger]);
  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); setter(n); };
  const apply = () => {
    const n = new URLSearchParams(sp);
    if (acc.size) n.set("acc", [...acc].join(",")); else n.delete("acc");
    if (cat.size) n.set("cat", [...cat].join(",")); else n.delete("cat");
    const hasInc = [...cat].some((id) => categories.find((c) => c._id === id)?.type === "income");
    const hasExp = [...cat].some((id) => categories.find((c) => c._id === id)?.type === "expense");
    if (hasInc && !hasExp) n.set("ftype", "income"); else if (hasExp && !hasInc) n.set("ftype", "expense"); else n.delete("ftype");
    setSp(n, { replace: true });
    onOpenChange(false);
  };
  const live = categories.filter((c) => !c.deletedAt);
  const cats = live.filter((c) => c.type === tab && !c.parentId);
  const subsOf = (id: string) => (settings.subcategoryEnabled ? live.filter((c) => c.parentId === id) : []);
  const anySubs = cats.some((c) => subsOf(c._id).length);
  const ticked = (type: "income" | "expense") => live.filter((c) => c.type === type && cat.has(c._id)).length;
  const count = (n: number) => (n ? ` · ${n}` : "");
  // Select all, for the tab in view: every payment method, or every category whole
  const accIds = sections.flatMap((g) => g.accounts.map((a) => a._id as string));
  const all = tab === "account" ? accIds.length > 0 && accIds.every((id) => acc.has(id)) : cats.length > 0 && cats.every((c) => cat.has(c._id));
  const some = tab === "account" ? accIds.some((id) => acc.has(id)) : ticked(tab) > 0;
  const setAll = () => {
    if (tab === "account") return setAcc(new Set(all ? [] : accIds));
    const n = new Set(cat);
    for (const c of live) if (c.type === tab) n.delete(c._id);
    if (!all) for (const c of cats) n.add(c._id);
    setCat(n);
  };
  return (
    <BottomSheet
      open={open} onOpenChange={onOpenChange} title="Filter"
      // one height on a wide screen, so the sheet does not jump between tabs or as a category opens
      className="md:h-[min(80vh,42rem)]"
      pinned={(
        <>
          <SegmentedTabs value={tab} onChange={setTab} items={[{ value: "income", label: `Income${count(ticked("income"))}` }, { value: "expense", label: `Expenses${count(ticked("expense"))}` }, { value: "account", label: `Payment method${count(acc.size)}` }]} />
          <label className="flex items-center gap-3 border-b px-2 py-2 text-sm">
            <Checkbox checked={all || (some && "indeterminate")} onCheckedChange={setAll} />
            <span>Select all</span>
          </label>
        </>
      )}
      footer={(
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={() => { setAcc(new Set()); setCat(new Set()); }}>Reset</Button>
          <Button className="flex-1" onClick={apply}>Filter</Button>
        </div>
      )}
    >
      {tab === "account" ? (
        sections.map((g) => (
          <div key={g.id}>
            <div className="px-2 py-1 text-xs text-muted-foreground">{g.name}</div>
            {g.accounts.map((a) => (
              <label key={a._id} className="flex items-center gap-3 px-2 py-2 text-sm">
                <Checkbox checked={acc.has(a._id)} onCheckedChange={() => toggle(acc, setAcc, a._id)} />
                <MethodLogo account={a} /><span className="flex-1">{a.name}</span>
                <span className="text-xs text-right"><Money amount={totals.byAcc.get(a._id)?.income ?? 0} kind="income" /> · <Money amount={totals.byAcc.get(a._id)?.expense ?? 0} kind="expense" /></span>
              </label>
            ))}
          </div>
        ))
      ) : (
        cats.map((c) => {
          const subs = subsOf(c._id);
          const subIds = subs.map((s) => s._id as string);
          const whole = cat.has(c._id);
          const isOpen = expanded.has(c._id);
          return (
            <div key={c._id}>
              <div className="flex items-center">
                <label className="flex min-w-0 flex-1 items-center gap-3 px-2 py-2 text-sm">
                  <Checkbox checked={whole || (subIds.some((id) => cat.has(id)) && "indeterminate")} onCheckedChange={() => setCat(toggleCategory(cat, c._id, subIds))} />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <Money amount={totals.byCat.get(c._id) ?? 0} kind={tab} className="text-xs" />
                </label>
                {subs.length ? (
                  <Button variant="ghost" size="icon" className="size-8 pointer-coarse:size-9" aria-expanded={isOpen} aria-label={`${c.name} subcategories`} onClick={() => toggle(expanded, setExpanded, c._id)}>
                    <ChevronDown className={cn("size-4 transition-transform", isOpen && "rotate-180")} />
                  </Button>
                ) : anySubs ? <span className="size-8 shrink-0 pointer-coarse:size-9" /> : null}
              </div>
              {isOpen ? subs.map((s) => (
                <label key={s._id} className="mr-8 flex items-center gap-3 py-2 pl-9 pr-2 text-sm pointer-coarse:mr-9">
                  <Checkbox checked={whole || cat.has(s._id)} onCheckedChange={() => setCat(toggleCategory(cat, s._id, subIds, c._id))} />
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  <Money amount={totals.byCat.get(s._id) ?? 0} kind={tab} className="text-xs" />
                </label>
              )) : null}
            </div>
          );
        })
      )}
    </BottomSheet>
  );
}
