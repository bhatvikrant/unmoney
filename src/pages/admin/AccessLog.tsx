/** The dashboard's Access log: each time the superadmin opened it or someone's details, changed who has AI, or read someone's Gmail from the command line (convex/accessLog.ts). Read-only. */
import { useCallback, useEffect, useState } from "react";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "../../../convex/_generated/api";
import { ACCESS_ACTIONS } from "../../../shared/accessLog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "./charts";

type Page = FunctionReturnType<typeof api.admin.accessLog>;
const PAGE = 50;
const failed = (e: unknown) => (e instanceof ConvexError ? String(e.data) : "Couldn’t load the access log");

const when = (at: number) => new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

export function AccessLog() {
  const convex = useConvex();
  const [rows, setRows] = useState<Page["page"]>();
  // where the next page starts: null is the first, undefined is none left
  const [next, setNext] = useState<string | null | undefined>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();

  const fetchPage = useCallback(async (cursor: string | null) => {
    await convex.mutation(api.admin.open, {});
    return convex.query(api.admin.accessLog, { paginationOpts: { numItems: PAGE, cursor } });
  }, [convex]);
  const show = (res: Page, first: boolean) => {
    setRows((r) => (first ? res.page : [...(r ?? []), ...res.page]));
    setNext(res.isDone ? undefined : res.continueCursor);
  };

  useEffect(() => {
    let stale = false;
    fetchPage(null)
      .then((res) => { if (!stale) show(res, true); })
      .catch((e) => { if (!stale) setError(failed(e)); })
      .finally(() => { if (!stale) setBusy(false); });
    return () => { stale = true; };
  }, [fetchPage]);

  const more = async () => {
    setBusy(true);
    setError(undefined);
    try {
      show(await fetchPage(next ?? null), next === null);
    } catch (e) {
      setError(failed(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Access log" hint="When you opened this dashboard or someone’s details, changed who has AI, or read someone’s Gmail from the command line. Kept for a year.">
      <p className="mb-3 max-w-prose text-pretty text-xs text-muted-foreground">
        Not recorded: tables you open on the Convex website, and other commands run from a terminal. Write those down yourself.
      </p>
      {rows === undefined && busy ? <div className="space-y-2" aria-hidden>{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div> : null}
      {rows?.length ? (
        <ul className="divide-y border-t" aria-label="Access log, newest first">
          {rows.map((r) => (
            <li key={r.id} className="py-2.5 text-sm sm:flex sm:items-baseline sm:gap-4">
              <div className="min-w-0 flex-1">
                <div className="wrap-break-word"><span className="font-medium">{ACCESS_ACTIONS[r.action]}</span>{r.person ? ` · ${r.person}` : null}</div>
                {r.reason ? <div className="wrap-break-word text-pretty text-muted-foreground">{r.reason}</div> : null}
              </div>
              <time dateTime={new Date(r.at).toISOString()} className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{when(r.at)}</time>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p role="alert" className="py-3 text-sm text-destructive">{error}</p> : null}
      {next !== undefined && (rows || error) ? (
        <Button variant="outline" className="mt-3 w-full sm:w-auto pointer-coarse:min-h-11" disabled={busy} onClick={() => void more()}>{busy ? "Loading…" : error ? "Try again" : "Show older"}</Button>
      ) : null}
    </Card>
  );
}
