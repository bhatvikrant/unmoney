import type { CSSProperties } from "react";
import { useApp } from "@/lib/app";
import { Money } from "@/components/shell/Money";
import { cn } from "@/lib/utils";
import { budgetLevel } from "../../shared/views";
import { dayInPeriod, useOverText, useShortMoney } from "@/lib/budgetText";
import type { BudgetPace } from "../../shared/budgetPace";

export type BudgetItem = { budget: { _id: string; categoryId?: string; period: string }; limit: number; spent: number; remaining: number; isOverride?: boolean; carry?: number };

export function BudgetBar({ item, label, elapsed, pace, onClick, due = 0, index = 0 }: {
  item: BudgetItem; label: string; elapsed: number; onClick?: () => void;
  /** In the period running today: where the budget is headed, from how earlier periods went. Without it the marker is today's date. */
  pace?: BudgetPace;
  /** Position in a list of bars: they grow in a beat apart. */
  index?: number;
  /** Bills scheduled before the period ends, not added yet: drawn lighter after what was spent. */
  due?: number;
}) {
  const { fmt } = useApp();
  const ratio = item.limit > 0 ? item.spent / item.limit : item.spent > 0 ? 1 : 0;
  // a zero (or carried-below-zero) budget is over as soon as anything is spent
  const over = item.spent > 0 && item.spent > item.limit;
  // the marker is where spending would be by now if the period were to end on the limit: past it is ahead of pace
  const mark = pace?.mark ?? elapsed;
  const warn = !over && ratio > mark + 0.0001;
  const Wrapper = onClick ? "button" : "div";
  return (
    <Wrapper type={onClick ? "button" : undefined} onClick={onClick} className={cn("w-full text-left px-4 py-3 border-b last:border-b-0", onClick && "hover:bg-accent/40 active:bg-accent")}>
      <div className="flex items-end justify-between text-sm mb-1">
        <div>
          <div className="text-xs text-muted-foreground">{label}{item.isOverride ? " · this period" : ""}{item.carry ? <> · <Money amount={item.carry} sign muted /> carried over</> : null}</div>
          <div className="font-medium tabular">{fmt(item.limit)} <span className="text-xs font-normal text-muted-foreground">budget</span></div>
        </div>
        <div className="text-right text-xs">
          <div className={cn("font-medium tabular", over ? "text-expense" : warn ? "text-expense" : "text-income")}>{Math.round(ratio * 100)}%</div>
        </div>
      </div>
      <div className="relative h-5 rounded bg-muted overflow-hidden" role="progressbar" aria-label={`${label} budget used`}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}
        aria-valuetext={`${Math.round(ratio * 100)}% used, ${Math.round(elapsed * 100)}% of the period gone${over ? ", over budget" : warn ? ", ahead of pace" : ""}`}>
        {/* The fill is as wide as the track and slid left until only its share shows, so a change of period moves it
            with a transform: a width would be laid out again on every frame. The wrapper grows it in from the left once. */}
        <div className="bar-grow-x h-full" style={{ "--i": index } as CSSProperties}>
          <div className={cn("h-full rounded transition-transform motion-reduce:transition-none", over ? "bg-expense" : warn ? "bg-expense/70" : "bg-income")} style={{ transform: `translateX(${Math.min(100, ratio * 100) - 100}%)` }} />
        </div>
        {due > 0 && ratio < 1 ? <div className={cn("absolute inset-y-0", item.spent + due > item.limit ? "bg-expense/35" : "bg-foreground/25")} style={{ left: `${ratio * 100}%`, width: `${Math.min(100 - ratio * 100, (due / Math.max(1, item.limit)) * 100)}%` }} title="Bills still due" /> : null}
        <div className="absolute top-0 bottom-0 w-0.5 bg-foreground/70" style={{ left: `${Math.min(100, mark * 100)}%` }} title={pace ? "Usual by today" : "Today"} />
      </div>
      <div className="flex justify-between text-xs mt-1">
        <span><Money amount={item.spent} kind={over ? "expense" : "income"} /> <span className="text-muted-foreground">spent</span></span>
        <span className="text-muted-foreground"><Money amount={Math.abs(item.remaining)} className={item.remaining < 0 ? "text-expense" : "text-budget-left"} /> {item.remaining < 0 ? "over" : "left"}</span>
      </div>
      {due > 0 ? (
        <div className="mt-0.5 text-xs text-muted-foreground">
          <Money amount={due} muted /> in bills still due · {item.remaining - due < 0
            ? <span className="text-expense"><Money amount={due - item.remaining} /> over after them</span>
            : <span className="text-budget-left"><Money amount={item.remaining - due} /> left after them</span>}
        </div>
      ) : null}
      {pace?.overOn ? <div className="mt-0.5 text-xs text-expense">Likely over by <Money amount={pace.end - item.limit} />, around {dayInPeriod(item.budget.period, pace.overOn)}</div> : null}
    </Wrapper>
  );
}

type BudgetState = { limit: number; spent: number };

/** "₹ 6,100 / ₹ 6,000" that may break only at the slash, never between a symbol and its number. */
const keepAmounts = (s: string) => s.split(" / ").map((x) => x.replaceAll(" ", "\u00a0")).join(" / ");

const usedPct = (b: BudgetState) => (b.limit > 0 ? Math.round((b.spent / b.limit) * 100) : 100);

/**
 * Under a category on Stats, once its budget for the period is 80% used or more: a small bar and
 * "86% of budget · ₹840 left", or "₹540 over budget" in the expense colour. Nothing below 80%.
 */
