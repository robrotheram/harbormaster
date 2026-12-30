import { useEffect, useState } from "react";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";

export type AnalysisRun = {
  title: string;
  startedAt?: string;
  hasOutput: boolean;
  onViewActivity: () => void;
};

function ElapsedTime({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const elapsed = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  if (!Number.isFinite(elapsed)) return null;
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor(elapsed / 60) % 60;
  const seconds = String(elapsed % 60).padStart(2, "0");
  return (
    <span
      role="timer"
      aria-label="Elapsed time"
      className="text-sm whitespace-nowrap text-muted-foreground tabular-nums"
    >
      {hours > 0 && `${hours}h `}
      {minutes}m {seconds}s elapsed
    </span>
  );
}

export function AnalysisProgress({
  run,
  compact,
}: {
  run: AnalysisRun;
  compact: boolean;
}) {
  return (
    <div
      className={
        compact
          ? "mb-3 flex flex-wrap items-center gap-x-3 gap-y-2"
          : "my-auto flex flex-col items-center gap-1 py-6 text-center"
      }
    >
      <svg
        viewBox="0 0 60 40"
        aria-hidden="true"
        className={
          compact
            ? "h-5 fill-sidebar-primary"
            : "mb-3 h-10 fill-sidebar-primary"
        }
      >
        {[12, 22, 32, 20, 38, 26, 14].map((height, index) => (
          <rect
            key={index}
            x={index * 9}
            y={40 - height}
            width={6}
            height={height}
            rx={2}
            className="analysis-progress-bar origin-bottom"
            style={{ animationDelay: `${index * 120 - 1600}ms` }}
          />
        ))}
      </svg>
      <span
        role="status"
        className={
          compact ? "font-medium" : "text-xl font-semibold tracking-tight"
        }
      >
        {run.title}
      </span>
      {run.startedAt && <ElapsedTime startedAt={run.startedAt} />}
      <Button
        type="button"
        variant={compact ? "ghost" : "outline"}
        size={compact ? "sm" : "lg"}
        className={compact ? "" : "mt-4"}
        onClick={run.onViewActivity}
      >
        <MessageSquare aria-hidden />
        View activity
      </Button>
    </div>
  );
}
