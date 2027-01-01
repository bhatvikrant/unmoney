import { useSearchParams } from "react-router";
import { useApp } from "@/lib/app";
import { addDays, todayISO } from "../../../shared/dates";
import { monthKey, monthKeyForDate, monthRange, parseMonthKey, periodKey, shiftMonthKey, weekRange, yearRange, type Range } from "../../../shared/period";
import { monthLabel, dateLabel } from "@/lib/format";

export type StatPeriod = "weekly" | "monthly" | "yearly" | "custom";

const KEY_SHAPE = { weekly: /^\d{4}-\d{2}-\d{2}$/, monthly: /^\d{4}-(0[1-9]|1[0-2])$/, yearly: /^\d{4}$/ };

/** Period selector state shared by Stats and Budget: ?period=&month=&week=&year=&from=&to= */
export function useStatPeriod() {
  const { settings } = useApp();
  const [sp, setSp] = useSearchParams();
  const period = (sp.get("period") as StatPeriod) || "monthly";
  const today = todayISO();
  const month = sp.get("month") ?? monthKeyForDate(today, settings.monthStartDay);
  const week = sp.get("week") ?? weekRange(today, settings.weekStartDay).from;
  // the logical year: with month start 25, 1–24 Jan still belongs to the year before
  const year = Number(sp.get("year") ?? periodKey("yearly", today, settings.monthStartDay, settings.weekStartDay));
  const from = sp.get("from") ?? monthRange(month, settings.monthStartDay).from;
  const to = sp.get("to") ?? monthRange(month, settings.monthStartDay).to;
  /** `keepScroll`: the page stays where it is scrolled to (a bar picked in a chart). */
  const set = (patch: Record<string, string>, keepScroll = false) => { const n = new URLSearchParams(sp); for (const [k, v] of Object.entries(patch)) n.set(k, v); setSp(n, { replace: true, state: keepScroll ? { keepScroll } : undefined }); };
  /** The period with this key, of the kind shown (from a custom range, a month). */
  const at = (k: string): { key: string; range: Range; label: string } => {
    if (period === "weekly") { const range = weekRange(k, settings.weekStartDay); return { key: k, range, label: `${dateLabel(range.from)} – ${dateLabel(range.to)}` }; }
    if (period === "yearly") return { key: k, range: yearRange(Number(k), settings.monthStartDay), label: k };
    return { key: k, range: monthRange(k, settings.monthStartDay), label: monthLabel(k) };
  };
  const { key, range, label } = period === "custom"
    ? { key: `${from}:${to}`, range: { from, to }, label: `${dateLabel(from, { year: true })} – ${dateLabel(to, { year: true })}` }
    : at(period === "weekly" ? week : period === "yearly" ? String(year) : month);
  /** Show the period with this key: a week's first day, a month key or a year, matching `period`. */
  const go = (k: string) => {
    if (period === "weekly") set({ week: k });
    else if (period === "yearly") set({ year: k });
    else set({ month: k });
  };
  const ending = (last: string): { key: string; from: string; to: string; label: string }[] => {
    if (period === "weekly") return Array.from({ length: 12 }, (_, i) => { const w = addDays(last, -7 * (11 - i)); const r = weekRange(w, settings.weekStartDay); return { key: w, ...r, label: dateLabel(r.from) }; });
    if (period === "yearly") return Array.from({ length: 6 }, (_, i) => { const y = Number(last) - (5 - i); return { key: String(y), ...yearRange(y, settings.monthStartDay), label: String(y) }; });
    return Array.from({ length: 12 }, (_, i) => { const k = shiftMonthKey(last, -(11 - i)); const { m } = parseMonthKey(k); return { key: k, ...monthRange(k, settings.monthStartDay), label: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1] }; });
  };
  /**
   * 12 trailing periods for trend charts (months for monthly/custom, weeks for weekly, years for yearly).
   * They end at the period shown, or at `end` while that still has it among its bars: picking a bar then leaves the chart as it is.
   */
  const trailing = (end?: string | null) => {
    if (end && period !== "custom" && KEY_SHAPE[period].test(end)) { const held = ending(end); if (held.some((r) => r.key === key)) return held; }
    return ending(period === "custom" ? monthKeyForDate(to, settings.monthStartDay) : key);
  };
  return { period, setPeriod: (p: StatPeriod) => set({ period: p }), range, label, key, at, go, set, month, trailing, monthKey, from, to };
}
