import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Loader2, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/shared/components";
import type { Workspace } from "@/shared/types";
import {
  useLastWorkerPower,
  useWorkerPowerRequest,
} from "./worker-power-request";
import { StartWorker } from "./start-worker";

export function WorkerPower({
  worker,
  project,
  compact = false,
  disabled = false,
}: {
  worker: Workspace;
  project: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const navigate = useNavigate();
  const [review, setReview] = useState(false);
  const last = useLastWorkerPower(worker.id);
  const change = useWorkerPowerRequest();
  const pending =
    last?.status === "pending" ? last.operation.action : undefined;
  const starting =
    pending === "start" ||
    (worker.state === "STARTING" &&
      worker.startup_reason !== "WORKSPACE_UNSCHEDULABLE");
  const stopping = pending === "stop" || worker.state === "STOPPING";
  const busy = starting || stopping;
  const action = worker.ready ? "stop" : "start";
  const enabled =
    !disabled && !busy && (!worker.ready || worker.state === "READY");
  const submit = (requested: "start" | "stop") => {
    if (!enabled || requested !== action) return;
    const key =
      last?.status === "error" && last.operation.action === action
        ? last.operation.key
        : crypto.randomUUID();
    // The cached mutation owns the result and remains observable after this view unmounts.
    void change(worker, project, action, key).catch(() => {});
    setReview(false);
  };
  const Icon = busy ? Loader2 : worker.ready ? Square : Play;
  const label = starting
    ? "Starting…"
    : stopping
      ? "Stopping…"
      : worker.ready
        ? compact
          ? "Stop"
          : "Stop worker"
        : compact
          ? "Start"
          : "Check & start";
  return (
    <>
      <Button
        variant={compact || worker.ready ? "outline" : "default"}
        size={compact ? "sm" : "default"}
        disabled={!enabled}
        onClick={() => (worker.ready ? submit("stop") : setReview(true))}
      >
        <Icon className={busy ? "loading-spinner" : undefined} />
        {label}
      </Button>
      {last?.status === "error" &&
        !review &&
        last.operation.action === action && (
          <div className="basis-full text-left">
            <ErrorNotice error={last.error} />
          </div>
        )}
      {review && action === "start" && (
        <StartWorker
          workspace={worker}
          onClose={() => setReview(false)}
          onStart={() => submit("start")}
          onSettings={() => {
            setReview(false);
            void navigate({
              to: "/projects/$projectId/workspaces/$workerId",
              params: { projectId: project, workerId: worker.id },
              search: { panel: "settings" },
            });
          }}
        />
      )}
    </>
  );
}
