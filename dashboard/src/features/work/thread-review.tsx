import { createPortal } from "react-dom";
import { TooltipButton } from "@/shared/tooltip-button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice, Modal } from "@/shared/components";
import { request } from "@/shared/http";
import type { Project } from "@/shared/types";
import {
  repositoryEndpoint,
  reviewQuery,
  type WorktreeReview,
} from "@/features/project-files/api";
import { usePersonalWork } from "./personal-work";
import { sessionIdentity, useUserSession } from "../auth/session";
import { workKeys } from "./api";
import { useCIHold } from "./ticket-ci";
import { boardKey } from "@/features/delivery/board-api";
import { FileCode, type LineReference } from "../file-viewer/file-code";

import {
  ArrowLeft,
  Bot,
  FileDiff,
  PanelLeft,
  SquareTerminal,
  Folder,
  FileText,
  Check,
  ChevronDown,
  CircleCheck,
  FileCode2,
  FileImage,
  Files,
  GitMerge,
  Search,
  MessageSquare,
  MessagesSquare,
  RefreshCw,
  X,
} from "lucide-react";
import {
  ReviewDiscussion,
  memberName,
  useDiscussion,
  type Anchor,
  type Target,
} from "./review-discussion";
import type { WorkItem, Attempt } from "./api";
import type { Roster } from "./responsibility";
import { ReviewBinary } from "./review-binary";
import {
  LayoutControl,
  WrapControl,
  useFileSettings,
} from "../file-viewer/controls";
import {
  reviewFocus,
  reviewPriorities,
  type FilePriority,
} from "./review-focus";
import { reviewStorage, sinceReview } from "./review-focus-progress";
import { useReviewSecurity } from "./review-security-scan";
import { findingNotes, type Finding } from "./review-security.model";
import {
  ReviewSecurityWarning,
  ReviewSecurityTable,
  type ActionKind,
} from "./review-security";
import {
  AgentReviewButton,
  SuggestedFiles,
  type ReviewPosition,
} from "./review-guide";
import {
  ReviewOverview,
  SecurityCard,
  type SecurityReport,
} from "./review-overview";
import { ReviewSource } from "./review-source";
import {
  featureReviewHold,
  reviewSuggestions,
  type Thread,
} from "./review-context";
import {
  ReviewBrief,
  PriorityRating,
  priorityDescription,
} from "./review-brief";
import { RepositoryResults } from "./repository-results";
import { featureKey, useFeatures } from "@/features/delivery/feature-api";
import { Link } from "@tanstack/react-router";
import "./thread-review.css";

const statuses: Record<string, string> = {
  A: "Added",
  D: "Deleted",
  M: "Modified",
  T: "Type changed",
};
type FileEntry = NonNullable<WorktreeReview["files"]>[number];

