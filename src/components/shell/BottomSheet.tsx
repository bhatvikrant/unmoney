import type { ReactNode } from "react";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { cn } from "@/lib/utils";

/** A bottom sheet on every screen size: the picker pattern the original uses. */
export function BottomSheet({ open, onOpenChange, title, children, className, description, pinned, footer }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; children: ReactNode; className?: string; description?: string;
  /** Stays under the title while the rest scrolls (tabs, a select-all row). */
  pinned?: ReactNode;
  /** Stays at the bottom while the rest scrolls (the sheet's buttons). */
  footer?: ReactNode;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      {/* no description: say so, rather than have a screen reader announce one the sheet does not have */}
      <DrawerContent {...(description ? {} : { "aria-describedby": undefined })} className={cn("md:max-w-xl md:mx-auto md:rounded-t-xl", className)}>
        <DrawerHeader className="py-2">
          <DrawerTitle className="text-sm">{title}</DrawerTitle>
          {description ? <DrawerDescription>{description}</DrawerDescription> : null}
        </DrawerHeader>
        {pinned ? <div className="shrink-0 px-2">{pinned}</div> : null}
        {/* min-h-0: with a footer the sheet's own max height is the limit, and this is the part that gives */}
        <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 max-h-[70dvh]", footer ? "pb-2" : "pb-[max(1rem,env(safe-area-inset-bottom))]")}>{children}</div>
        {footer ? <div className="shrink-0 border-t px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</div> : null}
      </DrawerContent>
    </Drawer>
  );
}
