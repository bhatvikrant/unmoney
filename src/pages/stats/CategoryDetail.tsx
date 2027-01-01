import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { ChevronRight } from "lucide-react";
import { useView } from "@/lib/store";
import { budgetStatus, byDateDesc, statsByCategory, statsEntries, statsTrend } from "../../../shared/views";
import { useApp } from "@/lib/app";
import { PageHeader, Page } from "@/components/shell/PageHeader";
import { TrendBars } from "./charts";
import { useHoldScroll } from "@/lib/useHoldScroll";
import { useStatPeriod } from "./period";
import { StatsHeaderBar } from "./PeriodBar";
import { useColumn } from "@/components/shell/SplitLayout";
import { TransactionList } from "@/components/tx/TransactionList";
import { Money } from "@/components/shell/Money";
import { BudgetBar } from "@/components/BudgetBars";
import { budgetPace } from "../../../shared/budgetPace";
import { useToday } from "@/lib/today";

export default function CategoryDetail() {
  const { id = "" } = useParams();
  const [sp] = useSearchParams();
  const { search } = useLocation();
  const nav = useNavigate();
  // beside the Stats list (wide screens) its period bar is right there; on its own screen it gets one
  const alone = useColumn() !== "detail";
  const type = (sp.get("type") as "income" | "expense") || "expense";
  const { categoryById, accountName } = useApp();
  const p = useStatPeriod();
  // where the chart ends, in the URL: picking a bar keeps the bars where they are, also after opening an entry and coming back
  const ranges = p.trailing(sp.get("end"));
  const rangeKey = ranges.map((r) => r.key).join(",");
  const view = useView();
  // The bar under a sliding finger: the whole page shows its period. The URL gets it once the finger lifts, as Safari
  // refuses more than 100 URL changes in a few seconds. It counts only until the URL's own period changes.
  const shownNow = `${p.period}:${p.key}`;
  const [scrubbed, setScrubbed] = useState<{ key: string; over: string } | null>(null);
  if (scrubbed && scrubbed.over !== shownNow) setScrubbed(null);
  const scrubKey = scrubbed?.over === shownNow ? scrubbed.key : null;
  const now = scrubKey ? p.at(scrubKey) : p;
  const selected = ranges.findIndex((r) => r.key === now.key);
  // the figures and the list may draw a moment after the chart, so a long year never holds up the finger
  const listedKey = useDeferredValue(scrubKey);
  const listed = listedKey ? p.at(listedKey) : p;
  const { from, to } = listed.range;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const trend = useMemo(() => statsTrend(view, type, id, ranges), [view, type, id, rangeKey]);
  const breakdown = useMemo(() => statsByCategory(view, from, to, type), [view, from, to, type]);
  const isTransfer = id.startsWith("transfer:");
  // a subcategory opened from its main category's breakdown: its entries are in the main one's bucket
  const parentId = categoryById.get(id)?.parentId;
  const bucket = parentId ?? id;
  const list = useMemo(() => statsEntries(view, from, to, type).filter((e) => e.bucket === bucket && (!parentId || e.sub === id)).map((e) => e.t).sort(byDateDesc), [view, id, bucket, parentId, from, to, type]);
  const main = breakdown?.items.find((i) => i.id === bucket);
  const item = parentId ? main?.children.find((c) => c.id === id) : main;
  const name = isTransfer ? `Transfer to ${accountName(id.slice(9))}` : parentId ? `${categoryById.get(parentId)?.name ?? ""} › ${categoryById.get(id)?.name ?? ""}` : categoryById.get(id)?.name ?? item?.name ?? "Category";
  // an expense category with a budget (a subcategory has one when it was a main category before): its bar for this period, and its limit drawn on each trend bar
  // (a custom range is shown against the monthly budget of each month, as its trend runs by month)
  const budgetPeriod = p.period === "custom" ? "monthly" : p.period;
  const limits = useMemo(() => {
    if (type !== "expense" || isTransfer) return null;
    const all = ranges.map((r) => budgetStatus(view, budgetPeriod, r.key)?.perCategory.find((i) => i.budget.categoryId === id)?.limit);
    return all.some((l) => l !== undefined) ? all : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, type, isTransfer, id, budgetPeriod, rangeKey]);
  const budget = useMemo(() => {
    if (!limits || (p.period === "custom" && !listedKey)) return null;
    const status = budgetStatus(view, budgetPeriod, listed.key);
    return { status, now: status?.perCategory.find((i) => i.budget.categoryId === id) };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, limits, id, budgetPeriod, p.period, listedKey, listed.key]);
  const today = useToday();
  const pace = useMemo(() => (budget?.now && budget.status ? budgetPace(view, budgetPeriod, budget.status, today).get(budget.now.budget._id) : undefined), [view, budget, budgetPeriod, today]);
  const { ref: page, hold } = useHoldScroll();
  // the budget above the chart keeps its height under a finger: a period without one, or with a line more, would move the chart
  const budgetBox = useRef<HTMLDivElement>(null);
  const [budgetHeight, setBudgetHeight] = useState<number | null>(null);
  // a bar opens its period; from a custom range, that month
  const pick = (i: number, done = true) => {
    const k = ranges[i]?.key;
    if (!k) return;
    hold();
    if (!done && budgetHeight === null) setBudgetHeight(budgetBox.current?.offsetHeight ?? 0);
    if (done) setBudgetHeight(null);
    setScrubbed({ key: k, over: shownNow });
    if (!done) return;
    const end = ranges[ranges.length - 1].key;
    p.set(p.period === "custom" ? { period: "monthly", month: k, end } : { [p.period === "weekly" ? "week" : p.period === "yearly" ? "year" : "month"]: k, end }, true);
  };
  const entries = useMemo(() => <TransactionList txs={list} emptyText="No entries in this period" />, [list]);
  return (
    <>
      <PageHeader back title={name} sub={alone ? <StatsHeaderBar tabs={false} label={now.label} /> : undefined} />
      <Page className="pb-8">
        <div ref={page}>
        <div className="flex items-baseline justify-between px-4 pt-3"><span className="text-sm text-muted-foreground">{now.label}</span><Money amount={(selected >= 0 ? trend[selected]?.amount : undefined) ?? item?.amount ?? 0} kind={type} className="text-lg font-semibold" /></div>
        <div ref={budgetBox} className="overflow-hidden" style={budgetHeight === null ? undefined : { height: budgetHeight }}>{budget?.now && budget.status ? <div className="mt-2 bg-card border-y"><BudgetBar item={budget.now} label="Budget" elapsed={budget.status.elapsed} pace={pace} onClick={() => nav(`/budget?${new URLSearchParams(sp).toString()}`)} /></div> : null}</div>
        <div className="px-2 py-2">{trend ? <TrendBars data={ranges.map((r, i) => ({ label: r.label, amount: trend[i]?.amount ?? 0 }))} color={type === "income" ? "var(--income)" : "var(--expense)"} onPick={pick} onScrub={pick} selected={selected < 0 ? undefined : selected}
          limit={limits ? limits[limits.length - 1] ?? limits.find((l) => l !== undefined) : undefined} limits={limits as number[] | undefined} /> : <div className="h-[13.5rem]" />}</div>
        {!parentId && main && main.children.length > 1 ? (
          <div className="bg-card border-y mb-3">
            {main.children.map((c) => {
              const body = <><span className="flex-1 truncate">{c.name}</span><span className="flex items-center gap-3"><span className="text-muted-foreground text-xs">{main.amount ? Math.round((c.amount / main.amount) * 100) : 0}%</span><Money amount={c.amount} kind={type} /></span></>;
              // "(no subcategory)" has no screen of its own
              return c.id === "none"
                ? <div key={c.id} className="flex items-center gap-2 px-4 py-2 text-sm border-b last:border-b-0">{body}<span className="size-4" /></div>
                : <button key={c.id} type="button" onClick={() => nav(`/stats/c/${encodeURIComponent(c.id)}${search}`)} className="w-full flex items-center gap-2 px-4 py-2 text-sm text-left pointer-coarse:min-h-11 border-b last:border-b-0 hover:bg-accent/40 active:bg-accent">{body}<ChevronRight className="size-4 text-muted-foreground" /></button>;
            })}
          </div>
        ) : null}
        {/* keyed: each period starts with its first rows and no row swiped open */}
        <div key={listed.key}>{entries}</div>
        </div>
      </Page>
    </>
  );
}
