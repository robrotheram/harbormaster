import { TooltipButton } from "@/shared/tooltip-button";
import { Checkbox } from "@/components/ui/checkbox";
import { reviewLocation, type Thread } from "./review-context";
import { PanelResize } from "./panel-resize";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCheck,
  CornerDownRight,
  MessageSquare,
  MessagesSquare,
  RotateCcw,
  Send,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ErrorNotice } from "@/shared/components";
import { APIError, request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { usePlatformAdmin } from "../auth/session";
import type { LineReference } from "../file-viewer/file-code";
import type { Roster } from "./responsibility";
import type { Attempt, WorkItem } from "./api";

export type Anchor = {
  path: string;
  version: string;
  line?: LineReference;
  attempt: string;
};
export type Target =
  | Anchor
  | { thread: string; author: string; resolve?: boolean }
  | { question: string; version: string; attempt: string };
type Discussion = { items: Thread[] };

async function loadDiscussion(
  path: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const data = await request<Discussion>(path, body, signal);
  if (
    !Array.isArray(data?.items) ||
    data.items.some((thread) => !thread?.messages?.[0]?.author)
  )
    throw new APIError("SERVICE_UNAVAILABLE", 503);
  return data;
}

export function useDiscussion(item: WorkItem) {
  const path = `/projects/${encodeURIComponent(item.project_id)}/checkouts/${encodeURIComponent(item.id)}/discussion`;
  const queryKey = ["project", item.project_id, "review-discussion", item.id];
  const client = useQueryClient();
  const query = useQuery({
    ...privateContentOptions,
    queryKey,
    queryFn: ({ signal }) => loadDiscussion(path, undefined, signal),
    refetchInterval: 8000,
    retry: false,
    enabled: !!item.latest_attempt_id,
  });
  const post = useMutation({
    mutationFn: (body: Record<string, unknown>) => loadDiscussion(path, body),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
    },
    onError: () => void query.refetch(),
  });
  return { query, post, threads: query.data?.items ?? [] };
}

export function memberName(roster: Roster | undefined, id?: string) {
  if (!id) return "Unassigned";
  if (id === "operator") return "Operator";
  return (
    roster?.items?.find((m) => m.user_id === id)?.email ||
    (id === roster?.user_id ? "You" : "Project member")
  );
}

