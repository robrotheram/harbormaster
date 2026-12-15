import { useEffect, useRef, useState } from "react";
import { request } from "@/shared/http";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Minus, Play, Square, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/shared/components";
import { keys } from "@/shared/query-keys";
import type { Project, Workspace } from "@/shared/types";
import { workspacesApi } from "@/features/workspaces/api";
import { useWorkerPowerRequest } from "@/features/workspaces/worker-power-request";
import { snapshotOptions } from "./api";

export type WorkerAction = "start" | "stop" | "delete";
export type WorkerBatch = { action: WorkerAction; workers: Workspace[] };
const actionLabels = { start: "Start", stop: "Stop", delete: "Delete" };

export function WorkerCheckbox({
  label,
  checked,
  indeterminate = false,
  disabled = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <label className="worker-checkbox">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        ref={(input) => {
          if (input) input.indeterminate = indeterminate;
        }}
        onChange={onChange}
      />
      <span className="worker-checkbox-mark" aria-hidden="true">
        {indeterminate ? <Minus /> : <Check />}
      </span>
    </label>
  );
}

type SelectionProps = {
  visible: Workspace[];
  checked: Set<string>;
  onChange: (ids: Set<string>) => void;
};

export function SelectAllWorkers({
  visible,
  checked,
  onChange,
}: SelectionProps) {
  const count = visible.filter((worker) => checked.has(worker.id)).length;
  const all = count > 0 && count === visible.length;
  return (
    <WorkerCheckbox
      label="Select all visible workers"
      checked={all}
      disabled={!visible.length}
      indeterminate={count > 0 && !all}
      onChange={() =>
        onChange(new Set(all ? [] : visible.map((worker) => worker.id)))
      }
    />
  );
}

