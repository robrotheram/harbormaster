import { Input } from "@/components/ui/input";
import { NewIssue, type FindingTask } from "@/features/delivery/new-issue";
import { findingDraft } from "./finding-draft";
import type { Finding } from "./review-security.model";
import { BuildProgress } from "@/features/build/build-progress";
import type { BuildSpace } from "@/features/build/api";
import { SpaceBar } from "@/features/build/space-navigation";
import { alignThreadRail } from "./thread-panel";
import { SheetClose } from "@/components/ui/sheet";
import type { VisualizationRevision } from "@/features/analysis/api";
import { reportReference, reportReferences } from "@rendering/report-model";
import {
  AnalysisVisualizations,
  type AnalysisReference,
} from "@/features/analysis/analysis-visualizations";
import { catalogKey } from "@/features/analysis/use-worker-visualizations";
import {
  projectDatasetsKey,
  useProjectDatasets,
} from "@/features/analysis/use-project-datasets";
import { AnalysisExplorer } from "@/features/analysis/analysis-explorer";
import { ProjectDatasets } from "@/features/analysis/project-datasets";
import "@/features/delivery/review-feedback.css";
import {
  AreaComments,
  ReviewPreviewMarkup,
  renderReviewAreas,
  type ReviewArea,
} from "@/features/delivery/review-preview-markup";
import { ReviewScreenshots } from "@/features/delivery/review-screenshots";
import {
  ReviewScreenshotEditor,
  type ReviewScreenshot,
} from "@/features/delivery/review-screenshot-editor";
import {
  maxReviewScreenshots,
  readScreenshot,
} from "@/features/delivery/review-screenshot-image";
import { repositoryEndpoint, reviewQuery } from "@/features/project-files/api";
import type { ReviewPosition } from "./review-guide";
import { DiscardThread } from "./discard-thread";
import { RenameThread } from "./rename-thread";
import { boardKey, type BoardCard } from "@/features/delivery/board-api";
import { featureKey } from "@/features/delivery/feature-api";
import { useUserSession } from "@/features/auth/session";
import { WorkspaceSettings } from "@/features/workspaces/settings";
import {
  Responsibility,
  canCorrectCheckout,
  memberOptions,
} from "./responsibility";
import { usePersonalWork, useLayoutPreference } from "./personal-work";
import { useAutomaticAgent } from "./project-agent";
import {
  AgentModelPicker,
  defaultAgentModel,
  useAgentModels,
} from "./agent-selection";
import { capabilityOptions } from "@/features/delivery/capabilities";
import { Link, useSearch, useNavigate } from "@tanstack/react-router";
import { useCompletedReports } from "./completed-report";
import { replyOutputs } from "./reply-outputs";
import { instructionOptions } from "./conversation-title";
import { ThreadComposer } from "./thread-composer";
import {
  agentMessagePlaceholder,
  workspaceProfile,
  workProfiles,
  profileNames,
  type WorkProfile,
} from "./profiles";
import { ThreadDetails } from "./thread-details";
import { AgentUpdate } from "./review-brief";
import { ThreadFeature } from "./thread-feature";
import {
  isEmptyThread,
  nextThreadWorker,
  outputsOnlyFor,
  threadContext,
} from "./thread-context";
import "./thread-context.css";
import { CorrectionActions, correctionDraft } from "./correction-actions";
import { useThreadVoice, type ThreadVoice } from "../voice/thread-voice";
import { ThreadViewSwitch } from "./thread-view-switch";
import { ThreadMessage } from "./thread-message";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  memo,
  useSyncExternalStore,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  GitPullRequest,
  Pencil,
  Archive,
  ArchiveRestore,
  ArrowDown,
  RotateCcw,
  CircleAlert,
  Server,
  Play,
  Database,
  ArrowLeft,
  FilePenLine,
  FileText,
  Loader2,
  Square,
  Terminal,
  PanelRightOpen,
  MessageSquare,
  X,
  Paperclip,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  ErrorNotice,
  QueryErrorNotice,
  Modal,
  State,
  useRequestKey,
} from "@/shared/components";
import { APIError } from "@/shared/http";
import { useMediaQuery } from "@/shared/use-media-query";
import { accessBlocked } from "@/shared/query-policy";
import { privateContentOptions } from "@/shared/private-content";
import { date, label } from "@/shared/format";
import type { Project } from "@/shared/types";
import { workspacesApi, workspaceOptions } from "@/features/workspaces/api";
import type { HistoryRecord, Snapshot } from "@/features/history/history-api";
import { resultOptions } from "@/features/tasks/api";
import {
  canContinueWork,
  workActions,
  workApi,
  workKeys,
  workOptions,
  type Attempt,
  type AgentModel,
  type WorkItem,
} from "./api";
import {
  activeAttempt,
  historyAfter,
  mergeRunHistory,
  runHistory,
  refreshRunHistory,
  userMessage,
  watchRunHistory,
} from "./conversation-api";
import { WorkFiles } from "./work-files";
import { WorkOutput, retainedVisuals } from "./work-output";
import { workStage, workStatus } from "./stages";
import {
  reviewImageNote,
  reviewMessageText,
  submittedReviewImage,
} from "./review-image";
import { WorkPreview, type PreviewView } from "./work-preview";
import { MessageContent, WorkspaceImage } from "./message-content";

const filePages = [{ view: "files", label: "Files", Icon: FileText }] as const;
const editorPages = [
  { view: "files", label: "Editor", Icon: FilePenLine },
] as const;
const analysisPages = [
  { view: "datasets", label: "Datasets", Icon: Database },
  { view: "report", label: "Report", Icon: FileText },
  ...filePages,
] as const;
const activeRunPollInterval = 1000;
const WorkReport = lazy(() =>
  import("./work-report").then(({ WorkReport }) => ({
    default: WorkReport,
  })),
);

const WorktreeEditor = lazy(() => import("./worktree-editor"));

const ThreadReview = lazy(async () => ({
  default: (await import("./thread-review")).ThreadReview,
}));

