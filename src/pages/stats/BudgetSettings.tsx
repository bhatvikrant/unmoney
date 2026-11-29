import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Plus } from "lucide-react";
import { useOp, useView } from "@/lib/store";
import { budgetAverage, budgetsList } from "../../../shared/views";
import type { Id } from "../../../convex/_generated/dataModel";
import { useApp } from "@/lib/app";
import { PageHeader, Page } from "@/components/shell/PageHeader";
import { SegmentedTabs, EmptyState, Row } from "@/components/shell/misc";
import { SwipeToDelete, useSwipedRow } from "@/components/shell/SwipeToDelete";
import { Money } from "@/components/shell/Money";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ConfirmDialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toMinor } from "../../../shared/money";
import { useOnce } from "@/lib/once";
import { amountInput, LOCALE_DECIMAL } from "@/lib/format";
import { periodKeyLabel } from "@/lib/budgetText";
import { budgetSteps } from "../../../shared/budgetAmounts";
import { periodKey } from "../../../shared/period";
import { todayISO } from "../../../shared/dates";

type Period = "weekly" | "monthly" | "yearly";

export default function BudgetSettings() {
  const [sp] = useSearchParams();
  const { settings, categories, categoryById } = useApp();
  const [period, setPeriod] = useState<Period>((sp.get("period") as Period) || "monthly");
  const view = useView();
  const budgets = budgetsList(view);
  const upsert = useOp("budgets.upsert");
  const setOverride = useOp("budgets.setOverride");
  const setRollover = useOp("budgets.setRollover");
  const remove = useOp("budgets.remove");
  const confirm = useConfirm();
  const list = budgets.filter((b) => b.period === period).sort((a, b) => (a.categoryId ? 1 : 0) - (b.categoryId ? 1 : 0));
  const [dialog, setDialog] = useState<null | { id?: Id<"budgets">; categoryId: string; amount: string; override: string; rollover: boolean }>(null);
  const swipe = useSwipedRow();
  // From a swiped row or the editor's button: asks first. Resolves true once the budget is gone.
  const del = (id: Id<"budgets">) =>
    confirm({ title: "Delete this budget?", description: "Spending in this category will no longer be tracked against a limit." })
      .then((ok) => { if (ok) void remove({ id }); return ok; }).finally(swipe.close);
  const today = todayISO();
  const currentKey = periodKey(period, today, settings.monthStartDay, settings.weekStartDay);
  // the period the user came from (overrides apply to it), else the current one
  const fromPage = sp.get("period") === period ? sp.get("key") ?? sp.get("month") : null;
  const key = fromPage ?? currentKey;
  const keyLabel = periodKeyLabel(period, key);
  const nextWord = period === "weekly" ? "week" : period === "yearly" ? "year" : "month";
  const mains = categories.filter((c) => c.type === "expense" && !c.parentId && !c.deletedAt && !c.archivedAt);
  const available = mains.filter((c) => !list.some((b) => b.categoryId === c._id));
  const hasTotal = list.some((b) => !b.categoryId);
  // what this category (or everything, for the total) has cost lately, as a guide for the amount
  const avgCat = dialog?.categoryId;
  const avg = useMemo(() => (avgCat ? budgetAverage(view, avgCat === "total" ? undefined : avgCat, period) : null), [view, avgCat, period]);

  // the budget being edited: a new default amount starts with the current period, and what came before stays
  const editing = dialog?.id ? budgets.find((x) => x._id === dialog.id) : undefined;
  const steps = editing ? budgetSteps(editing) : [];
  const typed = (() => { try { return dialog?.amount.trim() ? toMinor(dialog.amount, settings.decimals, LOCALE_DECIMAL) : null; } catch { return null; } })();
  const startsNow = !!editing && typed !== null && typed !== editing.amount && !(editing.since !== undefined && editing.since >= currentKey);

  // Why a save was refused, in the dialog beside what has to change: a toast goes away, and behind an open dialog it is easy to miss.
  const [error, setError] = useState("");
  const [saving, once] = useOnce();
  async function save() {
    setError("");
    if (!dialog) return;
    try {
      const amount = toMinor(dialog.amount, settings.decimals, LOCALE_DECIMAL);
      const id = await upsert({ id: dialog.id, categoryId: dialog.categoryId === "total" ? undefined : (dialog.categoryId as Id<"categories">), period, amount, from: currentKey });
      if (dialog.id || dialog.override) {
        await setOverride({ id, key, amount: dialog.override.trim() ? toMinor(dialog.override, settings.decimals, LOCALE_DECIMAL) : null });
      }
      // carrying over starts with the current period, so nothing already past changes
      const was = !!budgets.find((b) => b._id === id)?.rolloverFrom;
      if (dialog.rollover !== was) await setRollover({ id, from: dialog.rollover ? currentKey : null });
      setDialog(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
  }

  return (
    <>
      <PageHeader back title="Budget settings" right={<Button variant="ghost" size="icon" aria-label="Add budget" onClick={() => setDialog({ categoryId: hasTotal ? (available[0]?._id ?? "") : "total", amount: "", override: "", rollover: false })}><Plus className="size-5" /></Button>} />
      <Page>
        <SegmentedTabs value={period} onChange={setPeriod} items={[{ value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }, { value: "yearly", label: "Annual" }]} />
        {!list.length ? <EmptyState title="No budgets for this period" hint="Tap + to add a total budget or a category budget." /> : null}
        <div className="bg-card border-y">
          {list.map((b) => {
            const ov = b.overrides[key];
            return (
              <SwipeToDelete key={b._id} className="border-b last:border-b-0" {...swipe.row(b._id)} onDelete={() => void del(b._id)}>
                <Row label={b.categoryId ? categoryById.get(b.categoryId)?.name ?? "(deleted)" : "Total budget"} hint={<>{ov !== undefined ? <>{keyLabel}: <Money amount={ov} /></> : "default"}{b.earlier?.length ? <> · <Money amount={b.earlier[b.earlier.length - 1].amount} muted /> before {periodKeyLabel(period, b.earlier[b.earlier.length - 1].until)}</> : null}{b.rolloverFrom ? " · carries over" : ""}</>} value={<Money amount={b.amount} />}
                  onClick={() => setDialog({ id: b._id, categoryId: b.categoryId ?? "total", amount: amountInput(b.amount, settings.decimals), override: ov !== undefined ? amountInput(ov, settings.decimals) : "", rollover: !!b.rolloverFrom })} />
              </SwipeToDelete>
            );
          })}
        </div>
        <p className="px-4 py-3 text-xs text-muted-foreground">A new default amount applies from this {nextWord} on; earlier {nextWord}s keep the amount they had. Set an amount for just {keyLabel} inside a budget to override it for that period only.</p>
      </Page>
      <Dialog open={!!dialog} onOpenChange={(o) => { if (!o) { setDialog(null); setError(""); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{dialog?.id ? "Edit budget" : "New budget"}</DialogTitle></DialogHeader>
          {dialog ? (
            // a form, so Enter (and a phone keyboard's return key) saves; the Save button below belongs to it through form=
            <form id="budget-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
              {!dialog.id ? (
                <div className="space-y-1.5"><Label>Category</Label>
                  <Select value={dialog.categoryId} onValueChange={(v) => setDialog({ ...dialog, categoryId: v })}>
                    <SelectTrigger className="w-full"><SelectValue placeholder="Pick" /></SelectTrigger>
                    <SelectContent>{!hasTotal ? <SelectItem value="total">Total budget</SelectItem> : null}{available.map((c) => <SelectItem key={c._id} value={c._id}>{c.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="space-y-1.5"><Label>Default amount</Label><Input inputMode="decimal" value={dialog.amount} onChange={(e) => setDialog({ ...dialog, amount: e.target.value })} />
                {avg ? <p className="text-xs text-muted-foreground">You spent <Money amount={avg.amount} /> a {nextWord} on average over the last {avg.months === 1 ? "month" : `${avg.months} months`}.</p> : null}
                {startsNow ? <p className="text-xs text-muted-foreground">Applies from {periodKeyLabel(period, currentKey)} on. Earlier {nextWord}s keep <Money amount={editing!.amount} muted />.</p> : null}
                {steps.length > 1 ? (
                  <p className="text-xs text-muted-foreground">
                    Before: {steps.slice(0, -1).reverse().slice(0, 3).map((s, i, all) => {
                      const until = steps[steps.indexOf(s) + 1].from!;
                      return <span key={until}><Money amount={s.amount} muted /> before {periodKeyLabel(period, until)}{i < all.length - 1 ? ", " : ""}</span>;
                    })}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1.5"><Label>Only for {keyLabel} (optional)</Label><Input inputMode="decimal" value={dialog.override} placeholder="Leave blank to use the default" onChange={(e) => setDialog({ ...dialog, override: e.target.value })} /></div>
              <label className="flex items-start justify-between gap-3 pt-1">
                <span className="space-y-0.5">
                  <span className="block text-sm">Carry over</span>
                  <span className="block text-xs text-muted-foreground">What’s left at the end of each {nextWord} adds to the next one; overspending takes from it. Starts with this {nextWord}.</span>
                </span>
                <Switch checked={dialog.rollover} onCheckedChange={(v) => setDialog({ ...dialog, rollover: v })} aria-label="Carry over" />
              </label>
            </form>
          ) : null}
          {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
          <DialogFooter>
            {dialog?.id ? <Button variant="destructive" onClick={async () => { if (await del(dialog.id!)) setDialog(null); }}>Delete</Button> : null}
            <Button type="submit" form="budget-form" disabled={!dialog?.categoryId || !dialog.amount || saving}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
