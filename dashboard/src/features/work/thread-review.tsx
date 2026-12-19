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
import { reviewSuggestions, type Thread } from "./review-context";
import { ReviewBrief } from "./review-brief";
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
        <button
          className="review-file-toggle"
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
        </button>
        <span className="review-kind" data-status={status}>
          {statuses[status] ?? status}
        </span>
        <div ref={setHost} className="review-tools" />
        {code && !collapsed && (
          <Button
            size="icon-xs"
            variant="ghost"
            title="Open full file"
            aria-label={"Open full file " + path}
            onClick={() => setInspect(true)}
          >
            <FileText />
          </Button>
        )}
        {attempt && !code && !collapsed && (
          <Button
            size="icon-xs"
            variant="ghost"
            title="Comment on file"
            aria-label="Comment on file"
            onClick={() => comment()}
          >
            <MessageSquare />
          </Button>
        )}
        <label className="review-viewed">
          <input
            type="checkbox"
            aria-label={"Viewed " + path}
            checked={viewed}
            onChange={onView}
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
  onFiles: () => void;
  onSettings: () => void;
  requestText: string;
  handoff: string;
  onDraft?: (question: string) => void;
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
  onFiles,
  onSettings,
  requestText,
  handoff,
  onDraft,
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
  const [pane, setPane] = useState<"files" | "diff" | "discussion">("diff");
  const [target, setTarget] = useState<Target>();
  const discussion = useDiscussion(item);
  const tree = item.file_space === "worktree";
  const data = tree ? status.data : undefined;
  const files = data?.files ?? [];
  const version = data?.version;
  const checked = viewed && viewed.version === version ? viewed.paths : [];
  const attempt = item.latest_attempt_id;
  const open = discussion.threads.filter((t) => !t.resolved_by);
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
    setFileReview(work, {
      version,
      paths: checked.includes(path)
        ? checked.filter((p) => p !== path)
        : [...checked, path],
    });
  };
  const filtered = files.filter((f) =>
    f.path.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const reviewer = memberName(roster, item.reviewer_id);
  const change = useMutation({
    mutationFn: async (action: "merge-all" | "approve") => {
      if (!data) throw new Error("Refresh the review before continuing.");
      await request(url, {
        review: {
          action,
          attempt: action === "approve" ? finishAttempt : undefined,
          version: data.version,
          message: message.trim() || undefined,
        },
      });
    },
    onError: () => {
      void status.refetch();
    },
    onMutate: () => setNotice(""),
    onSuccess: async (_, action) => {
      setFinish(false);
      setSelection(undefined);
      setMessage("");
      setNotice(
        action === "approve"
          ? "Approved and completed the task."
          : "Merged into Main checkout.",
      );
      await Promise.all([
        ...(action === "approve"
          ? [
              client.invalidateQueries({ queryKey: workKeys.list(project.id) }),
              client.invalidateQueries({ queryKey: boardKey(project.id) }),
            ]
          : []),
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
  const busy = change.isPending || status.isFetching;

  const actionBusy = tree && busy;
  const blocked =
    busy ||
    running ||
    !!data?.conflicts?.length ||
    (!controls && pendingChanges);
  const decision =
    tree &&
    data &&
    !status.isError &&
    (finishAttempt || (pendingChanges && controls));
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
  }, [version]);

  const compose = useCallback((value?: Target) => {
    setTarget(value);
    if (value) setPane("discussion");
  }, []);
  const showDiscussion = pane === "discussion";
  const count = files.length;
  const toggleDiscussion = () =>
    setPane(showDiscussion ? "diff" : "discussion");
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
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Toggle file tree"
              title="Toggle file tree"
              className="review-tree-toggle"
              aria-pressed={sidebar}
              onClick={() => setSidebar(!sidebar)}
            >
              <PanelLeft />
            </Button>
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
          <Button
            variant="ghost"
            size="icon-sm"
            title="Refresh review"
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
            }}
          >
            <RefreshCw className={actionBusy ? "animate-spin" : ""} />
          </Button>
          <Button
            className="review-show-discussion"
            size="sm"
            variant="outline"
            aria-pressed={showDiscussion}
            onClick={toggleDiscussion}
          >
            <MessagesSquare />
            Discussion <span className="review-total">{open.length}</span>
          </Button>
          {canFinish && (
            <Button
              className="review-finish"
              size="sm"
              onClick={() => setFinish(true)}
            >
              Finish review
              <ChevronDown />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            title="Review options"
            aria-label="Review options"
            onClick={() => setMenu(true)}
          >
            <Ellipsis />
          </Button>
        </div>
      </header>
      {notice && (
        <p className="review-notice" role="status">
          {notice}
        </p>
      )}
      {latest?.review_feedback && !showDiscussion && (
        <button className="review-warning" onClick={toggleDiscussion}>
          Changes requested · Read feedback
        </button>
      )}
      {discussion.query.isError && !showDiscussion && (
        <button className="review-warning" onClick={toggleDiscussion}>
          Could not load discussions. Show details
        </button>
      )}
      {!!data?.conflicts?.length && (
        <div className="review-warning" role="status">
          <strong>Merge conflicts</strong> Resolve these paths and refresh the
          review. {data.conflicts.join(", ")}
        </div>
      )}
      <div className="review-mobile" role="group" aria-label="Review panels">
        {tree && (
          <button
            aria-pressed={pane === "files"}
            onClick={() => setPane("files")}
          >
            <Files /> Files {count}
          </button>
        )}
        <button aria-pressed={pane === "diff"} onClick={() => setPane("diff")}>
          <FileCode2 />
          {tree ? "Diff" : "Files"}
        </button>
        <button aria-pressed={showDiscussion} onClick={toggleDiscussion}>
          <MessagesSquare />
          Discussion {open.length}
        </button>
      </div>
      <div className="review-body">
        {tree && (
          <aside className="review-file-rail" aria-label="Changed files">
            <div className="review-search">
              <Search />
              <input
                aria-label="Filter changed files"
                placeholder="Filter files…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {filter && (
                <button
                  aria-label="Clear file filter"
                  onClick={() => setFilter("")}
                >
                  <X />
                </button>
              )}
            </div>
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
                    <button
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
                    </button>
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
              <ReviewBrief
                request={requestText}
                handoff={handoff}
                onDraft={onDraft}
                files={files}
                viewed={checked}
                onJump={jump}
              />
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
          roster={roster}
          version={version}
          attempt={attempt}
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
          title="Finish review"
          onClose={() => setFinish(false)}
          closeDisabled={change.isPending}
        >
          <div className="review-decision">
            {discussion.query.error && (
              <ErrorNotice error={discussion.query.error} />
            )}
            {pendingChanges && (
              <p>
                {controls
                  ? finishAttempt
                    ? "Approval saves these changes and merges them into Main."
                    : "Merge the changes from this thread into Main."
                  : "The controller must merge changes before approval."}
              </p>
            )}
            {!!count && (
              <div className="review-row">
                <CheckCheck />
                {checked.length} of {count} viewed <MessagesSquare />
                {open.length} open{" "}
                {open.length === 1 ? "discussion" : "discussions"}
              </div>
            )}
            {decision && data?.uncommitted && controls && (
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
                    change.mutate(finishAttempt ? "approve" : "merge-all")
                  }
                >
                  {pendingChanges ? <GitMerge /> : <Check />}
                  {finishAttempt
                    ? change.isPending
                      ? "Approving…"
                      : "Approve and complete task"
                    : change.isPending
                      ? "Merging…"
                      : "Merge changes into Main"}
                </Button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