export function WorkConversation({
  project,
  id,
  title,
  cards,
  onArchiveChange,
  mobileThreadSwitch,
  build,
}: {
  project: Project;
  id: string;
  title?: string;
  cards: ReadonlyMap<string, BoardCard>;
  mobileThreadSwitch?: ReactNode;
  build?: { space?: BuildSpace };
  onArchiveChange: (archived: boolean) => void;
}) {
  const client = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [discardAttempt, setDiscardAttempt] = useState<string>();
  const key = useRequestKey();
  // Direct conversation links include recent turns from other clients.
  // Keep workspace and revision views light until the user opens history.
  const [visibleFrom, setVisibleFrom] = useState<
    { id: string } | "all" | "latest"
  >();
  const [sent, setSent] = useState<{
    attempt: Attempt;
    text: string;
    previous?: string;
  }>();
  const [previewView, setPreviewView] = useState<PreviewView>();
  const personal = usePersonalWork();
  const { focusComposer, drafts } = personal;
  const message = useSyncExternalStore(drafts.subscribe, () => drafts.get(id));
  const draftSource = useSyncExternalStore(drafts.subscribe, () =>
    drafts.source(id),
  );
  const route = useSearch({ strict: false });
  type WorkspaceTool = Pick<typeof route, "view" | "artifact" | "dataset">;
  const lastWorkspaceTool = useRef<WorkspaceTool>(undefined);
  const navigate = useNavigate();
  function navigateThread(
    search: WorkspaceTool & { work?: string; attempt?: string },
    replace = false,
  ) {
    return navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project.id, section: "work" },
      search: { work: id, ...search },
      replace,
    });
  }
  const itemQuery = useQuery({
    queryKey: workKeys.detail(project.id, id),
    queryFn: ({ signal }) => workApi.detail(project.id, id, signal),
    refetchInterval: ({ state }) =>
      state.data && activeAttempt(state.data.state)
        ? activeRunPollInterval
        : 3000,
  });
  const attemptQuery = useQuery({
    queryKey: workKeys.attempts(project.id, id),
    queryFn: ({ signal }) => workApi.attempts(project.id, id, signal),
    enabled: !!itemQuery.data && !itemQuery.isError,
    refetchInterval:
      itemQuery.data && activeAttempt(itemQuery.data.state)
        ? activeRunPollInterval
        : 3000,
  });
  // A failed background refresh must not tear down a readable thread.
  const item = accessBlocked(itemQuery.error) ? undefined : itemQuery.data;
  const attempts = accessBlocked(attemptQuery.error)
    ? []
    : [...(attemptQuery.data || [])].sort((a, b) =>
        a.created_at.localeCompare(b.created_at),
      );
  // Detail and attempt polls can land in either order after a send. Only
  // bridge the transition from the submitted parent to its accepted child.
  const accepted =
    sent &&
    item &&
    !accessBlocked(attemptQuery.error) &&
    (item.latest_attempt_id === sent.previous ||
      item.latest_attempt_id === sent.attempt.id)
      ? sent
      : undefined;
  if (accepted && !attempts.some((a) => a.id === accepted.attempt.id))
    attempts.push(accepted.attempt);
  const latest = attempts.find(
    (a) => a.id === (accepted?.attempt.id ?? item?.latest_attempt_id),
  );
  const recentStart = Math.max(
    0,
    attempts.length - (route.view === "conversation" ? 4 : 1),
  );
  const anchored =
    typeof visibleFrom === "object"
      ? attempts.findIndex((a) => a.id === visibleFrom.id)
      : -1;
  const firstVisible =
    visibleFrom === "all"
      ? 0
      : visibleFrom === "latest"
        ? Math.max(0, attempts.length - 1)
        : anchored >= 0
          ? anchored
          : recentStart;
  const visibleAttempts = route.attempt
    ? attempts.filter((a) => a.id === route.attempt)
    : attempts.slice(firstVisible);
  const allVisible = firstVisible === 0;
  const fileAttempt = route.attempt
    ? attempts.find((a) => a.id === route.attempt)
    : latest;
  const outputsOnly = outputsOnlyFor(item);
  // Grouped desktop and data science threads keep their own workspace tools.
  const softwareBuild =
    !!build && !outputsOnly && workspaceProfile(item) === "software";
  const awaitingHandoff =
    !!accepted && item?.workspace_id !== accepted.attempt.workspace_id;
  // Wait for the selected run's access flag before opening a worker or
  // previous controller's private workspace through a deep link.
  const waitingForAccess =
    item?.chat_access === "owner" &&
    !!(route.attempt || item.latest_attempt_id) &&
    (!fileAttempt || awaitingHandoff);
  const sharedRevision =
    outputsOnly || outputsOnlyFor(fileAttempt) || waitingForAccess;
  const agentViews = softwareBuild && !sharedRevision;
  const phone = useMediaQuery("(width < 40rem)");
  const compact = !!mobileThreadSwitch || (!!build && phone);
  const [layout, setLayout] = useLayoutPreference<string>("output", "closed");
  useEffect(() => {
    if (item && !sharedRevision && route.view && route.view !== "review")
      setLayout(route.view === "conversation" ? "closed" : "workspace");
  }, [route.view, id, sharedRevision, !!item]);
  const reviewOpen = route.view === "review" && route.work === id;
  const [guide, setGuide] = useState<ReviewPosition>();
  const [discussionRequest, setDiscussionRequest] = useState(0);
  useEffect(() => {
    if (!reviewOpen) setDiscussionRequest(0);
  }, [reviewOpen, id]);
  const workspaceOpen =
    !reviewOpen &&
    (outputsOnly ||
      (route.view !== "conversation" &&
        ((!softwareBuild && layout !== "closed") || !!route.view)));
  const filesOpen = sharedRevision
    ? workspaceOpen
    : route.view === "files" && route.work === id;
  const [runFiles, setRunFiles] = useState(false);
  useEffect(() => {
    if (!filesOpen) setRunFiles(false);
  }, [filesOpen]);
  const workspaceVisible = useRef(workspaceOpen);
  workspaceVisible.current = workspaceOpen || reviewOpen;
  const [unreadReply, setUnreadReply] = useState(false);
  const observedReplies = useRef(new Map<string, string>());
  const [reply, setReply] = useState({
    requestText: "" as string | undefined,
    lastReply: "",
    attempt: "",
    content: "",
    loading: true,
  });
  const recordReply = useCallback(
    (
      attempt: string,
      content: string,
      loading: boolean,
      requestText: string | undefined,
      lastReply: string,
    ) => {
      const previous = observedReplies.current.get(attempt);
      if (
        previous !== undefined &&
        content &&
        content !== previous &&
        workspaceVisible.current
      )
        setUnreadReply(true);
      if (content || previous === undefined)
        observedReplies.current.set(attempt, content);
      setReply((old) =>
        old.attempt === attempt &&
        old.content === content &&
        old.requestText === requestText &&
        old.lastReply === lastReply &&
        old.loading === loading
          ? old
          : { attempt, content, loading, requestText, lastReply },
      );
    },
    [],
  );
  const selectElement = useCallback(
    (text: string) => {
      const old = drafts.get(id);
      drafts.set(id, old ? old + "\n" + text : text);
      requestAnimationFrame(() => composer.current?.focus());
    },
    [drafts, id],
  );
  const composer = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const attachFeed = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) node.scrollTop = personal.positions.current.get(id) || 0;
      feed.current = node;
    },
    [id, personal.positions],
  );
  const restorePosition = useRef(personal.positions.current.get(id));
  function stopRestoringScroll() {
    restorePosition.current = undefined;
  }
  const follow = useRef(!personal.positions.current.has(id) && !route.attempt);
  const stopFollowing = useCallback(() => {
    follow.current = false;
  }, []);
  const [newActivity, setNewActivity] = useState(false);
  const announceActivity = useCallback(() => {
    if (!workspaceVisible.current && !follow.current) setNewActivity(true);
  }, []);
  function rememberWorkspace() {
    if (workspaceOpen)
      lastWorkspaceTool.current = route.view
        ? { view: route.view, artifact: route.artifact, dataset: route.dataset }
        : undefined;
  }
  const showConversation = (latestMessage = false) => {
    rememberWorkspace();
    setLayout("closed");
    if (agentViews || route.view)
      void navigateThread(
        {
          attempt: route.attempt,
          view: agentViews ? "conversation" : undefined,
        },
        true,
      );
    setUnreadReply(false);
    if (latestMessage) follow.current = true;
    requestAnimationFrame(() => {
      const el = feed.current;
      if (el)
        el.scrollTop = latestMessage
          ? el.scrollHeight
          : personal.positions.current.get(id) || 0;
      if (latestMessage) el?.focus({ preventScroll: true });
    });
  };
  const reopenWorkspace = () => {
    if (workspaceOpen) return;
    if (lastWorkspaceTool.current) {
      void navigateThread(
        { attempt: route.attempt, ...lastWorkspaceTool.current },
        true,
      );
    } else if (reviewOpen || route.view === "conversation")
      void showWorkspace("workspace");
    else setLayout("workspace");
  };
  const showWorkspace = (
    view: "workspace" | "datasets" | "files" | "report" | "review",
    latestRevision = false,
  ) =>
    navigateThread({
      view,
      attempt: latestRevision ? undefined : route.attempt,
    });
  const workers = useQuery(workspaceOptions(project.id));
  const [editingFile, setEditingFile] = useState(false);
  const setProfile = useMutation({
    mutationFn: ({
      thread,
      profile,
    }: {
      thread: WorkItem;
      profile: WorkProfile;
    }) => workApi.setProfile(thread, profile),
    onSuccess: (updated) => {
      client.setQueryData(workKeys.detail(project.id, updated.id), updated);
      client.setQueryData<WorkItem[]>(workKeys.list(project.id), (items) =>
        items?.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      void client.invalidateQueries({ queryKey: boardKey(project.id) });
      if (updated.id !== id) return;
      lastWorkspaceTool.current = undefined;
      setPreviewView(undefined);
      if (!reviewOpen) void navigateThread({ view: "workspace" }, true);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: workKeys.list(project.id) });
    },
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) =>
      workApi.setArchived(project.id, id, archived),
    onSuccess: (updated) => {
      client.setQueryData(workKeys.detail(project.id, id), updated);
      client.setQueryData<WorkItem[]>(workKeys.list(project.id), (items) =>
        items?.map((entry) => (entry.id === id ? updated : entry)),
      );
      void client.invalidateQueries({
        queryKey: workKeys.list(project.id),
        exact: true,
      });
    },
  });
  const dataScience =
    !sharedRevision &&
    !editingFile &&
    workspaceProfile(item) === "data-science";
  const revision = dataScience ? personal.editRevisions[id] : undefined;
  const desktop = workspaceProfile(item) === "desktop";
  const datasetsOpen =
    dataScience && route.view === "datasets" && route.work === id;
  const reportOpen =
    dataScience && route.view === "report" && route.work === id;
  const primaryTool = !filesOpen && !datasetsOpen && !reportOpen;
  const analysisOpen = dataScience && workspaceOpen && primaryTool;
  const projectWork = useQuery({
    ...workOptions(project.id),
    enabled: !!analysisOpen,
    refetchInterval: false,
  });
  useEffect(() => {
    if (
      item?.id === id &&
      !datasetsOpen &&
      !reportOpen &&
      !reviewOpen &&
      focusComposer.current === id
    ) {
      focusComposer.current = "";
      composer.current?.focus();
    }
  }, [datasetsOpen, focusComposer, id, item?.id, reportOpen, reviewOpen]);
  const displayedAttempt = workspaceOpen ? fileAttempt : latest;
  const output =
    !sharedRevision && reply.attempt === fileAttempt?.id ? reply.content : "";
  const outputSources = replyOutputs(output);
  const visualFiles = fileAttempt
    ? retainedVisuals(fileAttempt, outputSources)
    : [];
  const analysisAttempts = dataScience
    ? attempts.filter((attempt) => !outputsOnlyFor(attempt))
    : [];
  const { library: analysisReports } = useCompletedReports({
    project: project.id,
    work: item,
    attempts: analysisAttempts,
    pinnedAttempt: route.attempt,
    reply: output,
    replyAttempt: fileAttempt?.id,
    enabled: !!analysisOpen && !!fileAttempt && !attemptQuery.isError,
  });
  const references = new Map<string, AnalysisReference>();
  if (fileAttempt) {
    for (const { artifact } of outputSources) {
      if (!artifact) continue;
      const ref = {
        worker_id: fileAttempt.workspace_id,
        artifact_id: artifact,
      };
      references.set(reportReference(ref), ref);
    }
  }
  if (!analysisReports.isPlaceholderData) {
    for (const { markdown, worker, path } of analysisReports.data ?? []) {
      for (const ref of reportReferences(markdown, worker)) {
        const key = reportReference(ref);
        const previous = references.get(key)?.reportPaths ?? [];
        references.set(key, {
          ...ref,
          usedInReport: true,
          reportPaths:
            ref.worker_id === worker ? [...previous, path] : previous,
        });
      }
    }
  }
  const analysisWorker = fileAttempt?.workspace_id || item?.workspace_id;
  const finishedAttempt =
    latest && !activeAttempt(latest.state) ? latest.id : undefined;
  useEffect(() => {
    if (dataScience && analysisWorker && finishedAttempt) {
      void client.invalidateQueries({
        queryKey: catalogKey(project.id, analysisWorker),
      });
      void client.invalidateQueries({
        queryKey: projectDatasetsKey(project.id),
      });
    }
  }, [client, dataScience, project.id, analysisWorker, finishedAttempt]);
  const sources = dataScience
    ? outputSources.filter(({ artifact }) => !artifact)
    : outputSources;
  const workOutput =
    fileAttempt && (sources.length || visualFiles.length) ? (
      <WorkOutput
        key={fileAttempt.id}
        project={project.id}
        attempt={fileAttempt}
        sources={sources}
        files={visualFiles}
        onAsk={selectElement}
      />
    ) : null;
  const actions = item && workActions(item.state);
  const running =
    !!item && (actions?.cancel || (!!latest && activeAttempt(latest.state)));
  const worker = workers.data?.find((w) => w.id === item?.workspace_id);
  // The preceding worker belongs to the previous controller. A fresh
  // continuation defaults to this person's Project Agent.
  const freshHandoff =
    item?.chat_access === "owner" &&
    !!item.latest_attempt_id &&
    !item.specification_path;
  const automatic = !!item?.automatic_worker || freshHandoff;
  const personalAgent = automatic
    ? workers.data?.find((w) => w.project_agent && !w.retained_preview)
    : undefined;
  const [datasetSelection, setDatasetSelection] = useState<string>();
  const analysisDatasets = useProjectDatasets(
    project.id,
    !!analysisOpen && !route.attempt,
  );
  const datasetChoices = analysisDatasets.data?.items ?? [];
  const analysisDataset =
    datasetSelection !== undefined
      ? datasetChoices.find(
          (dataset) => dataset.dataset_id === datasetSelection,
        )
      : datasetChoices.length === 1
        ? datasetChoices[0]
        : undefined;
  const [subscriptionSettings, setSubscriptionSettings] = useState(false);
  const [chosenModel, setSelection] = useState<AgentModel>();
  const [move, setMove] = useState<{ work: string; worker: string }>();
  const destination =
    !build?.space && !revision && move?.work === id ? move.worker : undefined;
  const alternateWorkers =
    workers.data?.filter(
      (candidate) =>
        candidate.id !== item?.workspace_id &&
        candidate.id !== personalAgent?.id &&
        candidate.project_id === project.id &&
        !candidate.shared &&
        !["STOPPING", "UNKNOWN"].includes(candidate.state),
    ) || [];
  const executionWorker = destination
    ? alternateWorkers.find((candidate) => candidate.id === destination)
    : automatic
      ? personalAgent
      : worker;
  const subscriptionAction = (error: unknown) => {
    if (
      !executionWorker ||
      !error ||
      typeof error !== "object" ||
      !("code" in error) ||
      error.code !== "PROVIDER_LOGIN_REQUIRED"
    )
      return null;
    return (
      <Button
        type="button"
        variant="outline"
        onClick={() => setSubscriptionSettings(true)}
      >
        Open worker subscription settings
      </Button>
    );
  };
  const session = useUserSession();
  const roster = useQuery(memberOptions(project.id));
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Keep the diff and its scroll position mounted while either sheet is open.
  const [reviewDetails, setReviewDetails] = useState<HTMLDivElement | null>(
    null,
  );
  const [reviewSettings, setReviewSettings] = useState<HTMLDivElement | null>(
    null,
  );
  const local = session.status === "local";
  const user = roster.data?.user_id;
  const controlsAgent =
    !outputsOnly && (local || (!!user && item?.controller_id === user));
  const emptyThread = !!item && isEmptyThread(item);
  // An empty workspace can be created before the worker has a model list.
  const unconfiguredDraft = emptyThread && controlsAgent && !item.provider;
  const capabilities = useQuery({
    ...capabilityOptions(project.id),
    enabled: unconfiguredDraft,
  });
  const requireModel =
    unconfiguredDraft && !!capabilities.data?.requires_agent_selection;
  const startForModels =
    !destination &&
    !executionWorker?.ready &&
    (automatic || (requireModel && !!executionWorker));
  const modelWorker =
    !item || outputsOnly || startForModels
      ? undefined
      : executionWorker?.id ||
        (destination || automatic ? undefined : item.workspace_id);
  const models = useAgentModels(modelWorker);
  const selection =
    chosenModel ??
    (requireModel && automatic ? defaultAgentModel(models.data) : undefined);
  const reviewingCheckout =
    item?.file_space === "worktree" &&
    (item.state === "awaiting_review" || item.state === "changes_requested");
  const prepareAgent = useAutomaticAgent(
    project.id,
    personalAgent,
    automatic &&
      !freshHandoff &&
      controlsAgent &&
      workers.isSuccess &&
      !destination &&
      !running &&
      // A correction draft is private until the controller sends it.
      !reviewingCheckout &&
      !!message.trim(),
  );
  const canDecide = item?.reviewer_id
    ? item.reviewer_id === user
    : local || !!user;
  const reviewingLatest =
    !!actions?.review &&
    !running &&
    !!latest &&
    fileAttempt?.id === latest.id &&
    (!latest.review_state ||
      (item?.file_space === "worktree" &&
        item.state === "awaiting_review" &&
        latest.review_state === "changes_requested")) &&
    !attemptQuery.isError;
  const canReview = reviewingLatest && canDecide;
  const canDiscard =
    reviewingLatest && controlsAgent && item?.file_space === "worktree";
  const candidate = reviewQuery(repositoryEndpoint(project.id, id));
  const reviewStatus = useQuery({
    ...candidate,
    queryKey: [
      ...candidate.queryKey,
      item?.latest_attempt_id,
      item?.state,
      item?.approval?.version,
    ],
    enabled: reviewOpen && item?.file_space === "worktree",
  });
  const draftID = `${project.id}:${id}:${item?.latest_attempt_id}`;
  const areaDraft = personal.reviewAreas[draftID];
  const screenshotDraft = personal.reviewScreenshots[draftID];
  const areas = areaDraft?.areas || [];
  const shots = screenshotDraft?.shots || [];
  const screenshotLimit = maxReviewScreenshots - (areas.length ? 1 : 0);
  const [capturingArea, setCapturingArea] = useState(false);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const [readingImage, setReadingImage] = useState(false);
  const [imageError, setImageError] = useState("");
  const [screenshotEditor, setScreenshotEditor] = useState<{
    index: number;
    trigger: HTMLElement;
  }>();
  const compiledImage = useRef<{ key: string; content: string }>(null);
  const revisionInstruction = revision
    ? [
        `Revise visualization ${revision.artifact_id}. Read its specification with workbench-analysis artifact ${revision.artifact_id}. Apply the requested changes, register a new artifact ID on this worker, and embed the revised artifact in your reply.`,
        revision.report_paths?.length &&
          `Update the existing Markdown reports at ${JSON.stringify(revision.report_paths)} in place. Replace only the embedded references to ${revision.worker_id}/${revision.artifact_id}, including references that omit the worker ID, with references to the new artifact. Keep unrelated visualizations and report text. Link the updated report files in your reply.`,
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  const datasetContext =
    analysisOpen &&
    !route.attempt &&
    !revision &&
    message.trim() &&
    analysisDataset &&
    !message.includes(analysisDataset.dataset_id)
      ? `Selected dataset for this request: ${analysisDataset.dataset_id}.`
      : "";
  const instructionText = [
    revisionInstruction,
    datasetContext,
    message,
    areas.length
      ? "Apply the numbered changes in the attached annotated preview image.\n" +
        areas
          .map(
            ({ comment, path }, i) =>
              `${i + 1}. ${comment.trim()} (Preview page ${path})`,
          )
          .join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const messageTooLong =
    new TextEncoder().encode(instructionText).length > 16000;
  function clearEditRevision() {
    personal.setEditRevision(id, undefined);
  }
  function draftAnalysis(prompt?: string) {
    clearEditRevision();
    setMove(undefined);
    if (prompt) {
      const current = drafts.get(id);
      drafts.set(id, current.trim() ? `${current}\n\n${prompt}` : prompt);
    }
    composer.current?.focus();
  }
  function updateAreas(areas: ReviewArea[]) {
    personal.setReviewAreas(draftID, { areas, key: crypto.randomUUID() });
  }
  function updateShots(shots: ReviewScreenshot[]) {
    personal.setReviewScreenshots(draftID, { shots, key: crypto.randomUUID() });
  }
  async function attachImage(file: File) {
    setReadingImage(true);
    setImageError("");
    try {
      const url = await readScreenshot(file);
      updateShots([...shots, { url, note: "" }]);
    } catch (e) {
      setImageError(e instanceof Error ? e.message : "Could not attach image.");
    } finally {
      setReadingImage(false);
    }
  }
  const [findingTask, setFindingTask] = useState<FindingTask>();
  const [plannedFromReview, setPlannedFromReview] = useState<string>();
  const [changeRequest, setChangeRequest] = useState<{
    version?: string;
    attempt: string;
    feedback: string;
    suggestions?: string[];
    onSubmitted?: () => void;
  }>();
  const [actionSequence, setActionSequence] = useState(0);
  const mutation = useMutation({
    mutationFn: async (
      action:
        "run" | "cancel" | "accept" | "request-changes" | "continue" | "wake",
    ) => {
      const delivery = key({
        action,
        actionSequence,
        id,
        message,
        draftSource,
        revision: revision?.artifact_id,
        reportPaths: revision?.report_paths,
        datasetContext,
        selection,
        destination,
        areas: areaDraft?.key,
        screenshots: screenshotDraft?.key,
        attempt: item?.latest_attempt_id,
      });
      if (action === "run")
        return workApi.run(project.id, id, delivery, selection);
      if (action === "cancel") return workApi.cancel(project.id, id);
      if (action === "accept")
        return workApi.review(project.id, id, true, item?.latest_attempt_id);
      if (action === "request-changes")
        return workApi.review(
          project.id,
          id,
          false,
          changeRequest?.attempt,
          changeRequest?.feedback.trim(),
          changeRequest?.version,
        );
      if (action === "wake")
        return workspacesApi.start(item!.workspace_id, delivery);
      const screenshots = shots.map(({ url, note }) => ({
        content: url.split(",")[1],
        note,
      }));
      if (areaDraft && areas.length) {
        if (compiledImage.current?.key !== areaDraft.key) {
          const image = await renderReviewAreas(areas);
          compiledImage.current = {
            key: areaDraft.key,
            content: image.split(",")[1],
          };
        }
        screenshots.unshift({
          content: compiledImage.current.content,
          note: reviewImageNote,
        });
      }
      const attempt = await workApi.continue(
        project.id,
        id,
        instructionText,
        draftSource?.attempt ?? item!.latest_attempt_id ?? "",
        delivery,
        selection,
        screenshots,
        destination,
        draftSource?.version,
      );
      if (!attempt.id || attempt.work_item_id !== id || !attempt.workspace_id)
        throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
      setSent({ attempt, text: message, previous: item!.latest_attempt_id });
      setVisibleFrom((first) => first ?? { id: attempt.id });
      return attempt;
    },
    onMutate: (action) => {
      const previous = item?.latest_attempt_id;
      // A poll can see the next attempt before the POST response arrives.
      if (action === "continue" && previous)
        setVisibleFrom((first) =>
          first === "all" || (first && first !== "latest")
            ? first
            : { id: visibleAttempts[0]?.id ?? previous },
        );
      return { submittedDraft: draftID, text: message };
    },
    onSuccess: async (_, action, { submittedDraft, text }) => {
      setActionSequence((v) => v + 1);
      if (action === "continue") {
        clearEditRevision();
        setMove(undefined);
        if (drafts.get(id) === text) drafts.set(id, "");
        personal.setReviewAreas(submittedDraft, undefined);
        personal.setReviewScreenshots(submittedDraft, undefined);
        compiledImage.current = null;
        stopRestoringScroll();
        follow.current = true;
        if (route.attempt) {
          await navigateThread({ view: route.view }, true);
        }
      }
      if (action === "request-changes") {
        changeRequest?.onSubmitted?.();
        setChangeRequest(undefined);
      }
      await Promise.all([
        client.invalidateQueries({ queryKey: workKeys.list(project.id) }),
        client.invalidateQueries({ queryKey: boardKey(project.id) }),
        item?.file_space === "worktree" &&
          client.invalidateQueries({ queryKey: featureKey(project.id) }),
        client.invalidateQueries({
          queryKey: workspaceOptions(project.id).queryKey,
        }),
      ]);
      if (action === "wake")
        await client.invalidateQueries({ queryKey: ["project", project.id] });
    },
  });
  const fieldDisabled =
    (!emptyThread && !item?.latest_attempt_id) || mutation.isPending;
  const voice = useThreadVoice({
    active:
      !!item && !outputsOnly && !datasetsOpen && !reportOpen && !reviewOpen,
    scope: JSON.stringify([
      project.id,
      id,
      workspaceOpen,
      route.view,
      route.attempt,
    ]),
    question: message,
    setQuestion: (text) => drafts.set(id, text),
    fieldId: "work-followup",
    maxBytes: 16000,
    busy: fieldDisabled,
    thinking:
      !!running || (mutation.isPending && mutation.variables === "continue"),
    getReply: (attempt) =>
      !sharedRevision &&
      !running &&
      !reply.loading &&
      reply.attempt === attempt &&
      fileAttempt?.id === attempt &&
      !fileAttempt.error_code
        ? reply.content
        : undefined,
  });
  // Follow new content only while the reader is already at the bottom.
  useEffect(() => {
    const el = feed.current;
    if (!el) return;
    const observer = new MutationObserver(() => {
      if (workspaceVisible.current) return;
      if (restorePosition.current !== undefined) {
        el.scrollTop = restorePosition.current;
        if (el.scrollHeight - el.clientHeight >= restorePosition.current)
          restorePosition.current = undefined;
      } else if (follow.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const resize = new ResizeObserver(() => {
      if (
        !workspaceVisible.current &&
        follow.current &&
        restorePosition.current === undefined
      )
        el.scrollTop = el.scrollHeight;
    });
    resize.observe(el);
    return () => {
      observer.disconnect();
      resize.disconnect();
    };
  }, [!!item, outputsOnly]);
  if (!item)
    return (
      <section className="conversation-main">
        {mobileThreadSwitch && (
          <div className="thread-mobile-bar">{mobileThreadSwitch}</div>
        )}
        {itemQuery.isError ? (
          <QueryErrorNotice query={itemQuery} retrying={itemQuery.isFetching} />
        ) : (
          <p role="status">Loading conversation…</p>
        )}
      </section>
    );
  const canContinue = (emptyThread && controlsAgent) || canContinueWork(item);
  const showWorkerPicker =
    !build?.space &&
    controlsAgent &&
    canContinue &&
    !emptyThread &&
    !revision &&
    (!!destination || alternateWorkers.length > 0);
  const analysisLoading =
    (!!analysisOpen &&
      analysisReports.isPending &&
      analysisReports.isFetching) ||
    (attemptQuery.isPending && !!(route.attempt || item.latest_attempt_id)) ||
    (!!fileAttempt?.task_id &&
      (reply.attempt !== fileAttempt.id || reply.loading));
  let analysisTitle = "No visualizations yet";
  let analysisMessage =
    canContinue && controlsAgent
      ? "Ask your agent for a chart, map, or image in the message below."
      : "Check Files or Report for other results from this run.";
  if (route.attempt) {
    analysisTitle = fileAttempt
      ? "No visualizations in this revision"
      : "Revision unavailable";
    analysisMessage = fileAttempt
      ? "Check Files or Report for other results from this revision."
      : "Open the conversation to see the current run.";
  }
  if (analysisLoading) {
    analysisTitle = "Loading analysis results…";
    analysisMessage = "Checking the run for charts, maps, and images.";
  }
  const analysisRunning =
    running && (!route.attempt || route.attempt === latest?.id);
  const analysisStatus = analysisRunning
    ? {
        title:
          latest?.state === "cancel_requested"
            ? "Stopping the run…"
            : latest?.task_id
              ? "Agent is working"
              : "Preparing the worker",
        startedAt: latest?.created_at,
        hasOutput: !!workOutput,
        onViewActivity: () => showConversation(true),
      }
    : analysisLoading || (route.attempt && !fileAttempt)
      ? analysisTitle
      : undefined;
  const revisionOnWorker =
    !revision || item.workspace_id === revision.worker_id;
  function startEditRevision(edit: VisualizationRevision) {
    const sourceWorker = workers.data?.find(
      (candidate) =>
        candidate.id === edit.worker_id &&
        candidate.project_id === project.id &&
        !["STOPPING", "UNKNOWN"].includes(candidate.state),
    );
    if (!sourceWorker) return false;
    const target =
      canContinue &&
      controlsAgent &&
      !mutation.isPending &&
      !attemptQuery.isError &&
      item?.workspace_id === sourceWorker.id
        ? item
        : !edit.report_paths?.length &&
          projectWork.data?.find(
            (candidate) =>
              candidate.id !== id &&
              candidate.workspace_id === sourceWorker.id &&
              workspaceProfile(candidate) === "data-science" &&
              canContinueWork(candidate) &&
              (local || (!!user && candidate.controller_id === user)),
          );
    if (!target) return false;
    personal.setEditRevision(target.id, edit);
    focusComposer.current = target.id;
    if (target.id === id) {
      setMove(undefined);
      focusComposer.current = "";
      composer.current?.focus();
      if (route.attempt) void showWorkspace("workspace", true);
    } else {
      void navigateThread({ work: target.id, view: "workspace" });
    }
    return true;
  }
  const canSend =
    !running &&
    controlsAgent &&
    !mutation.isPending &&
    canContinue &&
    (!unconfiguredDraft || capabilities.isSuccess) &&
    (!requireModel || !!selection?.model) &&
    revisionOnWorker &&
    (!revision || !!message.trim()) &&
    (!destination || !!executionWorker) &&
    !capturingArea &&
    !readingImage &&
    !areas.some(({ comment }) => !comment.trim()) &&
    shots.length <= screenshotLimit &&
    !!instructionText.trim() &&
    !messageTooLong;
  const archiveLabel = item.archived ? "Restore thread" : "Archive thread";
  const ArchiveIcon = item.archived ? ArchiveRestore : Archive;
  const retry = latest && !["planned", "in_progress"].includes(item.state);
  const retryOriginal = retry && item.state === "changes_requested";
  const runAction =
    controlsAgent &&
    actions?.run &&
    !emptyThread &&
    !running &&
    (item.latest_attempt_id
      ? latest && !outputsOnlyFor(latest)
      : !!item.specification_path) ? (
      <div className="conversation-message-actions">
        <Button
          variant="outline"
          size="default"
          className="h-auto min-h-9 max-w-full whitespace-normal"
          disabled={mutation.isPending}
          onClick={() => mutation.mutate("run")}
        >
          {mutation.isPending && mutation.variables === "run" ? (
            <Loader2 size={14} className="loading-spinner" />
          ) : retry ? (
            <RotateCcw size={14} />
          ) : (
            <Play size={14} />
          )}
          {retryOriginal
            ? "Run original instructions again"
            : retry
              ? "Retry task"
              : "Start task"}
        </Button>
        {retryOriginal && (
          <span className="text-xs text-muted-foreground">
            This skips the feedback and your draft.
          </span>
        )}
        {mutation.isError && mutation.variables === "run" && (
          <>
            <ErrorNotice error={mutation.error} />
            {subscriptionAction(mutation.error)}
          </>
        )}
      </div>
    ) : null;
  const stopTask = (
    <TooltipButton
      variant={voice.open ? "destructive" : "outline"}
      size={voice.open ? "sm" : "default"}
      className={voice.open ? "h-8 rounded-full px-3" : undefined}
      aria-label="Stop task"
      tooltip="Cancel the running task"
      disabled={mutation.isPending || latest?.state === "cancel_requested"}
      onClick={() => mutation.mutate("cancel")}
    >
      <Square size={14} />
      {latest?.state === "cancel_requested"
        ? "Stopping…"
        : voice.open
          ? "Stop task"
          : "Stop"}
    </TooltipButton>
  );
  const card = cards.get(id);
  const shownWorker = fileAttempt?.workspace_id ?? item.workspace_id;
  const context = threadContext(
    item,
    workers.data?.find((w) => w.id === shownWorker),
    card?.number,
    fileAttempt,
  );
  const handoff =
    controlsAgent && canContinue && !running && workers.isSuccess
      ? nextThreadWorker(
          freshHandoff ? { ...item, automatic_worker: true } : item,
          shownWorker,
          executionWorker,
          destination,
        )
      : undefined;
  const privateRun =
    !sharedRevision &&
    !outputsOnlyFor(card?.work) &&
    !!latest &&
    !outputsOnlyFor(latest) &&
    reply.attempt === latest.id &&
    fileAttempt?.id === latest.id &&
    !attemptQuery.isError &&
    !reply.loading;
  const agentReply = privateRun && !running ? reply.lastReply : "";
  const threadTitle = (
    <div className="conversation-heading-title">
      <div className="thread-heading-summary min-w-0">
        <div className="thread-title-line flex min-w-0 items-center gap-1">
          <h2 title={title} className="line-clamp-2">
            {title || `${label(item.kind)} conversation`}
          </h2>
          {!outputsOnly && (
            <TooltipButton
              variant="ghost"
              size="icon"
              aria-label="Edit shared task title"
              onClick={() => setRenaming(true)}
            >
              <Pencil size={16} />
            </TooltipButton>
          )}
          {!outputsOnly && renaming && (
            <RenameThread
              project={project.id}
              id={id}
              onClose={() => setRenaming(false)}
            />
          )}
          <ThreadDetails
            item={item}
            title={title}
            card={card}
            cards={cards}
            roster={roster.data}
            open={detailsOpen}
            onOpenChange={setDetailsOpen}
          >
            {item.kind === "software" && item.file_space !== "worker" && (
              <ThreadFeature
                key={id}
                item={item}
                ticketTitle={card?.title || title}
                description={card?.description}
                canReadFirst={
                  !outputsOnly &&
                  !outputsOnlyFor(card?.work) &&
                  !!attempts[0] &&
                  !outputsOnlyFor(attempts[0])
                }
              />
            )}
            {reviewOpen && (
              <div ref={setReviewDetails} className="empty:hidden" />
            )}
            {privateRun && (
              <AgentUpdate
                key={reply.attempt}
                item={item}
                attempt={latest}
                request={reply.requestText}
                answer={agentReply}
              />
            )}
            {!outputsOnly && build?.space && (
              <SpaceBar item={item} title={title} space={build.space} />
            )}
          </ThreadDetails>
        </div>
        <div className="thread-heading-state gap-2 empty:hidden">
          {item.state !== "closed" && workStage(item.state) !== "review" && (
            <State value={workStatus(item.state)} />
          )}
          {voice.open && running && stopTask}
        </div>
      </div>
    </div>
  );
  const runPicker = filesOpen && attempts.length > 1 && latest && (
    <NativeSelect
      aria-label="File changes by run"
      size="sm"
      value={route.attempt ?? ""}
      onChange={(event) =>
        void navigateThread({
          attempt: event.target.value || undefined,
          view: "files",
        })
      }
    >
      <option value="">Latest changes</option>
      {attempts
        .map((run, index) => (
          <option key={run.id} value={run.id}>
            Run {index + 1}
            {run.id === latest.id ? " (latest)" : ""}
          </option>
        ))
        .reverse()}
    </NativeSelect>
  );
  const editor =
    item.file_space === "worktree" && !sharedRevision && !dataScience;
  const editorOpen = editor && !route.attempt && !runFiles;
  const workspacePages = dataScience
    ? analysisPages
    : editor
      ? editorPages
      : filePages;
  const selectPreview = () => {
    if (!workspaceOpen || !primaryTool) void showWorkspace("workspace");
    else if (!dataScience && !desktop) setPreviewView("web");
  };
  const workspaceTools =
    sharedRevision || agentViews ? null : (
      <div
        className="thread-workspace-tools"
        inert={!workspaceOpen}
        style={workspaceOpen ? undefined : { visibility: "hidden" }}
        role="group"
        aria-label="Workspace tools"
      >
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={primaryTool}
          onClick={selectPreview}
        >
          <PanelRightOpen size={15} /> {dataScience ? "Analysis" : "Preview"}
        </Button>
        {workspacePages.map(({ view, label, Icon }) => (
          <Button
            key={view}
            variant="ghost"
            size="sm"
            aria-pressed={route.work === id && route.view === view}
            onClick={() => void showWorkspace(view)}
          >
            <Icon size={15} /> {label}
          </Button>
        ))}
        {!compact && !editor && runPicker}
      </div>
    );
  const views = {
    conversation: {
      label: agentViews ? "Chat" : "Conversation",
      icon: MessageSquare,
      chat: true,
      select: () => showConversation(unreadReply),
    },
    preview: {
      label: "Preview",
      icon: PanelRightOpen,
      select: selectPreview,
    },
    files: {
      label: editor ? "Editor" : "Files",
      icon: editor ? FilePenLine : FileText,
      select: () => void showWorkspace("files"),
    },
    workspace: {
      label: sharedRevision ? "Outputs" : "Workspace",
      icon: sharedRevision ? FileText : PanelRightOpen,
      select: sharedRevision
        ? () => void showWorkspace("files")
        : reopenWorkspace,
    },
    review: {
      label: "Review",
      icon: GitPullRequest,
      select: () => {
        rememberWorkspace();
        void showWorkspace("review", true);
      },
    },
  };
  function prepareFindingAction(
    kind: "task" | "instructions",
    rows: Finding[],
    version: string,
  ) {
    if (
      !latest ||
      version !== reviewStatus.data?.version ||
      reviewStatus.isError ||
      !rows.length
    )
      return;
    const fixes = findingDraft(rows);
    if (kind === "instructions") {
      if (!controlsAgent || !canContinue) return;
      const existing = drafts.get(id);
      drafts.set(
        id,
        existing.includes(fixes)
          ? existing
          : [existing, fixes].filter(Boolean).join("\n\n"),
        { attempt: latest.id, version },
      );
      focusComposer.current = id;
      showConversation();
      return;
    }
    setFindingTask({
      title: `Review ${rows.length} security finding${rows.length === 1 ? "" : "s"}`,
      description: `Follow up on task \`${id}\` at review \`${version}\`.\n\n${fixes}`,
      review: { work: id, attempt: latest.id, version },
    });
  }
  const changeDialog = changeRequest &&
    changeRequest.attempt === latest?.id && (
      <Modal
        title="Request changes"
        onClose={() => setChangeRequest(undefined)}
        closeDisabled={mutation.isPending}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (
              changeRequest.feedback.trim() &&
              changeRequest.feedback.length <= 1000 &&
              !mutation.isPending
            )
              mutation.mutate("request-changes");
          }}
        >
          <label>
            What needs to change?
            <Textarea
              autoFocus
              required
              maxLength={1000}
              value={changeRequest.feedback}
              onChange={(event) =>
                setChangeRequest({
                  ...changeRequest,
                  feedback: event.target.value,
                })
              }
              disabled={mutation.isPending}
            />
          </label>
          {changeRequest.version && (
            <p className="text-xs text-muted-foreground">
              {changeRequest.feedback.length} / 1,000 characters
            </p>
          )}
          {!!changeRequest.suggestions?.length && (
            <fieldset
              disabled={mutation.isPending}
              className="my-3 max-h-44 overflow-auto"
            >
              <legend className="text-xs text-muted-foreground">
                Add open comments to the draft
              </legend>
              {changeRequest.suggestions.map((text, index) => (
                <Button
                  variant="outline"
                  key={index}
                  type="button"
                  className="mt-1 flex h-auto w-full items-start justify-start whitespace-normal gap-2 rounded-md border p-2 text-left text-xs hover:bg-muted disabled:opacity-50"
                  disabled={changeRequest.feedback.includes(text)}
                  onClick={() =>
                    setChangeRequest({
                      ...changeRequest,
                      feedback: [changeRequest.feedback, text]
                        .filter(Boolean)
                        .join("\n\n"),
                    })
                  }
                >
                  <span aria-hidden="true">+</span>
                  <span className="min-w-0 wrap-anywhere">{text}</span>
                </Button>
              ))}
            </fieldset>
          )}
          {changeRequest.feedback.length > 1000 && (
            <p role="alert">
              Shorten the draft by {changeRequest.feedback.length - 1000}{" "}
              characters before sending.
            </p>
          )}
          {mutation.error && <ErrorNotice error={mutation.error} />}
          <Button
            type="submit"
            disabled={
              mutation.isPending ||
              !changeRequest.feedback.trim() ||
              changeRequest.feedback.length > 1000
            }
          >
            Send change request
          </Button>
        </form>
      </Modal>
    );
  const workspaceView = !agentViews
    ? views.workspace
    : filesOpen
      ? views.files
      : views.preview;
  const viewSwitch = (
    <ThreadViewSwitch
      groupLabel={agentViews ? "Agent view" : "Thread view"}
      current={
        reviewOpen
          ? views.review
          : workspaceOpen
            ? workspaceView
            : views.conversation
      }
      viewOptions={
        outputsOnly
          ? [views.workspace, views.review]
          : agentViews
            ? [views.conversation, views.preview, views.files, views.review]
            : [views.conversation, views.workspace, views.review]
      }
      compact={compact}
      unreadReply={!outputsOnly && unreadReply}
      onFocusUnread={() => feed.current?.focus({ preventScroll: true })}
    />
  );
  return (
    <section
      className="conversation-session visual-session unified-thread"
      data-agent-views={agentViews || undefined}
      aria-label={outputsOnly ? "Shared task outputs" : "Work conversation"}
    >
      {!outputsOnly && subscriptionSettings && executionWorker && (
        <WorkspaceSettings
          workspace={executionWorker}
          initialSection="subscriptions"
          onClose={() => setSubscriptionSettings(false)}
          onSaved={() => setSubscriptionSettings(false)}
        />
      )}
      <div className="conversation-main">
        <header ref={alignThreadRail} className="conversation-thread-heading">
          {!compact && threadTitle}
          <div
            className={
              compact
                ? "thread-header-controls thread-mobile-bar"
                : "thread-header-controls"
            }
          >
            {mobileThreadSwitch}
            {compact && threadTitle}
            {(!compact || agentViews) && viewSwitch}
            <Responsibility
              reviewSettings={
                reviewOpen ? (
                  <div ref={setReviewSettings} className="empty:hidden" />
                ) : undefined
              }
              taskActions={
                (controlsAgent || (reviewOpen && canDiscard && latest)) && (
                  <section
                    className="flex flex-wrap gap-2 border-t pt-5"
                    aria-label="Task actions"
                  >
                    {controlsAgent && (
                      <SheetClose asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={archive.isPending}
                          onClick={() =>
                            archive.mutate(!item.archived, {
                              onSuccess: (updated) =>
                                onArchiveChange(!!updated.archived),
                            })
                          }
                        >
                          <ArchiveIcon aria-hidden />
                          {archiveLabel}
                        </Button>
                      </SheetClose>
                    )}
                    {reviewOpen && canDiscard && latest && (
                      <SheetClose asChild>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-destructive"
                          onClick={() => setDiscardAttempt(latest.id)}
                        >
                          Discard work…
                        </Button>
                      </SheetClose>
                    )}
                  </section>
                )
              }
              item={item}
              running={running}
              reviewActions={
                workspaceOpen && canReview ? (
                  <>
                    {item.file_space === "worktree" ? (
                      <SheetClose asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void showWorkspace("review", true)}
                        >
                          Review changes
                        </Button>
                      </SheetClose>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={mutation.isPending}
                        onClick={() => mutation.mutate("accept")}
                      >
                        Approve this revision
                      </Button>
                    )}
                    {!controlsAgent && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={mutation.isPending}
                        onClick={() => {
                          if (!latest) return;
                          mutation.reset();
                          setChangeRequest({
                            attempt: latest.id,
                            feedback: "",
                          });
                        }}
                      >
                        Request changes
                      </Button>
                    )}

                    {mutation.isError && mutation.variables === "accept" && (
                      <ErrorNotice error={mutation.error} />
                    )}
                    {changeDialog}
                  </>
                ) : undefined
              }
            >
              {!outputsOnly &&
                !freshHandoff &&
                (worker ? (
                  <Link
                    className="conversation-worker-link"
                    to="/projects/$projectId/workspaces/$workerId"
                    params={{
                      projectId: project.id,
                      workerId: item.workspace_id,
                    }}
                    title={item.workspace_id}
                  >
                    <Server size={14} /> Worker: {worker?.name || "Task worker"}
                  </Link>
                ) : (
                  <Link
                    className="conversation-worker-link"
                    to="/projects/$projectId/$section"
                    params={{ projectId: project.id, section: "workspaces" }}
                  >
                    <Server size={14} /> Project workers
                  </Link>
                ))}
              {controlsAgent &&
                !route.attempt &&
                workProfiles.some((p) => p.kind === item.kind) && (
                  <div className="space-y-2">
                    <label
                      className="text-xs font-medium"
                      htmlFor="workspace-profile"
                    >
                      Workspace profile
                    </label>
                    <NativeSelect
                      id="workspace-profile"
                      aria-describedby="workspace-profile-hint"
                      value={workspaceProfile(item)}
                      disabled={
                        editingFile ||
                        running ||
                        mutation.isPending ||
                        setProfile.isPending
                      }
                      onChange={(event) =>
                        setProfile.mutate({
                          thread: item,
                          profile: event.target.value as WorkProfile,
                        })
                      }
                    >
                      {workProfiles.map(({ kind }) => (
                        <option key={kind} value={kind}>
                          {profileNames[kind]}
                        </option>
                      ))}
                    </NativeSelect>
                    <p
                      className="text-xs text-muted-foreground"
                      id="workspace-profile-hint"
                    >
                      {editingFile
                        ? "Save or discard your file edits before switching profiles."
                        : running
                          ? "Wait for the agent to finish before switching profiles."
                          : "Switches tools now and keeps your files and history."}
                    </p>
                    {setProfile.isError && (
                      <ErrorNotice error={setProfile.error} />
                    )}
                  </div>
                )}
              {showWorkerPicker && (
                <div className="space-y-2">
                  <label
                    htmlFor="work-followup-worker"
                    className="text-xs font-medium"
                  >
                    Worker for next message
                  </label>
                  <NativeSelect
                    id="work-followup-worker"
                    aria-describedby={
                      destination ? "work-followup-worker-hint" : undefined
                    }
                    value={destination || ""}
                    disabled={running || mutation.isPending}
                    onChange={(event) => {
                      setMove(
                        event.target.value
                          ? { work: id, worker: event.target.value }
                          : undefined,
                      );
                      setSelection(undefined);
                    }}
                  >
                    <option value="">
                      {automatic
                        ? "Project Agent"
                        : worker?.name || "Current worker"}
                    </option>
                    {destination && !executionWorker && (
                      <option disabled value={destination}>
                        Selected worker unavailable
                      </option>
                    )}
                    {alternateWorkers.map((candidate) => (
                      <option value={candidate.id} key={candidate.id}>
                        {candidate.name || candidate.id}
                      </option>
                    ))}
                  </NativeSelect>
                  {destination && (
                    <p id="work-followup-worker-hint">
                      {outputsOnlyFor(latest)
                        ? "This starts your private conversation. Earlier messages stay private."
                        : "The next worker gets your conversation. Files and running services stay on their worker."}
                    </p>
                  )}
                </div>
              )}
              <details className="space-y-2 text-xs wrap-anywhere">
                <summary className="cursor-pointer py-1">
                  Task and run details
                </summary>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 [&_dt]:text-muted-foreground">
                  <dt>Task {context.task}</dt>
                  <dd>{item.id}</dd>
                  <dt>Created</dt>
                  <dd>{date(item.created_at)}</dd>
                  <dt>Worker and agent</dt>
                  <dd>
                    {context.workspace} · {context.agent}
                  </dd>
                  {card?.owner && (
                    <>
                      <dt>Assignee</dt>
                      <dd>{card.owner}</dd>
                    </>
                  )}
                </dl>
              </details>
            </Responsibility>
          </div>
          {compact && !agentViews && (
            <div className="thread-mobile-navigation">
              {workspaceTools}
              {viewSwitch}
            </div>
          )}
        </header>
        {archive.isError && <ErrorNotice error={archive.error} />}
        {(outputsOnly || (filesOpen && outputsOnlyFor(fileAttempt))) && (
          <div className="shared-thread-notice">
            <span>
              Only outputs and reviews are shared. The conversation is private.
            </span>
            {runPicker}
          </div>
        )}
        {outputsOnly && attemptQuery.isError && (
          <QueryErrorNotice query={attemptQuery} />
        )}
        {!outputsOnly &&
          reviewingCheckout &&
          latest &&
          fileAttempt?.id === latest.id &&
          !running && (
            <CorrectionActions
              item={item}
              attempt={latest}
              controls={controlsAgent}
              canEdit={canCorrectCheckout(item, roster.data)}
              busy={
                mutation.isPending || voice.listening || attemptQuery.isError
              }
              draft={message}
              onDraft={(feedback) => {
                drafts.set(id, correctionDraft(drafts.get(id), feedback));
                if (reviewOpen) {
                  focusComposer.current = id;
                  showConversation();
                } else {
                  composer.current?.focus();
                }
              }}
              onDiscuss={() => {
                setDiscussionRequest((n) => n + 1);
                if (!reviewOpen) {
                  rememberWorkspace();
                  void showWorkspace("review", true);
                }
              }}
            />
          )}
        {reviewOpen && (
          <section
            className="thread-workspace review-workspace"
            aria-label="Thread review"
          >
            <Suspense fallback={<p role="status">Loading review…</p>}>
              <ThreadReview
                key={id}
                project={project}
                item={item}
                status={reviewStatus}
                roster={roster.data}
                latest={latest}
                agentReply={agentReply}
                discussionRequest={discussionRequest}
                guide={guide}
                setGuide={setGuide}
                controls={controlsAgent}
                running={!!running}
                finishAttempt={
                  canReview ||
                  (item.state === "completed" &&
                    canDecide &&
                    !attemptQuery.isError)
                    ? latest?.id
                    : undefined
                }
                detailsHost={reviewDetails}
                settingsHost={reviewSettings}
                onCloseDetails={() => setDetailsOpen(false)}
                onFiles={() => void showWorkspace("files")}
                onFindingAction={
                  latest && (local || user) && !running
                    ? prepareFindingAction
                    : undefined
                }
                canDraftInstructions={canContinue && controlsAgent}
                onRequestChanges={
                  canReview && latest
                    ? (suggestions, rows, version, onSubmitted) => {
                        if (
                          rows &&
                          (!version ||
                            version !== reviewStatus.data?.version ||
                            reviewStatus.isError)
                        )
                          return;
                        mutation.reset();
                        setChangeRequest({
                          attempt: latest.id,
                          version,
                          feedback: rows ? findingDraft(rows) : "",
                          suggestions,
                          onSubmitted,
                        });
                      }
                    : undefined
                }
                onComplete={
                  canReview && item.file_space !== "worktree"
                    ? () => mutation.mutate("accept")
                    : undefined
                }
                completing={mutation.isPending}
              />
            </Suspense>
            {changeDialog}
            {findingTask && findingTask.review.work === id && (
              <NewIssue
                project={project.id}
                initial={findingTask}
                onClose={() => setFindingTask(undefined)}
                onCreated={() => setPlannedFromReview(id)}
              />
            )}
            {plannedFromReview === id && (
              <div
                className="flex items-center gap-2 p-2 text-sm"
                role="status"
              >
                Follow-up saved to Planned.
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setPlannedFromReview(undefined)}
                >
                  Dismiss
                </Button>
              </div>
            )}
            {mutation.isError && mutation.variables === "accept" && (
              <ErrorNotice error={mutation.error} />
            )}
            {discardAttempt && discardAttempt === latest?.id && canDiscard && (
              <DiscardThread
                project={project.id}
                work={id}
                attempt={discardAttempt}
                onClose={() => setDiscardAttempt(undefined)}
              />
            )}
          </section>
        )}
        {!compact && workspaceOpen && workspaceTools}
        {!reviewingCheckout &&
          ((workspaceOpen &&
            fileAttempt?.review_state === "changes_requested") ||
            (!reviewOpen && displayedAttempt?.review_feedback)) && (
            <div className="task-guidance whitespace-pre-wrap">
              <strong>Requested changes</strong>
              <div>
                {displayedAttempt?.review_feedback ||
                  "The controller can prepare the next revision."}
              </div>
            </div>
          )}
        {!outputsOnly && (
          <div
            className="conversation-feed"
            hidden={workspaceOpen || reviewOpen}
            onWheel={stopRestoringScroll}
            onPointerDown={stopRestoringScroll}
            onKeyDown={stopRestoringScroll}
            ref={attachFeed}
            onScroll={() => {
              const el = feed.current!;
              if (workspaceVisible.current) return;
              if (restorePosition.current !== undefined) return;
              personal.positions.current.set(id, el.scrollTop);
              follow.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 100;
              if (follow.current) setNewActivity(false);
            }}
            aria-label="Conversation and agent activity"
            role="region"
            tabIndex={0}
          >
            <div className="conversation-timeline">
              {itemQuery.isError && <ErrorNotice error={itemQuery.error} />}
              {attemptQuery.isError && (
                <ErrorNotice error={attemptQuery.error} />
              )}
              {route.attempt && (
                <p className="review-context">
                  Viewing output revision {route.attempt}.{" "}
                  <Link
                    to="/projects/$projectId/$section"
                    params={{ projectId: project.id, section: "work" }}
                    search={{ work: id }}
                  >
                    Return to current conversation
                  </Link>
                </p>
              )}
              {!emptyThread &&
                !!item.specification_path &&
                !item.latest_attempt_id &&
                !attempts.length &&
                !attemptQuery.isPending &&
                !attemptQuery.isError && (
                  <DraftMessage
                    project={project.id}
                    item={item}
                    action={runAction}
                    onLoad={
                      worker?.state === "STOPPED"
                        ? () => mutation.mutate("wake")
                        : undefined
                    }
                  />
                )}
              {!route.attempt && attempts.length > 1 && (
                <Button
                  variant="ghost"
                  size={allVisible ? "sm" : "default"}
                  onClick={() => {
                    if (!allVisible) follow.current = false;
                    setVisibleFrom(allVisible ? "latest" : "all");
                  }}
                >
                  {allVisible ? "Hide" : "Show"} earlier conversation
                </Button>
              )}
              {visibleAttempts.map((a) =>
                outputsOnlyFor(a) ? (
                  <section key={a.id} className="conversation-run">
                    <p className="review-context">
                      The previous controller's conversation is private.{" "}
                      <Link
                        to="/projects/$projectId/$section"
                        params={{ projectId: project.id, section: "work" }}
                        search={{ work: id, view: "files", attempt: a.id }}
                      >
                        View outputs from {date(a.created_at)}
                      </Link>
                    </p>
                  </section>
                ) : (
                  <RunConversation
                    key={a.id}
                    project={project.id}
                    attempt={a}
                    submittedText={
                      accepted?.attempt.id === a.id ? accepted.text : undefined
                    }
                    onLoad={
                      worker?.state === "STOPPED" &&
                      a.workspace_id === worker.id
                        ? () => mutation.mutate("wake")
                        : undefined
                    }
                    action={a.id === latest?.id ? runAction : null}
                    onReply={a.id === fileAttempt?.id ? recordReply : undefined}
                    playback={voice.playback}
                    onAsk={selectElement}
                    editVisualizations={dataScience}
                    onActivity={announceActivity}
                    onOlder={stopFollowing}
                  />
                ),
              )}
              {running && (
                <div className="conversation-live" role="status">
                  <Loader2 size={14} className="animate-spin" />
                  <span>
                    {latest?.state === "cancel_requested"
                      ? "Stopping the task…"
                      : latest?.task_id
                        ? "Agent is working. Recorded activity updates here."
                        : "Preparing the worker and waiting for task acceptance…"}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
        {newActivity && !workspaceOpen && !reviewOpen && (
          <Button
            className="conversation-new-activity"
            size="sm"
            variant="outline"
            onClick={() => {
              follow.current = true;
              feed.current?.scrollTo({
                top: feed.current.scrollHeight,
                behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
                  .matches
                  ? "instant"
                  : "smooth",
              });
              setNewActivity(false);
            }}
          >
            <ArrowDown size={14} /> New activity
          </Button>
        )}
        {!sharedRevision && (
          <section
            className="thread-workspace"
            aria-label="Task workspace"
            hidden={!workspaceOpen || !primaryTool}
          >
            {dataScience ? (
              analysisOpen && (
                <>
                  {!route.attempt && (
                    <AnalysisExplorer
                      project={project.id}
                      datasets={analysisDatasets}
                      dataset={analysisDataset}
                      onSelect={setDatasetSelection}
                      onBrowse={() => void showWorkspace("datasets", true)}
                      onDraft={
                        controlsAgent && canContinue && !mutation.isPending
                          ? draftAnalysis
                          : undefined
                      }
                    />
                  )}
                  <AnalysisVisualizations
                    key={`${analysisWorker ?? ""}/${route.attempt ?? ""}/${route.artifact ?? ""}`}
                    project={project.id}
                    worker={analysisWorker ?? ""}
                    references={[...references.values()]}
                    initialArtifact={route.artifact}
                    pinned={!!route.attempt}
                    status={analysisStatus}
                    emptyMessage={analysisMessage}
                    canDelete={controlsAgent && !route.attempt}
                    onRevise={startEditRevision}
                    onAsk={
                      controlsAgent &&
                      canContinue &&
                      !mutation.isPending &&
                      !route.attempt &&
                      analysisWorker === item.workspace_id
                        ? ({ artifact_id }) =>
                            draftAnalysis(
                              `Explain visualization ${artifact_id}. Read its specification with workbench-analysis artifact ${artifact_id}. Summarize what the result shows, how the data was aggregated, and what caveats matter before drawing a conclusion.`,
                            )
                        : undefined
                    }
                  />
                  {attemptQuery.isError && (
                    <div className="px-4 pb-4 sm:px-6">
                      <QueryErrorNotice
                        query={attemptQuery}
                        message="Harbormaster could not load the run history for this analysis."
                        retrying={attemptQuery.isFetching}
                      />
                    </div>
                  )}
                  {workOutput && (
                    <div className="analysis-results min-w-0 px-4 pb-5 sm:px-6">
                      {workOutput}
                    </div>
                  )}
                </>
              )
            ) : (
              <WorkPreview
                project={project.id}
                workspace={item.workspace_id}
                revision={finishedAttempt}
                mode={desktop ? "desktop" : "web"}
                view={previewView}
                onViewChange={setPreviewView}
                onSelection={selectElement}
                output={!desktop && workspaceOpen ? workOutput : undefined}
                progress={
                  softwareBuild &&
                  workspaceOpen &&
                  latest &&
                  !route.attempt && (
                    <BuildProgress
                      item={item}
                      attempt={latest}
                      reply={output}
                      onChat={() => showConversation(true)}
                      onFiles={() => void showWorkspace("files")}
                      onReview={() => void showWorkspace("review", true)}
                    />
                  )
                }
                renderReview={
                  workspaceOpen &&
                  !filesOpen &&
                  controlsAgent &&
                  !!latest &&
                  fileAttempt?.id === latest.id &&
                  !running &&
                  !attemptQuery.isError
                    ? ({ frame, origin, service }) => (
                        <ReviewPreviewMarkup
                          key={origin + service}
                          frame={frame}
                          origin={origin}
                          service={service}
                          areas={areas}
                          disabled={mutation.isPending}
                          onArea={(area) => updateAreas([...areas, area])}
                          onBusy={setCapturingArea}
                        />
                      )
                    : undefined
                }
              />
            )}
          </section>
        )}
        {datasetsOpen && (
          <section className="thread-workspace" aria-label="Datasets page">
            <div className="min-w-0 space-y-4 px-4 py-5 sm:px-6">
              <ProjectDatasets
                embedded
                key={route.dataset}
                project={project.id}
                initialDataset={route.dataset}
                onExplore={
                  controlsAgent && canContinue && !route.attempt
                    ? (dataset) => {
                        setDatasetSelection(dataset);
                        clearEditRevision();
                        setMove(undefined);
                        focusComposer.current = id;
                        void showWorkspace("workspace");
                      }
                    : undefined
                }
              />
            </div>
          </section>
        )}
        {reportOpen && (
          <section
            className="thread-workspace thread-report"
            aria-label="Report"
          >
            <Suspense
              fallback={
                <p role="status" className="p-4 text-sm">
                  Loading reports…
                </p>
              }
            >
              <WorkReport
                project={project.id}
                work={item}
                attempts={analysisAttempts}
                pinnedAttempt={route.attempt}
                loadingAttempts={
                  attemptQuery.isPending && !!item.latest_attempt_id
                }
                reply={output}
                replyAttempt={fileAttempt?.id}
                key={`${id}:${item.workspace_id}:${route.attempt ?? ""}`}
                canEdit={controlsAgent && !running}
              />
            </Suspense>
          </section>
        )}
        {filesOpen && waitingForAccess && (
          <div className="thread-workspace">
            {attemptQuery.isError ? (
              <QueryErrorNotice query={attemptQuery} />
            ) : (
              <p role="status">
                {attemptQuery.isPending || awaitingHandoff
                  ? "Loading revision…"
                  : "Revision unavailable"}
              </p>
            )}
          </div>
        )}
        {filesOpen && !waitingForAccess && (
          <div className="thread-workspace">
            {editorOpen ? (
              <Suspense
                fallback={
                  <p className="p-4 text-sm" role="status">
                    Loading editor…
                  </p>
                }
              >
                <WorktreeEditor
                  key={[project.id, item.id, item.workspace_id].join(":")}
                  project={project.id}
                  item={item}
                  running={!!running}
                  canWrite={
                    !!latest &&
                    fileAttempt?.id === item.latest_attempt_id &&
                    !attemptQuery.isError &&
                    !running &&
                    !mutation.isPending &&
                    controlsAgent &&
                    canCorrectCheckout(item, roster.data)
                  }
                  onEditing={setEditingFile}
                  onHistory={() => setRunFiles(true)}
                />
              </Suspense>
            ) : (
              <>
                {editor ? (
                  <div className="thread-workspace-tools">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setRunFiles(false);
                        void showWorkspace("files", true);
                      }}
                    >
                      <ArrowLeft /> Back to editor
                    </Button>
                    {runPicker}
                  </div>
                ) : (
                  !sharedRevision &&
                  (compact || agentViews) &&
                  runPicker && (
                    <div className="shrink-0 border-b px-3 py-1">
                      {runPicker}
                    </div>
                  )
                )}
                <WorkFiles
                  key={
                    project.id +
                    ":" +
                    item.id +
                    ":" +
                    item.workspace_id +
                    ":" +
                    sharedRevision
                  }
                  outputsOnly={sharedRevision}
                  project={project.id}
                  item={item}
                  attempt={fileAttempt}
                  attempts={attempts}
                  loadingAttempts={
                    attemptQuery.isPending && !!item.latest_attempt_id
                  }
                  pinnedAttempt={route.attempt}
                  sources={fileAttempt?.id === latest?.id ? outputSources : []}
                  canReview={!sharedRevision && canReview}
                  canRequest={
                    !sharedRevision &&
                    controlsAgent &&
                    canContinue &&
                    !mutation.isPending &&
                    !attemptQuery.isError
                  }
                  onAsk={selectElement}
                />
              </>
            )}
          </div>
        )}
        {workspaceOpen && runAction && (
          <div className="thread-workspace-recovery">{runAction}</div>
        )}
        {!outputsOnly && (
          <footer
            className="thread-footer"
            hidden={
              datasetsOpen ||
              reportOpen ||
              reviewOpen ||
              (editorOpen && filesOpen)
            }
          >
            <div className="conversation-composer">
              {mutation.isError &&
                mutation.variables !== "run" &&
                mutation.variables !== "accept" &&
                mutation.variables !== "request-changes" && (
                  <>
                    <ErrorNotice error={mutation.error} />
                    {subscriptionAction(mutation.error)}
                  </>
                )}
              {areas.length > 0 && (
                <div className="workspace-feedback-draft">
                  <AreaComments
                    areas={areas}
                    disabled={running || capturingArea || mutation.isPending}
                    onChange={updateAreas}
                  />
                </div>
              )}
              <ThreadComposer
                voice={voice}
                label="Message to your agent"
                sendLabel={
                  item.state === "awaiting_review" &&
                  item.file_space === "worktree"
                    ? "Start another run"
                    : "Send"
                }
                canSend={canSend}
                sending={mutation.isPending}
                onSend={() => {
                  const acknowledge = voice.onSend();
                  mutation.mutate("continue", {
                    onSuccess: (attempt) => {
                      if (
                        attempt &&
                        typeof attempt === "object" &&
                        "id" in attempt &&
                        typeof attempt.id === "string" &&
                        "work_item_id" in attempt &&
                        attempt.work_item_id === id
                      )
                        acknowledge(attempt.id);
                    },
                  });
                }}
                field={{
                  ref: composer,
                  id: voice.fieldId,
                  value: message,
                  "aria-invalid": messageTooLong || undefined,
                  "aria-describedby":
                    [
                      handoff && "work-followup-target",
                      messageTooLong && "work-followup-error",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined,
                  onChange: (e) => drafts.set(id, e.target.value),
                  placeholder: running
                    ? "Draft your next instruction…"
                    : revision
                      ? "Describe what to change…"
                      : agentMessagePlaceholder(workspaceProfile(item)),
                  disabled: fieldDisabled,
                }}
                beforeField={
                  <>
                    {draftSource && (
                      <div className="thread-handoff">
                        <span>
                          Security review · {draftSource.version.slice(0, 8)}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          type="button"
                          onClick={() => void showWorkspace("review", true)}
                        >
                          Check findings
                        </Button>
                      </div>
                    )}
                    {handoff && (
                      <div className="thread-handoff">
                        <Server size={14} aria-hidden />
                        <span id="work-followup-target" role="status">
                          {handoff}
                        </span>
                        {destination && (
                          <Button
                            variant="ghost"
                            size="sm"
                            type="button"
                            disabled={mutation.isPending}
                            onClick={() => {
                              setMove(undefined);
                              setSelection(undefined);
                              composer.current?.focus();
                            }}
                          >
                            Reset
                          </Button>
                        )}
                      </div>
                    )}
                    {controlsAgent && shots.length > 0 && (
                      <ReviewScreenshots
                        shots={shots}
                        disabled={running || mutation.isPending || readingImage}
                        onRemove={(index) =>
                          updateShots(shots.filter((_, i) => i !== index))
                        }
                        onEdit={(index, trigger) =>
                          setScreenshotEditor({ index, trigger })
                        }
                      />
                    )}
                    {(imageError || shots.length > screenshotLimit) && (
                      <p
                        role="alert"
                        className="px-3 pt-2 text-xs text-destructive"
                      >
                        {imageError ||
                          "Remove a screenshot to make room for the annotated preview."}
                      </p>
                    )}
                    {analysisOpen &&
                      !route.attempt &&
                      !revision &&
                      analysisDataset && (
                        <p className="truncate px-3 pt-2 text-xs text-muted-foreground">
                          Dataset: {analysisDataset.name}
                        </p>
                      )}
                    {revision && (
                      <div className="px-3 pt-2">
                        <div className="flex w-fit max-w-full items-center gap-1 rounded-md border px-2 text-xs">
                          <span className="min-w-0 truncate">
                            Editing {revision.title}
                          </span>
                          <TooltipButton
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label="Clear visualization edit"
                            onClick={clearEditRevision}
                            disabled={mutation.isPending}
                          >
                            <X />
                          </TooltipButton>
                        </div>
                        {!revisionOnWorker && (
                          <p
                            role="status"
                            className="pt-1 text-xs text-muted-foreground"
                          >
                            Open a task on the original worker to request this
                            edit.
                          </p>
                        )}
                      </div>
                    )}
                  </>
                }
                attachment={
                  controlsAgent &&
                  latest && (
                    <>
                      <Input
                        ref={attachmentInput}
                        hidden
                        type="file"
                        accept="image/png,image/jpeg"
                        onChange={(event) => {
                          const file = event.currentTarget.files?.[0];
                          event.currentTarget.value = "";
                          if (file) void attachImage(file);
                        }}
                      />
                      <TooltipButton
                        className="thread-attach"
                        size="icon"
                        variant="ghost"
                        aria-label="Attach screenshot"
                        tooltip={
                          shots.length >= screenshotLimit
                            ? "Screenshot limit reached"
                            : "Attach screenshot"
                        }
                        disabled={
                          running ||
                          mutation.isPending ||
                          readingImage ||
                          shots.length >= screenshotLimit
                        }
                        onClick={() => attachmentInput.current?.click()}
                      >
                        <Paperclip />
                      </TooltipButton>
                    </>
                  )
                }
                controls={
                  startForModels && workers.isSuccess ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => prepareAgent.mutate(executionWorker)}
                      disabled={
                        running || mutation.isPending || prepareAgent.isPending
                      }
                    >
                      {prepareAgent.isPending
                        ? "Loading models…"
                        : "Start agent to choose a model"}
                    </Button>
                  ) : (
                    <AgentModelPicker
                      compact
                      query={models}
                      workspace={modelWorker}
                      requireModel={requireModel}
                      selection={selection ?? item}
                      onChange={setSelection}
                      disabled={running || mutation.isPending}
                    />
                  )
                }
                alternateAction={!voice.open && running ? stopTask : undefined}
              >
                {unconfiguredDraft && <QueryErrorNotice query={capabilities} />}
                {prepareAgent.isError && (
                  <ErrorNotice error={prepareAgent.error} />
                )}
                {messageTooLong && (
                  <p
                    id="work-followup-error"
                    className="text-sm text-destructive"
                    role="alert"
                  >
                    This follow-up exceeds 16 kB. Shorten it or split it into
                    separate messages.
                  </p>
                )}
              </ThreadComposer>
            </div>
          </footer>
        )}
      </div>
      {!outputsOnly && screenshotEditor && shots[screenshotEditor.index] && (
        <ReviewScreenshotEditor
          shot={shots[screenshotEditor.index]}
          disabled={mutation.isPending}
          returnFocus={screenshotEditor.trigger}
          onClose={() => setScreenshotEditor(undefined)}
          onSave={(shot) => {
            updateShots(
              shots.map((previous, index) =>
                index === screenshotEditor.index ? shot : previous,
              ),
            );
            setScreenshotEditor(undefined);
          }}
        />
      )}
    </section>
  );
}

