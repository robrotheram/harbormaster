import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { GitBranch, Plus, X } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { NativeSelect } from "@/components/ui/native-select";
import type { BoardCard } from "./board-api";
import { SearchPicker, taskReference } from "./task-controls";
import type { TaskChange, TaskEntry } from "./task-details";
import {
  dependencyMode,
  type DependencyMode,
  pendingDependencies,
  teamActivity,
} from "./team-state";
import { DependencyGraph } from "./task-activity";

export function TaskDependencies({
  card,
  cards,
  entry,
  busy,
  memberLabel,
  onOpenTask,
  onSave,
}: {
  card: BoardCard;
  cards: BoardCard[];
  entry: TaskEntry;
  busy: boolean;
  memberLabel: (id: string) => string | undefined;
  onOpenTask: (id: string, projectScope: boolean) => void;
  onSave: (change: TaskChange) => Promise<boolean>;
}) {
  const section = useRef<HTMLElement>(null);
  const [showOptionalGraph, setShowOptionalGraph] = useState(
    entry === "graph" || entry === "project",
  );
  useEffect(() => {
    if (entry === "details") return;
    const frame = requestAnimationFrame(() => {
      section.current?.focus({ preventScroll: true });
      section.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [entry]);

  const cardsById = new Map(cards.map((item) => [item.id, item]));
  const dependencies = card.dependencies || [];
  const dependents = cards.filter((item) =>
    item.dependencies?.includes(card.id),
  );
  const hasDependencies = dependencies.length > 0 || dependents.length > 0;
  const showGraph = hasDependencies || showOptionalGraph;
  const pending = new Set(pendingDependencies(card, cardsById));
  return (
    <section
      className="task-dependency-section"
      ref={section}
      tabIndex={-1}
      aria-labelledby="task-dependencies-heading"
    >
      <header className="task-section-heading">
        <h3 id="task-dependencies-heading">Dependencies</h3>
        {!hasDependencies && (
          <TooltipButton
            variant={showGraph ? "secondary" : "ghost"}
            size="icon"
            aria-label={showGraph ? "Hide graph" : "View graph"}
            tooltip={
              showGraph ? "Hide dependency graph" : "View dependency graph"
            }
            aria-expanded={showGraph}
            aria-controls="task-dependency-graph"
            onClick={() => setShowOptionalGraph(!showOptionalGraph)}
          >
            <GitBranch aria-hidden />
          </TooltipButton>
        )}
      </header>
      <div id="task-dependency-graph" hidden={!showGraph}>
        {showGraph && (
          <DependencyGraph
            cards={cards}
            initialTask={card.id}
            showProjectInitially={entry === "project"}
            memberLabel={memberLabel}
            onOpenTask={onOpenTask}
          />
        )}
      </div>
      <div className="task-relationships">
        <div className="task-relationship-heading">
          <h4>Depends on</h4>
          <SearchPicker
            label="Add dependency"
            value="Add dependency"
            icon={<Plus size={14} />}
            disabled={busy}
            options={cards
              .filter(
                (item) =>
                  item.id !== card.id && !dependencies.includes(item.id),
              )
              .map((item) => ({
                value: item.id,
                label: `${taskReference(item)} ${item.title || "Untitled task"}`,
              }))}
            onSelect={(id) =>
              void onSave({
                dependencies: [...dependencies, id],
                dependency_modes: {
                  ...card.dependency_modes,
                  [id]: card.require_dependencies ? "decision" : "related",
                },
              })
            }
            placeholder="Find a task by title or #…"
          />
        </div>
        {dependencies.length ? (
          <ul>
            {dependencies.map((id) => {
              const dependency = cardsById.get(id);
              const mode = dependencyMode(card, id);
              return (
                <TaskRelationship
                  key={id}
                  card={dependency}
                  status={dependency ? teamActivity(dependency) : ""}
                  mode={mode}
                  pending={pending.has(id)}
                  onChangeMode={(value) =>
                    void onSave({
                      dependency_modes: {
                        ...card.dependency_modes,
                        [id]: value,
                      },
                    })
                  }
                  onRemove={() =>
                    void onSave({
                      dependencies: dependencies.filter(
                        (value) => value !== id,
                      ),
                    })
                  }
                  busy={busy}
                />
              );
            })}
          </ul>
        ) : (
          <p className="task-relationship-empty">No prerequisites.</p>
        )}
      </div>
      {dependents.length > 0 && (
        <div className="task-relationships">
          <div className="task-relationship-heading">
            <h4>Needed by</h4>
          </div>
          <ul>
            {dependents.map((dependent) => (
              <TaskRelationship
                key={dependent.id}
                card={dependent}
                mode={dependencyMode(dependent, card.id)}
                status={
                  dependent.stage === "archived"
                    ? "Archived"
                    : teamActivity(dependent)
                }
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function TaskRelationship({
  card,
  status,
  onRemove,
  mode,
  pending,
  onChangeMode,
  busy,
}: {
  card?: BoardCard;
  status: string;
  onRemove?: () => void;
  mode: DependencyMode;
  pending?: boolean;
  onChangeMode?: (value: DependencyMode) => void;
  busy?: boolean;
}) {
  return (
    <li className="task-dependency">
      <div className="task-dependency-task">
        {card ? (
          <>
            <Link
              to="/projects/$projectId/$section"
              params={{ projectId: card.project_id, section: "team" }}
              search={{ work: card.id }}
            >
              <span className="task-reference">{taskReference(card)}</span>{" "}
              <span>{card.title || "Untitled task"}</span>
            </Link>
            {card.owner && (
              <span className="task-dependency-owner">{card.owner}</span>
            )}
          </>
        ) : (
          <span>Unavailable prerequisite</span>
        )}
      </div>
      {card && <span className="task-dependency-status">{status}</span>}
      {onRemove && (
        <TooltipButton
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          aria-label={
            card
              ? `Remove dependency ${taskReference(card)}`
              : "Remove unavailable dependency"
          }
          onClick={onRemove}
        >
          <X aria-hidden />
        </TooltipButton>
      )}
      <div className="col-span-full flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pb-1">
        {onChangeMode && card && (
          <NativeSelect
            size="sm"
            className="text-xs"
            wrapperClassName="max-w-full"
            value={mode}
            disabled={busy}
            aria-label={`Dependency rule for ${taskReference(card)}`}
            onChange={(event) =>
              onChangeMode(event.target.value as DependencyMode)
            }
          >
            <option value="related">Related</option>
            <option value="decision">Needs decision</option>
            <option value="integrated">Needs integration</option>
          </NativeSelect>
        )}
        <span className="text-xs text-muted-foreground">
          {mode === "related"
            ? "For context only"
            : mode === "decision"
              ? "Acceptance required before starting"
              : "Local integration required before merging"}
          {mode !== "related" &&
            pending &&
            card?.work.state === "closed" &&
            " Closed without acceptance. Replan this dependency."}
          {mode === "integrated" &&
            card?.work.file_space === "worker" &&
            onChangeMode &&
            " This task uses private files. Choose Needs decision instead."}
        </span>
      </div>
    </li>
  );
}
