import { DATA_MODES, dataMode, setDataMode } from "@/lib/worstCase";

const LABELS = { demo: "Demo", worst: "Worst case", empty: "Empty", one: "One", huge: "1,284 rows" } as const;

/** Dev only (break-ui): flips the data every screen renders between the real copy and the worst cases. Not part of the design. */
export function DevDataToggle() {
  const current = dataMode();
  return (
    <div role="radiogroup" aria-label="Demo data" className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-1/2 md:bottom-2 z-[200] flex -translate-x-1/2 gap-0.5 rounded-full bg-neutral-200 p-0.5 font-[system-ui] whitespace-nowrap text-[11px] text-neutral-700 shadow">
      {DATA_MODES.map((m) => (
        <button key={m} type="button" role="radio" aria-checked={m === current} onClick={() => setDataMode(m)}
          className={m === current ? "rounded-full bg-white px-2 py-0.5 text-neutral-950" : "rounded-full px-2 py-0.5"}>{LABELS[m]}</button>
      ))}
    </div>
  );
}
