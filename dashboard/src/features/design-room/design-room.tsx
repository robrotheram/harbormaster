import { DeleteThread, type ThreadState } from "./thread-actions";
import { DesignThreadList, DesignThreadTitle, mainThread } from "./thread-list";
import { DiagramSwitcher } from "./diagram-switcher";
import { DrawingBoard } from "./drawing-board";
import { useThreadVoice } from "../voice/thread-voice";
import { Discussion } from "./discussion";
import { DesignPlan, type DocumentDraft } from "./design-plan";
import ProjectWiki from "@/features/project-wiki/project-wiki";
import { DocumentDiagrams } from "./document-diagrams";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useBlocker,
  useSearch,
  useNavigate,
} from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { NativeSelect } from "@/components/ui/native-select";
import { Settings2, SlidersHorizontal } from "lucide-react";
import {
  ThreadPanelLayout,
  alignThreadRail,
} from "@/features/work/thread-panel";
import { ThreadComposer } from "@/features/work/thread-composer";
import { DesignRoomLinks, type DesignSidebarHost } from "./sidebar";
import {
  ErrorNotice,
  QueryErrorNotice,
  useRequestKey,
} from "@/shared/components";
import { APIError, request } from "@/shared/http";
import { usePrepareAgent } from "@/features/work/project-agent";
import { workspaceOptions } from "@/features/workspaces/api";
import { capabilityOptions } from "@/features/delivery/capabilities";
import {
  AgentModelPicker,
  useAgentModels,
} from "@/features/work/agent-selection";
import type { AgentModel } from "@/features/work/api";
import {
  useSharedRoom,
  endpoint,
  type Room,
  type DesignView,
  type DesignTicket,
  type DesignThread,
  type Exchange,
  type BoardPresence,
} from "./room-sync";

type DesignRoomProps = {
  project: string;
  theme: "light" | "dark";
  sidebar: DesignSidebarHost;
};

export default function DesignRoom(props: DesignRoomProps) {
  const { project } = props;
  const { thread = "", view, page, proposal } = useSearch({ strict: false });
  const drafts = useRef(new Map<string, string>());
  const focusNewThread = useRef("");
  const { query, connections, presence } = useSharedRoom(project, thread);
  if (thread && query.error instanceof APIError && query.error.status === 404)
    return (
      <section className="space-y-2 p-4">
        <p role="status">This conversation thread is unavailable.</p>
        <Link
          className="underline"
          to="/projects/$projectId/$section"
          params={{ projectId: project, section: "design" }}
          search={{ view: "conversation" }}
        >
          Open main conversation
        </Link>
      </section>
    );
  if (
    query.isError &&
    (!query.data ||
      (query.error instanceof APIError &&
        [401, 403, 404].includes(query.error.status)))
  )
    return <QueryErrorNotice query={query} />;
  if (!query.data) return <p role="status">Opening design room…</p>;
  return (
    <RoomLayout
      {...props}
      thread={thread}
      activeThread={
        query.data.threads?.find((item) => item.id === thread) ?? mainThread
      }
      view={view === "conversation" || view === "report" ? view : "board"}
      page={page}
      proposal={proposal}
      focusNewThread={focusNewThread}
      drafts={drafts.current}
      room={query.data}
      loading={query.isPlaceholderData}
      connections={connections}
      presence={presence}
      refresh={() => query.refetch()}
    />
  );
}

type MessageAction = "ask" | "document" | "reply";

type EditorProps = DesignRoomProps & {
  thread: string;
  activeThread: DesignThread;
  view: "conversation" | "report" | "board";
  page?: string;
  proposal?: string;
  drafts: Map<string, string>;
  focusNewThread: React.RefObject<string>;
  room: Room;
  connections: number;
  presence: BoardPresence;
  refresh: () => Promise<unknown>;
};

