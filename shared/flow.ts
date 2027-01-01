/** Stats > Flow: a period's money as one picture, in on the left and out on the right. Both sides always add up to the same. */
export type FlowItem = { id: string; name: string; amount: number };
/** `kind` decides the colour. `rank` is the item's place in its own Stats list, so the two can share one. */
export type FlowNode = { name: string; amount: number; kind: "category" | "rest" | "refunds" | "saved" | "overspent"; rank?: number };

const sum = (l: { amount: number }[]) => l.reduce((s, i) => s + i.amount, 0);

/** The biggest `max` by name and the others as one. Never "1 more": that takes the room the name would have. */
function side(items: FlowItem[], max: number): FlowNode[] {
  const shown = items.filter((i) => i.amount > 0);
  const n = shown.length <= max + 1 ? shown.length : max;
  const rest = shown.slice(n);
  return [
    ...shown.slice(0, n).map((i, rank) => ({ name: i.name, amount: i.amount, kind: "category" as const, rank })),
    ...(rest.length ? [{ name: `${rest.length} more`, amount: sum(rest), kind: "rest" as const }] : []),
  ];
}

/**
 * `income` and `expense` are statsByCategory's items, biggest first. A category whose refunds outweigh its
 * spending is money that came in. What is left over was saved; what is missing was overspent, as the line
 * above the chart says.
 */
export function moneyFlow(income: FlowItem[], expense: FlowItem[], max = { in: 3, out: 6 }): { left: FlowNode[]; right: FlowNode[] } {
  const below = (l: FlowItem[]) => -sum(l.filter((i) => i.amount < 0));
  const extra = (amount: number, name: string, kind: FlowNode["kind"]): FlowNode[] => (amount > 0 ? [{ name, amount, kind }] : []);
  const net = sum(income) - sum(expense);
  return {
    left: [...side(income, max.in), ...extra(below(expense), "Refunds", "refunds"), ...extra(-net, "Overspent", "overspent")],
    right: [...side(expense, max.out), ...extra(below(income), "Income returned", "refunds"), ...extra(net, "Saved", "saved")],
  };
}
