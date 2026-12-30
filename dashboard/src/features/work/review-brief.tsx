import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Bot,
  FileCode2,
  LockKeyhole,
  MessageSquarePlus,
} from "lucide-react";
import Markdown from "react-markdown";
import { useQuery } from "@tanstack/react-query";
import type { Attempt, WorkItem } from "./api";
import { instructionOptions } from "./conversation-title";
import { userMessage } from "./conversation-api";
import { reviewMessageText } from "./review-image";
import type { FilePriority } from "./review-focus";
import { Button } from "@/components/ui/button";

// Keep private chat out of the shared ticket description and provider checks.
export function AgentUpdate({
  request,
  answer,
  item,
  attempt,
}: {
  item: WorkItem;
  attempt: Attempt;
  request: string | undefined;
  answer: string;
}) {
  const [showRequest, setShowRequest] = useState(false);
  const paged =
    request === undefined &&
    !!item.specification_path &&
    attempt.id === item.latest_attempt_id;
  const saved = useQuery({
    ...instructionOptions(item.project_id, item),
    enabled: paged && showRequest,
  });
  if (!answer && !request) return null;
  return (
    <section aria-label="Private chat" className="grid min-w-0 gap-2 px-5 py-4">
      <div className="flex items-center gap-2">
        <Bot className="size-4" aria-hidden />
        <h3 className="mr-auto font-medium">
          {answer ? "Agent reply" : "Your request"}
        </h3>
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <LockKeyhole className="size-3" aria-hidden />
          Private
        </span>
      </div>
      <ReviewMessage request={request} answer={answer} />
      {!!answer && (!!request || paged) && (
        <details
          className="text-[13px]"
          onToggle={(e) => setShowRequest(e.currentTarget.open)}
        >
          <summary className="cursor-pointer py-1 text-muted-foreground">
            Your request
          </summary>
          {paged && saved.isError ? (
            <p role="alert">
              Could not load the saved request. Open Chat to read the earlier
              messages.
            </p>
          ) : paged && saved.isPending ? (
            <p role="status">Loading request…</p>
          ) : (
            <p className="mt-1 whitespace-pre-wrap">
              {request ??
                reviewMessageText(userMessage(saved.data ?? "", attempt))}
            </p>
          )}
        </details>
      )}
    </section>
  );
}

export function ReviewMessage({
  answer,
  request,
}: {
  answer: string;
  request?: string;
}) {
  const text = useRef<HTMLDivElement>(null);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el || expanded) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [request, answer, expanded]);
  return (
    <>
      <div
        ref={text}
        id={id}
        data-expanded={expanded}
        data-clipped={long && !expanded}
        className="ticket-reply message-markdown min-w-0"
      >
        {answer ? (
          <Markdown
            skipHtml
            unwrapDisallowed
            allowedElements={[
              "p",
              "strong",
              "em",
              "code",
              "pre",
              "li",
              "ol",
              "ul",
              "br",
              "blockquote",
              "h1",
              "h2",
              "h3",
            ]}
          >
            {answer}
          </Markdown>
        ) : (
          <p className="whitespace-pre-wrap">{request}</p>
        )}
      </div>
      {long && (
        <Button
          variant="link"
          size="sm"
          aria-controls={id}
          aria-expanded={expanded}
          className="h-auto justify-self-start p-0 text-foreground"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? "Show less"
            : answer
              ? "Show full reply"
              : "Show full request"}
        </Button>
      )}
    </>
  );
}

export function PriorityRating({
  priority,
  show,
}: {
  priority: FilePriority;
  show: boolean;
}) {
  if (!show) return null;
  return (
    <span
      className="review-priority"
      data-rating={priority.rating}
      title={priorityDescription(priority, show)}
    >
      {priority.rating ? priority.rating + "/5" : "Unrated"}
    </span>
  );
}

export function priorityDescription(priority: FilePriority, show: boolean) {
  const score = priority.rating
    ? "Review priority " + priority.rating + " of 5"
    : "Unrated";
  return [...(show ? [score] : []), ...priority.reasons].join(" · ");
}

export function ReviewBrief({
  suggestions,
  showRatings,
  viewed,
  onJump,
  onAsk,
}: {
  suggestions: FilePriority[];
  showRatings: boolean;
  viewed: string[];
  onJump: (path: string) => void;
  onAsk?: (question: string) => void;
}) {
  const next = suggestions.find((s) => !viewed.includes(s.path));
  if (!next && !onAsk) return null;
  return (
    <section className="review-brief" aria-label="Review actions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-medium">
          {next ? "Review next" : "Review"}
        </h3>
        {onAsk && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              onAsk(
                "Which checks did you run, what were the results, and what is still unverified?",
              )
            }
          >
            <MessageSquarePlus aria-hidden />
            Ask the team
          </Button>
        )}
      </div>
      {next && (
        <Button
          variant="ghost"
          className="ticket-next-file"
          aria-label={"Review " + next.path}
          aria-description={priorityDescription(next, showRatings)}
          onClick={() => onJump(next.path)}
        >
          <FileCode2 aria-hidden />
          <span className="grid min-w-0 flex-1 gap-1">
            <bdi className="font-mono text-[13px] wrap-anywhere">
              {next.path}
            </bdi>
            <span className="text-xs font-normal text-muted-foreground">
              {next.reason}
            </span>
          </span>
          <PriorityRating priority={next} show={showRatings} />
          <ArrowRight aria-hidden />
        </Button>
      )}
    </section>
  );
}
