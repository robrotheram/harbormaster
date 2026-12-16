import { taskTemplate } from "./task-templates";
import { ShieldCheck } from "lucide-react";
import { bytes, date } from "@/shared/format";
import type { Project, Workspace } from "@/shared/types";

export function runtimeName(runtime?: string) {
  if (runtime === "kata") return "Kata Containers";
  if (runtime === "firecracker") return "Firecracker";
  if (runtime === "docker") return "Docker";
  return runtime || "Unknown";
}
export function WorkerRuntimeDetails({
  worker: w,
  project,
}: {
  worker: Workspace;
  project?: Project;
}) {
  return (
    <section className="settings-panel" aria-labelledby="runtime-details-title">
      <h2 id="runtime-details-title" className="settings-panel-title">
        Runtime details
      </h2>
      <dl className="worker-detail-facts">
        {[
          ["Project", project?.name || w.project_id],
          ["Worker ID", w.id],
          [
            "Agent",
            taskTemplate(w.template_id)?.name || w.agent_kind || "Unknown",
          ],
          ["Runtime", runtimeName(w.runtime_type)],
          ["Isolation", w.isolation_status || "Unknown"],
          ["Network", w.network_status || "Unknown"],
          ["CPU allocation", `${w.cpu_limit} cores`],
          ["Memory allocation", bytes(w.memory_limit_bytes)],
          [
            "Observed CPU",
            w.cpu_cores == null ? "Unknown" : `${w.cpu_cores} cores`,
          ],
          ["Observed memory", bytes(w.memory_bytes)],
          ["Updated", date(w.updated_at)],
        ].map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <ShieldCheck size={14} className="shrink-0 mt-0.5" />
        Isolation and networking reflect runtime observations. The runtime name
        alone does not verify either.
      </p>
    </section>
  );
}
