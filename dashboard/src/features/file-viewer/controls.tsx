import { useSyncExternalStore } from "react";
import { Columns2, Rows2, WrapText } from "lucide-react";
import { Button } from "@/components/ui/button";

// Share display preferences across open tabs and views. Never store file data.
let settings = { wrap: false, split: false };
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function update(next: Partial<typeof settings>) {
  settings = { ...settings, ...next };
  listeners.forEach((listener) => listener());
}
export function useFileSettings() {
  return useSyncExternalStore(subscribe, () => settings);
}
export function WrapControl({ className }: { className?: string }) {
  const { wrap } = useFileSettings();
  return (
    <Button
      type="button"
      variant={wrap ? "secondary" : "ghost"}
      size="icon-sm"
      className={className}
      title="Wrap lines"
      aria-label="Wrap lines"
      aria-pressed={wrap}
      onClick={() => update({ wrap: !wrap })}
    >
      <WrapText />
    </Button>
  );
}
export function LayoutControl({ compact = false }: { compact?: boolean }) {
  const { split } = useFileSettings();
  if (compact)
    return (
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        title={split ? "Use unified diff" : "Use split diff"}
        aria-label="Split diff"
        aria-pressed={split}
        onClick={() => update({ split: !split })}
      >
        {split ? <Rows2 /> : <Columns2 />}
      </Button>
    );
  return (
    <div
      className="review-options review-layout"
      role="group"
      aria-label="Diff layout"
    >
      <button
        type="button"
        aria-pressed={!split}
        onClick={() => update({ split: false })}
      >
        <Rows2 />
        Unified
      </button>
      <button
        type="button"
        aria-pressed={split}
        onClick={() => update({ split: true })}
      >
        <Columns2 />
        Split
      </button>
    </div>
  );
}