export function WorkerSelection({
  visible,
  checked,
  onChange,
  onAction,
}: SelectionProps & { onAction: (batch: WorkerBatch) => void }) {
  const chosen = visible.filter((worker) => checked.has(worker.id));
  if (!chosen.length) return null;
  return (
    <div
      className="worker-selection"
      role="group"
      aria-label="Selected worker actions"
    >
      <div className="worker-selection-summary">
        <span>{chosen.length} selected</span>
        {chosen.length < visible.length && (
          <Button
            size="sm"
            variant="link"
            className="md:hidden"
            onClick={() =>
              onChange(new Set(visible.map((worker) => worker.id)))
            }
          >
            Select all
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Clear worker selection"
          onClick={() => onChange(new Set())}
        >
          <X />
        </Button>
      </div>
      <div className="worker-selection-actions">
        {(["start", "stop", "delete"] as const).map((action) => {
          const Icon =
            action === "start" ? Play : action === "stop" ? Square : Trash2;
          return (
            <Button
              key={action}
              size="sm"
              variant={action === "delete" ? "destructive" : "outline"}
              aria-label={`${actionLabels[action]} selected workers`}
              onClick={() => onAction({ action, workers: chosen })}
            >
              <Icon />
              {actionLabels[action]}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

type Result = {
  status: "queued" | "running" | "succeeded" | "failed";
  error?: string;
};
export function BulkWorkerAction({
  batch,
  projects,
  onSucceeded,
  onClose,
}: {
  batch: WorkerBatch;
  projects: Project[];
  onSucceeded: (id: string) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const requestPower = useWorkerPowerRequest();
  const [results, setResults] = useState<Record<string, Result>>({});
  const [running, setRunning] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const deliveryKeys = useRef(new Map<string, string>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { action, workers } = batch;
  const succeeded = Object.values(results).filter(
    (r) => r.status === "succeeded",
  ).length;
  const failed = Object.values(results).filter(
    (r) => r.status === "failed",
  ).length;
  const attempted = Object.keys(results).length > 0;
  const ids = workers.map((w) => w.id);
  const preview = useQuery({
    queryKey: ["worker-limit-preview", ids],
    queryFn: ({ signal }) =>
      request<{ projects: Record<string, number>; global: number }>(
        "/worker-limit/check",
        { workspace_ids: ids },
        signal,
        5000,
      ),
    enabled: action === "start" && !attempted,
    retry: false,
    gcTime: 0,
  });
  async function execute() {
    if (inFlight.current) return;
    const targets = workers.filter(
      (w) => results[w.id]?.status !== "succeeded",
    );
    inFlight.current = true;
    setRunning(true);
    setResults((current) => ({
      ...current,
      ...Object.fromEntries(
        targets.map((w) => [w.id, { status: "queued" as const }]),
      ),
    }));
    // Queued starts may continue across navigation within this signed-in session.
    const projectList = client
      .getQueryCache()
      .find({ queryKey: keys.projects, exact: true });
    let next = 0;
    async function consume() {
      while (
        next < targets.length &&
        (mounted.current ||
          (action === "start" &&
            projectList &&
            client
              .getQueryCache()
              .find({ queryKey: keys.projects, exact: true }) === projectList))
      ) {
        const worker = targets[next++];
        if (mounted.current)
          setResults((current) => ({
            ...current,
            [worker.id]: { status: "running" },
          }));
        let key = deliveryKeys.current.get(worker.id);
        if (!key) {
          key = crypto.randomUUID();
          deliveryKeys.current.set(worker.id, key);
        }
        try {
          if (action === "delete") await workspacesApi.delete(worker.id);
          else await requestPower(worker, worker.project_id, action, key);
          if (mounted.current) {
            setResults((current) => ({
              ...current,
              [worker.id]: { status: "succeeded" },
            }));
            onSucceeded(worker.id);
          }
          if (action === "delete")
            void client.invalidateQueries({
              queryKey: keys.project(worker.project_id),
            });
        } catch (error) {
          if (mounted.current)
            setResults((current) => ({
              ...current,
              [worker.id]: {
                status: "failed",
                error:
                  error instanceof Error
                    ? error.message
                    : "The request could not finish. Retry this worker.",
              },
            }));
        }
      }
    }
    try {
      // Bound simultaneous lifecycle requests; a failed worker does not stop the batch.
      await Promise.all(
        Array.from({ length: Math.min(3, targets.length) }, consume),
      );
    } finally {
      inFlight.current = false;
      if (mounted.current) setRunning(false);
      void client.invalidateQueries({ queryKey: snapshotOptions().queryKey });
    }
  }
  const close = () => {
    if (!inFlight.current || action === "start") onClose();
  };
  return (
    <Modal
      title={`${actionLabels[action]} ${workers.length} ${workers.length === 1 ? "worker" : "workers"}`}
      onClose={close}
    >
      <p className="form-note">
        {action === "delete"
          ? "Remove these workers from Harbormaster. Compute must stop successfully first. Private disks and saved evidence remain on the host."
          : action === "stop"
            ? "Stop compute for these workers while keeping files and history. Workers with active work may refuse to stop."
            : "Start these workers using their current settings and the available runtime capacity."}
      </p>
      {action === "start" && !attempted && (
        <div
          aria-live="polite"
          className="space-y-1 text-sm text-amber-700 dark:text-amber-400"
        >
          {preview.isPending && (
            <p className="form-note">Checking worker limits…</p>
          )}
          {preview.isError && (
            <p>
              Could not check worker limits. You can still start the workers.
            </p>
          )}
          {Object.entries(preview.data?.projects ?? {}).map(([id, limit]) => (
            <p key={id}>
              {projects.find((p) => p.id === id)?.name ?? id} would exceed its
              worker limit of {limit} {limit === 1 ? "worker" : "workers"}.
            </p>
          ))}
          {!!preview.data?.global && (
            <p>
              This selection would exceed the global worker limit of{" "}
              {preview.data.global}{" "}
              {preview.data.global === 1 ? "worker" : "workers"}.
            </p>
          )}
        </div>
      )}
      <div className="bulk-worker-list">
        {workers.map((worker) => {
          const result = results[worker.id];
          return (
            <div
              key={worker.id}
              className="bulk-worker-result"
              data-result={result?.status || "selected"}
            >
              <div>
                <strong>{worker.name || worker.id}</strong>
                <span>
                  {projects.find((p) => p.id === worker.project_id)?.name ||
                    worker.project_id}
                </span>
                {result?.error && <p role="alert">{result.error}</p>}
              </div>
              <span className="bulk-worker-status">
                {result?.status === "running" ? (
                  <>
                    <Loader2 className="size-3 animate-spin" />
                    Working…
                  </>
                ) : result?.status === "succeeded" ? (
                  <>
                    <Check className="size-3" />
                    {action === "delete"
                      ? "Deleted"
                      : `${actionLabels[action]} requested`}
                  </>
                ) : result?.status === "failed" ? (
                  "Failed"
                ) : result?.status === "queued" ? (
                  "Queued"
                ) : (
                  worker.state.toLowerCase()
                )}
              </span>
            </div>
          );
        })}
      </div>
      {attempted && (
        <p role="status" className="text-xs text-muted-foreground">
          {running
            ? `${succeeded + failed} of ${workers.length} processed`
            : `${succeeded} succeeded${failed ? `, ${failed} failed` : ""}`}
        </p>
      )}
      {running && (
        <p className="form-note">
          {action === "start"
            ? "You can close this dialog while the workers start."
            : "Keep this dialog open until the requests finish."}
        </p>
      )}
      <div className="form-actions">
        <Button
          variant="outline"
          disabled={running && action !== "start"}
          onClick={close}
        >
          {attempted ? "Close" : "Cancel"}
        </Button>
        {(!attempted || failed > 0 || running) && (
          <Button
            variant={action === "delete" ? "destructive" : "default"}
            disabled={running}
            onClick={execute}
          >
            {running
              ? "Processing…"
              : attempted
                ? `Retry ${failed} failed`
                : `${actionLabels[action]} ${workers.length} ${workers.length === 1 ? "worker" : "workers"}`}
          </Button>
        )}
      </div>
    </Modal>
  );
}
