import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEffect, type ReactNode } from "react";
import { useGoBack } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { SyncStrip } from "./SyncStatus";

export function PageHeader({ title, hideTitle, back, left, right, className, sub }: {
  title?: ReactNode; left?: ReactNode; right?: ReactNode; className?: string; sub?: ReactNode;
  /** Shows Back, which returns to the screen this one was opened from. A path says where to land when there is none (opened by a link or a reload). */
  back?: boolean | string;
  /** The title is not drawn (the bar under the header says where this is) but still names the page for the tab and screen readers. */
  hideTitle?: boolean;
}) {
  const goBack = useGoBack();
  const bare = !!hideTitle && !back && !left && !right;
  // the tab and the screen reader say which screen this is
  useEffect(() => {
    if (typeof title !== "string" || !title) return;
    // beside a list (an entry, a category) the list's own title comes back when this closes
    const before = document.title;
    document.title = `${title} · UnMoney`;
    return () => { document.title = before; };
  }, [title]);
  return (
    <header className={cn("sticky top-0 z-30 bg-background border-b", className)}>
      {/* The sides take what their buttons need and share the rest equally, so a title is cut only when the row is really full. With no title and no buttons there is no row at all. */}
      {bare ? <h1 className="sr-only">{title}</h1> : (
      <div className="mx-auto grid h-12 max-w-3xl grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-1 px-2">
        <div className="flex items-center">
          {back ? (
            <Button variant="ghost" size="icon" aria-label="Back" onClick={() => goBack(typeof back === "string" ? back : undefined)}>
              <ChevronLeft className="size-5" />
            </Button>
          ) : null}
          {left}
        </div>
        {title && !hideTitle ? <h1 className="truncate text-center font-semibold">{title}</h1> : <div>{title ? <h1 className="sr-only">{title}</h1> : null}</div>}
        <div className="flex items-center justify-end gap-0.5">{right}</div>
      </div>
      )}
      <SyncStrip />
      {sub}
    </header>
  );
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mx-auto max-w-3xl", className)}>{children}</div>;
}
