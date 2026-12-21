import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  GitFork,
  ArrowDown,
  CornerDownRight,
  MessageSquare,
  PanelsTopLeft,
  Sparkles,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import "./discussion.css";
import { useQuery } from "@tanstack/react-query";
import { memberOptions } from "@/features/work/responsibility";
import { ConversationTask } from "./conversation-task";
import { ThreadMessage } from "@/features/work/thread-message";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/shared/components";
import { MarkdownPreview } from "@/shared/rendered-file";
import { request } from "@/shared/http";
import {
  endpoint,
  type DesignView,
  type DesignTicket,
  type Exchange,
} from "./room-sync";

function mergeTurns(previous: Exchange[], incoming: Exchange[]) {
  return Array.from(
    new Map(
      [...previous, ...incoming].map((turn) => [turn.revision, turn]),
    ).values(),
  ).sort((a, b) => a.revision - b.revision);
}

function Speaker({
  name,
  assistant = false,
}: {
  name: string;
  assistant?: boolean;
}) {
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase() || "•";
  return (
    <>
      <span className="design-speaker-mark" aria-hidden="true">
        {assistant ? <Sparkles size={13} /> : initial}
      </span>
      {name}
    </>
  );
}

function BoardReceipt({
  turn,
  diagrams,
  canLocate,
  onLocate,
}: {
  turn: Exchange;
  diagrams: DesignView[];
  canLocate: (turn: Exchange) => boolean;
  onLocate: (id: string) => void;
}) {
  const board = turn.board;
  if (!board || board.status === "discussion") return null;
  if (board.status === "unchanged" || board.status === "pending")
    return (
      <p className="design-board-receipt">
        {board.status === "pending"
          ? "Applying whiteboard edit…"
          : "Whiteboard unchanged"}
      </p>
    );
  const changes = [
    board.elements?.length && `${board.elements.length} updated`,
    board.removed && `${board.removed} removed`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="design-board-receipt">
      <PanelsTopLeft size={14} aria-hidden="true" />
      <span>
        {changes ? changes + " on the whiteboard" : "Whiteboard unchanged"}
      </span>
      {turn.new_diagrams?.length
        ? turn.new_diagrams.map((id) => {
            const view = diagrams.find((v) => v.id === id);
            return (
              view && (
                <Button
                  key={id}
                  size="sm"
                  variant="outline"
                  disabled={!canLocate({ ...turn, diagram_id: id })}
                  onClick={() => onLocate(id)}
                >
                  {view.title}
                </Button>
              )
            );
          })
        : !!board.elements?.length &&
          canLocate(turn) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onLocate(turn.diagram_id ?? "")}
            >
              Show on whiteboard
            </Button>
          )}
    </div>
  );
}

