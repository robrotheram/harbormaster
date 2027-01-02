import { useCallback, useRef, useState } from "react";
import {
  Link,
  useBlocker,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChevronRight,
  Ellipsis,
  FileArchive,
  Plus,
  Pencil,
  Play,
  Link2,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { APIError } from "@/shared/http";
import { ErrorNotice } from "@/shared/components";
import { date, label } from "@/shared/format";
import type { Project } from "@/shared/types";
import { memberOptions } from "@/features/work/responsibility";
import { useThreadBoard, useThreadTitles } from "@/features/work/thread-titles";
import type { BoardCard } from "./board-api";
import { featureTaskLimit, promotionTasks } from "./feature-promotion";
import { taskReference } from "./task-controls";
import { FeatureConversationButton } from "./feature-conversation";
import { FeatureReviewFocus } from "./feature-review-focus";
import { ReviewSettings } from "./review-settings";
import { useChangeFeature, type Change } from "./feature-change";
import { TestBuild } from "./test-build";
import { LinkedReviews } from "./linked-reviews";
import { useFeatures, featureURL, type Feature } from "./feature-api";
import {
  FeatureEditor,
  useDesignPlan,
  type DesignSource,
} from "./feature-editor";
import {
  allowsDirectReview,
  integratedTask,
  reviewRoute,
  reviewAction,
  featureStatus,
  nextAction,
  needsTester,
  needsNewCandidate,
} from "./feature-queue";
import "./feature-detail.css";

type FeatureProps = {
  project: Project;
  featureId: string;
  cards: BoardCard[];
  onClose: () => void;
  onTask: (id: string) => void;
};
type WorkProps = { projectId: string; workId: string };

function useBriefGuard(featureId?: string) {
  const dirty = useRef(false);
  const [unsaved, setUnsaved] = useState(false);
  const markDirty = useCallback((value: boolean) => {
    dirty.current = value;
    setUnsaved(value);
  }, []);
  const discard = () =>
    !dirty.current || window.confirm("Discard the unsaved feature brief?");
  useBlocker({
    shouldBlockFn: ({ current, next }) =>
      (!featureId ||
        current.pathname !== next.pathname ||
        featureId !==
          ("feature" in next.search ? next.search.feature : undefined)) &&
      !discard(),
    enableBeforeUnload: unsaved,
  });
  return { markDirty, discard };
}

function canAddWork(feature: Feature) {
  return (
    ["draft", "building", "changes_requested"].includes(feature.stage) &&
    feature.work_ids.length < featureTaskLimit
  );
}

export function FeatureReview({ projectId, workId }: WorkProps) {
  const features = useFeatures(projectId);
  const linked = features.data?.items?.find((f) => f.work_ids.includes(workId));
  if (!linked) return null;
  return (
    <Link
      className="feature-review-link"
      to="/projects/$projectId/$section"
      params={{ projectId, section: "team" }}
      search={{ feature: linked.id }}
    >
      <strong>{linked.title}</strong>
      <span>
        {featureStatus(linked)} <ArrowUpRight aria-hidden size={14} />
      </span>
    </Link>
  );
}

export function LinkFeature(props: WorkProps & { controller?: string }) {
  const { projectId, workId } = props;
  const { data } = useFeatures(projectId);
  const [id, setId] = useState("");
  const roster = useQuery(memberOptions(projectId)).data;
  const choices = (data?.items || []).filter(
    (f) => (roster?.can_manage || roster?.user_id === f.owner) && canAddWork(f),
  );
  const feature = choices.find((f) => f.id === id);
  const link = useChangeFeature(projectId, feature);
  if (data?.items?.some((f) => f.work_ids.includes(workId)))
    return <FeatureReview {...props} />;
  if (
    !roster ||
    (props.controller &&
      props.controller !== roster.user_id &&
      !roster.can_manage)
  )
    return null;
  return (
    <div className="feature-actions">
      <Link
        to="/projects/$projectId/$section"
        params={{ projectId, section: "team" }}
        search={{ feature: "new", work: workId }}
        className="feature-review-link"
      >
        Start feature from task
      </Link>
      {choices.length > 0 && (
        <details className="task-link-feature">
          <summary>Link to feature</summary>
          <NativeSelect
            size="sm"
            aria-label="Choose a feature"
            value={id}
            onChange={(e) => setId(e.target.value)}
          >
            <option value="">Choose a feature</option>
            {choices.map((f) => (
              <option value={f.id} key={f.id}>
                {f.title}
              </option>
            ))}
          </NativeSelect>
          <Button
            size="sm"
            variant="outline"
            disabled={!feature || link.isPending}
            onClick={() => link.mutate({ action: "link", work: workId })}
          >
            Link task
          </Button>
          {link.error && <ErrorNotice error={link.error} />}
        </details>
      )}
    </div>
  );
}

type WorkspaceProps = { project: Project; workIds: string[] };

export function WorkspaceFeatureLink({ project, workIds }: WorkspaceProps) {
  // Freeze the set of tasks offered for publishing while the sheet is open.
  // New agents can still start in another tab without silently joining it.
  const [selection, setSelection] = useState<string[]>();
  return (
    <>
      <TooltipButton
        size="icon"
        variant="ghost"
        aria-label="Link to feature"
        onClick={() => setSelection([...new Set(workIds)])}
      >
        <Link2 aria-hidden />
      </TooltipButton>
      {selection && (
        <PromotionSheet
          project={project}
          workIds={selection}
          close={() => setSelection(undefined)}
        />
      )}
    </>
  );
}

function PromotionSheet({
  project,
  workIds,
  close,
}: WorkspaceProps & { close: () => void }) {
  const { board, cards } = useThreadBoard(project.id);
  // These labels are solely for recognising private threads in the picker.
  // Keep them separate from the data used to draft and submit the brief.
  const privateItems = workIds.flatMap((id) => {
    const card = cards.get(id);
    return card && !card.title && card.work?.chat_access === "owner"
      ? [card.work]
      : [];
  });
  const { titles } = useThreadTitles(project.id, privateItems, cards);
  const features = useFeatures(project.id);
  const roster = useQuery(memberOptions(project.id));
  const navigate = useNavigate();
  const { markDirty, discard } = useBriefGuard();
  const [create, setCreate] = useState(false);
  const [work, setWork] = useState("");
  const [featureId, setFeatureId] = useState("");
  const choices =
    features.data?.items.filter(
      (f) =>
        canAddWork(f) &&
        (roster.data?.can_manage || roster.data?.user_id === f.owner),
    ) ?? [];
  const selected = choices.find((f) => f.id === featureId);
  const tasks = promotionTasks(
    project,
    workIds,
    board.data?.items ?? [],
    features.data?.items ?? [],
    roster.data?.user_id || "",
  );
  const eligible = tasks.filter((t) => !t.unavailable);
  const task =
    eligible.find((t) => t.id === work) ??
    (!work && eligible.length === 1 ? eligible[0] : undefined);
  const change = useChangeFeature(
    project.id,
    create ? undefined : selected,
    (feature) => {
      if (!create) {
        close();
        return;
      }
      markDirty(false);
      close();
      void navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project.id, section: "team" },
        search: { feature: feature.id },
      });
    },
  );
  function cancel() {
    if (!change.isPending && discard()) close();
  }
  const error = board.error || features.error || roster.error;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <SheetContent className="feature-detail w-full sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>
            {create ? "Create feature" : "Link to feature"}
          </SheetTitle>
          <SheetDescription>
            Your team can see linked tasks. Your workspace name and chats stay
            private.
          </SheetDescription>
        </SheetHeader>
        <div className="feature-scroll">
          {error && <ErrorNotice error={error} />}
          {board.data && features.data && roster.data ? (
            !create ? (
              <div className="feature-section">
                {!eligible.length ? (
                  <p>No unlinked software tasks are available.</p>
                ) : (
                  <>
                    {choices.length > 0 ? (
                      <>
                        <label className="grid gap-2">
                          Feature
                          <NativeSelect
                            value={featureId}
                            disabled={change.isPending}
                            onChange={(e) => setFeatureId(e.target.value)}
                          >
                            <option value="">Choose a feature</option>
                            {choices.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.title}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                        <label className="grid gap-2">
                          Workspace task
                          <NativeSelect
                            value={task?.id || ""}
                            disabled={change.isPending}
                            onChange={(e) => setWork(e.target.value)}
                          >
                            {eligible.length !== 1 && (
                              <option value="">Choose a task</option>
                            )}
                            {eligible.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.reference} · {t.title || titles.get(t.id)}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                        <Button
                          className="justify-self-start"
                          disabled={!selected || !task || change.isPending}
                          onClick={() =>
                            task &&
                            selected &&
                            change.mutate({ action: "link", work: task.id })
                          }
                        >
                          Link task
                        </Button>
                      </>
                    ) : (
                      <p>You have no open features to link.</p>
                    )}
                    <Button
                      variant="link"
                      className="justify-self-start px-0"
                      disabled={change.isPending}
                      onClick={() => {
                        change.reset();
                        setCreate(true);
                      }}
                    >
                      Create a feature from tasks
                    </Button>
                  </>
                )}
              </div>
            ) : (
              <FeatureEditor
                project={project}
                roster={roster.data}
                privateThreadLabels={titles}
                workspace={tasks}
                busy={change.isPending}
                onDirtyChange={markDirty}
                onCancel={cancel}
                onSave={(brief, _revision, work_ids) =>
                  change.mutate({ action: "create", brief, work_ids })
                }
              />
            )
          ) : (
            !error && <p role="status">Loading workspace tasks…</p>
          )}
        </div>
        {change.error && (
          <div className="feature-error">
            <ErrorNotice error={change.error} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function FeatureDetail(props: FeatureProps) {
  const { project, featureId, cards, onClose } = props;
  const query = useFeatures(project.id);
  const client = useQueryClient();
  const route = useSearch({ strict: false });
  const navigate = useNavigate();
  const roster = useQuery(memberOptions(project.id));
  const f = query.data?.items.find((row) => row.id === featureId);
  const create = featureId === "new";
  const sourceTask =
    create && route.work
      ? cards.find((card) => card.id === route.work)
      : undefined;
  const [editing, setEditing] = useState<number>();
  const { markDirty, discard } = useBriefGuard(featureId);
  const [savedRevision, setSavedRevision] = useState(0);
  const [source] = useState(() =>
    route.page === "design"
      ? client.getQueryData<DesignSource>(["feature-design", project.id])
      : undefined,
  );
  const change = useChangeFeature(project.id, f, (saved) => {
    markDirty(false);
    setEditing(undefined);
    setSavedRevision(saved.revision);
    if (create) {
      client.removeQueries({ queryKey: ["feature-design", project.id] });
      void navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project.id, section: "team" },
        search: { feature: saved.id },
        replace: true,
      });
    }
  });
  const me = roster.data?.user_id || "";
  const name = (id: string) =>
    !id || id === "operator"
      ? "Local operator"
      : id === me
        ? "You"
        : roster.data?.items?.find((m) => m.user_id === id)?.email ||
          "Former member";
  const owner = !!roster.data && (me === f?.owner || roster.data.can_manage);
  const linked = cards.filter((c) => f?.work_ids.includes(c.id));
  const action = f && nextAction(f, linked, me);
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !change.isPending) onClose();
      }}
    >
      <SheetContent className="feature-detail w-full sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>
            {create ? "New feature" : f?.title || "Feature"}
          </SheetTitle>
          <SheetDescription className={f && action ? undefined : "sr-only"}>
            {f && action
              ? `Brief ${f.brief} · ${featureStatus(f, linked)} · ${action.label}`
              : "Start with an outcome and a way to check it."}
          </SheetDescription>
        </SheetHeader>
        <div className="feature-scroll">
          {roster.error && <ErrorNotice error={roster.error} />}
          {query.error && <ErrorNotice error={query.error} />}
          {roster.isPending ? (
            <p>Loading project members…</p>
          ) : !create && !f ? (
            <p>
              {query.isPending
                ? "Loading feature…"
                : "This feature is unavailable."}
            </p>
          ) : create || editing !== undefined ? (
            <FeatureEditor
              project={project}
              feature={f}
              roster={roster.data}
              source={source}
              taskTitle={sourceTask?.title || sourceTask?.id}
              busy={change.isPending}
              onDirtyChange={markDirty}
              onRebase={() => change.reset()}
              onCancel={() => {
                if (create) onClose();
                else if (discard()) {
                  markDirty(false);
                  change.reset();
                  setEditing(undefined);
                }
              }}
              onSave={(brief, revision) =>
                change.mutate({
                  action: create ? "create" : "edit",
                  work: create ? route.work : undefined,
                  brief,
                  revision: revision ?? editing,
                })
              }
            />
          ) : (
            f && (
              <FeatureBody
                key={savedRevision}
                {...props}
                feature={f}
                features={query.data?.items || []}
                tasks={linked}
                owner={owner}
                canManage={!!roster.data?.can_manage}
                me={me}
                name={name}
                edit={() => setEditing(f.revision)}
                busy={change.isPending}
                send={change.mutate}
              />
            )
          )}
        </div>
        {change.error && (
          <div className="feature-error">
            <ErrorNotice error={change.error} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

type BodyProps = FeatureProps & {
  feature: Feature;
  features: Feature[];
  tasks: BoardCard[];
  owner: boolean;
  canManage: boolean;
  me: string;
  name: (id: string) => string;
  edit: () => void;
  busy: boolean;
  send: (change: Change) => void;
};
function FeatureBody({
  project,
  feature: f,
  features,
  cards,
  tasks,
  owner,
  canManage,
  me,
  name,
  edit,
  busy,
  send,
  onTask,
}: BodyProps) {
  const members =
    useQuery(memberOptions(project.id)).data?.items?.filter(
      (m) => m.status === "active",
    ) || [];
  const [controller, setController] = useState(me);
  const current = f.snapshot;
  const plan = useDesignPlan(project.id, !!f.design);
  const [form, setForm] = useState<{ action: string; revision: number }>();
  const [note, setNote] = useState(""),
    [environment, setEnvironment] = useState("");
  const canEdit = [
    "draft",
    "building",
    "testing",
    "changes_requested",
    "accepted",
  ].includes(f.stage);
  const tester = me === (f.reviewer || f.owner);
  const needsAssignment = needsTester(f, tasks);
  const moved = needsNewCandidate(f, tasks);
  const integrated =
    tasks.length > 0 &&
    tasks.length === f.work_ids.length &&
    tasks.every((c) => integratedTask(f, c));
  const canTest =
    tasks.some((c) => c.work.state === "awaiting_review") &&
    tasks.length === f.work_ids.length &&
    tasks.every(
      (c) =>
        (c.work.state === "awaiting_review" &&
          c.work.file_space === "worktree") ||
        integratedTask(f, c),
    );
  function open(action: string) {
    setForm({ action, revision: f.revision });
    setNote(
      action === "task" && !tasks.length
        ? f.title
        : action === "ready"
          ? current?.test_plan || ""
          : "",
    );
    setEnvironment(current?.environment || "");
  }
  function submit(action: string) {
    if (!form || !note.trim()) return;
    send({
      action,
      note: note.trim(),
      controller: action === "task" ? controller : undefined,
      revision: form.revision,
      environment: action === "ready" ? environment.trim() : undefined,
    });
  }
  const controls: Record<string, [string, string]> = {
    task: ["What work do you want to start?", "Create task"],
    ready: [
      "How should the tester reproduce the example? Include setup, reset and test commands.",
      "Ready to test",
    ],
    observe: [
      "What did you observe? Include actual results and any missing checks.",
      "Confirm behavior",
    ],
    decision: [
      "What did the team decide, and why? This reopens testing.",
      "Record decision",
    ],
    provider_integration: [
      "Confirm that all linked requests have merged. Include rollout order and rollback steps. Harbormaster will verify the merged trees and complete the linked tasks without changing local branches.",
      "Verify provider merges",
    ],
    integrated: [
      "What was integrated? Include rollout order and rollback steps.",
      "Confirm integration",
    ],
    release: [
      "Where did it ship? Record the deployment and service versions.",
      "Record release",
    ],
    verify: ["What did you observe after release?", "Verify release"],
    reopen: ["What needs further work?", "Reopen feature"],
    abandon: [
      "Why are you stopping? Tasks and files will be retained.",
      "Abandon feature",
    ],
  };
  const [historyOpen, setHistoryOpen] = useState(false);
  const active = form?.action;
  const stale =
    form && (form.revision !== f.revision || (active === "observe" && moved));
  const showActions = !active || stale;
  const feedback = f.history.findLast(
    (e) => e.action === "fail" && e.brief === f.brief,
  );
  const corrections = tasks.filter((t) => t.work.state === "changes_requested");
  const unexpected =
    f.changed_services?.filter((s) => !f.services.includes(s)) || [];
  return (
    <>
      <div className="feature-section">
        <div className="feature-actions feature-example-heading">
          <h3>Acceptance example</h3>
          {owner && canEdit && (
            <TooltipButton
              variant="ghost"
              size="icon"
              aria-label="Edit brief"
              onClick={edit}
            >
              <Pencil aria-hidden />
            </TooltipButton>
          )}
          <FeatureConversationButton
            project={project.id}
            feature={f}
            disabled={busy}
          />
        </div>
        <p className="feature-example">{f.example}</p>
        {f.exclusions && (
          <p>
            <strong>Out of scope</strong> · {f.exclusions}
          </p>
        )}
        <dl className="feature-meta">
          <div>
            <dt>Owner</dt>
            <dd>{name(f.owner)}</dd>
          </div>
          <div>
            <dt>Tester</dt>
            <dd>
              {f.reviewer
                ? name(f.reviewer)
                : f.risk === "local"
                  ? name(f.owner)
                  : "Unassigned"}
            </dd>
          </div>
          <div>
            <dt>Risk</dt>
            <dd>{label(f.risk)}</dd>
          </div>
        </dl>
        {(f.services.length > 0 ||
          f.test_services.length > 0 ||
          f.contracts.length > 0) && (
          <dl className="feature-meta">
            {f.services.length > 0 && (
              <div>
                <dt>Edit</dt>
                <dd>{f.services.join(", ")}</dd>
              </div>
            )}
            {f.test_services.length > 0 && (
              <div>
                <dt>Test only</dt>
                <dd>{f.test_services.join(", ")}</dd>
              </div>
            )}
            {f.contracts.length > 0 && (
              <div>
                <dt>Contracts</dt>
                <dd>{f.contracts.join(", ")}</dd>
              </div>
            )}
          </dl>
        )}
        {!!f.design &&
          plan.data &&
          (plan.data.design_revision || 0) > (f.design_revision || 0) && (
            <p className="feature-alert">
              Design revision {plan.data.design_revision}{" "}
              {plan.data.design ? "is available" : "removed the plan"}. This
              brief still uses revision {f.design_revision}.
              {owner && canEdit ? " Edit the brief to compare versions." : ""}
            </p>
          )}
        {f.design && (
          <details>
            <summary>Design plan · revision {f.design_revision}</summary>
            <p>{f.design}</p>
            <Link
              to="/projects/$projectId/$section"
              params={{ projectId: project.id, section: "design" }}
              search={{ view: "report" }}
            >
              Open current plan
            </Link>
          </details>
        )}
      </div>
      {current &&
        ["testing", "accepted", "changes_requested"].includes(f.stage) &&
        !integrated &&
        !moved && (
          <>
            <Candidate feature={f} snapshot={current} canManage={canManage} />
            <FeatureReviewFocus feature={f} tasks={tasks} />
          </>
        )}
      <ReviewSettings
        feature={f}
        project={project}
        admin={canManage}
        canEdit={canEdit && owner}
        busy={busy}
        send={send}
      />
      <LinkedReviews feature={f} />
      {current?.landed && (
        <section className="feature-section">
          <h3>Verified provider merges</h3>
          {Object.entries(current.landed).map(([name, commit]) => (
            <div className="feature-service" key={name}>
              <span>{name || "Project root"}</span>
              <code title={commit}>{commit.slice(0, 12)}</code>
            </div>
          ))}
        </section>
      )}
      {corrections.length > 0 && canEdit ? (
        <div className="feature-alert" role="status">
          <strong>Changes requested in task review</strong>
          {corrections.map((task) => (
            <p key={task.id}>
              {name(task.work.controller_id || "")} ·{" "}
              <Link
                to="/projects/$projectId/$section"
                params={{ projectId: project.id, section: "work" }}
                search={{ work: task.id, view: "review" }}
              >
                Read feedback on {task.title || task.id}
              </Link>
            </p>
          ))}
          <p>
            The controller can edit the files or draft instructions. Prepare a
            new candidate after the correction.
          </p>
        </div>
      ) : (
        moved && (
          <div className="feature-alert" role="status">
            {f.freshness === "conflict" ? (
              <>
                <strong>Resolve the conflict before testing again</strong>
                <p>
                  Open the affected task in Review. Compare its changes with the
                  target branch, then correct the checkout and prepare a new
                  candidate.
                </p>
                {f.conflicts?.map((path) => (
                  <p key={path}>
                    <code>{path}</code>
                  </p>
                ))}
                {tasks
                  .filter((t) => t.work.state === "awaiting_review")
                  .map((task) => (
                    <p key={task.id}>
                      <Link
                        to="/projects/$projectId/$section"
                        params={{ projectId: project.id, section: "work" }}
                        search={reviewRoute(task)}
                      >
                        Review {task.title || task.id}
                      </Link>{" "}
                      · {name(task.work.controller_id || "")}
                    </p>
                  ))}
              </>
            ) : f.freshness === "unavailable" ? (
              <p>
                We could not verify the candidate. Check the linked checkouts.
                Approval and integration are paused until the check succeeds.
              </p>
            ) : f.main_changes?.length ? (
              <>
                <strong>
                  {f.targets ? "Target changed in " : "Main changed in "}
                  {f.main_changes
                    .map((c) => c.name || "the project root")
                    .join(", ")}
                </strong>
                <p>
                  Prepare a new candidate and replay the test before approving
                  the updated code.
                </p>
              </>
            ) : (
              <p>
                The tasks changed. Finish the work and prepare a new candidate
                before testing again.
              </p>
            )}
            {f.main_changes?.map(({ name, before, after }) => {
              // Attribute a Main revision only when the task recorded its exact
              // resulting head. A shared service alone cannot identify a cause.
              const landed = cards.find(
                ({ work }) =>
                  work.approval?.integrated_at &&
                  work.approval.repositories?.some(
                    (repo) =>
                      repo.name === name &&
                      repo.integrated_head === after &&
                      repo.expected_head !== after,
                  ),
              );
              const source =
                landed &&
                features.find((other) => other.work_ids.includes(landed.id));
              return (
                <p key={name}>
                  {name || "Project root"} ·{" "}
                  <code title={before}>{before.slice(0, 9)}</code>
                  {" → "}
                  <code title={after}>{after.slice(0, 9)}</code>
                  {landed && (
                    <>
                      {" "}
                      ·{" "}
                      <Link
                        to="/projects/$projectId/$section"
                        params={{ projectId: project.id, section: "work" }}
                        search={{ work: landed.id, view: "review" }}
                      >
                        {source?.title || landed.title || landed.id}
                      </Link>
                    </>
                  )}
                </p>
              );
            })}
          </div>
        )
      )}
      {needsAssignment && (
        <p className="feature-alert">
          Choose a tester who is independent of the feature owner and task
          controllers.{" "}
          {owner
            ? "Edit the brief to assign one."
            : `Ask ${name(f.owner)} to assign a tester.`}
        </p>
      )}
      {(f.stage === "changes_requested" || f.stage === "testing") &&
        feedback && (
          <p className="feature-alert">
            {name(feedback.actor)} requested changes · {feedback.note}
          </p>
        )}
      {f.stage === "changes_requested" &&
        f.history.filter((e) => e.action === "fail" && e.brief === f.brief)
          .length >= 2 && (
          <p className="feature-hint">
            This example has failed twice. Reproduce it together or revisit the
            design before another run.
          </p>
        )}
      {current?.brief === f.brief && unexpected.length > 0 && (
        <p className="feature-alert">
          Outside the approved scope · {unexpected.join(", ")}. Revise the brief
          or remove the changes before retesting.
        </p>
      )}
      <div className="feature-section feature-workflow">
        {active && !stale ? (
          <form
            className="feature-edit"
            onSubmit={(e) => {
              e.preventDefault();
              submit(active === "observe" ? "accept" : active);
            }}
          >
            <fieldset disabled={busy}>
              <label>
                {controls[active][0]}
                {active === "task" ? (
                  <Input
                    autoFocus
                    required
                    maxLength={256}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                ) : (
                  <Textarea
                    autoFocus
                    required
                    rows={3}
                    maxLength={8000}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                )}
              </label>
              {active === "task" && members.length > 0 && (
                <label>
                  Agent controller
                  <NativeSelect
                    value={controller}
                    onChange={(e) => setController(e.target.value)}
                  >
                    {!me && <option value="">Local operator</option>}
                    {members.map((m) => (
                      <option value={m.user_id} key={m.user_id}>
                        {m.email}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
              )}
              {active === "ready" && (
                <>
                  <label>
                    Test environment or CI run (optional)
                    <Input
                      type="url"
                      pattern="https://.*"
                      placeholder="https://…"
                      value={environment}
                      onChange={(e) => setEnvironment(e.target.value)}
                    />
                  </label>
                  <p className="feature-hint">
                    The tester gets the combined source and these steps. Use
                    synthetic data and omit credentials.
                  </p>
                </>
              )}
              <div className="feature-actions">
                <Button
                  type="submit"
                  disabled={
                    !note.trim() ||
                    (active === "observe" && !!unexpected.length)
                  }
                >
                  {controls[active][1]}
                </Button>
                {active === "observe" && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!note.trim()}
                    onClick={() => submit("fail")}
                  >
                    Request changes
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setForm(undefined)}
                >
                  Cancel
                </Button>
              </div>
            </fieldset>
          </form>
        ) : (
          <>
            <div className="feature-actions">
              {f.stage === "testing" && tester && !moved && (
                <Button onClick={() => open("observe")}>
                  Record test result
                </Button>
              )}
              {owner &&
                canEdit &&
                canTest &&
                !needsAssignment &&
                f.freshness !== "conflict" && (
                  <Button
                    variant={
                      f.stage === "testing" || allowsDirectReview(f)
                        ? "outline"
                        : "default"
                    }
                    onClick={() => open("ready")}
                  >
                    {current ? "Prepare new candidate" : "Ready to test"}
                  </Button>
                )}
              {owner &&
                !integrated &&
                !moved &&
                f.review_policy === "provider" &&
                f.stage === "accepted" && (
                  <Button onClick={() => open("provider_integration")}>
                    Record provider merges
                  </Button>
                )}
              {owner &&
                integrated &&
                (f.stage === "accepted" || allowsDirectReview(f)) && (
                  <Button onClick={() => open("integrated")}>
                    Confirm integration
                  </Button>
                )}
              {owner && f.stage === "integrated" && (
                <Button onClick={() => open("release")}>Record release</Button>
              )}
              {owner && f.stage === "released" && (
                <Button onClick={() => open("verify")}>Verify release</Button>
              )}
              {owner && !canEdit && (
                <Button variant="outline" onClick={() => open("reopen")}>
                  Reopen feature
                </Button>
              )}
            </div>
            {f.stage === "accepted" && !integrated && !moved && (
              <p className="feature-hint">
                {f.review_policy === "provider"
                  ? "Behavior confirmed. Complete code review and merging on the linked requests."
                  : "Behavior confirmed. Review and integrate each task. If the code changes, prepare a new candidate."}
              </p>
            )}
            {stale && note && (
              <details>
                <summary>Previous draft</summary>
                <p>{note}</p>
              </details>
            )}
          </>
        )}
      </div>
      {(tasks.length > 0 || (owner && canEdit && showActions)) && (
        <section className="feature-section feature-implementation">
          <div className="feature-actions">
            <h3>Implementation</h3>
            {owner && canEdit && showActions && (
              <Button variant="outline" size="sm" onClick={() => open("task")}>
                <Plus aria-hidden /> Add task
              </Button>
            )}
            {showActions && owner && !busy && canAddWork(f) && (
              <Button
                asChild
                size="sm"
                variant={canTest ? "outline" : "default"}
              >
                <Link
                  to="/projects/$projectId/$section"
                  params={{ projectId: project.id, section: "build" }}
                  search={{ feature: f.id }}
                >
                  <Play /> Start building
                </Link>
              </Button>
            )}
          </div>
          {f.stage === "building" &&
            tasks.length > 0 &&
            !canTest &&
            !integrated &&
            !corrections.length && (
              <p className="feature-hint mb-2">
                Finish each linked run before testing.
              </p>
            )}
          {tasks.map((card) => {
            const checkout = card.work.file_space === "worktree";
            const worker = card.work.workspace_id;
            const terminal =
              checkout &&
              canManage &&
              worker &&
              (!card.work.controller_id || card.work.controller_id === me) &&
              [
                "awaiting_review",
                "failed",
                "cancelled",
                "changes_requested",
              ].includes(card.work.state);
            const unlink =
              owner &&
              canEdit &&
              (!card.work.latest_attempt_id || card.work.state === "closed");
            return (
              <div key={card.id} className="feature-task">
                <Button
                  variant="link"
                  className="feature-task-name h-auto min-w-0 whitespace-normal p-0 text-inherit"
                  onClick={() => onTask(card.id)}
                >
                  <span className="task-reference">{taskReference(card)}</span>{" "}
                  {card.title || card.id}
                </Button>
                <span className="feature-hint">{label(card.work.state)}</span>
                {card.work.latest_attempt_id && (
                  <Link
                    to="/projects/$projectId/$section"
                    params={{ projectId: project.id, section: "work" }}
                    search={reviewRoute(card)}
                  >
                    {moved && card.work.state === "awaiting_review"
                      ? "View review"
                      : reviewAction(card, me, f)}{" "}
                    <ArrowUpRight />
                  </Link>
                )}
                {(checkout || unlink) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <TooltipButton
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Actions for task ${taskReference(card)}`}
                      >
                        <Ellipsis aria-hidden />
                      </TooltipButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {checkout && (
                        <DropdownMenuItem asChild>
                          <Link
                            to="/projects/$projectId/$section"
                            params={{ projectId: project.id, section: "files" }}
                            search={{ work: card.id }}
                          >
                            Checkout files
                          </Link>
                        </DropdownMenuItem>
                      )}
                      {terminal && worker && (
                        <DropdownMenuItem asChild>
                          <Link
                            to="/projects/$projectId/workspaces/$workerId"
                            params={{ projectId: project.id, workerId: worker }}
                            search={{ checkout: card.id }}
                          >
                            Open terminal
                          </Link>
                        </DropdownMenuItem>
                      )}
                      {unlink && (
                        <DropdownMenuItem
                          disabled={busy}
                          onSelect={() =>
                            send({
                              action: "unlink",
                              work: card.id,
                              note: "Removed from feature scope",
                            })
                          }
                        >
                          Unlink task
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            );
          })}
        </section>
      )}
      <div className="feature-section">
        <div className="feature-actions feature-history-heading">
          <h3>
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2"
              aria-expanded={historyOpen}
              aria-controls="feature-history"
              onClick={() => setHistoryOpen(!historyOpen)}
            >
              <ChevronRight
                aria-hidden
                className={historyOpen ? "rotate-90" : undefined}
              />
              Decisions and history ({f.history.length})
            </Button>
          </h3>
          {canEdit && showActions && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => open("decision")}
            >
              Record decision
            </Button>
          )}
        </div>
        <div id="feature-history" hidden={!historyOpen}>
          {!!f.briefs?.length && (
            <details>
              <summary>Previous briefs</summary>
              {f.briefs.map((b, i) => (
                <div key={i} className="feature-event">
                  <strong>
                    Brief {i + 1} · {b.title}
                  </strong>
                  <p>{b.example}</p>
                  <p>{b.exclusions}</p>
                  <p>
                    {b.services.join(", ")} · {label(b.risk)}
                  </p>
                  {b.design && (
                    <details>
                      <summary>Design revision {b.design_revision}</summary>
                      <p>{b.design}</p>
                    </details>
                  )}
                </div>
              ))}
            </details>
          )}
          {f.history
            .slice()
            .reverse()
            .map((event, index) => (
              <div key={f.history.length - index} className="feature-event">
                <strong>{label(event.action)}</strong> · {name(event.actor)}{" "}
                <small>
                  {date(event.at)} · Brief {event.brief}
                  {event.candidate ? ` · Candidate ${event.candidate}` : ""}
                </small>
                {event.note && (
                  <p>
                    {event.action === "task_feedback"
                      ? tasks.find((t) => t.id === event.note)?.title ||
                        event.note
                      : event.note}
                  </p>
                )}
                {event.action === "ready" &&
                  f.previous?.find((v) => v.number === event.candidate) && (
                    <details>
                      <summary>Previous test instructions</summary>
                      <p>
                        {
                          f.previous.find((v) => v.number === event.candidate)
                            ?.test_plan
                        }
                      </p>
                    </details>
                  )}
              </div>
            ))}
          {owner && canEdit && showActions && (
            <Button variant="ghost" size="sm" onClick={() => open("abandon")}>
              Abandon feature…
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

function Candidate({
  feature: f,
  snapshot,
  canManage,
}: {
  canManage: boolean;
  feature: Feature;
  snapshot: NonNullable<Feature["snapshot"]>;
}) {
  const previous = f.previous?.at(-1);
  const updated =
    previous &&
    snapshot.repositories.filter(
      (repo) =>
        previous.repositories.find((old) => old.name === repo.name)?.tree !==
        repo.tree,
    );
  const download = useMutation({
    mutationFn: async () => {
      const res = await fetch(
        `/ui-api${featureURL(f.project_id)}/${encodeURIComponent(f.id)}/source/${snapshot.number}`,
        { cache: "no-store", redirect: "error" },
      );
      if (!res.ok) throw new APIError((await res.json()).code, res.status);
      const blob = await res.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `candidate-${snapshot.number}.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
  });
  return (
    <div className="feature-section">
      <h3>
        Candidate {snapshot.number} · Brief {snapshot.brief}
      </h3>
      {updated && (
        <p className="feature-hint">
          {updated.length
            ? "Changed since the last test · " +
              updated.map((r) => r.name || "Project root").join(", ")
            : "Same service versions as the previous candidate"}
        </p>
      )}
      <p>{snapshot.test_plan}</p>
      <details>
        <summary>Service versions</summary>
        {snapshot.repositories.map((repo) => (
          <div key={repo.name} className="feature-service">
            <span>
              {repo.name || "Project root"} ·{" "}
              {repo.changed ? "Changed" : "Baseline"}
              {repo.branch && (
                <>
                  {" "}
                  · {repo.branch} @{" "}
                  <code title={repo.target}>{repo.target.slice(0, 9)}</code>
                </>
              )}
            </span>
            <code title={repo.tree}>{repo.tree.slice(0, 12)}</code>
          </div>
        ))}
        <p className="feature-hint">
          These trees combine the proposed changes with each target branch.
        </p>
      </details>
      <div className="feature-actions">
        <Button
          variant="outline"
          size="sm"
          onClick={() => download.mutate()}
          disabled={download.isPending}
        >
          <FileArchive />
          {download.isPending ? "Preparing…" : "Download test source"}
        </Button>
        {snapshot.environment && (
          <a
            target="_blank"
            rel="noopener noreferrer"
            href={snapshot.environment}
          >
            Open test environment <ArrowUpRight />
          </a>
        )}
      </div>
      {snapshot.environment && (
        <p className="feature-hint">
          The owner supplied this URL. Its deployed versions are unverified.
        </p>
      )}
      <TestBuild feature={f} canManage={canManage} />
      {download.error && <ErrorNotice error={download.error} />}
    </div>
  );
}
