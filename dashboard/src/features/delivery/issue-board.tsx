import { BuildLink } from "@/features/build/space-navigation";
import { usePersonalWork } from "@/features/work/personal-work";
import { FeatureBoard } from "./feature-board";
import { FeatureDetail } from "./feature-detail";
import { useFeatures } from "./feature-api";
import {
  currentApproval,
  linkedTasks,
  needsNewCandidate,
  reviewAction,
  reviewActivity,
  reviewRoute,
  updatedAgo,
} from "./feature-queue";
import { PanelResize } from "@/features/work/panel-resize";
import { memberOptions } from "@/features/work/responsibility";
import { capabilityOptions } from "./capabilities";
import { useState, useEffect, useRef } from "react";
import { Link, useSearch, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArrowLeft,
  Import,
  AlertTriangle,
  Search,
  Plus,
  Play,
  Loader2,
  GitBranch,
  RefreshCw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableHeader } from "@/components/ui/table";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Sheet,
  SheetContent,
  SheetClose,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { AgentOptions, useAgentTarget } from "@/features/work/project-agent";
import { workspaceOptions } from "@/features/workspaces/api";
import { WorkspaceForm } from "@/features/workspaces/workspace-form";
import {
  ErrorNotice,
  QueryErrorNotice,
  Modal,
  Form,
} from "@/shared/components";
import { request } from "@/shared/http";
import { label } from "@/shared/format";
import type { Project } from "@/shared/types";
import { workKeys, type AgentModel } from "@/features/work/api";
import { startsInWorkspace } from "@/features/work/profiles";
import { boardApi, boardKey, boardOptions, type BoardCard } from "./board-api";
import {
  activityTone,
  blocksStart,
  needsAttention,
  pendingDependencies,
  taskIsForMember,
  inTaskScope,
  assigneeKey,
} from "./team-state";
import { WorkTitle, taskReference, PriorityPill } from "./task-controls";
import {
  TaskDetails,
  TaskIdentity,
  type TaskChange,
  type TaskEntry,
} from "./task-details";
import { NewIssue } from "./new-issue";
import { IssueImport } from "./issue-import";