export function Discussion({
  project,
  visible,
  turns,
  pending,
  pendingQuestion,
  onLocate,
  canLocate,
  diagrams,
  tickets,
  proposal,
  reply,
  replyDisabled,
  refresh,
  thread,
  fork,
  disabled,
  hasPlan,
  featureChat,
  onPrompt,
  playback,
}: {
  thread: string;
  fork: (turn: Exchange) => void;
  disabled: boolean;
  hasPlan: boolean;
  featureChat: boolean;
  playback: (turn: Exchange) => ReactNode;
  onPrompt?: (prompt: string) => void;
  project: string;
  visible: boolean;
  turns: Exchange[];
  pending: boolean;
  pendingQuestion?: string;
  onLocate: (id: string) => void;
  diagrams: DesignView[];
  tickets: DesignTicket[];
  proposal?: string;
  reply: (task: DesignTicket) => void;
  replyDisabled: boolean;
  refresh: () => Promise<unknown>;
  canLocate: (turn: Exchange) => boolean;
}) {
  const members = useQuery({ ...memberOptions(project), enabled: visible });
  const speaker = (id: string) =>
    id === "operator"
      ? "Project operator"
      : members.data?.items.find((m) => m.user_id === id)?.email ||
        id ||
        "Team member";
  const [messages, setMessages] = useState<Exchange[]>(turns);
  const [end, setEnd] = useState(false),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  // Snapshots contain only the latest page. Keep the turns already read in this session.
  useEffect(() => {
    if (turns.length) setMessages((seen) => mergeTurns(seen, turns));
  }, [turns]);
  const log = useRef<HTMLElement>(null);
  const anchor = useRef<{ element: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (anchor.current && log.current) {
      const { element, top } = anchor.current;
      log.current.scrollTop += element.getBoundingClientRect().top - top;
      anchor.current = null;
    }
  }, [messages]);
  const follow = useRef(true);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  // The voice controls and draft change height independently of new messages.
  useLayoutEffect(() => {
    const feed = log.current;
    if (!visible || !feed) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) feed.scrollTop = feed.scrollHeight;
    });
    observer.observe(feed);
    return () => observer.disconnect();
  }, [visible]);
  const last = messages.at(-1);
  useEffect(() => {
    if (visible && follow.current && log.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [visible, last?.revision, last?.board?.status, pending]);
  const tasks = new Map(tickets.map((t) => [t.id, t]));
  const linked = new Set(messages.flatMap((m) => m.suggested_tasks ?? []));
  const earlier = tickets.filter((t) => !linked.has(t.id));
  const available = !!proposal && tasks.has(proposal);
  function focusTask(id: string) {
    const card = document.getElementById("design-suggestion-" + id);
    if (!card) return;
    follow.current = false;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest" });
  }
  useEffect(() => {
    if (visible && proposal && available) focusTask(proposal);
  }, [visible, proposal, available]);
  function taskCard(t: DesignTicket) {
    return (
      <ConversationTask
        key={t.id}
        project={project}
        task={t}
        reply={reply}
        replyDisabled={replyDisabled}
        refresh={refresh}
      />
    );
  }
  async function more() {
    setBusy(true);
    setError(undefined);
    try {
      const page = await request<Exchange[]>(
        endpoint(project) +
          "/discussion?before=" +
          messages[0].revision +
          (thread ? "&thread=" + encodeURIComponent(thread) : ""),
      );
      const first = log.current?.querySelector<HTMLElement>("[data-turn]");
      if (first)
        anchor.current = {
          element: first,
          top: first.getBoundingClientRect().top,
        };
      setMessages((seen) => mergeTurns(page, seen));
      setEnd(page.length < 12);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  function forkAction(turn: Exchange) {
    return (
      <TooltipButton
        className="design-fork-action"
        variant="ghost"
        size="icon-xs"
        aria-label="Fork from here"
        disabled={disabled}
        onClick={() => fork(turn)}
      >
        <GitFork aria-hidden="true" />
      </TooltipButton>
    );
  }
  const prompts = featureChat
    ? ["What needs my attention?", "How can I test this feature?"]
    : hasPlan
      ? ["Walk me through the design.", "Which decisions are still open?"]
      : [];
  return (
    <div className="design-discussion-pane" hidden={!visible}>
      <section
        ref={log}
        id="design-discussion"
        tabIndex={0}
        aria-label="Design conversation"
        className="conversation-feed"
        onScroll={(e) => {
          if (!visible) return;
          const el = e.currentTarget;
          follow.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 64;
          setAwayFromLatest(!follow.current);
        }}
      >
        <div className="conversation-timeline" aria-live="polite">
          {messages.length >= 12 && !end && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void more()}
            >
              Earlier messages
            </Button>
          )}
          {!!error && <ErrorNotice error={error} />}
          {proposal && !available && (
            <p role="status">This suggestion is no longer available.</p>
          )}
          {earlier.map((t) => (
            <ThreadMessage
              key={t.id}
              user={!!t.author}
              speaker={
                <Speaker
                  assistant={!t.author}
                  name={t.author ? speaker(t.author) : "Design assistant"}
                />
              }
            >
              {taskCard(t)}
            </ThreadMessage>
          ))}
          {!messages.length && !earlier.length && !pending && (
            <div className="design-discussion-empty">
              <MessageSquare size={24} aria-hidden="true" />
              <h2>
                {featureChat
                  ? "Discuss this feature"
                  : hasPlan
                    ? "Discuss the design"
                    : "What are we designing?"}
              </h2>
              {featureChat && <p>Open a task to direct its agent.</p>}
              <p>Whiteboard changes and published documents are shared.</p>
              {prompts.length > 0 && (
                <div className="design-prompt-options">
                  {prompts.map((prompt) => (
                    <Button
                      key={prompt}
                      size="sm"
                      variant="outline"
                      disabled={!onPrompt}
                      onClick={() => onPrompt?.(prompt)}
                    >
                      {prompt}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
          {messages.map((t) => (
            <div key={t.revision} data-turn={t.revision}>
              <ThreadMessage
                user
                speaker={
                  <>
                    <Speaker name={speaker(t.author)} />
                    {!t.reply && forkAction(t)}
                  </>
                }
              >
                {t.reply_to_task && (
                  <Button
                    variant="link"
                    type="button"
                    className="design-task-reference h-auto px-0 whitespace-normal"
                    onClick={() => focusTask(t.reply_to_task!.id)}
                  >
                    <CornerDownRight size={13} aria-hidden="true" /> Reply to{" "}
                    {t.reply_to_task.title}
                  </Button>
                )}
                {t.question}
              </ThreadMessage>
              {t.reply && (
                <ThreadMessage
                  speaker={
                    <>
                      <Speaker assistant name="Design assistant" />
                      {playback(t)}
                      {forkAction(t)}
                    </>
                  }
                >
                  {t.suggested_tasks?.length &&
                  t.suggested_tasks.every((id) => tasks.has(id)) ? (
                    t.suggested_tasks.map((id) => taskCard(tasks.get(id)!))
                  ) : (
                    <MarkdownPreview text={t.reply} />
                  )}
                  <BoardReceipt
                    turn={t}
                    diagrams={diagrams}
                    canLocate={canLocate}
                    onLocate={onLocate}
                  />
                  {t.follow_up && (
                    <p className="design-follow-up">{t.follow_up}</p>
                  )}
                </ThreadMessage>
              )}
            </div>
          ))}
          {pendingQuestion && (
            <ThreadMessage user speaker={<Speaker name="You" />}>
              {pendingQuestion}
            </ThreadMessage>
          )}
          {pending && (
            <p role="status" className="text-sm text-muted-foreground">
              Thinking about your design…
            </p>
          )}
        </div>
      </section>
      {awayFromLatest && (
        <div className="design-latest">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (!log.current) return;
              follow.current = true;
              log.current.scrollTop = log.current.scrollHeight;
              log.current.focus({ preventScroll: true });
              setAwayFromLatest(false);
            }}
          >
            <ArrowDown size={14} /> Jump to latest
          </Button>
        </div>
      )}
    </div>
  );
}