export function BudgetFlag({ item }: { item: BudgetState }) {
  const short = useShortMoney();
  const overText = useOverText();
  if (!budgetLevel(item)) return null;
  const over = item.spent > item.limit;
  const left = item.limit - item.spent;
  return (
    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight">
      <span className="h-1 w-8 shrink-0 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className={cn("block h-full rounded-full", over ? "bg-expense" : "bg-expense/60")} style={{ width: `${Math.min(100, usedPct(item))}%` }} />
      </span>
      {/* wraps between the amounts rather than cutting one off */}
      <span className={cn("min-w-0", over ? "font-medium text-expense" : "text-expense")}>
        {over ? `${keepAmounts(overText(item))} budget` : left === 0 ? "Budget used up" : <>{usedPct(item)}% of budget · <span className="text-budget-left whitespace-nowrap">{short(left)} left</span></>}
      </span>
    </span>
  );
}

/**
 * A budget and what something not in the ledger yet (bills still due) would leave in it: what it has
 * left in its period, a bar of what was spent with the new amount lighter on top, and the outcome.
 * Past the limit it reads as what went out against it ("₹ 6,100 / ₹ 6,000").
 */
export function BudgetProjection({ name, when, item, amount, after = "After this", over = "This takes it" }: {
  name: string; when: string; item: BudgetState; amount: number | null;
  /** "After this: ₹300 left", and "This takes it ₹400 over" when it goes past the limit; other wording for bills or an import. */
  after?: string; over?: string;
}) {
  const { fmt } = useApp();
  const before = item.limit - item.spent;
  const afterLeft = amount === null ? null : before - amount;
  const wasOver = before < 0;
  const goesOver = afterLeft !== null && afterLeft < 0;
  const scale = Math.max(item.limit, item.spent + Math.max(0, amount ?? 0), 1);
  const spentW = (Math.max(0, item.spent) / scale) * 100;
  const addW = amount && amount > 0 ? (amount / scale) * 100 : 0;
  const overText = useOverText();
  const leftText = (n: number) => (n < 0 ? `${fmt(-n)} over` : `${fmt(n)} left`);
  return (
    <div className="flex-1 min-w-0 py-0.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-muted-foreground">{name} · {when}</span>
        <span className={cn("shrink-0 tabular font-medium", wasOver ? "text-expense" : "text-budget-left")}>{wasOver ? overText(item) : leftText(before)}</span>
      </div>
      <div className="relative mt-1 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className={cn("h-full", wasOver ? "bg-expense" : "bg-budget-left")} style={{ width: `${spentW}%` }} />
        {addW ? <span className={cn("h-full", goesOver ? "bg-expense/50" : "bg-budget-left/45")} style={{ width: `${addW}%` }} /> : null}
        {item.spent + Math.max(0, amount ?? 0) > item.limit && item.limit > 0 ? <span className="absolute top-0 bottom-0 w-0.5 bg-foreground/70" style={{ left: `${(item.limit / scale) * 100}%` }} /> : null}
      </div>
      {afterLeft !== null && amount ? (
        <div className={cn("mt-1 text-xs", goesOver ? "text-expense" : "text-muted-foreground")}>
          {goesOver && !wasOver ? <>{over} to <b className="font-medium tabular">{overText({ spent: item.limit - afterLeft, limit: item.limit })}</b></>
            : <>{after}: <span className={cn("tabular font-medium", afterLeft < 0 ? "text-expense" : "text-budget-left")}>{afterLeft < 0 ? overText({ spent: item.limit - afterLeft, limit: item.limit }) : leftText(afterLeft)}</span></>}
        </div>
      ) : null}
    </div>
  );
}

/**
 * In the entry form, beside the category: a small bar and one figure for its budget, live as the
 * amount is typed. The bar is what was spent with this entry lighter on top, and a tick at the limit
 * once past it; the figure is what will be left ("₹ 300 left", green) or, past the limit, what went
 * out against it ("₹ 6,100 / ₹ 6,000", the expense colour).
 */
export function BudgetPill({ item, amount, label, className }: { item: BudgetState; amount: number | null; label: string; className?: string }) {
  const short = useShortMoney();
  const overText = useOverText();
  const add = amount ?? 0;
  const after = { spent: item.spent + add, limit: item.limit };
  const over = after.spent > after.limit;
  const scale = Math.max(item.limit, after.spent, 1);
  const pct = (n: number) => `${(Math.max(0, n) / scale) * 100}%`;
  const text = over ? overText(after) : `${short(after.limit - after.spent)} left`;
  return (
    <span role="img" aria-label={`${label}: ${text}${add ? " after this entry" : ""}`} title={`${label}: ${text}`} className={cn("flex max-w-[45%] shrink-0 items-center gap-1.5 pl-2", className)}>
      <span className="relative flex h-1.5 w-10 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className={cn("h-full", item.spent > item.limit ? "bg-expense" : "bg-budget-left")} style={{ width: pct(item.spent) }} />
        {add > 0 ? <span className={cn("h-full", over ? "bg-expense/50" : "bg-budget-left/45")} style={{ width: pct(add) }} /> : null}
        {over && item.limit > 0 ? <span className="absolute inset-y-0 w-px bg-foreground" style={{ left: pct(item.limit) }} /> : null}
      </span>
      <span className={cn("min-w-0 text-right text-xs font-medium leading-tight tabular", over ? "text-expense" : "text-budget-left")}>{keepAmounts(text)}</span>
    </span>
  );
}
