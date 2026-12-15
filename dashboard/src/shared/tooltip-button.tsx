import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useFullscreenPortal } from "./fullscreen";

export function TooltipButton({
  "aria-label": label,
  tooltip = label,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "title"> & {
  "aria-label": string;
  tooltip?: string;
}) {
  const portal = useFullscreenPortal();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          {...props}
          data-slot="button"
          aria-label={label}
          className={cn("disabled:pointer-events-auto", className)}
        />
      </TooltipTrigger>
      {/* An exiting Radix tooltip can dismiss itself if focus returns mid-fade. */}
      <TooltipContent
        container={portal}
        sideOffset={6}
        className="data-[state=closed]:hidden"
      >
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}