function RoomLayout(props: EditorProps & { loading: boolean }) {
  const {
    project,
    thread,
    activeThread,
    view,
    page,
    proposal,
    room,
    sidebar,
    refresh,
    drafts,
    focusNewThread,
    loading,
  } = props;
  const [editorState, setEditorState] = useState({
    busy: false,
    editing: false,
  });
  const [actionError, setActionError] = useState<unknown>();
  const [resetMain, setResetMain] = useState(0);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [threadSearch, setThreadSearch] = useState("");
  const [threadBusy, setThreadBusy] = useState(false);
  const busy = loading || editorState.busy || threadBusy;
  const threadKey = useRequestKey();

  const archived = !!activeThread.archived;
  const [showArchived, setShowArchived] = useState(archived);
  useEffect(() => {
    setShowArchived(archived);
  }, [archived]);
  const navigate = useNavigate();
  const params = { projectId: project, section: "design" };
  const conversationOpen = view === "conversation";
  const latestReply = room.turns?.at(-1)?.revision ?? 0;
  const [readReply, setReadReply] = useState(latestReply);
  const unread = !conversationOpen && latestReply > readReply;
  const wasInConversation = useRef(conversationOpen);
  useEffect(() => {
    if (conversationOpen) {
      if (!wasInConversation.current && latestReply > readReply && !proposal)
        document
          .getElementById("design-discussion")
          ?.focus({ preventScroll: true });
      setReadReply(latestReply);
    }
    wasInConversation.current = conversationOpen;
  }, [conversationOpen, latestReply, readReply, proposal]);
  function selectThread(id: string, ignoreBlocker = false) {
    return navigate({
      to: "/projects/$projectId/$section",
      params,
      search: { view: "conversation", thread: id || undefined },
      resetScroll: false,
      ignoreBlocker,
    });
  }
  async function createThread(turn?: Exchange) {
    if (busy) return;
    const origin = location.href;
    setThreadBusy(true);
    setThreadsOpen(false);
    setActionError(undefined);
    const words = Array.from(
      turn?.question.replace(/[\p{Cc}\s]+/gu, " ").trim() ?? "",
    );
    const title =
      words.length > 36
        ? words.slice(0, 36).join("").trimEnd() + "…"
        : words.join("") || (turn ? "Fork" : "");
    const payload = {
      title,
      parent_id: turn ? thread || undefined : undefined,
      fork_revision: turn?.revision ?? 0,
    };
    try {
      const created = await request<DesignThread>(
        endpoint(project) + "/threads",
        { ...payload, id: threadKey(payload) },
      );
      if (location.href === origin) {
        focusNewThread.current = created.id;
        await selectThread(created.id);
      }
    } catch (error) {
      if (location.href === origin) setActionError(error);
    } finally {
      setThreadBusy(false);
    }
  }
  function threadActionsDisabled(id: string) {
    const mainHasContent =
      room.main_has_content ??
      (!thread && !!(room.turns?.length || room.tickets?.length || room.brief));
    return (
      busy || (!id && !mainHasContent) || (id === thread && editorState.editing)
    );
  }
  async function changeThreadState(
    id: string,
    state: ThreadState,
    revision: number,
  ) {
    const originalURL = location.href;
    setActionError(undefined);
    setThreadBusy(true);
    try {
      await request(endpoint(project) + "/thread-state", {
        id,
        state,
        revision,
      });
      if (state === "deleted") drafts.delete(project + "/" + id);
      if (location.href !== originalURL) return;
      if (state === "deleted" && id === thread && thread) {
        await selectThread("", true);
      } else {
        if (state === "deleted" && id === thread) setResetMain((n) => n + 1);
        await refresh();
        if (!id && !thread) setShowArchived(false);
      }
    } catch (error) {
      await refresh();
      throw error;
    } finally {
      setThreadBusy(false);
    }
  }
  const renderThreads = (compact: boolean, hideButton?: ReactNode) => (
    <DesignThreadList
      compact={compact}
      hideButton={hideButton}
      search={threadSearch}
      setSearch={setThreadSearch}
      archived={showArchived}
      setArchived={setShowArchived}
      project={project}
      active={thread}
      threads={room.threads ?? []}
      busy={busy}
      deleteAction={
        <DeleteThread
          key={thread}
          thread={activeThread}
          revision={room.revision}
          disabled={threadActionsDisabled(thread)}
          remove={(revision) => changeThreadState(thread, "deleted", revision)}
        />
      }
      archiveDisabled={threadActionsDisabled}
      onArchive={(item) =>
        changeThreadState(
          item.id,
          item.archived ? "active" : "archived",
          room.revision,
        ).catch(setActionError)
      }
      error={threadsOpen ? actionError : undefined}
      onNew={() => void createThread()}
      onSelect={() => setThreadsOpen(false)}
    />
  );
  return (
    <div className="work-page design-room" data-view={view}>
      <DesignRoomLinks
        host={sidebar}
        project={project}
        current={view}
        thread={thread || undefined}
        page={page}
        unread={unread}
      />
      <span className="sr-only" role="status">
        {unread ? "New conversation message" : ""}
      </span>
      <ThreadPanelLayout
        hasConversation
        active={conversationOpen}
        preference="design-thread"
        drawerKey={thread}
        worklist={threadsOpen}
        setWorklist={setThreadsOpen}
        renderList={(hide) => renderThreads(false, hide)}
        renderCompact={() => renderThreads(true)}
      >
        {(mobileSwitch) =>
          loading ? (
            <section
              className="conversation-session visual-session unified-thread"
              aria-busy="true"
            >
              <div className="conversation-main">
                <header
                  ref={conversationOpen ? alignThreadRail : undefined}
                  className={
                    mobileSwitch
                      ? "thread-header-controls thread-mobile-bar"
                      : "conversation-thread-heading design-room-header"
                  }
                >
                  {mobileSwitch}
                  <h1>{activeThread.title}</h1>
                </header>
                <p role="status" className="p-4">
                  Opening conversation…
                </p>
              </div>
            </section>
          ) : (
            <Editor
              key={thread ? `editor:${thread}` : `main:${resetMain}`}
              {...props}
              mobileSwitch={mobileSwitch}
              threadBusy={threadBusy}
              createThread={createThread}
              threadError={threadsOpen ? undefined : actionError}
              reportState={setEditorState}
            />
          )
        }
      </ThreadPanelLayout>
    </div>
  );
}

