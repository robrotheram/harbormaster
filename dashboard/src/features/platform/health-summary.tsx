import { useQuery } from "@tanstack/react-query";
import { HeartPulse } from "lucide-react";
import { State } from "@/shared/components";
import { healthOptions } from "./api";

export function HealthSummary() {
  const health = useQuery(healthOptions());
  const status = health.isError ? "unavailable" : (health.data ?? "checking");
  return (
    <div
      role="group"
      aria-label="Platform health"
      title={`Platform health: ${status}`}
      className="flex items-center gap-1 text-xs text-muted-foreground"
    >
      <HeartPulse className="size-3.5 sm:hidden" aria-hidden="true" />
      <State value={status} />
    </div>
  );
}
