import { useMemo } from "react";
import { Layer, Rectangle, Sankey } from "recharts";
import { ChartContainer } from "@/components/ui/chart";
import { useShortMoney } from "@/lib/budgetText";
import { colorAt } from "@/lib/theme";
import { moneyFlow, type FlowItem, type FlowNode } from "../../../shared/flow";

type NodeProps = { x: number; y: number; width: number; height: number; index: number };
type LinkProps = { sourceX: number; targetX: number; sourceY: number; targetY: number; sourceControlX: number; targetControlX: number; linkWidth: number; index: number };

/** The room beside the bars for the names, in px, and how many characters of text-xs fit in it. */
const LEFT = { room: 92, chars: 12 };
const RIGHT = { room: 108, chars: 15 };
const cut = (s: string, max: number) => { const c = Array.from(s); return c.length > max ? `${c.slice(0, max - 1).join("").trimEnd()}…` : s; };

/** Where the period's money came from, and where it went. `type`: the list under the chart, whose swatches that side matches. */
export function MoneyFlow({ income, expense, type }: { income: FlowItem[]; expense: FlowItem[]; type: "income" | "expense" }) {
  const short = useShortMoney();
  const { data, nodes, hub } = useMemo(() => {
    const { left, right } = moneyFlow(income, expense);
    const colour = (n: FlowNode, listed: boolean, count: number, plain: string) =>
      n.kind === "saved" ? "var(--budget-left)" : n.kind === "overspent" ? "var(--expense)" : n.kind !== "category" ? "var(--chart-rest)" : listed ? colorAt(n.rank ?? 0, count) : plain;
    const hub = left.length;
    return {
      hub,
      nodes: [
        ...left.map((n) => ({ ...n, color: colour(n, type === "income", income.length, "var(--income)") })),
        { name: "", amount: 0, color: "var(--foreground)" },
        ...right.map((n) => ({ ...n, color: colour(n, type === "expense", expense.length, "var(--chart-rest)") })),
      ],
      data: {
        nodes: [...left, { name: "" }, ...right].map((n) => ({ name: n.name })),
        links: [...left.map((n, i) => ({ source: i, target: hub, value: n.amount })), ...right.map((n, i) => ({ source: hub, target: hub + 1 + i, value: n.amount }))],
      },
    };
  }, [income, expense, type]);
  if (!data.links.length) return <div className="h-52 flex items-center justify-center text-sm text-muted-foreground">Nothing recorded in this period</div>;
  const said = (l: { name: string; amount: number }[]) => l.map((n) => `${n.name} ${short(n.amount)}`).join(", ");
  return (
    <ChartContainer config={{}} role="img" aria-label={`In: ${said(nodes.slice(0, hub))}. Out: ${said(nodes.slice(hub + 1))}.`} className="mx-auto aspect-square w-full max-w-md">
      <Sankey data={data} accessibilityLayer={false} nodeWidth={10} nodePadding={28} sort={false} margin={{ top: 16, bottom: 16, left: LEFT.room, right: RIGHT.room }}
        link={(p: LinkProps) => (
          <path d={`M${p.sourceX},${p.sourceY}C${p.sourceControlX},${p.sourceY} ${p.targetControlX},${p.targetY} ${p.targetX},${p.targetY}`}
            fill="none" stroke={nodes[p.index < hub ? p.index : p.index + 1]?.color} strokeOpacity={0.3} strokeWidth={Math.max(1, p.linkWidth)} />
        )}
        node={(p: NodeProps) => {
          const n = nodes[p.index];
          const left = p.index < hub;
          const x = left ? p.x - 8 : p.x + p.width + 8;
          return (
            <Layer>
              <Rectangle x={p.x} y={p.y} width={p.width} height={Math.max(2, p.height)} radius={Math.min(3, p.height / 2)} fill={n?.color} />
              {n?.name ? (
                <text x={x} y={p.y + p.height / 2} textAnchor={left ? "end" : "start"}>
                  <tspan x={x} dy="-0.15em" className="fill-foreground text-xs font-medium">{cut(n.name, left ? LEFT.chars : RIGHT.chars)}</tspan>
                  <tspan x={x} dy="1.25em" className="fill-muted-foreground text-[11px]">{short(n.amount)}</tspan>
                </text>
              ) : null}
            </Layer>
          );
        }} />
    </ChartContainer>
  );
}