export function IssueBoard({ project }: { project: Project }) {
  return <Board key={project.id} project={project} />;
}
function Board({ project }: { project: Project }) {
  const client = useQueryClient(),
    navigate = useNavigate(),
    route = useSearch({ strict: false });
  const board = useQuery(boardOptions(project.id)),
    capabilities = useQuery(capabilityOptions(project.id));
  const featureQuery = useFeatures(project.id);
  const features = featureQuery.data?.items || [];
  const showFeatures =
    features.length > 0 && route.view !== "tasks" && !route.work;
  const { overview } = usePersonalWork();
  const cards = board.data?.items || [];
  const firstFeature =
    featureQuery.isSuccess &&
    board.isSuccess &&
    !cards.length &&
    !features.length;
  const roster = useQuery(memberOptions(project.id));
  const members = roster.data?.items || [];
  const me = members.find((member) => member.user_id === roster.data?.user_id);
  const assigneeLabel = (card: BoardCard) =>
    card.owner &&
    me &&
    (card.owner_id === me.user_id ||
      assigneeKey(card) === me.email.toLowerCase())
      ? "You"
      : card.owner || "Unassigned";
  const memberLabel = (id: string) =>
    id === me?.user_id
      ? "You"
      : members.find((member) => member.user_id === id)?.email;
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const requiresReadyDependencies = (card: BoardCard) =>
    blocksStart(card, cardsById);
  const canStartTask = (card: BoardCard) =>
    capabilities.data?.can_start === true &&
    !requiresReadyDependencies(card) &&
    (!card.work.controller_id ||
      capabilities.data?.can_import === true ||
      roster.data?.user_id === card.work.controller_id);
  const startReason = (card: BoardCard) =>
    requiresReadyDependencies(card)
      ? "Waiting for a required decision. Check the task dependencies."
      : capabilities.data?.can_start && !canStartTask(card)
        ? `Ask ${memberLabel(card.work.controller_id || "") || "the current controller"} to transfer agent control before you start this task.`
        : capabilities.data?.start_reason;
  const [search, setSearch] = useState(overview.current?.search ?? ""),
    [owner, setOwner] = useState(overview.current?.owner ?? ""),
    [scope, setScope] = useState(overview.current?.scope ?? "open"),
    [flagged, setFlagged] = useState(overview.current?.flagged ?? false),
    [archived, setArchived] = useState(overview.current?.archived ?? false),
    [creating, setCreating] = useState(false),
    [importing, setImporting] = useState(false),
    [taskEntry, setTaskEntry] = useState<TaskEntry>("details"),
    [selected, setSelected] = useState(route.work || "");
  const [sort, setSort] = useState(overview.current?.sort ?? "priority");
  useEffect(() => {
    overview.current = { search, owner, scope, flagged, archived, sort };
  }, [overview, search, owner, scope, flagged, archived, sort]);
  const openFeature = (id?: string) =>
    void navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project.id, section: "team" },
      search: { feature: id },
      replace: true,
    });
  const openTasks = () =>
    void navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project.id, section: "team" },
      search: { view: "tasks" },
    });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterCount =
    Number(!!owner) + Number(flagged) + Number(sort !== "priority");
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    setSelected(route.work || "");
  }, [route.work]);
  const select = (id: string, entry: TaskEntry = "details") => {
    setTaskEntry(entry);
    setSelected(id);
    void navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project.id, section: "team" },
      search: {
        work: id || undefined,
        view: route.view === "tasks" ? "tasks" : undefined,
      },
      replace: true,
    });
  };
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: boardKey(project.id) }),
      client.invalidateQueries({ queryKey: workKeys.list(project.id) }),
    ]);
  const change = useMutation({
    mutationFn: ({ card, edit }: { card: BoardCard; edit: TaskChange }) =>
      boardApi.save(
        { ...card, revision: edit.revision ?? card.revision },
        edit.stage || card.stage,
        edit.title,
        edit.description,
        {
          ...(edit.owner_id !== undefined ? { owner_id: edit.owner_id } : {}),
          ...(edit.priority ? { priority: edit.priority } : {}),
          ...(edit.require_dependencies !== undefined
            ? { require_dependencies: edit.require_dependencies }
            : {}),
          ...(edit.dependencies ? { dependencies: edit.dependencies } : {}),
          ...(edit.dependency_modes
            ? { dependency_modes: edit.dependency_modes }
            : {}),
        },
      ),
    onSettled: refresh,
  });
  const sync = useMutation({
    mutationFn: ({
      card,
      direction,
      discard,
    }: {
      card: BoardCard;
      direction: "pull" | "push";
      discard?: boolean;
    }) => boardApi.sync(card, direction, discard),
    onSettled: refresh,
  });
  const [startingCard, setStartingCard] = useState<BoardCard>();
  const [creatingWorker, setCreatingWorker] = useState(false);
  const start = useMutation({
    mutationFn: ({
      card,
      workspace,
      selection,
    }: {
      card: BoardCard;
      workspace: string;
      selection?: AgentModel;
    }) =>
      request(`/board/${encodeURIComponent(card.id)}/start`, {
        project_id: project.id,
        revision: card.revision,
        workspace_id: workspace,
        selection,
      }),
    onSuccess: async (_, { card }) => {
      setStartingCard(undefined);
      await refresh();
      await navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project.id, section: "work" },
        search: {
          work: card.id,
          view: startsInWorkspace(card.work.kind) ? "workspace" : undefined,
        },
      });
    },
    onError: refresh,
  });
  const startWork = (card: BoardCard) => {
    start.reset();
    setStartingCard(card);
  };
  const current = cards.find((c) => c.id === selected);
  const scopes = ["open", "active", "planned", "completed"];
  if (me?.user_id) scopes.splice(1, 0, "for-me");
  const byTask = new Map(
    features.flatMap((f) => f.work_ids.map((id) => [id, f] as const)),
  );
  const withheldReviews = new Set(
    features
      .filter(
        (f) =>
          (f.stage !== "accepted" && f.stage !== "testing") ||
          needsNewCandidate(f, linkedTasks(f, cardsById)),
      )
      .flatMap((f) => f.work_ids),
  );
  const matchesScope = (card: BoardCard, value: string) =>
    value === "for-me"
      ? taskIsForMember(
          card,
          me?.user_id || "",
          me?.email || "",
          !withheldReviews.has(card.id) &&
            !currentApproval(card, byTask.get(card.id)),
        )
      : inTaskScope(card, value);
  const priorityRank = (c: BoardCard) =>
    ({ high: 0, normal: 1, low: 2 })[c.priority || "normal"] ?? 1;
  const matches = cards.filter(
    (c) =>
      (archived ? c.stage === "archived" : c.stage !== "archived") &&
      (!owner || assigneeKey(c) === owner) &&
      (!flagged ||
        needsAttention(c, pendingDependencies(c, cardsById).length)) &&
      `${c.title || ""} ${taskReference(c)} ${c.id} ${c.owner || "unassigned"} ${c.source?.repository || ""} ${c.source?.number || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const visible = matches
    .filter((c) => archived || matchesScope(c, scope))
    .sort((a, b) =>
      sort === "priority"
        ? priorityRank(a) - priorityRank(b) || (a.number || 0) - (b.number || 0)
        : b.work.updated_at.localeCompare(a.work.updated_at),
    );
  const taskLink = (card: BoardCard) => (
    <Link
      className="task-reference-link"
      to="/projects/$projectId/$section"
      params={{ projectId: project.id, section: "team" }}
      search={{
        work: card.id,
        view: route.view === "tasks" ? "tasks" : undefined,
      }}
    >
      {taskReference(card)}
    </Link>
  );
  const error = change.error || sync.error || start.error;
  const busy = change.isPending || sync.isPending || start.isPending;
  const boardHeader = (
    <>
      <header className="page-title">
        <div className="overview-heading">
          <h1>Overview</h1>
          {!!features.length && (
            <nav className="overview-views" aria-label="Overview views">
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={showFeatures}
                onClick={() => openFeature()}
              >
                Features <span>{features.length}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={!showFeatures}
                onClick={openTasks}
              >
                Tasks <span>{cards.length}</span>
              </Button>
            </nav>
          )}
        </div>
        <div className="overview-header-actions">
          {!showFeatures && (
            <div className="overview-tools">
              <TooltipButton
                variant="ghost"
                size="icon"
                aria-label="Activity"
                tooltip="Project activity"
                disabled={!cards.some((card) => card.stage !== "archived")}
                onClick={() => {
                  const first =
                    visible.find((card) => card.stage !== "archived") ||
                    cards.find((card) => card.stage !== "archived");
                  if (first) select(first.id, "project");
                }}
              >
                <GitBranch aria-hidden />
              </TooltipButton>
              <TooltipButton
                size="icon"
                variant={archived ? "secondary" : "ghost"}
                aria-label={archived ? "Back to overview" : "Archive"}
                tooltip={archived ? "Back to overview" : "Archived tasks"}
                onClick={() => setArchived(!archived)}
              >
                {archived ? <ArrowLeft aria-hidden /> : <Archive aria-hidden />}
              </TooltipButton>
              <TooltipButton
                size="icon"
                variant={importing ? "secondary" : "ghost"}
                aria-label="Import"
                tooltip="Import repository issues"
                aria-expanded={importing}
                onClick={() => setImporting(!importing)}
              >
                <Import aria-hidden />
              </TooltipButton>
            </div>
          )}
          <div className="overview-create">
            {!showFeatures && (
              <Button variant="outline" onClick={() => setCreating(true)}>
                <Plus size={16} />
                Create task
              </Button>
            )}
            {(showFeatures || !features.length) && (
              <Button variant="outline" onClick={() => openFeature("new")}>
                <Plus size={16} />
                New feature
              </Button>
            )}
            <BuildLink project={project.id} />
          </div>
        </div>
      </header>
      <QueryErrorNotice
        query={featureQuery}
        message={
          featureQuery.dataUpdatedAt
            ? "Unable to refresh features. Showing the last available results."
            : "Unable to load features. You can still open tasks."
        }
      />
      <QueryErrorNotice query={board} />
      {route.feature && (
        <FeatureDetail
          key={route.feature}
          project={project}
          featureId={route.feature}
          cards={cards}
          onClose={() => openFeature()}
          onTask={(id) => select(id)}
        />
      )}
    </>
  );
  if (showFeatures)
    return (
      <div className="issue-board-page overview-page">
        {boardHeader}
        <FeatureBoard
          project={project}
          features={features}
          cards={cardsById}
          memberLabel={memberLabel}
          me={me?.user_id}
          myEmail={me?.email}
          openFeature={openFeature}
          openTask={select}
        />
      </div>
    );
  return (
    <div className="issue-board-page overview-page">
      {boardHeader}
      <div className="overview-toolbar">
        <div className="board-search">
          <Search size={16} />
          <Input
            aria-label="Find work"
            className="h-8 shadow-none"
            placeholder="Search tasks, # or assignee…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button
          className="hidden max-sm:inline-flex"
          variant="outline"
          aria-expanded={filtersOpen}
          aria-controls="overview-filters"
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          <SlidersHorizontal /> Filters
          {filterCount > 0 && ` (${filterCount})`}
        </Button>
        <div
          id="overview-filters"
          className="overview-filters"
          data-open={filtersOpen}
        >
          <NativeSelect
            size="sm"
            aria-label="Filter by owner"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            <option value="">All assignees</option>
            <option value="unassigned">Unassigned</option>
            {[
              ...new Map(
                cards
                  .filter((c) => c.owner)
                  .map((c) => [assigneeKey(c), c.owner!]),
              ).entries(),
            ].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
          <Button
            variant={flagged ? "secondary" : "ghost"}
            aria-pressed={flagged}
            onClick={() => setFlagged(!flagged)}
          >
            <AlertTriangle size={14} />
            Needs attention
          </Button>
          <div className="overview-sort">
            <SlidersHorizontal size={14} />
            <NativeSelect
              size="sm"
              aria-label="Sort tasks"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option value="priority">Priority first</option>
              <option value="updated">Recently updated</option>
            </NativeSelect>
          </div>
        </div>
      </div>
      {importing && (
        <IssueImport project={project.id} onClose={() => setImporting(false)} />
      )}
      {creating && (
        <NewIssue
          project={project.id}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setArchived(false);
            setSearch("");
            setFlagged(false);
            select(id);
          }}
        />
      )}
      {error && !current && <ErrorNotice error={error} />}
      {capabilities.isError && (
        <div className="overview-action-notice" role="status">
          <AlertTriangle size={16} />
          <div>
            <strong>Task actions are temporarily unavailable</strong>
            <p>
              Your tasks are still available to view and edit. Retry to check
              whether you can start work.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={capabilities.isFetching}
            onClick={() => void capabilities.refetch()}
          >
            <RefreshCw size={14} />
            {capabilities.isFetching ? "Checking…" : "Retry access check"}
          </Button>
        </div>
      )}
      {capabilities.data && !capabilities.data.can_start && (
        <div className="overview-action-notice" role="status">
          <AlertTriangle size={16} />
          <div>
            <strong>Agent execution needs setup</strong>
            <p>
              {capabilities.data.start_reason} You can still plan and assign
              tasks.
            </p>
          </div>
        </div>
      )}
      {board.isPending ? (
        <p role="status">Loading tasks…</p>
      ) : (
        <>
          <div className="overview-scope-bar">
            {archived ? (
              <h2>Archived tasks</h2>
            ) : (
              <nav className="team-scopes" aria-label="Work scope">
                {scopes.map((value) => (
                  <Button
                    key={value}
                    variant="ghost"
                    aria-pressed={scope === value}
                    onClick={() => setScope(value)}
                  >
                    {value === "for-me" ? "For me" : label(value)}
                    <span className="scope-count">
                      {
                        cards.filter(
                          (c) =>
                            c.stage !== "archived" && matchesScope(c, value),
                        ).length
                      }
                    </span>
                  </Button>
                ))}
              </nav>
            )}
            <span className="board-item-count">
              {visible.length} {visible.length === 1 ? "task" : "tasks"}
            </span>
          </div>
          <div className="dashboard-panel">
            <Table
              className="team-table"
              containerProps={{ className: "team-table-scroll" }}
            >
              <TableHeader>
                <tr>
                  <th>Task ID</th>
                  <th>Task</th>
                  <th>Priority</th>
                  <th>Assignee</th>
                  <th>Activity</th>
                  <th>Actions</th>
                </tr>
              </TableHeader>
              <TableBody>
                {visible.map((card) => {
                  const feature = byTask.get(card.id);
                  const activity = reviewActivity(card, feature);
                  const pending = pendingDependencies(card, cardsById).length;
                  const firstRun =
                    !card.work.latest_attempt_id &&
                    ["planned", "draft", "in_progress"].includes(
                      card.work.state,
                    ) &&
                    card.stage !== "archived";
                  return (
                    <tr
                      key={card.id}
                      className="task-clickable-row"
                      data-priority={card.priority || "normal"}
                      onClick={(event) => {
                        if (
                          (event.target as HTMLElement).closest(
                            "a, button, input, select",
                          ) ||
                          window.getSelection()?.toString()
                        )
                          return;
                        event.currentTarget
                          .querySelector<HTMLButtonElement>(".team-work-title")
                          ?.focus();
                        select(card.id);
                      }}
                    >
                      <td className="task-id-cell">{taskLink(card)}</td>
                      <td className="task-title-cell">
                        <div className="task-row-title">
                          <WorkTitle onClick={() => select(card.id)}>
                            {card.title || "Untitled task"}
                          </WorkTitle>
                        </div>
                        <small>
                          Updated {updatedAgo(card.work.updated_at)}
                          {card.source
                            ? ` · ${card.source.repository} #${card.source.number}`
                            : ""}
                        </small>
                      </td>
                      <td data-label="Priority">
                        <PriorityPill priority={card.priority} />
                      </td>
                      <td data-label="Assignee">
                        <span
                          className={`task-assignee ${card.owner ? "" : "is-unassigned"}`}
                        >
                          <span className="task-avatar" aria-hidden="true">
                            {card.owner
                              ? card.owner.slice(0, 1).toUpperCase()
                              : "—"}
                          </span>
                          <span title={card.owner || undefined}>
                            {assigneeLabel(card)}
                          </span>
                        </span>
                      </td>
                      <td data-label="Activity">
                        <Button
                          variant="ghost"
                          size="xs"
                          className={`task-pill activity-trigger activity-${activityTone(card)}${pending > 0 ? " has-dependency-warning" : ""}`}
                          aria-label={`${activity}${pending > 0 ? ", dependency warning" : ""}. View activity for ${card.title || taskReference(card)}`}
                          aria-haspopup="dialog"
                          onClick={() => select(card.id, "activity")}
                        >
                          <i />
                          {activity}
                          {pending > 0 && (
                            <AlertTriangle size={13} aria-hidden="true" />
                          )}
                        </Button>
                      </td>
                      <td className="task-row-actions">
                        <div className="task-action-group">
                          {firstRun ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy || !canStartTask(card)}
                              title={
                                canStartTask(card)
                                  ? undefined
                                  : startReason(card)
                              }
                              onClick={() => startWork(card)}
                            >
                              {start.isPending &&
                              start.variables?.card.id === card.id ? (
                                <Loader2
                                  size={14}
                                  className="loading-spinner"
                                />
                              ) : (
                                <Play size={14} />
                              )}
                              {start.isPending &&
                              start.variables?.card.id === card.id
                                ? "Starting…"
                                : "Start work"}
                            </Button>
                          ) : card.work.latest_attempt_id ? (
                            <Button asChild size="sm" variant="outline">
                              <Link
                                to="/projects/$projectId/$section"
                                params={{
                                  projectId: project.id,
                                  section: "work",
                                }}
                                search={reviewRoute(card)}
                              >
                                {reviewAction(card, me?.user_id, feature)}
                              </Link>
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </TableBody>
            </Table>
            {!board.isError && !visible.length && (
              <div className="overview-empty">
                <h2 className="mb-3">
                  {firstFeature
                    ? "What should someone be able to do?"
                    : search || owner || flagged
                      ? "No tasks match these filters"
                      : archived
                        ? "No archived tasks"
                        : scope === "completed"
                          ? "No completed tasks"
                          : "No tasks in this view"}
                </h2>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (firstFeature) {
                      openFeature("new");
                      return;
                    }
                    if (!cards.length) {
                      setCreating(true);
                      return;
                    }
                    setArchived(false);
                    setSearch("");
                    setOwner("");
                    setFlagged(false);
                    setScope("open");
                  }}
                >
                  {firstFeature
                    ? "Plan a feature"
                    : cards.length
                      ? "Show open tasks"
                      : "Create task"}
                </Button>
              </div>
            )}
          </div>
        </>
      )}
      <Sheet
        open={!!current && !route.feature}
        onOpenChange={(open) => {
          if (!open && !busy) select("");
        }}
      >
        <SheetContent
          data-resizable-panel
          className="task-sheet"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            if (taskEntry !== "details") event.preventDefault();
            returnFocus.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const previous = returnFocus.current;
            if (previous?.isConnected && previous.closest(".overview-page"))
              previous.focus();
            else
              document
                .querySelector<HTMLInputElement>(
                  '.overview-page input[aria-label="Find work"]',
                )
                ?.focus();
          }}
        >
          <SheetHeader>
            <SheetTitle className="sr-only">Task details</SheetTitle>
            {current && <TaskIdentity key={current.id} card={current} />}
            <SheetDescription className="sr-only">
              Description, responsibility, and dependencies.
            </SheetDescription>
            <SheetClose asChild>
              <TooltipButton
                variant="ghost"
                size="icon"
                aria-label="Close"
                disabled={busy}
              >
                <X aria-hidden />
              </TooltipButton>
            </SheetClose>
            <PanelResize panel="description" />
          </SheetHeader>
          {error && (
            <div className="task-panel-error">
              <ErrorNotice error={error} />
            </div>
          )}
          {current && (
            <TaskDetails
              key={current.id}
              card={current}
              cards={cards}
              busy={busy}
              starting={
                start.isPending && start.variables?.card.id === current.id
              }
              canSync={capabilities.data?.can_import === true}
              canStart={canStartTask(current)}
              startReason={startReason(current)}
              entry={taskEntry}
              onOpenTask={(id, projectScope) =>
                select(id, projectScope ? "project" : "activity")
              }
              onStart={() => startWork(current)}
              onSave={(edit) => change.mutateAsync({ card: current, edit })}
              onSync={(direction, discard) =>
                sync.mutate({ card: current, direction, discard })
              }
            />
          )}
        </SheetContent>
      </Sheet>
      {startingCard && !creatingWorker && (
        <StartWorkDialog
          project={project.id}
          card={startingCard}
          onCreateWorker={() => setCreatingWorker(true)}
          pending={start.isPending}
          error={start.error}
          onClose={() => {
            start.reset();
            setStartingCard(undefined);
          }}
          onStart={(workspace, selection) =>
            start.mutate({ card: startingCard, workspace, selection })
          }
        />
      )}
      {creatingWorker && (
        <WorkspaceForm
          project={project}
          onClose={() => setCreatingWorker(false)}
          onCreated={(worker) => {
            setCreatingWorker(false);
            setStartingCard(undefined);
            void client.invalidateQueries({
              queryKey: workspaceOptions(project.id).queryKey,
            });
            void navigate({
              to: "/projects/$projectId/workspaces/$workerId",
              params: { projectId: project.id, workerId: worker.id },
              search: {
                panel: "settings",
                tab: capabilities.data?.requires_agent_selection
                  ? "subscriptions"
                  : undefined,
              },
            });
          }}
        />
      )}
    </div>
  );
}

