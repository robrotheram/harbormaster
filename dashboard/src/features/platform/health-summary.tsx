import { useQuery } from "@tanstack/react-query";
import { HeartPulse } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { State } from "@/shared/components";
import { healthOptions } from "./api";

export function HealthSummary() {
  const health = useQuery(healthOptions());
  const status = health.isError
    ? "unavailable"
    : (health.data?.status ?? "checking");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          role="group"
          aria-label="Platform health"
          tabIndex={0}
          className="flex items-center gap-1 text-xs text-muted-foreground"
        >
          <HeartPulse className="size-3.5 sm:hidden" aria-hidden="true" />
          <State value={status} />
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {health.data?.version
          ? `Platform version ${health.data.version}`
          : "Platform version unavailable"}
      </TooltipContent>
    </Tooltip>
  );
}
