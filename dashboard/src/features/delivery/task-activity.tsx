import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  LocateFixed,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Responsibility } from "@/features/work/responsibility";
import { activeAttempt } from "@/features/work/conversation-api";
import { Button } from "@/components/ui/button";
import { FullscreenButton } from "@/components/ui/fullscreen-button";
import { useFullscreenElement } from "@/shared/fullscreen";
import { TooltipButton } from "@/shared/tooltip-button";
import { ErrorNotice } from "@/shared/components";
import { APIError } from "@/shared/http";
import { workApi, workKeys } from "@/features/work/api";
import { workFinished } from "@/features/work/stages";
import type { BoardCard } from "./board-api";
import { taskReference } from "./task-controls";
import {
  activityTone,
  blocksStart,
  pendingDependencies,
  teamActivity,
} from "./team-state";
import {
  dependencyLayout,
  laneWidth,
  nodeHeight,
  nodeWidth,
} from "./dependency-layout";

function status(card: BoardCard) {
  if (card.stage === "archived") return "Archived";
  if (card.stage === "done" && !workFinished(card.work.state)) return "Done";
  return teamActivity(card);
}

export function TaskRunDetails({
  card,
  memberLabel,
}: {
  card: BoardCard;
  memberLabel: (id: string) => string | undefined;
}) {
  const { controller_id, reviewer_id, latest_attempt_id, state } = card.work;
  const attempts = useQuery({
    queryKey: workKeys.attempts(card.project_id, card.id),
    queryFn: ({ signal }) => workApi.attempts(card.project_id, card.id, signal),
    enabled: !!latest_attempt_id,
    refetchInterval: 5000,
  });
  const attempt = attempts.data?.find((item) => item.id === latest_attempt_id);
  const error = workFinished(state) ? undefined : attempt?.error_code;
  return (
    <section className="task-run-details" aria-label="Execution">
      <div className="flex items-center justify-between">
        <h3>Execution</h3>
        <Responsibility
          item={card.work}
          running={activeAttempt(state) || state === "submitting"}
        />
      </div>
      <dl>
        <div>
          <dt>Agent controller</dt>
          <dd>
            {controller_id
              ? memberLabel(controller_id) || "Assigned member"
              : latest_attempt_id
                ? "Unassigned"
                : "First person to start work"}
          </dd>
        </div>
        <div>
          <dt>Required reviewer</dt>
          <dd>
            {reviewer_id
              ? memberLabel(reviewer_id) || "Assigned member"
              : "Any project member"}
          </dd>
        </div>
      </dl>
      {error && <ErrorNotice error={new APIError(error, 409)} />}
      {attempt?.review_feedback && (
        <p className="activity-review-feedback">{attempt.review_feedback}</p>
      )}
      {card.source?.error && (
        <p className="activity-map-warning">
          <AlertTriangle size={15} /> Repository sync needs attention.
        </p>
      )}
    </section>
  );
}

