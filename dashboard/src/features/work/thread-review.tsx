import { TooltipButton } from "@/shared/tooltip-button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  useCallback,
  useEffect,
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
import { useUserSession } from "../auth/session";
import { workKeys } from "./api";
import { boardKey } from "@/features/delivery/board-api";
import { FileCode, type LineReference } from "../file-viewer/file-code";

import {
  PanelLeft,
  Folder,
  Ellipsis,
  FileText,
  Check,
  CheckCheck,
  ChevronDown,
  CircleCheck,
  FileCode2,
  FileImage,
  Files,
  GitBranch,
  GitMerge,
  Search,
  MessageSquare,
  MessagesSquare,
  RefreshCw,
  UserRound,
  X,
} from "lucide-react";
import {
  ReviewDiscussion,
  ThreadMessages,
  memberName,
  useDiscussion,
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
import { ReviewSource } from "./review-source";
import {
  featureReviewHold,
  reviewSuggestions,
  type Thread,
} from "./review-context";
import { ReviewBrief } from "./review-brief";
import { RepositoryResults } from "./repository-results";
import { featureKey, useFeatures } from "@/features/delivery/feature-api";
import { FeatureReview } from "@/features/delivery/feature-detail";
import "./thread-review.css";

const statuses: Record<string, string> = {
  A: "Added",
  D: "Deleted",
  M: "Modified",
  T: "Type changed",
};
type FileEntry = NonNullable<WorktreeReview["files"]>[number];
type ReviewProps = {
  file: FileEntry;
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
  discussion: ReturnType<typeof useDiscussion>;
  threads: Thread[];
  roster?: Roster;
  compose: (target?: Target) => void;
};
function ReviewFile({
  file: { path, status },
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
  discussion,
  threads,
  roster,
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
  const note = (thread: Thread) => (
    <div className="review-inline" key={thread.id}>
      {thread.blocking && (
        <strong className="review-blocker">Blocks integration</strong>
      )}
      <ThreadMessages
        thread={thread}
        roster={roster}
        post={discussion.post}
        setTarget={compose}
      />
    </div>
  );
  const annotations = threads.flatMap((thread) =>
    thread.line
      ? [
          {
            lineNumber: thread.line.end,
            side:
              thread.line.side === "before"
                ? ("deletions" as const)
                : ("additions" as const),
            metadata: note(thread),
          },
        ]
      : [],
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
        {attempt && !code && !collapsed && (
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
          {threads.filter((t) => !t.line || (patch.data && !code)).map(note)}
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
                  annotations={annotations.length ? annotations : undefined}
                />
              )}
            </>
          )}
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
  roster?: Roster;
  status: UseQueryResult<WorktreeReview>;
  controls: boolean;
  running: boolean;
  finishAttempt?: string;
  discussionRequest?: number;
  onFiles: () => void;
  onSettings: () => void;
  requestText: string;
  handoff: string;
  onRequestChanges?: (suggestions: string[]) => void;
  onComplete?: () => void;
  completing: boolean;
  taskActions: ReactNode;
};

export function ThreadReview({
  project,
  item,
  latest,
  roster,
  status,
  controls,
  running,
  finishAttempt,
  discussionRequest = 0,
  onFiles,
  onSettings,
  requestText,
  handoff,
  onRequestChanges,
  onComplete,
  completing,
  taskActions,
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
  const identity =
    session.status === "authenticated" ? session.user.id : session.status;
  const progressKey = JSON.stringify([
    "harbormaster.viewed",
    identity,
    project.id,
    work,
  ]);
  const [savedFingerprints] = useState(() => {
    try {
      const entries = JSON.parse(sessionStorage.getItem(progressKey) || "[]");
      if (Array.isArray(entries)) return new Set<string>(entries);
    } catch {
      // Session storage is optional. Review still works in a private session.
    }
    return new Set<string>();
  });
  const [pane, setPane] = useState<"files" | "diff" | "discussion">(
    discussionRequest ? "discussion" : "diff",
  );
  const [resolved, setResolved] = useState(false);
  useEffect(() => {
    if (discussionRequest) {
      setResolved(false);
      setPane("discussion");
    }
  }, [discussionRequest]);
  const [target, setTarget] = useState<Target>();
  const discussion = useDiscussion(item);
  const tree = item.file_space === "worktree";
  const data = tree ? status.data : undefined;
  const files = data?.files ?? [];
  const version = data?.version;
  // Previous workers do not report fingerprints. Keep their conservative
  // whole-version behavior while retaining unchanged files on newer workers.
  const checked = files
    .filter((f) =>
      viewed
        ? viewed[f.path] === (f.fingerprint || version)
        : f.fingerprint && savedFingerprints.has(f.fingerprint),
    )
    .map((f) => f.path);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const attempt = item.latest_attempt_id;
  const open = discussion.threads.filter((t) => !t.resolved_by);
  const discussionCount = discussion.query.isSuccess ? open.length : undefined;
  const previousFeedback = item.state !== "changes_requested";
  const jump = (path: string, line?: LineReference) => {
    setSelection({ path, line: line ? { ...line } : undefined, version });
    setPane("diff");
    setFolds((prev) => ({ ...prev, [path]: false }));
    setActive(path);
    requestAnimationFrame(() => {
      const node = Array.from(
        feed.current?.querySelectorAll<HTMLElement>("[data-file]") ?? [],
      ).find((el) => el.dataset.file === path);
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
    // Only persist path-and-content digests. A file name or a source line must
    // never be written into browser storage as part of personal progress.
    try {
      sessionStorage.setItem(
        progressKey,
        JSON.stringify(
          selected.flatMap((f) =>
            f.fingerprint && /^[a-f0-9]{64}$/.test(f.fingerprint)
              ? [f.fingerprint]
              : [],
          ),
        ),
      );
    } catch {
      // Keep the in-memory state if storage is full or disabled.
    }
  };
  const filtered = files.filter(
    (f) =>
      (!unreadOnly || !checked.includes(f.path)) &&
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
      setFinish(false);
      setSelection(undefined);
      setMessage("");
      setNotice(
        action === "approve"
          ? ""
          : "Integrated into local Main. Task complete.",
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
  const pendingChanges = !!(data?.uncommitted || data?.commits_ahead);
  const reviewable =
    tree &&
    !!version &&
    !running &&
    !status.isError &&
    (item.state === "awaiting_review" ||
      (item.state === "completed" && pendingChanges));
  const blockers = open.filter((t) => t.blocking).length;
  const blockingLabel =
    blockers === 1 ? "1 blocking comment" : blockers + " blocking comments";
  const busy = change.isPending || status.isFetching;

  const actionBusy = tree && busy;
  const features = useFeatures(project.id);
  const linked = features.data?.items?.find((f) =>
    f.work_ids.includes(item.id),
  );
  const testProblem = featureReviewHold(linked, work, attempt, version);
  const blocked =
    busy ||
    running ||
    !!data?.conflicts?.length ||
    blockers > 0 ||
    !discussion.query.isSuccess ||
    discussion.post.isPending ||
    !!testProblem ||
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
  const canIntegrate = approved && controls && item.state === "awaiting_review";
  const canApprove =
    reviewable && !approved && !!finishAttempt && finishAttempt === attempt;
  const decision =
    tree && !!data && !status.isError && (canApprove || canIntegrate);
  const { split, wrap } = useFileSettings();
  const [sidebar, setSidebar] = useState(true);
  const [finish, setFinish] = useState(false);
  const [menu, setMenu] = useState(false);
  const [active, setActive] = useState("");
  const feed = useRef<HTMLElement>(null);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setFolds({});
    setFinish(false);
    setActive("");
    setMessage("");
  }, [version, attempt, approved]);

  const compose = useCallback((value?: Target) => {
    setTarget(value);
    if (value) setPane("discussion");
  }, []);
  const showDiscussion = pane === "discussion";
  const count = files.length;
  const toggleDiscussion = () =>
    setPane(showDiscussion ? "diff" : "discussion");
  const openBlockers = () => {
    setFinish(false);
    setResolved(false);
    setPane("discussion");
  };
  const header = running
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
  const askTeam =
    attempt && version
      ? (question: string) => compose({ question, attempt, version })
      : undefined;
  return (
    <section
      aria-label="Worktree review"
      className="review-desk"
      data-pane={pane}
      data-tree={tree}
      data-sidebar={sidebar}
    >
      <header className="review-toolbar">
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
          <h3>
            {tree && count
              ? count + (count === 1 ? " file changed" : " files changed")
              : header}
          </h3>
          {tree && !!count && (
            <div className="review-progress">
              <progress
                aria-label="Files viewed"
                value={checked.length}
                max={count}
              />
              <span>
                {checked.length} of {count} viewed
              </span>
            </div>
          )}
        </div>
        <div className="review-row review-people">
          {tree && !!count && (
            <>
              <LayoutControl />
              <WrapControl className="review-wrap" />
            </>
          )}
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
          <TooltipButton
            variant="ghost"
            size="icon-sm"

            aria-label="Review options"
            onClick={() => setMenu(true)}
          >
            <Ellipsis />
          </TooltipButton>
        </div>
      </header>
      <FeatureReview projectId={project.id} workId={item.id} />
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
        (linked?.freshness || linked?.stage === "accepted") && (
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
                  ? "Ready to integrate into local Main."
                  : "Waiting for " +
                    memberName(roster, item.controller_id) +
                    " to integrate.")
              : reviewerLeft
                ? "The reviewer left the project. A current member must approve this revision."
                : "The candidate or Main changed after approval. Review and approve the new version."}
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
      <div className="review-mobile" role="group" aria-label="Review panels">
        {tree && (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={pane === "files"}
            onClick={() => setPane("files")}
          >
            <Files /> Files {count}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={pane === "diff"}
          onClick={() => setPane("diff")}
        >
          <FileCode2 />
          {tree ? "Diff" : "Files"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={showDiscussion}
          onClick={toggleDiscussion}
        >
          <MessagesSquare />
          Discussion {discussionCount}
        </Button>
      </div>
      <div className="review-body">
        {tree && (
          <aside className="review-file-rail" aria-label="Changed files">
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
                  onCheckedChange={(checked) => setUnreadOnly(checked === true)}
                />
                Unviewed files only ({count - checked.length})
              </label>
            )}
            <div className="review-file-list">
              {groupFiles(filtered).map(([dir, entries]) => {
                const rows = entries.map(({ path, status: code }) => {
                  const notes = byPath.get(path)?.length;
                  const Icon = checked.includes(path)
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
                      title={path}
                      data-viewed={checked.includes(path)}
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
                <p className="p-4 text-muted-foreground">No matching files</p>
              )}
            </div>
            {!!count && (
              <div className="review-row review-rail-info">
                <GitBranch />
                <span>{header}</span>
              </div>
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
          {tree && data && !status.isError && (
            <>
              <RepositoryResults data={data} />
              {approval && (
                <details className="review-receipt">
                  <summary>
                    {approval.integrated_at
                      ? "Integrated locally"
                      : "Approval record"}{" "}
                    · {approval.version.slice(0, 8)}
                  </summary>
                  <p>
                    {memberName(roster, approval.reviewer)} approved this
                    version on {new Date(approval.at).toLocaleString()}.
                  </p>
                  {approval.note && <p>{approval.note}</p>}
                  {approval.integrated_at && (
                    <p>
                      {memberName(roster, approval.integrated_by)} integrated
                      into local Main on{" "}
                      {new Date(approval.integrated_at).toLocaleString()}.
                      Deployment is separate.
                    </p>
                  )}
                </details>
              )}
              {(!!count || item.state === "awaiting_review") && (
                <ReviewBrief
                  request={requestText}
                  handoff={handoff}
                  onAsk={askTeam}
                  files={files}
                  viewed={checked}
                  onJump={jump}
                />
              )}
            </>
          )}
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
              {files.map((file) => {
                const { path } = file;
                const viewed = checked.includes(path);
                const collapsed = Object.hasOwn(folds, path)
                  ? folds[path]
                  : viewed;
                return (
                  <ReviewFile
                    key={data.version + path}
                    file={file}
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
                    discussion={discussion}
                    threads={showDiscussion ? [] : (byPath.get(path) ?? [])}
                    roster={roster}
                    compose={compose}
                  />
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
        </section>
        <ReviewDiscussion
          discussion={discussion}
          target={target}
          setTarget={setTarget}
          onJump={jump}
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
      {menu && (
        <Modal title="Review options" onClose={() => setMenu(false)}>
          <div
            className="review-menu"
            onClick={(event) => {
              if ((event.target as Element).closest("button")) setMenu(false);
            }}
          >
            <Button variant="ghost" onClick={onSettings}>
              <UserRound />
              Reviewer · {reviewer}
            </Button>
            {taskActions}
          </div>
        </Modal>
      )}
      {finish && canFinish && (
        <Modal
          title={canIntegrate ? "Integrate into local Main" : "Finish review"}
          onClose={() => setFinish(false)}
          closeDisabled={change.isPending}
        >
          <div className="review-decision">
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
            {testProblem && (
              <div role="status">
                {testProblem}
                <FeatureReview projectId={project.id} workId={item.id} />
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
            {tree && data && (
              <>
                <p>
                  Candidate <code>{data.version.slice(0, 8)}</code>
                </p>
                {!blocked && (
                  <p>
                    {canIntegrate
                      ? pendingChanges
                        ? "Commit pending files and merge the approved changes into local Main. This completes the task without deploying."
                        : "No files need merging. Confirm the approved revision to complete the task."
                      : approved
                        ? "Approved. The controller can now integrate this version."
                        : "Approval records your decision. The controller integrates this version separately."}
                  </p>
                )}
                {decision && !canIntegrate && (
                  <label>
                    What did you verify? (optional)
                    <Input
                      value={message}
                      maxLength={500}
                      disabled={busy}
                      placeholder="Record the behavior you observed"
                      onChange={(e) => setMessage(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
            {(!!count || !!attempt) && (
              <div className="review-row">
                {!!count && (
                  <>
                    <CheckCheck />
                    {checked.length} of {count} viewed
                  </>
                )}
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
                        ? "Merge into local Main"
                        : "Complete task"
                    : change.isPending
                      ? "Approving…"
                      : "Approve revision"}
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