function DraftMessage({
  project,
  item,
  action,
  onLoad,
}: {
  project: string;
  item: WorkItem;
  action?: ReactNode;
  onLoad?: () => void;
}) {
  const query = useQuery(instructionOptions(project, item));
  if (query.isError)
    return <HistoryReadError error={query.error} onLoad={onLoad} />;
  return (
    <article className="conversation-message is-user">
      <div className="conversation-speaker">
        You <span>Saved draft</span>
      </div>
      <div className="conversation-message-body">
        {query.data
          ? userMessage(query.data, {})
          : "Loading your saved request…"}
      </div>
      {action}
    </article>
  );
}

function HistoryReadError({
  error,
  onLoad,
}: {
  error: unknown;
  onLoad?: () => void;
}) {
  return (
    <>
      <ErrorNotice error={error} />
      {onLoad &&
        error instanceof APIError &&
        error.code === "HISTORY_WORKSPACE_STOPPED" && (
          <Button type="button" variant="outline" onClick={onLoad}>
            Start worker to load history
          </Button>
        )}
    </>
  );
}

const RunConversation = memo(function RunConversation({
  project,
  attempt,
  submittedText,
  onOlder,
  onAsk,
  onActivity,
  action,
  onLoad,
  onReply,
  playback,
  editVisualizations,
}: {
  project: string;
  attempt: Attempt;
  submittedText?: string;
  action?: ReactNode;
  onLoad?: () => void;
  playback: ThreadVoice["playback"];
  onReply?: (
    attempt: string,
    content: string,
    loading: boolean,
    requestText: string | undefined,
    lastReply: string,
  ) => void;
  onOlder: () => void;
  onAsk: (message: string) => void;
  onActivity: () => void;
  editVisualizations: boolean;
}) {
  const [older, setOlder] = useState<HistoryRecord[]>([]);
  const [cursor, setCursor] = useState<number>();
  const [live, setLive] = useState(false);
  const observed = useRef<Snapshot | undefined>(undefined);
  const { id, work_item_id, workspace_id, task_id, state } = attempt;
  const run = useMemo(
    () => ({ id, work_item_id, workspace_id, task_id }),
    [id, work_item_id, workspace_id, task_id],
  );
  const client = useQueryClient();
  const historyKey = useMemo(
    () => [
      "project",
      project,
      "work-conversation",
      work_item_id,
      workspace_id,
      id,
      task_id,
    ],
    [project, work_item_id, workspace_id, id, task_id],
  );
  const active = activeAttempt(state);
  const history = useQuery({
    ...privateContentOptions,
    queryKey: historyKey,
    queryFn: async ({ signal }) => {
      const previous = observed.current;
      const value = await refreshRunHistory(project, run, previous, signal);
      if (signal.aborted) return value;
      observed.current =
        previous === observed.current
          ? value
          : mergeRunHistory(observed.current, value);
      return observed.current;
    },
    enabled: !!task_id,
    refetchInterval: (query) =>
      !live && (active || query.state.data?.page.next_after)
        ? activeRunPollInterval
        : false,
  });
  // The transcript belongs to the task across state changes. Catch up once
  // when streaming ends without replacing the query or unmounting its rows.
  const [needsFinalRead, setNeedsFinalRead] = useState(active);
  const { refetch } = history;
  useEffect(() => {
    if (active || !task_id || !needsFinalRead) return;
    void refetch().then(() => setNeedsFinalRead(false));
  }, [active, task_id, needsFinalRead, refetch]);
  const canStream =
    active && !!task_id && history.isSuccess && !history.data?.cache;
  useEffect(() => {
    setLive(false);
    if (!canStream || typeof EventSource === "undefined") return;
    return watchRunHistory(
      project,
      run,
      historyAfter(observed.current) ?? 0,
      setLive,
      (page) => {
        observed.current = mergeRunHistory(observed.current, page);
        client.setQueryData(historyKey, observed.current);
      },
    );
  }, [canStream, client, historyKey, project, run]);
  const more = useMutation({
    mutationFn: () =>
      runHistory(project, attempt, cursor ?? history.data!.page.next_before),
    onSuccess: (data) => {
      setOlder((old) => [...data.page.records, ...old]);
      setCursor(data.page.next_before);
    },
  });
  const lastSequence = useRef<number | undefined>(undefined);
  const newestSequence = historyAfter(history.data);
  useEffect(() => {
    if (newestSequence === undefined) return;
    if (
      lastSequence.current !== undefined &&
      newestSequence > lastSequence.current
    )
      onActivity();
    lastSequence.current = newestSequence;
  }, [newestSequence, onActivity]);
  const combinedRecords = [
    ...new Map(
      [...older, ...(history.data?.page.records || [])].map((r) => [r.id, r]),
    ).values(),
  ].sort((a, b) => a.seq - b.seq);
  // Native agents can publish the same answer as progress and then as a
  // completed message. Keep the rendered row while adopting the final metadata.
  const replies = new Map(
    combinedRecords
      .filter((record) => record.kind === "assistant.message")
      .map((record) => [record.content?.trim(), record.id]),
  );
  const progressKeys = new Map<string, string>();
  const records = combinedRecords.filter((record) => {
    if (record.kind !== "assistant.progress") return true;
    const reply = replies.get(record.content?.trim());
    if (!reply) return true;
    progressKeys.set(reply, record.id);
    return false;
  });
  const hasReply = replies.size > 0;
  const loadResult =
    !!attempt.task_id &&
    !active &&
    !needsFinalRead &&
    !accessBlocked(history.error) &&
    !hasReply &&
    (!!attempt.project_saved || (history.isSuccess && !history.data?.cache));
  const result = useQuery(
    resultOptions(
      project,
      attempt.workspace_id,
      attempt.task_id,
      loadResult,
      true,
      attempt,
    ),
  );
  // A result fetched during catch-up may still be cached after its history
  // record arrives. Render one authoritative copy of the reply.
  const fallbackResult = loadResult ? result.data : undefined;
  const replyContent =
    records
      .filter((r) => r.kind === "assistant.message" && !r.redacted)
      .map((r) => r.content || "")
      .join("\n\n") ||
    fallbackResult?.content ||
    "";
  const replyLoading =
    (!!task_id &&
      (history.isPending || (!active && needsFinalRead && !hasReply))) ||
    (loadResult && result.isPending);
  const requestRecord = records.findLast((r) => r.kind === "user.message");
  // Only offer a saved request for missing pages, never for a redacted record.
  const requestText =
    !requestRecord &&
    history.isSuccess &&
    (cursor ?? history.data.page.next_before)
      ? undefined
      : requestRecord?.content && !requestRecord.redacted
        ? reviewMessageText(userMessage(requestRecord.content, attempt))
        : "";
  const lastReply = records.findLast(
    (r) => r.kind === "assistant.message" && !r.redacted && r.content?.trim(),
  );
  const lastMessage = records.findLast(
    (r) => r.kind === "user.message" || r.kind === "assistant.message",
  );
  // Preview and saved outputs need the whole response. The ticket only
  // quotes the last answer, never an earlier answer from a multi-turn run.
  const answer =
    lastMessage?.kind === "assistant.message"
      ? lastMessage.redacted
        ? ""
        : (lastMessage.content?.trim() ?? "")
      : (fallbackResult?.content?.trim() ?? "");
  useEffect(() => {
    onReply?.(attempt.id, replyContent, replyLoading, requestText, answer);
  }, [onReply, attempt.id, replyContent, replyLoading, requestText, answer]);
  const next = cursor ?? history.data?.page.next_before;
  const showSubmitted =
    submittedText &&
    !history.isError &&
    !next &&
    !records.some((r) => r.kind === "user.message") &&
    (active || needsFinalRead || history.isPending);
  if (accessBlocked(history.error))
    return <HistoryReadError error={history.error} />;
  return (
    <section className="conversation-run" aria-label="Task activity">
      <div className="conversation-run-heading">
        <time>{date(attempt.created_at)}</time>
      </div>
      {!!next && (
        <Button
          size="sm"
          variant="ghost"
          disabled={more.isPending}
          onClick={() => {
            onOlder();
            more.mutate();
          }}
        >
          Load earlier activity
        </Button>
      )}
      {more.isError && <ErrorNotice error={more.error} />}
      {history.isError && (
        <HistoryReadError error={history.error} onLoad={onLoad} />
      )}
      {history.data?.cache && (
        <p className="conversation-muted">
          {records.length ? "Cached history" : "No cached records for this run"}{" "}
          as of {date(history.data.cache.synced_at)}.
          {history.data.cache.cached_through <
            history.data.cache.source_high_watermark &&
            " Some recorded activity has yet to sync."}
        </p>
      )}
      {history.data?.page.capture_limited && (
        <p role="alert">
          Recording storage is full. Some activity may be missing.
        </p>
      )}
      {showSubmitted ? (
        <ThreadMessage user speaker="You">
          {submittedText}
        </ThreadMessage>
      ) : history.isPending && attempt.task_id ? (
        <p className="conversation-muted">Loading recorded activity…</p>
      ) : null}
      {groupActivity(records).map((group) => {
        const actionCount =
          group.filter((record) => record.kind === "tool.call").length ||
          group.length;
        const renderRecord = (record: HistoryRecord) => {
          const reviewImage =
            record.kind === "user.message"
              ? submittedReviewImage(record.content || "")
              : undefined;
          if (
            record.kind === "user.message" ||
            record.kind === "assistant.message" ||
            record.kind === "assistant.progress"
          )
            return (
              <ThreadMessage
                key={progressKeys.get(record.id) ?? record.id}
                user={record.kind === "user.message"}
                speaker={
                  <>
                    {record.kind === "user.message"
                      ? "You"
                      : label(record.source)}
                    <time title={date(record.at)}>
                      {new Date(record.at).toLocaleTimeString(undefined, {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                    {record === lastReply && playback(attempt.id, replyContent)}
                  </>
                }
                footer={
                  <>
                    {!attempt.error_code &&
                      !fallbackResult?.content &&
                      record.id === lastMessage?.id &&
                      action}
                    {record.truncated && (
                      <p className="conversation-muted">
                        This recorded message was shortened.
                      </p>
                    )}
                  </>
                }
              >
                {record.kind === "user.message" ? (
                  <>
                    {reviewMessageText(
                      userMessage(record.content || "", attempt),
                    )}
                    {reviewImage && (
                      <WorkspaceImage
                        src={reviewImage}
                        alt="Sent annotated preview"
                        project={project}
                        attempt={attempt}
                        availableWhileRunning
                      />
                    )}
                  </>
                ) : (
                  <MessageContent
                    content={record.content || ""}
                    project={project}
                    attempt={attempt}
                    onAsk={onAsk}
                    editVisualizations={editVisualizations}
                  />
                )}
              </ThreadMessage>
            );
          if (record.kind === "tool.call" || record.kind === "tool.result")
            return (
              <details key={record.id} className="conversation-tool">
                <summary>
                  <Terminal size={13} />
                  <span>
                    {label(record.tool || "Tool")}{" "}
                    {record.kind === "tool.result" ? "result" : "call"}
                  </span>
                  {record.status && (
                    <span className="conversation-tool-status">
                      {label(record.status)}
                    </span>
                  )}
                </summary>
                <pre>{record.content || "No output recorded."}</pre>
                {record.truncated && (
                  <p className="conversation-muted">
                    Output shortened in the recording.
                  </p>
                )}
              </details>
            );
          if (record.kind === "capture.gap")
            return (
              <p key={record.id} className="conversation-muted">
                Some activity was not recorded.
              </p>
            );
          return null;
        };
        return group[0].kind.startsWith("tool.") ? (
          <details className="conversation-activity" key={group[0].id}>
            <summary>
              {actionCount} tool {actionCount === 1 ? "action" : "actions"}
              {group.some((r) => r.status === "failed")
                ? " · includes errors"
                : ""}
            </summary>
            {group.map(renderRecord)}
          </details>
        ) : (
          renderRecord(group[0])
        );
      })}
      {fallbackResult?.content && (
        <article className="conversation-message is-agent">
          <div className="conversation-speaker">
            Agent reply {playback(attempt.id, fallbackResult.content)}
          </div>
          <div className="conversation-message-body">
            <MessageContent
              content={fallbackResult.content}
              project={project}
              attempt={attempt}
              onAsk={onAsk}
              editVisualizations={editVisualizations}
            />
          </div>
          {!attempt.error_code && action}
          {fallbackResult.next_offset !== -1 && (
            <p className="conversation-muted">
              This view shows the first 64 KiB of the reply.
            </p>
          )}
        </article>
      )}
      {attempt.error_code && (
        <article
          className="conversation-notice conversation-failure"
          role="alert"
        >
          <div className="conversation-failure-heading">
            <CircleAlert size={16} aria-hidden="true" />
            <strong>{label(attempt.error_code)}</strong>
          </div>
          <p>{new APIError(attempt.error_code, 409).message}</p>
          {action}
        </article>
      )}
      {loadResult && result.isError && <ErrorNotice error={result.error} />}
      {!attempt.error_code &&
        !lastMessage &&
        !fallbackResult?.content &&
        action && (
          <article className="conversation-message is-agent">{action}</article>
        )}
    </section>
  );
});

function groupActivity(records: HistoryRecord[]): HistoryRecord[][] {
  const groups: HistoryRecord[][] = [];
  for (const record of records) {
    const last = groups.at(-1);
    if (record.kind.startsWith("tool.") && last?.[0].kind.startsWith("tool."))
      last.push(record);
    else groups.push([record]);
  }
  return groups;
}
