import { useSyncExternalStore } from "react";
import { Columns2, Rows2, WrapText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";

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
    <TooltipButton
      variant={wrap ? "secondary" : "ghost"}
      size="icon-sm"
      className={className}
      aria-label="Wrap lines"
      aria-pressed={wrap}
      onClick={() => update({ wrap: !wrap })}
    >
      <WrapText aria-hidden="true" />
    </TooltipButton>
  );
}
export function LayoutControl({ compact = false }: { compact?: boolean }) {
  const { split } = useFileSettings();
  if (compact)
    return (
      <TooltipButton
        size="icon-sm"
        variant="ghost"
        tooltip={split ? "Use unified diff" : "Use split diff"}
        aria-label="Split diff"
        aria-pressed={split}
        onClick={() => update({ split: !split })}
      >
        {split ? <Rows2 aria-hidden="true" /> : <Columns2 aria-hidden="true" />}
      </TooltipButton>
    );
  return (
    <div
      className="review-options review-layout"
      role="group"
      aria-label="Diff layout"
    >
      <Button
        size="sm"
        variant="ghost"
        type="button"
        aria-pressed={!split}
        onClick={() => update({ split: false })}
      >
        <Rows2 />
        Unified
      </Button>
      <Button
        size="sm"
        variant="ghost"
        type="button"
        aria-pressed={split}
        onClick={() => update({ split: true })}
      >
        <Columns2 />
        Split
      </Button>
    </div>
  );
}