function findingLine(line?: number): LineReference | undefined {
  return line ? { side: "after", start: line, end: line } : undefined;
}
type ReviewProps = {
  file: FileEntry;
  priority?: FilePriority;
  onRelated: (path: string) => void;
  back?: { label: string; open: () => void };
  children?: ReactNode;
  url: string;
  version: string;
  split: boolean;
  wrap: boolean;
  viewed: boolean;
  collapsed: boolean;
  onCollapse: () => void;
  onView: () => void;
  attempt?: string;
  focus?: LineReference;
  threads: Thread[];
  onDiscussion: (path: string) => void;
  compose: (target?: Target) => void;
};
function ReviewFile({
  file: { path, status },
  priority,
  onRelated,
  back,
  children,
  url,
  version,
  split,
  wrap,
  viewed,
  collapsed,
  onCollapse,
  onView,
  attempt,
  focus,
  threads,
  onDiscussion,
  compose,
}: ReviewProps) {
  const box = useRef<HTMLElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [inspect, setInspect] = useState(false);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    if (box.current) observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const patch = useQuery({
    ...reviewQuery(url, path, version),
    enabled: near && !collapsed,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const content = patch.data?.patch ?? "";
  const binary = /^Binary files |^GIT binary patch/m.test(content);
  const code = !!content && !binary;
  const blocking = threads.some((thread) => thread.blocking);
  const fileDiscussion = !!threads.length && (
    <TooltipButton
      size="sm"
      variant="ghost"
      aria-label={`Open ${threads.length} ${threads.length === 1 ? "thread" : "threads"} on ${path}${blocking ? ", blocks integration" : ""}`}
      className="review-file-discussion"
      data-blocking={blocking}
      onClick={() => onDiscussion(path)}
    >
      <MessageSquare /> {threads.length}
    </TooltipButton>
  );
  const comment = useCallback(
    (line?: LineReference) => {
      if (attempt) compose({ path, version, attempt, line });
    },
    [path, version, attempt, compose],
  );
  const cut = path.lastIndexOf("/") + 1;
  return (
    <article
      ref={box}
      className="review-change"
      data-file={path}
      data-viewed={viewed}
      aria-label={path}
    >
      <header className="review-filename">
        <Button
          variant="ghost"
          className="review-file-toggle shrink justify-start px-0 aria-expanded:bg-transparent"
          aria-expanded={!collapsed}
          onClick={onCollapse}
          title={path}
          aria-label={(collapsed ? "Expand " : "Collapse ") + path}
        >
          <ChevronDown />
          <span className="review-filename-text">
            <span>{path.slice(0, cut)}</span>
            <span>{path.slice(cut)}</span>
          </span>
        </Button>
        <span className="review-kind" data-status={status}>
          {statuses[status] ?? status}
        </span>
        <div ref={setHost} className="review-tools" />
        {code && !collapsed && (
          <TooltipButton
            size="icon-xs"
            variant="ghost"
            aria-label={"Open full file " + path}
            onClick={() => setInspect(true)}
          >
            <FileText />
          </TooltipButton>
        )}
        {(collapsed || !code) && fileDiscussion}
        {attempt && !code && !collapsed && !fileDiscussion && (
          <TooltipButton
            size="icon-xs"
            variant="ghost"
            aria-label={"Comment on file " + path}
            onClick={() => comment()}
          >
            <MessageSquare />
          </TooltipButton>
        )}
        <label className="review-viewed">
          <Checkbox
            aria-label={"Viewed " + path}
            checked={viewed}
            onCheckedChange={onView}
          />
          <span>Viewed</span>
        </label>
      </header>
      {inspect && (
        <ReviewSource
          path={path}
          version={version}
          url={url}
          status={status}
          onClose={() => setInspect(false)}
        />
      )}
      {!collapsed && (
        <>
          {priority &&
            (!!priority.related.length ||
              priority.feedback ||
              priority.reasons.length > 1 ||
              back) && (
              <div className="review-references">
                {back && (
                  <Button variant="link" size="sm" onClick={back.open}>
                    <ArrowLeft aria-hidden />
                    {back.label}
                  </Button>
                )}
                {!!priority.related.length && (
                  <details>
                    <summary>
                      Related changes ({priority.related.length})
                    </summary>
                    {priority.related.map((item) => (
                      <Button
                        key={item}
                        variant="link"
                        size="sm"
                        onClick={() => onRelated(item)}
                      >
                        {item}
                      </Button>
                    ))}
                  </details>
                )}
                {priority.feedback && (
                  <details>
                    <summary>Test feedback</summary>
                    <p className="whitespace-pre-wrap">{priority.feedback}</p>
                  </details>
                )}
                {priority.reasons.length > 1 && (
                  <details>
                    <summary>
                      Review reasons ({priority.reasons.length})
                    </summary>
                    <ul>
                      {priority.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
          {patch.isError ? (
            <ErrorNotice error={patch.error} />
          ) : !patch.data ? (
            <div className="review-loading" role="status">
              Loading diff…
            </div>
          ) : binary ? (
            <div className="review-binary">
              {status !== "A" && (
                <ReviewBinary
                  url={url}
                  version={version}
                  path={path}
                  side="before"
                />
              )}
              {status !== "D" && (
                <ReviewBinary
                  url={url}
                  version={version}
                  path={path}
                  side="after"
                />
              )}
            </div>
          ) : !code ? (
            <div className="review-loading">No text diff available</div>
          ) : (
            <>
              {patch.data.truncated && (
                <p role="status">Showing the first 128 KiB of this diff.</p>
              )}
              {host && (
                <FileCode
                  path={path}
                  content={content}
                  patch
                  toolbarHost={host}
                  onComment={attempt ? comment : undefined}
                  focusLines={focus}
                  diffStyle={split ? "split" : "unified"}
                  wrapLines={wrap}
                  fileDiscussion={fileDiscussion}
                />
              )}
            </>
          )}
          {children}
        </>
      )}
    </article>
  );
}

function groupFiles(files: FileEntry[]) {
  const groups = new Map<string, FileEntry[]>();
  for (const file of files) {
    const dir = file.path.slice(0, Math.max(0, file.path.lastIndexOf("/")));
    const entries = groups.get(dir) ?? [];
    entries.push(file);
    groups.set(dir, entries);
  }
  return [...groups];
}

type Props = {
  project: Project;
  item: WorkItem;
  latest?: Attempt;
  agentReply: string;
  roster?: Roster;
  status: UseQueryResult<WorktreeReview>;
  controls: boolean;
  running: boolean;
  finishAttempt?: string;
  discussionRequest?: number;
  guide?: ReviewPosition;
  setGuide: (guide?: ReviewPosition) => void;
  onFiles: () => void;
  detailsHost: HTMLDivElement | null;
  settingsHost: HTMLDivElement | null;
  onCloseDetails: () => void;
  onRequestChanges?: (
    suggestions: string[],
    findings?: Finding[],
    version?: string,
    onSubmitted?: () => void,
  ) => void;
  canDraftInstructions?: boolean;
  onFindingAction?: (
    kind: "task" | "instructions",
    rows: Finding[],
    version: string,
  ) => void;
  onComplete?: () => void;
  completing: boolean;
};

export function ThreadReview({
  project,
  item,
  latest,
  agentReply,
  roster,
  status,
  controls,
  running,
  finishAttempt,
  discussionRequest = 0,
  guide: savedGuide,
  setGuide,
  onFiles,
  detailsHost,
  settingsHost,
  onCloseDetails,
  canDraftInstructions,
  onFindingAction,
  onRequestChanges,
  onComplete,
  completing,
}: Props) {
  const work = item.id;
  const client = useQueryClient();
  const url = repositoryEndpoint(project.id, work);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [selection, setSelection] = useState<{
    path: string;
    line?: LineReference;
    version?: string;
  }>();
  const [filter, setFilter] = useState("");
  const { fileReviews, setFileReview } = usePersonalWork();
  const viewed = fileReviews[work];
  const session = useUserSession();
  const identity = sessionIdentity(session);
  const storage = useMemo(
    () => reviewStorage(identity, session.status === "authenticated"),
    [identity, session.status],
  );
  const progressKey = JSON.stringify([project.id, work]);
  const [showRatings, setShowRatings] = useState(storage.showRatings);
  const [sinceVersion, setSinceVersion] = useState<string>();
  const [back, setBack] = useState<{
    from: string;
    to: string;
    guide?: ReviewPosition;
    version?: string;
    scroll?: number;
  }>();
  const [fullDiff, setFullDiff] = useState(false);
  const [pane, setPane] = useState<"files" | "diff" | "discussion" | "linked">(
    discussionRequest ? "discussion" : "diff",
  );
  const [report, setReport] = useState<SecurityReport>("summary");
  const security = useRef<HTMLDetailsElement>(null);
  const [focusId, setFocusId] = useState<string>();
  const [focusRequest, setFocusRequest] = useState<{ id: string }>();
  const [resolved, setResolved] = useState(false);
  const [discussionFile, setDiscussionFile] = useState<Anchor>();
  useEffect(() => {
    if (discussionRequest) {
      setDiscussionFile(undefined);
      setResolved(false);
      setPane("discussion");
    }
  }, [discussionRequest]);
  const [target, setTarget] = useState<Target>();
  const discussion = useDiscussion(item);
  const tree = item.file_space === "worktree";
  const data = tree ? status.data : undefined;
  const destinations =
    data?.repositories?.filter((r) => r.pending && r.branch) ?? [];
  const destination = destinations.length
    ? destinations
        .map((r) => (r.name ? r.name + " → " : "") + r.branch)
        .join(", ")
    : "local Main";
  const files = data?.files ?? [];
  const version = data?.version;
  // Keep the comparison stable as files are marked, until a new visit or revision.
  const previous = useMemo(
    () => storage.load(progressKey),
    [storage, progressKey, version],
  );
  const savedFingerprints = useMemo(
    () => new Set(previous?.viewed),
    [previous],
  );
  const since = useMemo(() => sinceReview(data, previous), [data, previous]);
  const sinceOnly = !!since && sinceVersion === version;
  // Previous workers do not report fingerprints. Keep their conservative
  // whole-version behavior while retaining unchanged files on newer workers.
  const checked = useMemo(
    () =>
      files
        .filter((f) =>
          viewed
            ? viewed[f.path] === (f.fingerprint || version)
            : f.fingerprint && savedFingerprints.has(f.fingerprint),
        )
        .map((f) => f.path),
    [files, viewed, version, savedFingerprints],
  );
  const [unreadOnly, setUnreadOnly] = useState(false);
  const attempt = item.latest_attempt_id;
  const open = discussion.threads.filter((t) => !t.resolved_by);
  const discussionCount = discussion.query.isSuccess ? open.length : undefined;
  const previousFeedback = item.state !== "changes_requested";
  const position =
    savedGuide &&
    savedGuide.attempt === attempt &&
    savedGuide.version === version &&
    !status.isError
      ? savedGuide
      : undefined;
  const features = useFeatures(project.id);
  const linked = features.data?.items?.find((f) =>
    f.work_ids.includes(item.id),
  );
  const canScan = tree && !!attempt && !!version && !status.isError && !running;
  const scan = useReviewSecurity(
    project.id,
    work,
    attempt ?? "",
    version ?? "",
    canScan,
  );
  const priorities = useMemo(
    () =>
      reviewPriorities({
        files,
        threads: discussion.threads,
        attempt,
        version,
        conflicts: data?.conflicts,
        feature: linked,
        rules: project.review_priorities,
        findings: scan.current,
        truncated: data?.truncated,
        multiple: (data?.repositories?.length ?? 0) > 1,
      }),
    [
      files,
      discussion.threads,
      attempt,
      version,
      data,
      linked,
      project.review_priorities,
      scan.current,
    ],
  );
  const suggestions = useMemo(
    () => reviewFocus(priorities, checked, position?.paths),
    [priorities, checked, position?.paths],
  );
  const guide =
    position && suggestions[position.index]
      ? { ...position, suggestions }
      : undefined;
  const focusedPath = guide?.suggestions[guide.index].path;
  const exitGuide = () => {
    if (!focusedPath) return;
    setFullDiff(true);
    setGuide(undefined);
    reveal(focusedPath);
  };
  const startGuide = () => {
    if (guide || !version || !attempt || !suggestions.length) return;
    // Keep the order stable while a reviewer reads, marks files or tests the app.
    const paths = suggestions.map((s) => s.path);
    const index = Math.max(0, paths.indexOf(active));
    setFullDiff(true);
    setGuide({ version, attempt, paths, index });
    reveal(paths[index], findingLine(suggestions[index].line));
  };
  const jump = (
    path: string,
    destination: "diff" | "linked" = "diff",
    line?: LineReference,
  ) => {
    setBack(undefined);
    setFocusId(undefined);
    if (position) {
      const index = position.paths.indexOf(path);
      setGuide(index < 0 ? undefined : { ...position, index });
    }
    setFullDiff(true);
    setPane(destination);
    reveal(path, line);
  };
  const jumpToSuggestion = (path: string) =>
    jump(path, "diff", findingLine(priorities.get(path)?.line));
  const reveal = (path: string, line?: LineReference) => {
    if (sinceOnly && !since?.has(path)) setSinceVersion(undefined);
    setSelection({ path, line: line ? { ...line } : undefined, version });
    setFolds((prev) => ({ ...prev, [path]: false }));
    setActive(path);
    requestAnimationFrame(() => {
      const node = Array.from(
        feed.current?.querySelectorAll<HTMLElement>("[data-file]") ?? [],
      ).find((el) => el.dataset.file === path);
      if (showOverview && !line)
        node
          ?.querySelector<HTMLButtonElement>(".review-file-toggle")
          ?.focus({ preventScroll: true });
      if (node && (!line || !node.querySelector("diffs-container")))
        node.scrollIntoView({ block: "start" });
    });
  };
  const toggle = (path: string) => {
    if (!version) return;
    const paths = new Set(checked);
    if (paths.has(path)) paths.delete(path);
    else paths.add(path);
    const selected = files.filter((f) => paths.has(f.path));
    setFileReview(
      work,
      Object.fromEntries(
        selected.map((f) => [f.path, f.fingerprint || version]),
      ),
    );
    if (data) storage.save(progressKey, data, paths);
  };
  const viewedPaths = new Set(checked);
  const saveProgress = () => {
    if (data && !status.isError) storage.save(progressKey, data, viewedPaths);
  };
  const filtered = files.filter(
    (f) =>
      (!sinceOnly || since.has(f.path)) &&
      (!unreadOnly || !viewedPaths.has(f.path)) &&
      f.path.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const reviewer = memberName(roster, item.reviewer_id);
  const change = useMutation({
    mutationFn: async (action: "integrate" | "approve") => {
      if (!data) throw new Error("Refresh the review before continuing.");
      await request(url, {
        review: {
          action,
          attempt,
          version: data.version,
          message: message.trim() || undefined,
        },
      });
    },
    onError: () => {
      void status.refetch();
      void discussion.query.refetch();
      void client.invalidateQueries({ queryKey: featureKey(project.id) });
    },
    onMutate: () => setNotice(""),
    onSuccess: async (_, action) => {
      if (action === "approve") saveProgress();
      setFinish(false);
      setSelection(undefined);
      setMessage("");
      setNotice(
        action === "approve"
          ? ""
          : "Integrated into " + destination + ". Task complete.",
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: workKeys.list(project.id) }),
        client.invalidateQueries({ queryKey: boardKey(project.id) }),
        client.invalidateQueries({ queryKey: featureKey(project.id) }),
        client.invalidateQueries({ queryKey: [url] }),
        client.invalidateQueries({
          queryKey: [repositoryEndpoint(project.id, "main")],
        }),
        client.invalidateQueries({
          queryKey: ["project", project.id, "checkout"],
        }),
      ]);
    },
  });
  const receipt =
    item.state === "completed" && item.provider_integration?.attempt === attempt
      ? item.provider_integration
      : undefined;
  const pendingChanges = !!(data?.uncommitted || data?.commits_ahead);
  const reviewable =
    tree &&
    !!version &&
    !running &&
    !status.isError &&
    (item.state === "awaiting_review" ||
      (item.state === "completed" && !receipt && pendingChanges));
  const blockers = open.filter((t) => t.blocking).length;
  const blockingLabel =
    blockers === 1 ? "1 blocking comment" : blockers + " blocking comments";
  const busy = change.isPending || status.isFetching;
  const actionBusy = tree && busy;
  const provider = features.data?.review_policy === "provider";
  const testProblem = provider
    ? "This project uses GitHub or GitLab for approval and merging. Open the feature for linked requests."
    : featureReviewHold(linked, work, attempt, version);
  const [finish, setFinish] = useState(false);
  const ciProblem = useCIHold(
    finish && !testProblem ? linked : undefined,
    data,
  );
  // Viewed files are personal navigation state. Review decisions always
  // apply to the full attempt and version, including in Suggested mode.
  const blocked =
    busy ||
    running ||
    !!data?.conflicts?.length ||
    blockers > 0 ||
    !discussion.query.isSuccess ||
    discussion.post.isPending ||
    !!testProblem ||
    !!ciProblem ||
    features.isPending ||
    features.isError;
  const approval =
    item.approval?.attempt === attempt ? item.approval : undefined;
  const pendingApproval =
    approval && !approval.integrated_at ? approval : undefined;
  const reviewerLeft =
    !!pendingApproval &&
    pendingApproval.reviewer !== "operator" &&
    !!roster?.items &&
    !roster.items.some(
      (m) => m.user_id === pendingApproval.reviewer && m.status === "active",
    );
  const approved =
    !!pendingApproval && !reviewerLeft && pendingApproval.version === version;
  const canIntegrate =
    !provider && approved && controls && item.state === "awaiting_review";
  const canApprove =
    !provider &&
    reviewable &&
    !approved &&
    !!finishAttempt &&
    finishAttempt === attempt;
  const decision =
    tree && !!data && !status.isError && (canApprove || canIntegrate);
  const { split, wrap } = useFileSettings();
  const [sidebar, setSidebar] = useState(true);
  const [active, setActive] = useState("");
  const feed = useRef<HTMLElement>(null);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setFolds({});
    setBack(undefined);
    setReport("summary");
    setFocusId(undefined);
    setSinceVersion(undefined);
    setFinish(false);
    setActive("");
    setMessage("");
  }, [version, attempt, approved]);

  const compose = useCallback((value?: Target) => {
    setDiscussionFile(
      value && "path" in value
        ? { path: value.path, version: value.version, attempt: value.attempt }
        : undefined,
    );
    setTarget(value);
    if (value) setPane("discussion");
  }, []);
  const showDiscussion = pane === "discussion" || pane === "linked";
  const linkedDiff = pane === "linked" && selection?.version === version;
  const count = files.length;
  const hasOverview = tree && !!count && !!data && !status.isError;
  const showOverview = hasOverview && !guide && !fullDiff && pane === "diff";
  const openFullDiff = () => {
    setFullDiff(true);
    setPane("diff");
    exitGuide();
    setSinceVersion(undefined);
  };
  const openOverview = () => {
    setGuide(undefined);
    setFullDiff(false);
    setPane("diff");
  };
  const viewTotal = guide?.suggestions.length ?? count;
  const viewedCount = guide
    ? guide.suggestions.filter(({ path }) => viewedPaths.has(path)).length
    : checked.length;
  const showAllThreads = () => {
    setDiscussionFile(undefined);
    setTarget(undefined);
    setResolved(false);
  };
  const toggleDiscussion = () => {
    if (!showDiscussion && discussionFile) showAllThreads();
    setPane(showDiscussion ? "diff" : "discussion");
  };
  const openFileDiscussion = (path: string) => {
    setTarget(undefined);
    if (!attempt || !version) return;
    setDiscussionFile({ path, attempt, version });
    setResolved(false);
    setPane("discussion");
  };
  const openBlockers = () => {
    showAllThreads();
    setFinish(false);
    setPane("discussion");
  };
  const header = receipt
    ? "Merged on provider"
    : running
      ? "Run in progress"
      : data?.uncommitted
        ? "Uncommitted changes"
        : data?.commits_ahead
          ? "Committed changes"
          : item.state === "completed"
            ? "Task complete."
            : item.state === "closed"
              ? "Task closed without approval."
              : "Review changes";
  const byPath = new Map<string, Thread[]>();
  for (const t of open) {
    if (!t.path || t.version !== version || t.attempt !== attempt) continue;
    const group = byPath.get(t.path) ?? [];
    group.push(t);
    byPath.set(t.path, group);
  }
  const canFinish = decision || onRequestChanges || onComplete;
  const terminal = tree &&
    controls &&
    roster?.can_manage &&
    item.workspace_id &&
    !running &&
    ["awaiting_review", "changes_requested", "failed", "cancelled"].includes(
      item.state,
    ) && (
      <Link
        className="inline-flex w-fit items-center gap-1.5 text-[13px] font-medium underline-offset-4 hover:underline"
        to="/projects/$projectId/workspaces/$workerId"
        params={{ projectId: project.id, workerId: item.workspace_id }}
        search={{ checkout: item.id }}
      >
        <SquareTerminal aria-hidden /> Open terminal to commit or push
      </Link>
    );
  const hasSuggestions =
    !!guide ||
    (!!suggestions.length && !!attempt && !!version && !status.isError);
  const askTeam =
    attempt && version
      ? (question: string) => compose({ question, attempt, version })
      : undefined;
  const securityPaths = useMemo(
    () =>
      new Set(
        files.filter((file) => file.fingerprint).map((file) => file.path),
      ),
    [files],
  );
  const focusedFinding = focusId
    ? scan.findings.find((row) => row.id === focusId)
    : undefined;
  const openSecurity = (next: SecurityReport, findingId?: string) => {
    setReport(next);
    setFocusId(findingId);
    if (next === "summary") return;
    setFinish(false);
    openOverview();
    requestAnimationFrame(() => {
      const card = security.current;
      if (!card) return;
      card.open = true;
      if (card.contains(document.activeElement)) {
        if (findingId) return;
      } else {
        card.querySelector("summary")?.focus({ preventScroll: true });
      }
      card.scrollIntoView({ block: "start" });
    });
  };
  const showUrgent = () => openSecurity("urgent");
  const securityProps = {
    scan,
    paths: securityPaths,
    notes:
      data && attempt
        ? findingNotes(scan.findings, data, discussion.threads, attempt)
        : undefined,
    canRequest: !!onRequestChanges && !actionBusy,
    canCreate: !!onFindingAction,
    canInstruct: !!onFindingAction && controls && !!canDraftInstructions,
    canDiscuss: !!attempt && !!version && !discussion.post.isPending,
    onClearUrgent: () => setReport("all"),
    onThread: (thread: Thread) => {
      showAllThreads();
      setResolved(!!thread.resolved_by);
      setFocusRequest({ id: thread.id });
      setPane("discussion");
    },
    onFile: (finding: Finding) => {
      if (!finding.path || !securityPaths.has(finding.path)) return;
      jump(finding.path, "diff", findingLine(finding.line));
      setFocusId(finding.id);
    },
    onAction: (kind: ActionKind, rows: Finding[], draft?: string) => {
      if (!version || !attempt || !rows.length || !canScan) return;
      if (kind === "changes")
        return onRequestChanges?.([], rows, version, saveProgress);
      if (kind !== "discuss") return onFindingAction?.(kind, rows, version);
      const finding = rows[0];
      if (!draft) return;
      if (finding.path && securityPaths.has(finding.path)) {
        compose({
          path: finding.path,
          attempt,
          version,
          draft,
          finding: finding.id,
          line: findingLine(finding.line),
        });
      } else
        compose({ question: draft, version, attempt, finding: finding.id });
    },
  };
  const securityCard = canScan && (
    <SecurityCard
      {...securityProps}
      ref={security}
      visible={showOverview || (!hasOverview && pane === "diff")}
      report={report}
      focusId={focusId}
      onReport={openSecurity}
    />
  );
  const removed =
    linked?.snapshot?.versions?.[work] === version && version
      ? linked?.file_delta?.removed.filter((file) => file.work_id === work)
      : undefined;
  function backLink(path: string) {
    if (focusId && focusedFinding?.path === path)
      return {
        label: "Back to Security",
        open: () =>
          openSecurity(report === "urgent" ? "urgent" : "all", focusId),
      };
    if (back?.to !== path || back.version !== version) return;
    return {
      label: "Back to " + back.from,
      open: () => {
        setGuide(back.guide);
        reveal(back.from);
        setBack(undefined);
        if (back.scroll !== undefined)
          requestAnimationFrame(() => {
            if (feed.current) feed.current.scrollTop = back.scroll ?? 0;
          });
      },
    };
  }
  return (
    <section
      aria-label="Worktree review"
      className="review-desk"
      data-pane={showDiscussion ? "discussion" : pane}
      data-overview={showOverview || undefined}
      data-linked={linkedDiff || undefined}
      data-tree={tree}
      data-sidebar={sidebar}
    >
      <header className="review-toolbar">
        {hasOverview && (
          <div
            className="review-options review-modes"
            role="group"
            aria-label="Review mode"
          >
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={showOverview}
              onClick={openOverview}
            >
              <Bot aria-hidden /> AI review
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={!showOverview && !showDiscussion}
              onClick={openFullDiff}
            >
              <FileDiff aria-hidden /> Full diff
            </Button>
          </div>
        )}
        {!showOverview && (
          <div className="review-row review-state">
            {tree && (
              <TooltipButton
                variant="ghost"
                size="icon-sm"
                aria-label="Toggle file tree"
                className="review-tree-toggle"
                aria-pressed={sidebar}
                onClick={() => setSidebar(!sidebar)}
              >
                <PanelLeft />
              </TooltipButton>
            )}
            {tree && count ? (
              <>
                <h3>
                  {viewedCount} of {viewTotal}{" "}
                  <span className="review-file-kind">
                    {guide ? "suggested " : ""}
                    {viewTotal === 1 ? "file" : "files"}{" "}
                  </span>
                  viewed
                </h3>
                <progress
                  className="review-progress"
                  aria-label={guide ? "Suggested files viewed" : "Files viewed"}
                  value={viewedCount}
                  max={viewTotal}
                />
              </>
            ) : (
              <h3>{header}</h3>
            )}
          </div>
        )}
        <div className="review-row review-people">
          {guide && (
            <AgentReviewButton
              key={guide.attempt + guide.version}
              version={guide.version}
              attempt={guide.attempt}
              paths={guide.paths}
              project={project.id}
              work={work}
              running={running}
              refreshing={status.isFetching}
            />
          )}
          <Button
            className="review-show-discussion"
            size="sm"
            variant="outline"
            aria-pressed={showDiscussion}
            onClick={toggleDiscussion}
          >
            <MessagesSquare />
            Discussion{" "}
            {discussionCount !== undefined && (
              <span className="review-total">{discussionCount}</span>
            )}
          </Button>
          {canFinish && (
            <Button
              className="review-finish"
              size="sm"
              onClick={() => setFinish(true)}
            >
              {canIntegrate ? "Integrate" : "Finish review"}
              <ChevronDown />
            </Button>
          )}
        </div>
      </header>
      {canScan && !showOverview && hasOverview && (
        <ReviewSecurityWarning scan={scan} onOpen={showUrgent} />
      )}
      {receipt && (
        <p className="review-notice" role="status">
          {memberName(roster, receipt.actor)} recorded the provider merge on{" "}
          {new Date(receipt.at).toLocaleString()}. Local branches were left
          unchanged.
        </p>
      )}
      {blockers > 0 && (
        <Button
          variant="ghost"
          className="review-warning h-auto justify-start whitespace-normal rounded-none"
          onClick={openBlockers}
        >
          {blockingLabel} · Open discussion
        </Button>
      )}
      {reviewable &&
        testProblem &&
        (provider || linked?.freshness || linked?.stage === "accepted") && (
          <p className="review-warning" role="status">
            {testProblem}
          </p>
        )}
      {tree &&
        data &&
        !status.isError &&
        pendingApproval &&
        !blockers &&
        !testProblem &&
        features.isSuccess &&
        discussion.query.isSuccess &&
        !data.conflicts?.length && (
          <p
            className={approved ? "review-notice" : "review-warning"}
            role="status"
          >
            {approved
              ? "Approved by " +
                memberName(roster, pendingApproval.reviewer) +
                ". " +
                (controls
                  ? "Ready to integrate into " + destination + "."
                  : "Waiting for " +
                    memberName(roster, item.controller_id) +
                    " to integrate.")
              : reviewerLeft
                ? "The reviewer left the project. A current member must approve this revision."
                : "The candidate or target changed after approval. Review and approve the new version."}
          </p>
        )}
      {tree &&
        data &&
        !status.isError &&
        !pendingApproval &&
        !canApprove &&
        !testProblem &&
        !blockers &&
        discussion.query.isSuccess &&
        item.state === "awaiting_review" &&
        item.reviewer_id && (
          <p className="review-awaiting">
            Waiting for {reviewer} to approve this revision.
          </p>
        )}
      {notice && (
        <p className="review-notice" role="status">
          {notice}
        </p>
      )}
      {latest?.review_feedback &&
        (!tree || previousFeedback) &&
        !showDiscussion && (
          <Button
            variant="ghost"
            className="review-warning h-auto justify-start whitespace-normal rounded-none"
            onClick={toggleDiscussion}
          >
            {previousFeedback
              ? "Read previous feedback"
              : "Changes requested · Read feedback"}
          </Button>
        )}
      {discussion.query.isError && !showDiscussion && (
        <Button
          variant="ghost"
          className="review-warning h-auto justify-start whitespace-normal rounded-none"
          onClick={toggleDiscussion}
        >
          Could not load discussions. Show details
        </Button>
      )}
      {!!data?.conflicts?.length && (
        <div className="review-warning" role="status">
          <strong>Merge conflicts</strong> Resolve these paths and refresh the
          review. {data.conflicts.join(", ")}
        </div>
      )}
      {!showOverview && (
        <div className="review-mobile" role="group" aria-label="Review panels">
          {tree && (
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={pane === "files"}
              onClick={() => {
                setFullDiff(true);
                setPane("files");
              }}
            >
              <Files /> {guide ? "Suggested" : "Files"}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={pane === "diff"}
            onClick={() => {
              setFullDiff(true);
              setPane("diff");
            }}
          >
            <FileCode2 />
            {tree ? "Diff" : "Files"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={showDiscussion}
            onClick={
              linkedDiff ? () => setPane("discussion") : toggleDiscussion
            }
          >
            <MessagesSquare />
            Discussion {discussionCount}
          </Button>
        </div>
      )}
      {/* Keep report filters and paging while visiting a finding in the diff. */}
      {hasOverview && (showOverview || report !== "summary") && (
        <ReviewOverview
          visible={showOverview}
          key={attempt + data.version}
          data={data}
          project={project.id}
          work={work}
          attempt={attempt}
          agentReply={agentReply}
          refreshing={status.isFetching}
          priorities={priorities}
          suggestions={suggestions}
          viewed={viewedPaths}
          showRatings={showRatings}
          blockers={blockers}
          discussions={discussionCount}
          hold={reviewable ? testProblem : undefined}
          policyReady={features.isSuccess}
          scan={canScan ? scan : undefined}
          securityCard={securityCard}
          onFile={jumpToSuggestion}
        />
      )}
      <div className="review-body" hidden={showOverview}>
        {tree && (
          <aside className="review-file-rail" aria-label="Changed files">
            {guide ? (
              <SuggestedFiles
                guide={guide}
                onPick={jumpToSuggestion}
                viewed={checked}
                showRatings={showRatings}
              />
            ) : (
              <>
                <div className="review-search">
                  <Search />
                  <Input
                    className="h-7 border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
                    aria-label="Filter changed files"
                    placeholder="Filter files…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                  {filter && (
                    <TooltipButton
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Clear file filter"
                      onClick={() => setFilter("")}
                    >
                      <X />
                    </TooltipButton>
                  )}
                </div>
                {!!count && (
                  <label className="review-unread-filter">
                    <Checkbox
                      checked={unreadOnly}
                      onCheckedChange={(checked) =>
                        setUnreadOnly(checked === true)
                      }
                    />
                    Unviewed files only ({count - checked.length})
                  </label>
                )}
                {since && (
                  <label className="review-unread-filter">
                    <Checkbox
                      checked={sinceOnly}
                      disabled={!since.size}
                      onCheckedChange={(value) =>
                        setSinceVersion(value === true ? version : undefined)
                      }
                    />
                    <span>Changed since your last review ({since.size})</span>
                  </label>
                )}
                {!!removed?.length && (
                  <details className="review-removed">
                    <summary>
                      Removed since previous candidate ({removed.length})
                    </summary>
                    <ul>
                      {removed.map((file) => (
                        <li key={file.path}>{file.path}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="review-file-list">
                  {groupFiles(filtered).map(([dir, entries]) => {
                    const rows = entries.map(({ path, status: code }) => {
                      const notes = byPath.get(path)?.length;
                      const priority = priorities.get(path);
                      const description =
                        priority && priorityDescription(priority, showRatings);
                      const Icon = viewedPaths.has(path)
                        ? CircleCheck
                        : /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(path)
                          ? FileImage
                          : /\.md$/i.test(path)
                            ? FileText
                            : FileCode2;
                      return (
                        <Button
                          variant="ghost"
                          size="sm"
                          key={path}
                          className="review-file"
                          title={
                            description ? path + " · " + description : path
                          }
                          aria-description={description}
                          data-viewed={viewedPaths.has(path)}
                          aria-pressed={path === (active || files[0]?.path)}
                          aria-label={path + " " + (statuses[code] ?? code)}
                          onClick={() => jump(path)}
                        >
                          <Icon />
                          <span>{path.slice(path.lastIndexOf("/") + 1)}</span>
                          {!!notes && (
                            <span className="review-count">
                              <MessageSquare />
                              {notes}
                            </span>
                          )}
                          {priority && (
                            <PriorityRating
                              priority={priority}
                              show={showRatings}
                            />
                          )}
                          <span data-status={code} title={statuses[code]}>
                            {code}
                          </span>
                        </Button>
                      );
                    });
                    return dir ? (
                      <details key={dir} open className="review-folder">
                        <summary>
                          <ChevronDown />
                          <Folder />
                          {dir}
                        </summary>
                        {rows}
                      </details>
                    ) : (
                      rows
                    );
                  })}
                  {!filtered.length && !!count && (
                    <p className="p-4 text-muted-foreground">
                      No matching files
                    </p>
                  )}
                </div>
              </>
            )}
            {hasSuggestions && (
              <footer className="review-file-footer">
                <div
                  className="review-options"
                  role="group"
                  aria-label="File view"
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={!guide}
                    onClick={exitGuide}
                  >
                    All files
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={!!guide}
                    onClick={startGuide}
                  >
                    Suggested
                  </Button>
                </div>
              </footer>
            )}
          </aside>
        )}
        <section
          ref={feed}
          className="review-diff"
          aria-label="Changes"
          onScroll={(e) => {
            const top = e.currentTarget.getBoundingClientRect().top;
            const first = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>("[data-file]"),
            ).find((el) => el.getBoundingClientRect().bottom > top + 50);
            if (first) setActive(first.dataset.file ?? "");
          }}
        >
          {tree && data && !status.isError && <RepositoryResults data={data} />}
          {!tree ? (
            <div className="review-empty">
              <Files />
              {attempt ? (
                <>
                  <strong>This thread uses worker files.</strong>
                  <Button variant="outline" onClick={onFiles}>
                    Open thread files
                  </Button>
                </>
              ) : (
                <span>There are no files to review yet.</span>
              )}
            </div>
          ) : status.error ? (
            <ErrorNotice error={status.error} />
          ) : status.isPending ? (
            <p role="status" className="p-4">
              Loading changes…
            </p>
          ) : count && data ? (
            <>
              {(guide
                ? files.filter((f) => f.path === focusedPath)
                : sinceOnly
                  ? files.filter((f) => since.has(f.path))
                  : files
              ).map((file) => {
                const { path } = file;
                const viewed = viewedPaths.has(path);
                const collapsed = Object.hasOwn(folds, path)
                  ? folds[path]
                  : !guide && viewed;
                return (
                  <ReviewFile
                    key={data.version + path}
                    file={file}
                    priority={priorities.get(path)}
                    onRelated={(to) => {
                      jump(to);
                      setBack({
                        from: path,
                        to,
                        version,
                        guide: position,
                        scroll: feed.current?.scrollTop,
                      });
                    }}
                    back={backLink(path)}
                    version={data.version}
                    url={url}
                    split={split}
                    wrap={wrap}
                    viewed={viewed}
                    collapsed={collapsed}
                    onCollapse={() =>
                      setFolds((prev) => ({ ...prev, [path]: !collapsed }))
                    }
                    onView={() => {
                      toggle(path);
                      setFolds((prev) => ({ ...prev, [path]: !viewed }));
                    }}
                    attempt={attempt}
                    focus={
                      selection?.path === path && selection?.version === version
                        ? selection.line
                        : undefined
                    }
                    threads={byPath.get(path) ?? []}
                    onDiscussion={openFileDiscussion}
                    compose={compose}
                  >
                    {canScan && scan.byPath.has(path) && (
                      <ReviewSecurityTable
                        {...securityProps}
                        filePath={path}
                        visible={!showOverview}
                        focusId={
                          focusedFinding?.path === path ? focusId : undefined
                        }
                      />
                    )}
                  </ReviewFile>
                );
              })}
            </>
          ) : (
            <div className="review-empty">
              <CircleCheck />
              {pendingChanges
                ? "No file diff available."
                : "No changes waiting to commit or merge."}
            </div>
          )}
          {!hasOverview && securityCard}
        </section>
        <ReviewDiscussion
          work={work}
          discussion={discussion}
          file={discussionFile}
          onShowAll={showAllThreads}
          target={target}
          focusRequest={focusRequest}
          setTarget={setTarget}
          onJump={(path, line) => jump(path, "linked", line)}
          onClose={() => setPane("diff")}
          latest={latest}
          previousFeedback={previousFeedback}
          resolved={resolved}
          setResolved={setResolved}
          roster={roster}
          version={version}
          attempt={attempt}
          canBlock={reviewable}
          paths={files.map((f) => f.path)}
        />
      </div>
      {settingsHost &&
        createPortal(
          <section className="space-y-2" aria-label="Review settings">
            <div className="flex items-center justify-between">
              <div>
                <h3>Review</h3>
                {tree && <p>{header}</p>}
              </div>
              <TooltipButton
                variant="ghost"
                size="icon-sm"
                aria-label="Refresh review"
                disabled={actionBusy || discussion.query.isFetching}
                onClick={() => {
                  change.reset();
                  setNotice("");
                  if (tree) {
                    void status.refetch();
                    void client.invalidateQueries({
                      queryKey: [url],
                      predicate: (q) =>
                        q.state.status === "error" &&
                        !!(q.queryKey[1] as { path?: string })?.path,
                    });
                  }
                  if (attempt) void discussion.query.refetch();
                  void features.refetch();
                }}
              >
                <RefreshCw className={actionBusy ? "animate-spin" : ""} />
              </TooltipButton>
            </div>
            {!canFinish && terminal}
            {tree && !!count && (
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={showRatings}
                  onCheckedChange={(value) => {
                    setShowRatings(value === true);
                    storage.setRatings(value === true);
                  }}
                />
                Show priority ratings
              </label>
            )}
            {tree && !!count && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <LayoutControl />
                <WrapControl className="review-wrap" />
              </div>
            )}
          </section>,
          settingsHost,
        )}
      {detailsHost &&
        tree &&
        data &&
        !status.isError &&
        (approval || !!count || item.state === "awaiting_review") &&
        createPortal(
          <div className="grid gap-4 px-5 py-4 empty:hidden">
            {approval && (
              <details className="review-receipt">
                <summary>
                  {approval.integrated_at
                    ? "Integrated locally"
                    : "Approval record"}{" "}
                  · {approval.version.slice(0, 8)}
                </summary>
                <p>
                  {memberName(roster, approval.reviewer)} approved this version
                  on {new Date(approval.at).toLocaleString()}.
                </p>
                {approval.note && <p>{approval.note}</p>}
                {approval.integrated_at && (
                  <p>
                    {memberName(roster, approval.integrated_by)} integrated into
                    local branches on{" "}
                    {new Date(approval.integrated_at).toLocaleString()}.
                    Deployment is separate.
                  </p>
                )}
              </details>
            )}
            {(!!count || item.state === "awaiting_review") && (
              <ReviewBrief
                suggestions={suggestions}
                showRatings={showRatings}
                onAsk={
                  askTeam &&
                  ((question) => {
                    onCloseDetails();
                    askTeam(question);
                  })
                }
                viewed={checked}
                onJump={(path) => {
                  onCloseDetails();
                  jumpToSuggestion(path);
                }}
              />
            )}
          </div>,
          detailsHost,
        )}
      {finish && canFinish && (
        <Modal
          title={
            canIntegrate ? "Integrate into " + destination : "Finish review"
          }
          onClose={() => setFinish(false)}
          closeDisabled={change.isPending}
        >
          <div className="review-decision">
            {tree && data && (
              <div className="grid min-w-0 gap-2">
                {canApprove && count > 0 && (
                  <p>
                    {count > 1
                      ? "You viewed " +
                        checked.length +
                        " of " +
                        count +
                        " files. Approval covers all " +
                        count +
                        " files."
                      : "You can approve this revision without marking files as viewed."}
                  </p>
                )}
                <div className="review-row">
                  <span>
                    Revision <code>{data.version.slice(0, 8)}</code>
                  </span>
                  {canApprove &&
                    !guide &&
                    hasSuggestions &&
                    count > suggestions.length && (
                      <Button
                        size="sm"
                        variant="link"
                        className="px-0 text-foreground underline"
                        disabled={change.isPending}
                        onClick={() => {
                          setFinish(false);
                          startGuide();
                          setPane("diff");
                        }}
                      >
                        Show suggested files
                      </Button>
                    )}
                </div>
                {destinations.map((r) => (
                  <span key={r.name} className="break-all">
                    {r.name || "Project root"} → {r.branch} @{" "}
                    <code title={r.target}>{r.target.slice(0, 9)}</code>
                  </span>
                ))}
              </div>
            )}
            {canScan && (
              <ReviewSecurityWarning
                scan={scan}
                onOpen={showUrgent}
                showCoverage
              />
            )}
            {!!data?.conflicts?.length && (
              <p role="status">
                Resolve merge conflicts and refresh the review to continue.
              </p>
            )}
            {discussion.query.error && (
              <div role="alert">
                <p>
                  Could not check for blocking comments. Approval and
                  integration are paused.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={discussion.query.isFetching}
                  onClick={() => void discussion.query.refetch()}
                >
                  Retry discussion
                </Button>
              </div>
            )}
            {features.error && <ErrorNotice error={features.error} />}
            {(testProblem || ciProblem) && (
              <div role="status">
                {testProblem || ciProblem}
                {linked && (
                  <Link
                    className="block w-fit font-medium underline underline-offset-4"
                    to="/projects/$projectId/$section"
                    params={{ projectId: project.id, section: "team" }}
                    search={{ feature: linked.id }}
                  >
                    Open linked feature
                  </Link>
                )}
              </div>
            )}
            {blockers > 0 && (
              <div>
                <p role="status">
                  Resolve {blockingLabel} in Discussion before approving or
                  integrating.
                </p>
                <Button variant="outline" size="sm" onClick={openBlockers}>
                  Show blocking comments
                </Button>
              </div>
            )}
            {tree && data && !blocked && (
              <p role="status">
                {canIntegrate
                  ? pendingChanges
                    ? "Commit pending files and merge the approved changes into " +
                      destination +
                      ". This completes the task without deploying."
                    : "No files need merging. Confirm the approved revision to complete the task."
                  : approved
                    ? "Approved. The controller can now integrate this version."
                    : (linked?.stage === "accepted"
                        ? "Feature test passed. "
                        : "") +
                      "Approval leaves the target branches unchanged."}
              </p>
            )}
            {canApprove && !testProblem && (
              <label>
                {linked?.stage === "accepted"
                  ? "Approval note (optional)"
                  : "What did you verify? (optional)"}
                <Input
                  value={message}
                  maxLength={500}
                  disabled={busy}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </label>
            )}
            {(!!count || !!attempt) && discussionCount !== 0 && (
              <div className="review-row">
                <MessagesSquare />
                {discussionCount !== undefined
                  ? discussionCount +
                    (discussionCount === 1
                      ? " open discussion"
                      : " open discussions")
                  : discussion.query.isError
                    ? "Discussion unavailable"
                    : "Checking discussions…"}
              </div>
            )}
            {decision && data?.uncommitted && canIntegrate && (
              <label>
                Commit message (optional)
                <Input
                  value={message}
                  maxLength={500}
                  disabled={busy}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </label>
            )}
            {!change.isPending && terminal}
            {change.error && <ErrorNotice error={change.error} />}
            <div className="review-decisions">
              {onRequestChanges && (
                <Button
                  variant="outline"
                  disabled={actionBusy}
                  onClick={() => {
                    setFinish(false);
                    onRequestChanges(
                      reviewSuggestions(
                        discussion.threads,
                        attempt,
                        version,
                        files,
                      ),
                      undefined,
                      undefined,
                      saveProgress,
                    );
                  }}
                >
                  Request changes
                </Button>
              )}
              {onComplete && (
                <Button
                  disabled={completing}
                  onClick={() => {
                    setFinish(false);
                    onComplete();
                  }}
                >
                  Complete task
                </Button>
              )}
              {decision && (
                <Button
                  disabled={blocked}
                  onClick={() =>
                    change.mutate(canIntegrate ? "integrate" : "approve")
                  }
                >
                  {canIntegrate && pendingChanges ? <GitMerge /> : <Check />}
                  {canIntegrate
                    ? change.isPending
                      ? "Integrating…"
                      : pendingChanges
                        ? "Merge into " + destination
                        : "Complete task"
                    : change.isPending
                      ? "Approving…"
                      : "Approve"}
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
