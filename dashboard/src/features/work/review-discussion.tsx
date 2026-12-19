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
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import type { LineReference } from "../file-viewer/file-code";
import type { Roster } from "./responsibility";
import type { Attempt, WorkItem } from "./api";

export type Anchor = {
  path: string;
  version: string;
  line?: LineReference;
  attempt: string;
};
export type Target = Anchor | { thread: string; author: string };
type Discussion = { items: Thread[] };

export function useDiscussion(item: WorkItem) {
  const path = `/projects/${encodeURIComponent(item.project_id)}/checkouts/${encodeURIComponent(item.id)}/discussion`;
  const queryKey = ["project", item.project_id, "review-discussion", item.id];
  const client = useQueryClient();
  const query = useQuery({
    ...privateContentOptions,
    queryKey,
    queryFn: ({ signal }) => request<Discussion>(path, undefined, signal),
    refetchInterval: 8000,
    retry: false,
    enabled: !!item.latest_attempt_id,
  });
  const post = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      request<Discussion>(path, body),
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
  version,
  attempt,
  paths,
}: {
  discussion: ReturnType<typeof useDiscussion>;
  target?: Target;
  setTarget: (target?: Target) => void;
  onClose: () => void;
  onJump: (path: string, line?: LineReference) => void;
  roster?: Roster;
  latest?: Attempt;
  version?: string;
  attempt?: string;
  paths: string[];
}) {
  const { query, post, threads } = discussion;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [resolved, setResolved] = useState(false);
  const key = JSON.stringify(target ?? attempt);
  const draft = drafts[key] ?? "";
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const reply = target && "thread" in target ? target : undefined;
  const anchor = target && "path" in target ? target : undefined;
  const stale =
    anchor && (anchor.version !== version || anchor.attempt !== attempt);
  useEffect(() => {
    if (target) input.current?.focus();
  }, [target]);
  const open = threads.filter((t) => !t.resolved_by);
  const done = threads.length - open.length;
  const visible = resolved ? threads.filter((t) => t.resolved_by) : open;
  const submit = () => {
    if (!draft.trim() || post.isPending || stale) return;
    const body = reply
      ? { action: "reply", thread: reply.thread }
      : { action: "comment", attempt, ...anchor };
    post.mutate(
      { ...body, text: draft.trim() },
      {
        onSuccess: () => {
          setDrafts((prev) => ({ ...prev, [key]: "" }));
          setTarget();
          setResolved(false);
          requestAnimationFrame(() => {
            const el = list.current;
            if (el) {
              if (reply)
                el.querySelector(
                  `[data-thread="${reply.thread}"]`,
                )?.scrollIntoView({ block: "nearest" });
              else el.scrollTop = el.scrollHeight;
            }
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
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label="Close discussion"
        >
          <X />
        </Button>
        <PanelResize panel="discussion" />
      </div>
      <div className="review-tabs">
        <div className="review-options">
          <button aria-pressed={!resolved} onClick={() => setResolved(false)}>
            Open {open.length}
          </button>
          <button aria-pressed={resolved} onClick={() => setResolved(true)}>
            Resolved {done}
          </button>
        </div>
      </div>
      <div className="review-posts" ref={list}>
        {latest?.review_feedback && (
          <div className="review-feedback">
            <strong>Changes requested</strong>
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
            (!!thread.path &&
              (thread.version !== version || !paths.includes(thread.path)));
          return (
            <article
              key={thread.id}
              data-thread={thread.id}
              className="review-post"
            >
              {thread.path && (
                <button
                  className="review-location"
                  disabled={outdated}
                  onClick={() => onJump(thread.path!, thread.line)}
                >
                  {reviewLocation(thread.path, thread.line)}
                </button>
              )}
              {outdated && <small>Earlier revision</small>}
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
                : reply
                  ? "Reply to " + memberName(roster, reply.author)
                  : "General comment"}
            </strong>
            {target && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Cancel comment target"
                type="button"
                disabled={post.isPending}
                onClick={() => setTarget()}
              >
                <X />
              </Button>
            )}
          </div>
          <Textarea
            ref={input}
            aria-label="Review comment"
            placeholder={
              reply ? "Write a reply…" : "Share feedback with your team…"
            }
            maxLength={1000}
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
          <div className="review-row">
            <small>Visible to project members</small>
            <Button
              type="submit"
              size="sm"
              disabled={!draft.trim() || post.isPending || !!stale}
            >
              <Send />
              {reply ? "Send reply" : "Comment"}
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
                author: thread.messages[0].author,
              })
            }
          >
            <CornerDownRight /> Reply
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          disabled={post.isPending}
          onClick={() =>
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
            )
          }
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
      </div>
    </>
  );
}