export function DependencyGraph({
  cards,
  initialTask,
  memberLabel,
  showProjectInitially = false,
  onOpenTask,
}: {
  cards: BoardCard[];
  initialTask: string;
  memberLabel: (id: string) => string | undefined;
  showProjectInitially?: boolean;
  onOpenTask: (id: string, projectScope: boolean) => void;
}) {
  const [selected, setSelected] = useState(initialTask);
  const [showProject, setShowProject] = useState(showProjectInitially);
  const index = useMemo(
    () => new Map(cards.map((card) => [card.id, card])),
    [cards],
  );
  const graph = useMemo(
    () => dependencyLayout(index, initialTask, showProject),
    [index, initialTask, showProject],
  );
  const selectedNode =
    graph.nodes.find((node) => node.id === selected) ??
    graph.nodes.find((node) => node.id === initialTask);
  const activeId = selectedNode?.id;
  const pane = useRef<HTMLDivElement>(null);
  const fullscreen = useFullscreenElement();
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({
    left: false,
    right: false,
    vertical: false,
  });
  const horizontal = scroll.left || scroll.right;
  const overflow = horizontal || scroll.vertical;
  const x = selectedNode?.x ?? 0;
  const y = selectedNode?.y ?? 0;
  function updateScroll(el: HTMLElement) {
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    const vertical = el.scrollHeight > el.clientHeight;
    setScroll((old) =>
      old.left === left && old.right === right && old.vertical === vertical
        ? old
        : { left, right, vertical },
    );
  }
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const center = () => {
      el.scrollLeft = x + (nodeWidth - el.clientWidth) / 2;
      el.scrollTop = y + (nodeHeight - el.clientHeight) / 2;
      updateScroll(el);
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(el);
    return () => observer.disconnect();
  }, [x, y, graph.width, graph.height, showProject]);
  const locate = () => {
    const node = graph.nodes.find((node) => node.id === initialTask);
    if (!node) return;
    setSelected(initialTask);
    const el = viewport.current;
    if (el)
      el.scrollTo(
        node.x + (nodeWidth - el.clientWidth) / 2,
        node.y + (nodeHeight - el.clientHeight) / 2,
      );
  };
  const active = activeId ? index.get(activeId) : undefined;
  const pending = new Set(active ? pendingDependencies(active, index) : []);
  const dependents = cards.filter(
    (card) => active && card.dependencies?.includes(active.id),
  );
  const selectRelated = (id: string) => {
    if (!graph.nodes.some((node) => node.id === id)) setShowProject(true);
    setSelected(id);
  };
  const related = (ids: string[]) => (
    <ul className="activity-related">
      {ids.map((id) => {
        const card = index.get(id);
        return (
          <li key={id}>
            <Button
              type="button"
              variant="link"
              className="h-auto min-w-0 max-w-full shrink justify-start whitespace-normal p-0 text-inherit"
              onClick={() => selectRelated(id)}
            >
              {card?.title || "Unavailable task"}
            </Button>
            <small>
              {card
                ? `${status(card)} · ${card.owner || "Unassigned"}`
                : "Unavailable"}
            </small>
            {pending.has(id) && (
              <AlertTriangle size={14} aria-label="Unfinished" />
            )}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div ref={pane} className="task-activity" data-fullscreen-pane>
      <section className="activity-map" aria-label="Dependency graph">
        <header>
          <div
            className="activity-map-switch"
            role="group"
            aria-label="Dependency graph scope"
          >
            <Button
              size="sm"
              variant={showProject ? "ghost" : "secondary"}
              aria-pressed={!showProject}
              onClick={() => {
                setShowProject(false);
                locate();
              }}
            >
              <span className="graph-scope-wide">Task dependencies</span>
              <span className="graph-scope-narrow" aria-hidden>
                Task
              </span>
            </Button>
            <Button
              size="sm"
              variant={showProject ? "secondary" : "ghost"}
              aria-pressed={showProject}
              onClick={() => setShowProject(true)}
            >
              <span className="graph-scope-wide">Entire project</span>
              <span className="graph-scope-narrow" aria-hidden>
                Project
              </span>
            </Button>
          </div>
          {(overflow || (fullscreen && fullscreen === pane.current)) && (
            <div className="flex items-center gap-0.5">
              {horizontal && (
                <TooltipButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Scroll graph left"
                  disabled={!scroll.left}
                  onClick={() => viewport.current?.scrollBy(-laneWidth, 0)}
                >
                  <ChevronLeft aria-hidden />
                </TooltipButton>
              )}
              {(overflow || activeId !== initialTask) && (
                <TooltipButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Center current task"
                  onClick={locate}
                >
                  <LocateFixed aria-hidden />
                </TooltipButton>
              )}
              {horizontal && (
                <TooltipButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Scroll graph right"
                  disabled={!scroll.right}
                  onClick={() => viewport.current?.scrollBy(laneWidth, 0)}
                >
                  <ChevronRight aria-hidden />
                </TooltipButton>
              )}
              <FullscreenButton target={pane} />
            </div>
          )}
        </header>
        {graph.nodes.length ? (
          <div
            className="activity-map-scroll"
            ref={viewport}
            onScroll={(event) => updateScroll(event.currentTarget)}
            role="group"
            aria-description="Arrows point from prerequisites to dependent tasks."
            tabIndex={0}
            aria-label="Scrollable dependency graph"
          >
            <div
              className="activity-map-surface"
              style={{ width: graph.width, height: graph.height }}
            >
              <svg aria-hidden="true" width={graph.width} height={graph.height}>
                {graph.connections.map(({ from, to, path, arrow }) => (
                  <g
                    key={JSON.stringify([from, to])}
                    className={
                      activeId === from || activeId === to
                        ? "is-active"
                        : undefined
                    }
                  >
                    <path d={path} fill="none" stroke="currentColor" />
                    <path d={arrow} fill="currentColor" />
                  </g>
                ))}
              </svg>
              {graph.nodes.map(({ id, x, y }) => {
                const card = index.get(id);
                const blocked =
                  card && pendingDependencies(card, index).length > 0;
                return (
                  <Button
                    variant="ghost"
                    className="activity-map-node whitespace-normal"
                    key={id}
                    type="button"
                    aria-pressed={activeId === id}
                    onClick={() => setSelected(id)}
                    style={{
                      left: x,
                      top: y,
                      width: nodeWidth,
                      height: nodeHeight,
                    }}
                  >
                    <span className="activity-map-node-top">
                      <span>
                        {card ? taskReference(card) : "Missing prerequisite"}
                      </span>
                      {card && (
                        <span className={`activity-${activityTone(card)}`}>
                          {status(card)}
                        </span>
                      )}
                      {blocked && (
                        <AlertTriangle
                          size={13}
                          aria-label="Dependency warning"
                        />
                      )}
                    </span>
                    <strong title={card?.title}>
                      {card?.title ||
                        (card ? "Untitled task" : "Unavailable task")}
                    </strong>
                    {card?.owner && <small>{card.owner}</small>}
                  </Button>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="activity-map-empty">No tasks to show.</p>
        )}
        {graph.unresolved.length > 0 && (
          <p className="activity-map-warning">
            <AlertTriangle size={15} /> A dependency loop prevents some tasks
            from being ordered.
          </p>
        )}
      </section>
      {active && active.id !== initialTask ? (
        <section
          className="activity-inspector"
          aria-label="Selected task activity"
        >
          <header>
            <div>
              <h4>
                <span className="task-reference">{taskReference(active)}</span>{" "}
                {active.title || "Untitled task"}
              </h4>
              <div className="activity-inspector-meta">
                {status(active)} · {active.owner || "Unassigned"}
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenTask(active.id, showProject)}
            >
              Open task <ArrowRight size={14} />
            </Button>
          </header>
          <details>
            <summary>Execution and dependencies</summary>
            <TaskRunDetails card={active} memberLabel={memberLabel} />
            {pending.size > 0 && (
              <p className="activity-map-warning">
                <AlertTriangle size={15} />
                {blocksStart(active, index)
                  ? "A required decision is pending. Check dependencies before starting work."
                  : "Some dependencies are unfinished or unavailable."}
              </p>
            )}
            {!!active.dependencies?.length && (
              <>
                <h5>Depends on</h5>
                {related(active.dependencies)}
              </>
            )}
            {dependents.length > 0 && (
              <>
                <h5>Needed by</h5>
                {related(dependents.map((card) => card.id))}
              </>
            )}
          </details>
        </section>
      ) : (
        activeId &&
        !active && (
          <p className="activity-map-empty">
            This prerequisite is unavailable.
          </p>
        )
      )}
    </div>
  );
}
