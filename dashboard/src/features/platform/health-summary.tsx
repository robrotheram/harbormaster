import { Button } from "@/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Popover } from "radix-ui";
import { label } from "@/shared/format";
import { useMediaQuery } from "@/shared/use-media-query";
import { State } from "@/shared/components";
import { healthOptions } from "./api";

export function HealthSummary() {
  const health = useQuery(healthOptions());
  const status = health.isError
    ? "unavailable"
    : (health.data?.status ?? "checking");
  const tapForDetails = useMediaQuery("(width < 40rem), (hover: none)");
  const version = health.data?.version
    ? `Platform version ${health.data.version}`
    : "Platform version unavailable";

  if (tapForDetails) {
    return (
      <Popover.Root>
        <Popover.Trigger asChild>
          <Button
            variant="ghost"
            type="button"
            aria-label={`Platform health: ${label(status)}`}
            className="min-h-11 px-0"
          >
            <State value={status} />
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label="Platform health"
            side="bottom"
            sideOffset={4}
            collisionPadding={8}
            className="z-50 max-w-(--radix-popover-content-available-width) rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md [overflow-wrap:anywhere]"
          >
            {version}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          role="group"
          aria-label="Platform health"
          tabIndex={0}
          className="flex items-center gap-1 text-xs text-muted-foreground"
        >
          <State value={status} />
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {version}
      </TooltipContent>
    </Tooltip>
  );
}
