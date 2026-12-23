import {
  Check,
  CircleDashed,
  FileCode2,
  GitPullRequest,
  LoaderCircle,
  MessagesSquare,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Attempt, WorkItem } from "@/features/work/api";
import { workStage } from "@/features/work/stages";
import { threadState } from "./space-navigation";

export function BuildProgress({
  item,
  attempt,
  reply,
  onChat,
  onFiles,
  onReview,
}: {
  item: WorkItem;
  attempt: Attempt;
  reply: string;
  onChat: () => void;
  onFiles: () => void;
  onReview: () => void;
}) {
  const stage = workStage(item.state);
  const waiting = stage === "running" && !attempt.task_id;
  const ready = stage === "review";
  const finished = stage === "done";
  const active = stage === "running" || stage === "queued";
  const title =
    attempt.state === "cancel_requested"
      ? "Stopping the agent…"
      : waiting
        ? "Preparing the worker"
        : active
          ? "Agent is working"
          : ready
            ? "Ready for your review"
            : threadState(item);
  const steps = ["Request sent", "Agent working", "Human review"];
  const step = waiting ? 1 : active ? 2 : ready ? 3 : 4;
  return (
    <div className="workspace-output">
      <section
        className="mx-auto mt-[clamp(6px,5vh,54px)] w-full max-w-lg space-y-5"
        aria-label="Build progress"
      >
        <h3
          aria-live="polite"
          className="flex items-center gap-2 text-lg font-semibold tracking-tight"
        >
          {active && (
            <LoaderCircle
              className="size-4 motion-safe:animate-spin"
              aria-hidden
            />
          )}
          {title}
        </h3>
        {(active || ready) && (
          <ol className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            {steps.map((label, index) => {
              const current = index + 1 === step;
              const Icon = index + 1 < step ? Check : CircleDashed;
              return (
                <li
                  key={label}
                  aria-current={current ? "step" : undefined}
                  className={
                    "flex items-center gap-1.5 " +
                    (current ? "font-medium" : "text-muted-foreground")
                  }
                >
                  <Icon size={14} aria-hidden />
                  {label}
                </li>
              );
            })}
          </ol>
        )}
        <p className="line-clamp-5 whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere text-muted-foreground">
          {reply.trim().slice(-600) ||
            (active
              ? "Follow the agent’s activity or inspect the files as they change. A web app will appear here if the agent starts one."
              : ready
                ? "Inspect the changes and test the result before accepting it."
                : finished
                  ? "Open the files or conversation to revisit this work."
                  : "Check the conversation for details before continuing.")}
        </p>
        <div className="flex flex-wrap gap-2">
          {ready && (
            <Button size="sm" onClick={onReview}>
              <GitPullRequest /> Review changes
            </Button>
          )}
          <Button
            size="sm"
            variant={ready ? "outline" : "default"}
            onClick={onChat}
          >
            <MessagesSquare /> View activity
          </Button>
          <Button size="sm" variant="outline" onClick={onFiles}>
            <FileCode2 />{" "}
            {item.file_space === "worktree" ? "Open editor" : "Open files"}
          </Button>
        </div>
      </section>
    </div>
  );
}
