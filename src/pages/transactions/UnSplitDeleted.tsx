import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useView } from "@/lib/store";
import { askDeleteOf } from "@/lib/unSplit";

/**
 * Where UnSplit sends the browser once an expense that was added here ("Add to UnMoney") is deleted
 * there: the entry linked to it opens on its delete question. Nothing is deleted without the answer.
 */
export default function UnSplitDeleted() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const view = useView();
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const expense = sp.get("expense");
    const tx = expense ? view.transactions.find((t) => t.split?.expenseId === expense) : undefined;
    if (tx) askDeleteOf.entry = tx._id;
    else toast("No entry here is linked to that UnSplit expense");
    nav(tx ? `/t/${tx._id}` : "/", { replace: true });
    // once, from the link the page was opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div className="p-8 text-center text-sm text-muted-foreground">Opening the entry…</div>;
}
