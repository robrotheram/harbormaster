import { CircleHelp } from "lucide-react";
import { Popover } from "radix-ui";
import { useId, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { keys } from "@/shared/query-keys";
import { pollUnlessBlocked, retryTransient } from "@/shared/query-policy";

type WorkerLimit = { running: number; soft_limit: number };

export function WorkerLimitSetting({ project }: { project?: string }) {
  const inputId = useId();
  const client = useQueryClient();
  const path = project
    ? `/projects/${encodeURIComponent(project)}/worker-limit`
    : "/worker-limit";
  const scope = project ? "Project" : "Global";
  const queryKey = project
    ? [...keys.project(project), "worker-limit"]
    : ["platform", "worker-limit"];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => request<WorkerLimit>(path, undefined, signal),
    retry: retryTransient,
    refetchInterval: pollUnlessBlocked(10000),
  });
  const [draft, setDraft] = useState<string>();
  const save = useMutation({
    mutationFn: (soft_limit: number) =>
      request<WorkerLimit>(path, { soft_limit }),
    onSuccess: async (updated) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, updated);
      setDraft(undefined);
      void client.invalidateQueries({ queryKey: ["start-readiness"] });
    },
  });
  if (query.isError)
    return (
      <ErrorNotice
        error={query.error}
        title={`Could not load the ${scope.toLowerCase()} worker limit`}
      />
    );
  if (!query.data) return <p className="form-note">Loading worker limit…</p>;
  const { running, soft_limit } = query.data;
  const value = draft ?? String(soft_limit);
  const valid = /^\d+$/.test(value) && Number(value) <= 2147483647;
  const changed = valid && Number(value) !== soft_limit;
  const atLimit = soft_limit > 0 && running >= soft_limit;
  return (
    <form
      className="dashboard-panel flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && !save.isPending) save.mutate(Number(value));
      }}
    >
      <div className="flex items-center gap-1">
        <label htmlFor={inputId} className="text-sm font-medium">
          {scope} worker limit
        </label>
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`About the ${scope.toLowerCase()} worker limit`}
              className="text-muted-foreground"
            >
              <CircleHelp aria-hidden="true" />
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              aria-label={`${scope} worker limit`}
              sideOffset={4}
              collisionPadding={12}
              className="z-50 w-64 max-w-[calc(100vw-24px)] rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
            >
              You’ll see a warning before starting more workers than this{" "}
              {project ? "in this project" : "across all projects"}. You can
              still start them. Set the limit to 0 to turn off warnings.
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      <span
        aria-live="polite"
        className={
          atLimit
            ? "text-xs text-amber-700 dark:text-amber-400"
            : "text-xs text-muted-foreground"
        }
      >
        {running} running or pending
        {soft_limit === 0
          ? " · Warnings off"
          : atLimit
            ? running === soft_limit
              ? " · At limit"
              : " · Above limit"
            : null}
      </span>
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        {save.isSuccess && (
          <span role="status" className="text-xs text-muted-foreground">
            Saved
          </span>
        )}
        <Input
          id={inputId}
          type="number"
          min={0}
          max={2147483647}
          step={1}
          required
          className="h-8 w-24 tabular-nums"
          value={value}
          disabled={save.isPending}
          onChange={(e) => {
            setDraft(e.target.value);
            save.reset();
          }}
        />
        <Button disabled={!changed || save.isPending}>
          {save.isPending ? "Saving…" : "Save limit"}
        </Button>
      </div>
      {save.isError && <ErrorNotice error={save.error} />}
    </form>
  );
}
