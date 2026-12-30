import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import type { DataPage, LinkedSelection, TimeSeries } from "./api";

export function utcTime(value: string) {
  return new Date(value)
    .toISOString()
    .replace("T", " ")
    .replace(/(\.000)?Z$/, " UTC");
}

export function FrameControls({
  timeline,
  frame,
  shown,
  change,
  busy,
  failed,
}: {
  timeline: TimeSeries;
  frame: number;
  shown?: number;
  change: (frame: number) => void;
  busy: boolean;
  failed: boolean;
}) {
  const [playing, setPlaying] = useState(false);
  const { frames, cadence_seconds } = timeline;
  const last = frames.length - 1;
  const gap =
    shown !== undefined &&
    shown > 0 &&
    cadence_seconds &&
    (Date.parse(frames[shown]) - Date.parse(frames[shown - 1])) / 1000 >
      cadence_seconds;
  useEffect(() => {
    if (!playing) return;
    if (failed || frame === last) {
      setPlaying(false);
      return;
    }
    if (busy || frame !== shown) return;
    const timer = setTimeout(() => change(frame + 1), 1000);
    return () => clearTimeout(timer);
  }, [frame, shown, change, last, busy, playing, failed]);
  function seek(target: number) {
    setPlaying(false);
    change(target);
  }
  return (
    <div className="@container flex flex-wrap items-center gap-2 text-sm tabular-nums">
      <div
        role="group"
        aria-label="Playback"
        className="flex shrink-0 rounded-md bg-muted/50"
      >
        <TooltipButton
          variant="ghost"
          size="icon"
          aria-label="Previous frame"
          disabled={!frame}
          onClick={() => seek(frame - 1)}
        >
          <ChevronLeft />
        </TooltipButton>
        <TooltipButton
          variant="ghost"
          size="icon"
          aria-label={playing ? "Pause playback" : "Play observations"}
          disabled={last === 0}
          onClick={() => {
            if (!playing && frame === last) change(0);
            setPlaying(!playing);
          }}
        >
          {playing ? <Pause /> : <Play />}
        </TooltipButton>
        <TooltipButton
          variant="ghost"
          size="icon"
          aria-label="Next frame"
          disabled={frame === last}
          onClick={() => seek(frame + 1)}
        >
          <ChevronRight />
        </TooltipButton>
      </div>
      <NativeSelect
        size="sm"
        wrapperClassName="order-last @md:order-none @md:w-fit"
        aria-label="Observation time"
        value={frame}
        onChange={(e) => seek(Number(e.target.value))}
      >
        {frames.map((stamp, i) => (
          <option key={stamp} value={i}>
            {utcTime(stamp)}
          </option>
        ))}
      </NativeSelect>
      <span
        role="status"
        className="min-w-0 flex-1 text-xs text-muted-foreground"
      >
        {failed
          ? "Frame unavailable"
          : busy && frame !== shown
            ? shown === undefined
              ? "Loading…"
              : "Showing " + utcTime(frames[shown])
            : `${frame + 1} of ${frames.length}`}
        {gap && !failed ? " · Gap since previous observation" : ""}
      </span>
    </div>
  );
}

export function BinControls({
  count,
  log,
  apply,
}: {
  count: number;
  log: boolean;
  apply: (bins: number, log: boolean) => void;
}) {
  const [draft, setDraft] = useState(String(count));
  return (
    <form
      className="flex flex-wrap items-center gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        apply(Number(draft), log);
      }}
    >
      <label className="flex items-center gap-2">
        Bins
        <Input
          className="w-20"
          type="number"
          min={1}
          max={100}
          required
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <Button
        variant="outline"
        size="sm"
        type="submit"
        disabled={Number(draft) === count}
      >
        Apply
      </Button>
      <label className="flex items-center gap-2">
        <Checkbox
          checked={log}
          onCheckedChange={(v) => apply(count, v === true)}
        />
        Log bins
      </label>
    </form>
  );
}

export function LinkedControls({
  page,
  link,
  showPicker = true,
}: {
  page: DataPage;
  link: LinkedSelection;
  showPicker?: boolean;
}) {
  if (!showPicker && !link.ids.size) return null;
  const column = page.columns.findIndex((c) => c.name === link.field);
  const ids = new Set(
    page.rows
      .map((row) => row[column])
      .filter((v) => v != null)
      .map(String),
  );
  const missing = [...link.ids].filter((id) => !ids.has(id)).length;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {showPicker && (
        <label className="flex min-w-0 items-center gap-2">
          {link.field}
          <NativeSelect
            size="sm"
            wrapperClassName="w-fit max-w-60"
            aria-label={`Select ${link.field}`}
            value={link.ids.size === 1 && !missing ? [...link.ids][0] : ""}
            onChange={(e) =>
              link.select(new Set(e.target.value ? [e.target.value] : []))
            }
          >
            <option value="">All</option>
            {[...ids].map((id) => (
              <option key={id}>{id}</option>
            ))}
          </NativeSelect>
        </label>
      )}
      {link.ids.size > 0 && (
        <>
          <span role="status">
            {link.ids.size} selected
            {missing > 0 ? ` · ${missing} absent from this view` : ""}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => link.select(new Set())}
          >
            Clear selection
          </Button>
        </>
      )}
    </div>
  );
}