export function ReviewDiscussion({
  discussion,
  target,
  setTarget,
  onJump,
  onClose,
  roster,
  latest,
  previousFeedback,
  resolved,
  setResolved,
  version,
  attempt,
  canBlock,
  paths,
}: {
  discussion: ReturnType<typeof useDiscussion>;
  target?: Target;
  setTarget: (target?: Target) => void;
  onClose: () => void;
  onJump: (path: string, line?: LineReference) => void;
  roster?: Roster;
  latest?: Attempt;
  previousFeedback: boolean;
  resolved: boolean;
  setResolved: (resolved: boolean) => void;
  version?: string;
  attempt?: string;
  canBlock: boolean;
  paths: string[];
}) {
  const { query, post, threads } = discussion;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [blockingKey, setBlockingKey] = useState<string>();
  const key = JSON.stringify(target ?? attempt);
  const question = target && "question" in target ? target : undefined;
  const draft = drafts[key] ?? question?.question ?? "";
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const reply = target && "thread" in target ? target : undefined;
  const resolving = !!reply?.resolve;
  const objection = reply?.resolve
    ? threads.find((t) => t.id === reply.thread)
    : undefined;
  const anchor = target && "path" in target ? target : undefined;
  const basis = question ?? anchor;
  const stale =
    basis && (basis.version !== version || basis.attempt !== attempt);
  const offerBlock = canBlock && version && !question && !reply && !stale;
  const revisionKey = JSON.stringify([key, version]);
  const blocking = !!offerBlock && blockingKey === revisionKey;
  useEffect(() => {
    if (!target) return;
    input.current?.focus();
    setResolved(false);
  }, [target, setResolved]);
  const open = threads.filter((t) => !t.resolved_by);
  const done = threads.length - open.length;
  const visible = resolved
    ? threads.filter((t) => t.resolved_by)
    : [...open.filter((t) => t.blocking), ...open.filter((t) => !t.blocking)];
  const submit = () => {
    if (!draft.trim() || post.isPending || stale) return;
    const body = reply
      ? { action: resolving ? "resolve" : "reply", thread: reply.thread }
      : {
          action: "comment",
          attempt,
          version: blocking ? version : question?.version,
          blocking: blocking || undefined,
          ...anchor,
        };
    post.mutate(
      { ...body, text: draft.trim() },
      {
        onSuccess: (data) => {
          setDrafts((prev) => ({ ...prev, [key]: "" }));
          setBlockingKey(undefined);
          setTarget();
          setResolved(false);
          requestAnimationFrame(() => {
            const el = list.current;
            const id = reply?.thread ?? data.items.at(-1)?.id;
            if (id)
              el?.querySelector(`[data-thread="${id}"]`)?.scrollIntoView({
                block: "nearest",
              });
          });
        },
      },
    );
  };
  return (
    <aside
      data-resizable-panel
      className="review-discussion"
      aria-label="Review discussion"
    >
      <div className="review-strip">
        <MessagesSquare />
        <h3>Discussion</h3>
        <TooltipButton
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label="Close discussion"
        >
          <X />
        </TooltipButton>
        <PanelResize panel="discussion" />
      </div>
      <div className="review-tabs">
        <div className="review-options">
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={!resolved}
            onClick={() => setResolved(false)}
          >
            Open {query.isSuccess && open.length}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={resolved}
            onClick={() => setResolved(true)}
          >
            Resolved {query.isSuccess && done}
          </Button>
        </div>
      </div>
      <div className="review-posts" ref={list}>
        {latest?.review_feedback && (
          <div className="review-feedback">
            <strong>
              {previousFeedback ? "Previous feedback" : "Changes requested"}
            </strong>
            <p>{latest.review_feedback}</p>
          </div>
        )}
        {query.error ? (
          <ErrorNotice error={query.error} />
        ) : query.isLoading ? (
          <p role="status">Loading comments…</p>
        ) : (
          !visible.length && (
            <div className="review-empty">
              <MessagesSquare />
              <strong>
                {resolved
                  ? "No resolved discussions"
                  : done
                    ? "All discussions resolved"
                    : "No open comments"}
              </strong>
              {!resolved && attempt && (
                <span>
                  {version
                    ? "Select lines in the diff or leave a note for the team."
                    : "Leave a note for the team."}
                </span>
              )}
            </div>
          )
        )}
        {visible.map((thread) => {
          const outdated =
            thread.attempt !== attempt ||
            (!!thread.version && thread.version !== version) ||
            (!!thread.path && !paths.includes(thread.path));
          return (
            <article
              key={thread.id}
              data-thread={thread.id}
              className="review-post"
            >
              {thread.path && (
                <Button
                  variant="link"
                  size="sm"
                  className="review-location h-auto justify-start whitespace-normal p-0 text-left"
                  disabled={outdated}
                  onClick={() => onJump(thread.path!, thread.line)}
                >
                  {reviewLocation(thread.path, thread.line)}
                </Button>
              )}
              {outdated && <small>Earlier revision</small>}
              {outdated && thread.path && paths.includes(thread.path) && (
                <Button
                  variant="link"
                  size="sm"
                  className="review-location h-auto justify-start whitespace-normal p-0 text-left"
                  onClick={() => onJump(thread.path!)}
                >
                  View current diff
                </Button>
              )}
              {thread.blocking && !thread.resolved_by && (
                <strong className="review-blocker">Blocks integration</strong>
              )}
              <ThreadMessages
                thread={thread}
                post={post}
                roster={roster}
                setTarget={setTarget}
                replying={reply?.thread === thread.id}
                onReopen={() => setResolved(false)}
              />
            </article>
          );
        })}
      </div>
      {post.error && <ErrorNotice error={post.error} />}
      {attempt && (
        <form
          className="review-compose"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="review-row">
            <MessageSquare />
            <strong>
              {anchor
                ? reviewLocation(anchor.path, anchor.line)
                : resolving
                  ? "Resolve blocker"
                  : reply
                    ? "Reply to " + memberName(roster, reply.author)
                    : question
                      ? "Ask the team"
                      : "General comment"}
            </strong>
            {target && (
              <TooltipButton
                size="icon-xs"
                variant="ghost"
                aria-label="Cancel comment target"
                type="button"
                disabled={post.isPending}
                onClick={() => setTarget()}
              >
                <X />
              </TooltipButton>
            )}
          </div>
          {objection && (
            <p className="review-objection">
              {objection.path && <strong>{objection.path} · </strong>}
              {objection.messages[0].text}
            </p>
          )}
          <Textarea
            ref={input}
            aria-label={resolving ? "Resolution reason" : "Review comment"}
            placeholder={
              resolving
                ? "What fixed the concern or made it safe to proceed?"
                : reply
                  ? "Write a reply…"
                  : "Share feedback with your team…"
            }
            maxLength={question ? 4000 : 1000}
            value={draft}
            onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
            disabled={post.isPending}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
          {stale && (
            <p role="alert">
              The diff changed. Select the file or lines again.
            </p>
          )}
          {blocking && (
            <small>
              This blocks approval and integration across revisions until you or
              a project administrator records a resolution.
            </small>
          )}
          <div className="review-row">
            {offerBlock ? (
              <label className="review-block-option">
                <Checkbox
                  checked={blocking}
                  onCheckedChange={(checked) =>
                    setBlockingKey(checked === true ? revisionKey : undefined)
                  }
                  disabled={post.isPending}
                />
                Block integration
              </label>
            ) : (
              <small>
                {question
                  ? "Only the team sees this. No agent starts or review status changes."
                  : resolving
                    ? "Your reason stays in the discussion."
                    : "Visible to project members"}
              </small>
            )}
            <Button
              type="submit"
              size="sm"
              disabled={!draft.trim() || post.isPending || !!stale}
            >
              <Send />
              {resolving
                ? "Confirm resolution"
                : reply
                  ? "Send reply"
                  : question
                    ? "Post question"
                    : "Comment"}
            </Button>
          </div>
        </form>
      )}
    </aside>
  );
}

