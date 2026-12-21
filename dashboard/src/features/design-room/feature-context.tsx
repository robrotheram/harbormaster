import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ListTree, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useFeatures } from "@/features/delivery/feature-api";
import {
  featureStatus,
  linkedTasks,
  reviewActivity,
} from "@/features/delivery/feature-queue";
import { linkedTaskTarget } from "@/features/work/thread-context";
import { useThreadBoard } from "@/features/work/thread-titles";
import { QueryErrorNotice } from "@/shared/components";

export function FeatureContext({
  project,
  id,
  threadTitle,
}: {
  project: string;
  id: string;
  threadTitle: string;
}) {
  const features = useFeatures(project);
  const feature = features.data?.items.find((item) => item.id === id);
  const { board, cards } = useThreadBoard(project);
  if (features.isError) return <QueryErrorNotice query={features} />;
  if (!feature)
    return (
      <p
        role="status"
        className="px-[var(--thread-gutter)] py-2 text-xs text-muted-foreground"
      >
        {features.isPending ? "Loading feature…" : "Linked feature unavailable"}
      </p>
    );
  const tasks = linkedTasks(feature, cards);
  const count = feature.work_ids?.length ?? 0;
  const status = featureStatus(feature, tasks);
  return (
    <section
      aria-label="Linked feature"
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/30 px-[var(--thread-gutter)] py-1 text-xs"
    >
      <Link
        className="flex min-w-0 flex-[1_1_8rem] items-center gap-1 py-1 font-medium hover:underline"
        aria-label={`Open feature ${feature.title}`}
        title={feature.title}
        to="/projects/$projectId/$section"
        params={{ projectId: project, section: "team" }}
        search={{ feature: id }}
      >
        <span className="truncate">
          {feature.title === threadTitle ? "Open feature" : feature.title}
        </span>
        <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
      </Link>
      <span className="text-muted-foreground">{status}</span>
      {count > 0 && (
        <Dialog>
          <DialogTrigger asChild>
            <Button size="sm" variant="ghost">
              <ListTree aria-hidden /> Linked tasks ({count})
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[85dvh] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto wrap-anywhere p-4 sm:p-6">
            <DialogHeader className="pr-6 text-left">
              <DialogTitle className="leading-snug">
                {feature.title}
              </DialogTitle>
              <DialogDescription>
                The assistant uses the shared brief and task statuses. You can
                open your own chats and your teammates’ shared outputs.
              </DialogDescription>
            </DialogHeader>
            <QueryErrorNotice query={board} />
            {board.isPending && <p role="status">Loading tasks…</p>}
            {board.isSuccess && tasks.length < count && (
              <p role="status" className="text-sm text-muted-foreground">
                Some linked tasks are unavailable.
              </p>
            )}
            <ul className="divide-y border-y">
              {tasks.map((task) => {
                const target = linkedTaskTarget(task);
                return (
                  <li key={task.id}>
                    <Link
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-3 text-sm hover:bg-muted"
                      to="/projects/$projectId/$section"
                      params={{
                        projectId: project,
                        section: target.section,
                      }}
                      search={target.search}
                    >
                      <span className="grid min-w-0 flex-[1_1_9rem] gap-1">
                        <span className="font-medium">
                          {task.number ? `#${task.number} ` : ""}
                          {task.title || task.id}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {reviewActivity(task, feature)}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-medium">
                        {target.label === "Your chat" && (
                          <LockKeyhole className="size-3" aria-hidden />
                        )}
                        {target.label}
                        <ArrowUpRight className="size-3.5" aria-hidden />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