function StartWorkDialog({
  project,
  card,
  pending,
  error,
  onClose,
  onCreateWorker,
  onStart,
}: {
  project: string;
  card: BoardCard;
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onCreateWorker: () => void;
  onStart: (workspace: string, selection?: AgentModel) => void;
}) {
  const target = useAgentTarget(
    project,
    card.work.workspace_id,
    card.work.automatic_worker,
  );
  return (
    <Modal
      title="Start work"
      onClose={() => {
        if (!pending) onClose();
      }}
      closeDisabled={pending}
      closeOnEscape={!pending}
    >
      <Form
        onSubmit={() => {
          if (target.canSubmit && !pending)
            onStart(target.workspace, target.selection);
        }}
      >
        <AgentOptions target={target} pending={pending}>
          {!card.work.workspace_id &&
            target.workers.isSuccess &&
            !target.worker?.shared && (
              <Button
                type="button"
                variant="outline"
                disabled={pending || target.prepare.isPending}
                onClick={onCreateWorker}
              >
                Create worker
              </Button>
            )}
        </AgentOptions>
        {!!error && <ErrorNotice error={error} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={pending || !target.canSubmit}>
            {pending ? "Starting…" : "Start work"}
          </Button>
        </div>
      </Form>
    </Modal>
  );
}