export function ThreadMessages({
  thread,
  post,
  roster,
  setTarget,
  replying,
  onReopen,
}: {
  thread: Thread;
  post: ReturnType<typeof useDiscussion>["post"];
  roster?: Roster;
  setTarget: (target?: Target) => void;
  replying?: boolean;
  onReopen?: () => void;
}) {
  const operator = usePlatformAdmin();
  const author = thread.messages[0].author;
  const canResolve =
    !thread.blocking ||
    operator ||
    roster?.can_manage ||
    roster?.user_id === author;
  return (
    <>
      {thread.messages.map((m, i) => {
        const name = memberName(roster, m.author);
        return (
          <div key={i} className="review-message">
            <div>
              <span aria-hidden="true" className="review-avatar">
                {name[0]?.toUpperCase()}
              </span>
              <strong title={name}>{name}</strong>
              <time dateTime={m.at} title={new Date(m.at).toLocaleString()}>
                {new Date(m.at).toLocaleString(undefined, {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </time>
            </div>
            {m.resolution && <small>Resolution</small>}
            <p>{m.text}</p>
          </div>
        );
      })}
      {thread.resolved_by && (
        <small>Resolved by {memberName(roster, thread.resolved_by)}</small>
      )}
      <div className="review-row">
        {!thread.resolved_by && (
          <Button
            variant="ghost"
            size="xs"
            disabled={post.isPending}
            onClick={() =>
              setTarget({
                thread: thread.id,
                author,
              })
            }
          >
            <CornerDownRight /> Reply
          </Button>
        )}
        {(canResolve || thread.resolved_by) && (
          <Button
            variant="ghost"
            size="xs"
            disabled={post.isPending}
            onClick={() => {
              if (thread.blocking && !thread.resolved_by) {
                setTarget({ thread: thread.id, author, resolve: true });
                return;
              }
              post.mutate(
                {
                  action: thread.resolved_by ? "reopen" : "resolve",
                  thread: thread.id,
                },
                {
                  onSuccess: () => {
                    if (replying) setTarget();
                    if (thread.resolved_by) onReopen?.();
                  },
                },
              );
            }}
          >
            {thread.resolved_by ? (
              <>
                <RotateCcw /> Reopen
              </>
            ) : (
              <>
                <CheckCheck /> Resolve
              </>
            )}
          </Button>
        )}
      </div>
      {!canResolve && !thread.resolved_by && (
        <small>
          Only {memberName(roster, author)} or a project administrator can
          resolve this blocker.
        </small>
      )}
    </>
  );
}
