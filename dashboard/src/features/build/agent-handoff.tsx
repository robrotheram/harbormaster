import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Form, Modal, QueryErrorNotice } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { APIError } from "@/shared/http";
import type { BoardCard } from "@/features/delivery/board-api";
import { loadConversationPage } from "@/features/history/history-api";
import { workApi, type WorkItem } from "@/features/work/api";
import { runHistory, userMessage } from "@/features/work/conversation-api";
import { usePersonalWork } from "@/features/work/personal-work";
import { reviewMessageText } from "@/features/work/review-image";
import { useThreadTitles } from "@/features/work/thread-titles";
import { buildScope } from "./build-launch";

async function latestExchange(item: WorkItem, signal: AbortSignal) {
  const project = item.project_id;
  const attempts = await workApi.attempts(project, item.id, signal);
  const run = attempts.find((a) => a.id === item.latest_attempt_id);
  if (
    !run ||
    run.chat_access !== "owner" ||
    run.workspace_id !== item.workspace_id
  )
    throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
  if (!run.task_id) return "";
  const {
    page: { records },
  } = await loadConversationPage(project, run.workspace_id, 0, (before) =>
    runHistory(project, run, before, signal),
  );
  const request = records.findLast((r) => r.kind === "user.message");
  const answer = records.findLast((r) => r.kind === "assistant.message");
  return [
    request?.content &&
      !request.redacted &&
      "Request\n" + reviewMessageText(userMessage(request.content, run)),
    answer?.content &&
      !answer.redacted &&
      (!request || answer.seq > request.seq) &&
      "Reply\n" + answer.content.trim(),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function AgentHandoff({
  source,
  reference,
  space,
  targets,
  cards,
  close,
}: {
  source: WorkItem;
  reference: string;
  space: string;
  targets: WorkItem[];
  cards: ReadonlyMap<string, BoardCard>;
  close: () => void;
}) {
  const project = source.project_id;
  const navigate = useNavigate();
  const added = useRef(false);
  const { drafts, focusComposer } = usePersonalWork();
  const { titles } = useThreadTitles(project, targets, cards);
  const [target, setTarget] = useState("");
  const [edited, setEdited] = useState<string>();
  const exchange = useQuery({
    ...privateContentOptions,
    queryKey: [
      "project",
      project,
      "handoff",
      source.id,
      source.latest_attempt_id,
    ],
    queryFn: ({ signal }) => latestExchange(source, signal),
    staleTime: Infinity,
    retry: false,
  });
  const note = edited ?? exchange.data ?? "";
  const valid =
    (!target || targets.some((t) => t.id === target)) &&
    !!note.trim() &&
    exchange.isSuccess;
  function add() {
    if (!valid) return;
    const key = target || buildScope(project, space);
    drafts.set(
      key,
      [
        drafts.get(key),
        "Context from " + reference + " (for reference only)\n" + note.trim(),
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
    added.current = true;
    close();
    if (target) {
      focusComposer.current = target;
      void navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project, section: "work" },
        search: { work: target, view: "conversation" },
      });
    }
  }
  return (
    <Modal
      title={"Hand off context from " + reference}
      onClose={close}
      onCloseAutoFocus={(event) => {
        if (!added.current) return;
        event.preventDefault();
        if (!target) document.getElementById("add-agent")?.focus();
      }}
    >
      <Form onSubmit={add}>
        <label>
          Destination
          <NativeSelect
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            <option value="">New agent in this workspace</option>
            {targets.map((item) => (
              <option key={item.id} value={item.id}>
                #{cards.get(item.id)?.number || item.id.slice(-7)} ·{" "}
                {titles.get(item.id)}
              </option>
            ))}
          </NativeSelect>
        </label>
        <QueryErrorNotice query={exchange} />
        {exchange.isPending ? (
          <p role="status">Loading the latest exchange…</p>
        ) : (
          exchange.isSuccess && (
            <label>
              Context
              <Textarea
                className="min-h-32 max-h-[40dvh]"
                rows={8}
                value={note}
                onChange={(e) => setEdited(e.target.value)}
                placeholder="Summarize what the next agent needs to know…"
              />
            </label>
          )
        )}
        <p className="text-sm text-muted-foreground">
          Review the draft before sending. Uncommitted edits stay in the
          original checkout.
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid}>
            Add to draft
          </Button>
        </div>
      </Form>
    </Modal>
  );
}
