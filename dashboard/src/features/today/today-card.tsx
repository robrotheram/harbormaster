import type { ReactNode } from "react";
import {
  CircleAlert,
  FolderGit2,
  ListChecks,
  MessagesSquare,
  PanelsTopLeft,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

const sections = {
  Conversations: {
    icon: MessagesSquare,
    color: "text-cyan-700 dark:text-cyan-400",
  },
  "My work": { icon: ListChecks, color: "text-blue-600 dark:text-blue-400" },
  "My workspaces": {
    icon: PanelsTopLeft,
    color: "text-violet-600 dark:text-violet-400",
  },
  "Needs attention": {
    icon: CircleAlert,
    color: "text-amber-600 dark:text-amber-400",
  },
  "My projects": {
    icon: FolderGit2,
    color: "text-teal-700 dark:text-teal-400",
  },
};

export function TodayCard({
  title,
  count,
  controls,
  children,
}: {
  title: keyof typeof sections;
  count?: number;
  controls?: ReactNode;
  children: ReactNode;
}) {
  const { icon: Icon, color } = sections[title];
  return (
    <section
      aria-label={title}
      className="dashboard-panel min-w-0 shadow-xs dark:shadow-none"
    >
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 rounded-t-[inherit] border-b bg-muted/40 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon aria-hidden size={19} className={color + " shrink-0"} />
          <h2 className="min-w-0 text-base font-semibold tracking-tight wrap-anywhere">
            {title}
          </h2>
          {count !== undefined && (
            <Badge
              variant="secondary"
              className={cn(
                "min-w-5 px-1.5 py-0 tabular-nums text-muted-foreground",
                title === "Needs attention" &&
                  count > 0 &&
                  "bg-amber-500/15 text-amber-800 dark:text-amber-300",
              )}
            >
              {count}
            </Badge>
          )}
        </div>
        {controls}
      </div>
      <div className="px-4 sm:px-5">{children}</div>
    </section>
  );
}
