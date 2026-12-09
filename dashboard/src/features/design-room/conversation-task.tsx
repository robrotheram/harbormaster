import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ListTodo } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { boardKey } from "@/features/delivery/board-api";
import { workKeys } from "@/features/work/api";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { MarkdownPreview } from "@/shared/rendered-file";
import { endpoint, type DesignTicket } from "./room-sync";

export function ConversationTask({
  project,
  task,
  reply,
  replyDisabled,
  refresh,
}: {
  project: string;
  task: DesignTicket;
  reply: (task: DesignTicket) => void;
  replyDisabled: boolean;
  refresh: () => Promise<unknown>;
}) {
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: () =>
      request<{ work_id: string }>(endpoint(project) + "/create-ticket", {
        id: task.id,
        version: task.version ?? 1,
      }),
    onSuccess: async () => {
      await Promise.all([
        refresh(),
        client.invalidateQueries({ queryKey: boardKey(project) }),
        client.invalidateQueries({ queryKey: workKeys.list(project) }),
      ]);
    },
    onError: () => {
      void refresh();
    },
  });
  const work = task.work_id || create.data?.work_id;
  return (
    <section
      id={"design-suggestion-" + task.id}
      data-route-focus
      tabIndex={-1}
      aria-label={task.title}
      className="my-2 grid gap-2 rounded-md border bg-background p-3"
    >
      <h3 className="flex items-start gap-2 font-medium">
        <ListTodo
          size={16}
          className="mt-1 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        {task.title}
      </h3>
      {task.section && (
        <p className="text-xs text-muted-foreground">{task.section}</p>
      )}
      <MarkdownPreview text={task.description} />
      <div className="flex flex-wrap items-center gap-2">
        {work ? (
          <Button asChild size="sm" variant="outline">
            <Link
              to="/projects/$projectId/$section"
              params={{ projectId: project, section: "team" }}
              search={{ work }}
            >
              Open task in Overview
            </Link>
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending ? "Creating…" : "Create task"}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={replyDisabled}
          onClick={() => reply(task)}
        >
          Reply
        </Button>
      </div>
      {create.isError && <ErrorNotice error={create.error} />}
    </section>
  );
}