function Editor({
  thread,
  activeThread,
  view,
  page,
  proposal,
  focusNewThread,
  drafts,
  project,
  theme,
  room,
  connections,
  presence,
  refresh,
  mobileSwitch,
  threadBusy,
  createThread,
  threadError,
  reportState,
}: EditorProps & {
  threadError: unknown;
  mobileSwitch: ReactNode;
  threadBusy: boolean;
  createThread: (turn?: Exchange) => Promise<void>;
  reportState: (state: { busy: boolean; editing: boolean }) => void;
}) {
  const [editTarget, setEditTarget] = useState<DesignView | null>(null);
  const dirty = editTarget !== null;
  const [actionError, setActionError] = useState<unknown>();
  const [pending, setPending] = useState<
    "" | "diagram" | "rename" | MessageAction
  >("");
  const busy = threadBusy || !!pending;
  const draftKey = project + "/" + thread;
  const [question, updateQuestion] = useState(drafts.get(draftKey) ?? "");
  function setQuestion(text: string) {
    if (text) drafts.set(draftKey, text);
    else drafts.delete(draftKey);
    updateQuestion(text);
  }
  const [documentRequest, setDocumentRequest] = useState("");
  const [submitted, setSubmitted] = useState<{ text: string; base: number }>();
  const navigate = useNavigate();
  const [replyDraft, setReplyDraft] = useState<{
    task: DesignTicket;
    text: string;
    key: string;
  } | null>(null);
  const commentKey = useRequestKey();
  const params = { projectId: project, section: "design" };
  const conversationOpen = view === "conversation";
  const reportOpen = view === "report";
  const reply = conversationOpen ? replyDraft : null;
  const composerText = reply?.text ?? (reportOpen ? documentRequest : question);
  const replyTooLong =
    !!reply && new TextEncoder().encode(reply.text.trim()).length > 4000;
  const [receipt, setReceipt] = useState(0);
  const waitingForTurn = receipt > room.revision;
  const turnPending = pending === "ask" || waitingForTurn;
  const voice = useThreadVoice({
    active: !reply && !(reportOpen && !!page),
    scope: JSON.stringify([project, thread, view, room.main_generation]),
    fieldId: "room-question",
    question: composerText,
    setQuestion: reportOpen ? setDocumentRequest : setQuestion,
    busy,
    thinking: turnPending || pending === "document",
    maxLength: 4000,
    maxBytes: 4096,
    getReply: (id) => {
      const turn = room.turns?.find((turn) => String(turn.revision) === id);
      return turn && [turn.reply, turn.follow_up].filter(Boolean).join("\n");
    },
  });
  const [documentDraft, setDocumentDraft] = useState<DocumentDraft | null>(
    null,
  );
  const reportEditing = documentDraft !== null;
  const editing =
    dirty || reportEditing || !!documentRequest || !!replyDraft?.text;
  useLayoutEffect(() => {
    reportState({ busy: !!pending, editing });
  }, [pending, editing, reportState]);
  const [selectedIDs, setSelectedIDs] = useState<string[]>([]);
  const diagramKey = "design-room.diagram." + project;
  const [chosenDiagram, setChosenDiagram] = useState(() => {
    try {
      return sessionStorage.getItem(diagramKey) ?? "";
    } catch {
      return "";
    }
  });
  const overviewTitle = room.overview_title ?? "Overview";
  const diagrams = room.diagrams ?? [];
  const deletedDuringEdit =
    !!editTarget &&
    (editTarget.id
      ? !diagrams.some((v) => v.id === editTarget.id)
      : !overviewTitle);
  const diagram = deletedDuringEdit
    ? editTarget
    : (diagrams.find((v) => v.id === chosenDiagram) ??
      (!overviewTitle ? diagrams[0] : undefined));
  const diagramID = diagram?.id ?? "";
  const diagramTitle = diagram?.title ?? overviewTitle;
  const diagramSource = diagram?.source ?? room.source;
  const boardKey = diagramID || (diagramTitle ? "overview" : "empty");
  const trackBoardEdit = useCallback(
    (editing: boolean) => {
      setEditTarget((current) =>
        editing
          ? (current ?? {
              id: diagramID,
              title: diagramTitle,
              source: diagramSource,
            })
          : null,
      );
    },
    [diagramID, diagramTitle, diagramSource],
  );
  useEffect(() => {
    setSelectedIDs([]);
  }, [boardKey]);
  function selectDiagram(id: string) {
    setChosenDiagram(id);
    setSelectedIDs([]);
    try {
      sessionStorage.setItem(diagramKey, id);
    } catch {
      /* Optional tab preference. */
    }
  }
  async function saveName(
    action: "diagram" | "rename",
    save: () => Promise<void>,
  ) {
    setActionError(undefined);
    setPending(action);
    try {
      await save();
      return true;
    } catch (error) {
      setActionError(error);
      await refresh();
      return false;
    } finally {
      setPending("");
    }
  }
  function saveDiagramName(title: string, rename: boolean) {
    return saveName("diagram", async () => {
      const result = await request<{ diagram_id: string }>(endpoint(project), {
        revision: room.revision,
        ...(rename
          ? { diagram_id: diagramID, rename_diagram: title }
          : { new_diagram_title: title }),
      });
      await refresh();
      if (!rename) selectDiagram(result.diagram_id);
    });
  }
  const count = selectedIDs.length;
  const workers = useQuery(workspaceOptions(project));
  const prepare = usePrepareAgent(project);
  const capabilities = useQuery(capabilityOptions(project));
  const available =
    workers.data?.filter(
      (w) => !w.retained_preview && !w.shared && w.agent_kind !== "hermes",
    ) ?? [];
  const storageKey = "design-room.worker." + project;
  const [choice, setChoice] = useState<{
    worker: string;
    selection?: AgentModel;
  }>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (typeof saved?.worker === "string") return saved;
    } catch {
      /* Browser storage may be disabled. */
    }
    return { worker: "" };
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(choice));
    } catch {
      /* Optional tab preference. */
    }
  }, [choice, storageKey]);
  const target = available.find((w) =>
    choice.worker ? w.id === choice.worker : w.project_agent,
  );
  const worker = target?.id ?? "";
  const models = useAgentModels(target?.ready ? worker : undefined);
  const requireModel = capabilities.data?.requires_agent_selection === true;
  const selection = choice.selection;
  const shared = workers.data?.some((w) => w.shared);
  const modelAvailable =
    !!selection &&
    models.isSuccess &&
    models.data.items.some(
      (item) =>
        item.provider === selection.provider && item.model === selection.model,
    );
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const confirmLeave = editing || !!pending;
  useBlocker({
    shouldBlockFn: ({ current, next }) =>
      (current.pathname !== next.pathname ||
        ("thread" in current.search ? current.search.thread : undefined) !==
          ("thread" in next.search ? next.search.thread : undefined)) &&
      confirmLeave &&
      !window.confirm("Leave the design room with changes still in progress?"),
    enableBeforeUnload: confirmLeave,
  });
  function sendBlocker() {
    if (workers.isPending || capabilities.isPending)
      return "Loading project settings…";
    if (workers.isError || capabilities.isError)
      return "Project settings could not load.";
    if (shared) return "Design requests require a project-isolated worker.";
    if (choice.worker && !target)
      return "Choose an available worker in Design room settings.";
    if (prepare.isPending) return "Loading models…";
    if (requireModel && !target?.ready && !selection)
      return "Choose a model to ask the assistant.";
    if (target?.ready && (requireModel || selection) && !modelAvailable) {
      if (models.isPending) return "Loading worker models…";
      if (models.isError) return "Retry loading the worker’s models.";
      return "Choose an available model to ask the assistant.";
    }
    if (dirty) return "Finish your current whiteboard edit before sending.";
    if (reportOpen && reportEditing)
      return "Save or cancel your plan edit first.";
    if (room.architecture || waitingForTurn)
      return "Waiting for the shared revision…";
    return "";
  }
  const blocked = sendBlocker();
  const composerBlocker = reply
    ? replyTooLong
      ? "Shorten the reply to 4,000 bytes."
      : ""
    : blocked;
  const ready = !busy && !blocked && !voice.listening;
  const canSend =
    !!composerText.trim() && (reply ? !pending && !replyTooLong : ready);
  const visibleIDs = new Set(
    room.elements
      .filter((e) => !e.isDeleted && e.type !== "layer" && !e.containerId)
      .map((e) => e.id),
  );
  const hasPlan =
    !!room.source?.trim() ||
    diagrams.some((v) => v.source.trim()) ||
    !!room.report?.trim() ||
    !!room.brief;
  function locate(id: string) {
    if (id !== diagramID) {
      if (dirty || pending) return;
      selectDiagram(id);
    }
    void navigate({
      to: "/projects/$projectId/$section",
      params,
      search: { page, thread: thread || undefined },
      resetScroll: false,
    }).then(() =>
      requestAnimationFrame(() => {
        const board = document.getElementById("shared-diagram");
        board?.focus({ preventScroll: true });
        board?.scrollIntoView({ block: "nearest" });
      }),
    );
  }
  function renameThread(previous_title: string, title: string) {
    return saveName("rename", async () => {
      await request(endpoint(project) + "/rename-thread", {
        id: thread,
        previous_title,
        title,
      });
      await refresh();
    });
  }
  useEffect(() => {
    if (thread && focusNewThread.current === thread) {
      focusNewThread.current = "";
      document.getElementById("room-question")?.focus();
    }
  }, [thread, focusNewThread]);
  const workerInput = {
    thread_id: thread || undefined,
    board_format: "mermaid",
    diagram_id: diagramID || undefined,
    revision: room.revision,
    workspace_id: worker,
    selection,
  };
  async function send(action: MessageAction, perform: () => Promise<void>) {
    if (action !== "reply" && !ready) return;
    setPending(action);
    setActionError(undefined);
    try {
      await perform();
    } catch (error) {
      if (alive.current) {
        setActionError(error);
        if (action === "ask") setQuestion(question);
      }
    } finally {
      if (alive.current) setPending("");
    }
  }
  function ask() {
    return send("ask", async () => {
      const acknowledge = voice.onSend();
      setSubmitted({ text: question, base: room.revision });
      setQuestion("");
      const result = await request<{ revision: number; diagram_id?: string }>(
        endpoint(project) + "/ask",
        {
          ...workerInput,
          question,
          edit_board: !conversationOpen,
          selected: selectedIDs,
        },
        undefined,
        100000,
      );
      if (!alive.current) return;
      acknowledge(String(result.revision));
      setReceipt(result.revision);
      await refresh();
      if (result.diagram_id && result.diagram_id !== diagramID)
        selectDiagram(result.diagram_id);
    });
  }
  function draftDocument(instruction = "") {
    return send("document", async () => {
      const acknowledge = voice.onSend();
      const result = await request<{ markdown: string; base_revision: number }>(
        endpoint(project) + "/draft-document",
        { ...workerInput, question: instruction },
        undefined,
        100000,
      );
      if (!alive.current) return;
      setDocumentDraft({
        base: result.base_revision,
        text: result.markdown,
        preview: true,
      });
      if (instruction) {
        acknowledge("document", result.markdown);
        setDocumentRequest("");
      }
    });
  }
  function startReply(task: DesignTicket) {
    setReplyDraft((draft) =>
      draft?.task.id === task.id
        ? draft
        : { task, key: crypto.randomUUID(), text: "" },
    );
    setActionError(undefined);
    document.getElementById("room-question")?.focus();
  }
  function sendMessage() {
    if (reply) {
      const text = reply.text.trim();
      if (!text || replyTooLong || pending) return;
      return send("reply", async () => {
        await request(endpoint(project) + "/ticket-comment", {
          id: reply.task.id,
          thread_id: workerInput.thread_id,
          comment_id: commentKey([reply.key, text]),
          text,
        });
        if (!alive.current) return;
        setReplyDraft(null);
        await refresh();
      });
    }
    if (reportOpen) return draftDocument(documentRequest);
    return ask();
  }
  const prepareLabel = prepare.isPending
    ? "Loading models…"
    : selection?.model || "Start agent to choose a model";
  const agentPicker =
    !target?.ready && !shared ? (
      <TooltipButton
        className="thread-model-trigger"
        aria-label={prepareLabel}
        type="button"
        variant="ghost"
        size="sm"
        disabled={
          !!pending ||
          prepare.isPending ||
          !workers.isSuccess ||
          (!!choice.worker && !target)
        }
        onClick={() => prepare.mutate(target)}
      >
        <SlidersHorizontal />
        <span>{prepareLabel}</span>
      </TooltipButton>
    ) : (
      <AgentModelPicker
        compact
        query={models}
        workspace={worker}
        selection={selection}
        disabled={!!pending}
        requireModel={requireModel}
        onChange={(selection) =>
          setChoice({ worker: choice.worker, selection })
        }
      />
    );
  const subscriptionHint = worker &&
    requireModel &&
    models.isSuccess &&
    !models.data.items.length && (
      <p className="thread-composer-hint">
        To choose a model, load a subscription in{" "}
        <Link
          className="underline"
          to="/projects/$projectId/workspaces/$workerId"
          params={{ projectId: project, workerId: worker }}
          search={{ panel: "settings", tab: "subscriptions" }}
        >
          worker settings
        </Link>
        .
      </p>
    );
  const messageLabel =
    count && !reportOpen
      ? `Discuss selection (${count})`
      : "Message the design assistant";
  return (
    <section
      className="conversation-session visual-session unified-thread"
      aria-labelledby="design-room-title"
    >
      <div className="conversation-main">
        <header
          ref={conversationOpen ? alignThreadRail : undefined}
          className={
            mobileSwitch
              ? "thread-header-controls thread-mobile-bar"
              : "conversation-thread-heading design-room-header"
          }
        >
          {mobileSwitch}
          <div className="conversation-heading-title">
            {conversationOpen ? (
              <>
                <DesignThreadTitle
                  thread={activeThread}
                  busy={busy}
                  rename={renameThread}
                />
                {activeThread.archived && (
                  <span className="text-xs text-muted-foreground">
                    Archived
                  </span>
                )}
              </>
            ) : (
              <h1 id="design-room-title">Design room</h1>
            )}
          </div>
          <div className="thread-header-controls">
            <Sheet>
              <SheetTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="thread-settings-trigger"
                  aria-label="Design room settings"
                  title="Design room settings"
                >
                  <Settings2 aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent className="thread-settings-sheet">
                <SheetHeader>
                  <SheetTitle>Design room settings</SheetTitle>
                  <SheetDescription>
                    Choose the worker for your design requests.
                  </SheetDescription>
                </SheetHeader>
                <div className="thread-settings-body">
                  <section className="thread-environment space-y-2">
                    <label htmlFor="design-worker">Project worker</label>
                    <NativeSelect
                      id="design-worker"
                      value={choice.worker}
                      disabled={!!pending || shared}
                      onChange={(e) => setChoice({ worker: e.target.value })}
                    >
                      <option value="">Project Agent</option>
                      {available
                        .filter((w) => !w.project_agent)
                        .map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name || w.id}
                          </option>
                        ))}
                    </NativeSelect>
                  </section>
                  <section>
                    <h3>Room status</h3>
                    <p role="status">
                      {connections
                        ? `Live · ${connections} ${connections === 1 ? "connection" : "connections"}`
                        : "Connecting…"}{" "}
                      · Revision {room.revision}
                    </p>
                  </section>
                </div>
              </SheetContent>
            </Sheet>
          </div>
        </header>
        <div
          className="thread-workspace design-board-pane"
          hidden={view !== "board"}
        >
          <DrawingBoard
            key={boardKey}
            diagramID={diagramID}
            deletedDuringEdit={deletedDuringEdit}
            emptyRoom={!overviewTitle && !diagram}
            navigation={
              <DiagramSwitcher
                diagrams={diagrams}
                active={diagramID}
                disabled={dirty || !!pending || waitingForTurn}
                onSelect={selectDiagram}
                overviewTitle={overviewTitle}
                onSave={saveDiagramName}
                onDelete={async () => {
                  setPending("diagram");
                  try {
                    await request(endpoint(project) + "/delete-diagram", {
                      revision: room.revision,
                      diagram_id: diagramID || "overview",
                    });
                    selectDiagram("");
                  } finally {
                    try {
                      await refresh();
                    } finally {
                      setPending("");
                    }
                  }
                }}
              />
            }
            presence={presence}
            live={connections > 0}
            visible={view === "board"}
            project={project}
            room={{
              ...room,
              source: diagramSource,
              notes: diagramID
                ? room.diagram_notes?.filter((n) => n.diagram_id === diagramID)
                : room.notes,
            }}
            theme={theme}
            refresh={refresh}
            onDirty={trackBoardEdit}
            selected={selectedIDs[0]}
            onSelect={(id) => setSelectedIDs(id ? [id] : [])}
          />
        </div>
        <Discussion
          key={thread || room.main_generation || 0}
          thread={thread}
          disabled={busy}
          fork={(turn) => void createThread(turn)}
          project={project}
          visible={conversationOpen}
          playback={(turn) =>
            voice.playback(
              String(turn.revision),
              [turn.reply, turn.follow_up].filter(Boolean).join("\n"),
            )
          }
          turns={room.turns ?? []}
          hasPlan={hasPlan}
          onPrompt={
            voice.listening || question || reply || pending
              ? undefined
              : (prompt) => {
                  setQuestion(prompt);
                  document.getElementById("room-question")?.focus();
                }
          }
          tickets={room.tickets ?? []}
          proposal={proposal}
          refresh={refresh}
          reply={startReply}
          replyDisabled={voice.listening || !!pending || !!reply?.text.trim()}
          onLocate={locate}
          diagrams={diagrams}
          canLocate={(t) =>
            (t.diagram_id
              ? diagrams.some((v) => v.id === t.diagram_id && !!v.source)
              : t.board?.elements?.some((id) => visibleIDs.has(id))) === true &&
            ((t.diagram_id ?? "") === diagramID || (!dirty && !pending))
          }
          pending={turnPending}
          pendingQuestion={
            submitted &&
            turnPending &&
            !room.turns?.some(
              (turn) =>
                turn.revision > submitted.base &&
                turn.question === submitted.text.trim(),
            )
              ? submitted.text
              : undefined
          }
        />
        <div className="thread-workspace" hidden={!reportOpen}>
          <DocumentDiagrams room={room} refresh={refresh}>
            <ProjectWiki
              project={project}
              visible={reportOpen}
              page={page}
              report={room.report}
            >
              {(navigation) => (
                <DesignPlan
                  navigation={navigation}
                  hasDocument={hasPlan}
                  active={!page}
                  room={room}
                  draft={documentDraft}
                  setDraft={setDocumentDraft}
                  generate={() => void draftDocument()}
                  busy={!!pending}
                  blocked={
                    blocked ||
                    (!hasPlan && !room.turns?.length
                      ? "Describe the system in the message field first."
                      : "")
                  }
                  refresh={refresh}
                >
                  {room.work_id && (
                    <Link
                      className="design-implementation-link"
                      to="/projects/$projectId/$section"
                      params={{ projectId: project, section: "work" }}
                      search={{ work: room.work_id }}
                    >
                      Open implementation · Revision {room.approved_revision}
                    </Link>
                  )}
                </DesignPlan>
              )}
            </ProjectWiki>
          </DocumentDiagrams>
        </div>
        <footer className="thread-footer" hidden={reportOpen && !!page}>
          <div className="conversation-composer">
            {!!(actionError || threadError) && (
              <ErrorNotice error={actionError || threadError} />
            )}
            {!reply && <QueryErrorNotice query={workers} />}
            {!reply && <QueryErrorNotice query={capabilities} />}
            {!reply && prepare.isError && <ErrorNotice error={prepare.error} />}
            {!reply && subscriptionHint}
            {voice.open &&
              (requireModel || selection) &&
              !modelAvailable &&
              agentPicker}
            <ThreadComposer
              voice={voice}
              label={reply ? "Reply to " + reply.task.title : messageLabel}
              beforeField={
                reply && (
                  <div className="flex items-center justify-between gap-2 px-3 pt-1 text-xs text-muted-foreground">
                    <span>Reply to {reply.task.title}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!!pending}
                      onClick={() => {
                        setReplyDraft(null);
                        setActionError(undefined);
                      }}
                    >
                      Cancel reply
                    </Button>
                  </div>
                )
              }
              canSend={canSend}
              onSend={() => void sendMessage()}
              sendLabel={
                reply
                  ? "Send reply"
                  : reportOpen
                    ? "Draft design document"
                    : conversationOpen
                      ? "Send message"
                      : "Update whiteboard"
              }
              sending={
                !!pending && pending !== "diagram" && pending !== "rename"
              }
              field={{
                id: voice.fieldId,
                value: composerText,
                maxLength: 4000,
                disabled: busy,
                "aria-describedby":
                  composerBlocker && composerText.trim()
                    ? "room-send-blocker"
                    : undefined,
                onChange: (e) => {
                  const text = e.target.value;
                  if (reply) setReplyDraft({ ...reply, text });
                  else (reportOpen ? setDocumentRequest : setQuestion)(text);
                },
                placeholder: reply
                  ? "Write a reply…"
                  : reportOpen
                    ? "What should the design document cover or revise?"
                    : count
                      ? "Discuss the selected component…"
                      : room.turns?.length
                        ? "Answer the question or propose a change…"
                        : "What should we design?",
              }}
              controls={!reply && agentPicker}
            >
              {composerBlocker && composerText.trim() && (
                <p
                  id="room-send-blocker"
                  role="status"
                  className="thread-composer-hint"
                >
                  {composerBlocker}
                </p>
              )}
            </ThreadComposer>
          </div>
        </footer>
      </div>
    </section>
  );
}
