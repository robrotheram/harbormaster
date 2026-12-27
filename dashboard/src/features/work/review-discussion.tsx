import { TooltipButton } from "@/shared/tooltip-button";
import { Checkbox } from "@/components/ui/checkbox";
import { reviewLocation, type Thread } from "./review-context";
import { usePersonalWork } from "./personal-work";
import { PanelResize } from "./panel-resize";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCheck,
  ChevronRight,
  ChevronDown,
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
  finding?: string;
  draft?: string;
  path: string;
  version: string;
  line?: LineReference;
  attempt: string;
};
export type Target =
  | Anchor
  | { thread: string; author: string; resolve?: boolean }
  | { question: string; version: string; attempt: string; finding?: string };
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
  focusRequest,
  work,
  file,
  onShowAll,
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
  focusRequest?: { id: string };
  discussion: ReturnType<typeof useDiscussion>;
  work: string;
  file?: Anchor;
  onShowAll: () => void;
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
  const { query, post } = discussion;
  const scoped =
    file && file.attempt === attempt && file.version === version
      ? file
      : undefined;
  const threads = scoped
    ? discussion.threads.filter(
        (t) =>
          t.path === scoped.path &&
          t.attempt === attempt &&
          t.version === version,
      )
    : discussion.threads;
  const list = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<string>();
  const scopeKey = JSON.stringify([scoped?.path, resolved, attempt, version]);
  useEffect(() => {
    setExpanded(undefined);
    if (list.current) list.current.scrollTop = 0;
  }, [scopeKey]);
  useEffect(() => {
    if (!focusRequest) return;
    setExpanded(focusRequest.id);
    const frame = requestAnimationFrame(() => {
      list.current
        ?.querySelector(`[data-thread="${CSS.escape(focusRequest.id)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);
  // Tab changes unmount the review. Keep unfinished notes in this project
  // session, separate from chat drafts and scoped to the exact target.
  const { reviewComments } = usePersonalWork();
  const [drafts, setDrafts] = useState<Record<string, string>>(
    () => reviewComments.current.get(work) ?? {},
  );
  useEffect(() => {
    if (Object.keys(drafts).length) reviewComments.current.set(work, drafts);
    else reviewComments.current.delete(work);
  }, [drafts, reviewComments, work]);
  const [blockingKey, setBlockingKey] = useState<string>();
  const selectedFile =
    scoped ?? (file && drafts[JSON.stringify(file)] ? file : undefined);
  const key = JSON.stringify(target ?? selectedFile ?? attempt);
  const question = target && "question" in target ? target : undefined;

  const input = useRef<HTMLTextAreaElement>(null);
  const reply = target && "thread" in target ? target : undefined;
  const resolving = !!reply?.resolve;
  const objection = reply?.resolve
    ? discussion.threads.find((t) => t.id === reply.thread)
    : undefined;
  const anchor = target
    ? "path" in target
      ? target
      : undefined
    : selectedFile;
  const draft = drafts[key] ?? question?.question ?? anchor?.draft ?? "";
  const basis = question ?? anchor;
  const stale =
    basis && (basis.version !== version || basis.attempt !== attempt);
  const offerBlock =
    canBlock && version && (!question || question.finding) && !reply && !stale;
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
  const selected =
    expanded === "" || visible.some((t) => t.id === expanded)
      ? expanded
      : visible[0]?.id;
  const submit = () => {
    if (!draft.trim() || post.isPending || stale) return;
    const body = reply
      ? { action: resolving ? "resolve" : "reply", thread: reply.thread }
      : {
          action: "comment",
          attempt,
          version: blocking ? version : basis?.version,
          blocking: blocking || undefined,
          path: anchor?.path,
          line: anchor?.line,
          finding: basis?.finding,
        };
    post.mutate(
      { ...body, text: draft.trim() },
      {
        onSuccess: (data) => {
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          setBlockingKey(undefined);
          setTarget();
          setResolved(false);
          const posted = reply?.thread ?? data.items.at(-1)?.id;
          setExpanded(posted);
          requestAnimationFrame(() => {
            const el = list.current;
            if (posted)
              el?.querySelector(
                `[data-thread="${CSS.escape(posted)}"]`,
              )?.scrollIntoView({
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
      {scoped && (
        <div className="review-scope">
          <span title={scoped.path}>{scoped.path}</span>
          <TooltipButton
            size="icon-xs"
            variant="ghost"
            aria-label="Show all discussions"
            onClick={onShowAll}
          >
            <X />
          </TooltipButton>
        </div>
      )}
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
            onClick={() => {
              if (reply) setTarget();
              setResolved(true);
            }}
          >
            Resolved {query.isSuccess && done}
          </Button>
        </div>
      </div>
      <div className="review-posts" ref={list}>
        {!scoped && latest?.review_feedback && (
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
          const active = selected === thread.id;
          const replies = thread.messages.length - 1;
          const outdated =
            thread.attempt !== attempt ||
            (!!thread.version && thread.version !== version) ||
            (!!thread.path && !paths.includes(thread.path));
          const followLink = (event: MouseEvent<HTMLButtonElement>) => {
            if (!thread.path) return;
            const link = event.currentTarget;
            onJump(thread.path, outdated ? undefined : thread.line);
            // On narrow screens the diff takes part of the thread list's height.
            requestAnimationFrame(() =>
              link.scrollIntoView({ block: "nearest" }),
            );
          };
          return (
            <article
              key={thread.id}
              data-thread={thread.id}
              className="review-post"
            >
              <div className="review-post-heading">
                {thread.path && (!scoped || thread.line) && (
                  <Button
                    variant="link"
                    size="sm"
                    className="review-location h-auto justify-start whitespace-normal p-0 text-left"
                    disabled={outdated}
                    onClick={followLink}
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
                    onClick={followLink}
                  >
                    View current diff
                  </Button>
                )}
                {thread.blocking && !thread.resolved_by && (
                  <strong className="review-blocker">Blocks integration</strong>
                )}
              </div>
              <Button
                className="review-thread-summary"
                size="sm"
                variant="ghost"
                aria-expanded={active}
                aria-label={
                  active
                    ? "Collapse thread by " +
                      memberName(roster, thread.messages[0].author)
                    : undefined
                }
                onClick={() => {
                  if (reply) setTarget();
                  setExpanded(active ? "" : thread.id);
                }}
              >
                {active ? <ChevronDown /> : <ChevronRight />}
                <strong>{memberName(roster, thread.messages[0].author)}</strong>
                {active ? (
                  <time dateTime={thread.messages[0].at}>
                    {messageTime(thread.messages[0].at)}
                  </time>
                ) : (
                  <span className="truncate">{thread.messages[0].text}</span>
                )}
                {!active && replies > 0 && (
                  <span className="review-count">
                    <MessagesSquare />
                    {replies}
                  </span>
                )}
              </Button>
              {active && (
                <ThreadMessages
                  thread={thread}
                  post={post}
                  roster={roster}
                  setTarget={setTarget}
                  replying={reply?.thread === thread.id}
                  onReopen={() => setResolved(false)}
                />
              )}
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
              {basis?.finding
                ? "Finding discussion"
                : anchor
                  ? scoped && !anchor.line
                    ? "File comment"
                    : reviewLocation(anchor.path, anchor.line)
                  : resolving
                    ? "Resolve blocker"
                    : reply
                      ? "Reply to " + memberName(roster, reply.author)
                      : question
                        ? "Ask the team"
                        : "General comment"}
            </strong>
            {(target || stale) && (
              <TooltipButton
                size="icon-xs"
                variant="ghost"
                aria-label="Cancel comment target"
                type="button"
                disabled={post.isPending}
                onClick={() => {
                  if (file && (!target || (anchor && !anchor.line)))
                    onShowAll();
                  else setTarget();
                }}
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

function messageTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function ThreadMessages({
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
            {i > 0 && (
              <div>
                <CornerDownRight aria-hidden />
                <strong title={name}>{name}</strong>
                <time dateTime={m.at} title={new Date(m.at).toLocaleString()}>
                  {messageTime(m.at)}
                </time>
              </div>
            )}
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
