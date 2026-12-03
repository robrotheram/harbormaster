import * as React from "react";
import { cn } from "@/lib/utils";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30",
        "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        type === "file" &&
          "cursor-pointer truncate py-0 ps-0 pe-3 text-muted-foreground file:me-3 file:h-full file:cursor-pointer file:border-e file:border-input file:bg-secondary file:px-3 file:align-middle file:text-sm file:font-medium file:text-secondary-foreground enabled:hover:file:bg-accent",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
