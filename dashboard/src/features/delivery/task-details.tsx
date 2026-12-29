import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Copy,
  Loader2,
  Pencil,
  Play,
  Archive,
  AlertTriangle,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice } from "@/shared/components";
import { memberOptions } from "@/features/work/responsibility";
import { instructionOptions } from "@/features/work/conversation-title";
import { outputsOnlyFor } from "@/features/work/thread-context";
import { userMessage } from "@/features/work/conversation-api";
import { TicketMarkdown } from "./ticket-description";
import { taskReference, SearchPicker } from "./task-controls";
import { teamActivity, activityTone } from "./team-state";
import { FeatureReview, LinkFeature } from "./feature-detail";
import { columns } from "./board-api";
import { TaskRunDetails } from "./task-activity";
import { TaskDependencies } from "./task-dependencies";
import type { BoardCard, BoardStage } from "./board-api";

export type TaskChange = {
  revision?: number;
  require_dependencies?: boolean;
  title?: string;
  description?: string;
  stage?: BoardStage;
  owner_id?: string;
  priority?: string;
  dependencies?: string[];
  dependency_modes?: BoardCard["dependency_modes"];
};
export type TaskEntry = "details" | "activity" | "project";

export function TaskIdentity({ card }: { card: BoardCard }) {
  const [copyStatus, setCopyStatus] = useState("");
  return (
    <div className="task-detail-top">
      <div className="task-reference-group">
        <span className="task-reference">{taskReference(card)}</span>
        <TooltipButton
          variant="ghost"
          size="icon-sm"
          className="task-copy-link"
          aria-label="Copy task link"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(window.location.href);
              setCopyStatus("Link copied");
            } catch {
              setCopyStatus(
                "Copy the address from your browser to share this task.",
              );
            }
          }}
        >
          <Copy aria-hidden />
        </TooltipButton>
        <span role="status" className="task-field-hint">
          {copyStatus}
        </span>
      </div>
      <span
        className={`task-pill activity-${card.stage === "archived" ? "planned" : activityTone(card)}`}
      >
        {card.stage === "archived" ? "Archived" : teamActivity(card)}
      </span>
    </div>
  );
}

export function TaskDetails({
  card,
  cards,
  busy,
  starting,
  canStart,
  canSync,
  startReason,
  entry,
  onOpenTask,
  onStart,
  onSave,
  onSync,
}: {
  card: BoardCard;
  cards: BoardCard[];
  busy: boolean;
  starting: boolean;
  canStart: boolean;
  canSync: boolean;
  startReason?: string;
  entry: TaskEntry;
  onOpenTask: (id: string, projectScope: boolean) => void;
  onStart: () => void;
  onSave: (change: TaskChange) => Promise<unknown>;
  onSync: (direction: "pull" | "push", discard?: boolean) => void;
}) {
  const titleHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (entry !== "details") return;
    const frame = requestAnimationFrame(() => {
      titleHeading.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [entry]);
  const roster = useQuery(memberOptions(card.project_id));
  const members = roster.data?.items.filter((m) => m.status === "active") || [];
  const me = members.find((m) => m.user_id === roster.data?.user_id);
  const memberLabel = (id: string) =>
    id === me?.user_id
      ? "You"
      : members.find((member) => member.user_id === id)?.email;
  const [compare, setCompare] = useState(false);
  const canCompare =
    !outputsOnlyFor(card.work) &&
    !!card.work.latest_attempt_id &&
    !!card.work.specification_path;
  const instruction = useQuery({
    ...instructionOptions(card.project_id, card.work),
    enabled: canCompare && compare,
  });
  const content = card.description ?? "";
  const [editing, setEditing] = useState(false),
    [title, setTitle] = useState(""),
    [description, setDescription] = useState(""),
    [preview, setPreview] = useState(false),
    [editBase, setEditBase] = useState<{
      revision: number;
      title: string;
      description: string;
    }>();
  const staleEdit = editBase?.revision !== card.revision;
  const loadDraft = () => {
    const title = card.title || "";
    setEditBase({ revision: card.revision, title, description: content });
    setTitle(title);
    setDescription(content);
    setPreview(false);
  };
  const save = async (change: TaskChange) => {
    try {
      await onSave(change);
      return true;
    } catch {
      return false;
    }
  };
  const firstRun =
    !card.work.latest_attempt_id &&
    ["planned", "draft", "in_progress"].includes(card.work.state) &&
    card.stage !== "archived";
  return (
    <div className="task-detail-content">
      <div className="task-masthead">
        <div className="task-title-row">
          <h2 className="task-detail-title" ref={titleHeading} tabIndex={-1}>
            {card.title || "Untitled task"}
          </h2>
          <div className="task-detail-actions">
            {firstRun ? (
              <Button disabled={busy || editing || !canStart} onClick={onStart}>
                {starting ? (
                  <Loader2 size={14} className="loading-spinner" />
                ) : (
                  <Play size={14} />
                )}
                {starting ? "Starting…" : "Start work"}
              </Button>
            ) : card.work.latest_attempt_id ? (
              <Button asChild>
                <Link
                  to="/projects/$projectId/$section"
                  params={{
                    projectId: card.project_id,
                    section: "work",
                  }}
                  search={{ work: card.id }}
                >
                  {outputsOnlyFor(card.work) ? "View outputs" : "Open thread"}
                </Link>
              </Button>
            ) : null}
            {!editing && (
              <TooltipButton
                variant="ghost"
                size="icon"
                aria-label="Edit"
                tooltip="Edit task"
                disabled={busy}
                onClick={() => {
                  loadDraft();
                  setEditing(true);
                }}
              >
                <Pencil aria-hidden />
              </TooltipButton>
            )}
            <Button
              variant="ghost"
              disabled={busy || editing}
              onClick={() =>
                void save({
                  stage:
                    card.stage === "archived"
                      ? card.archived_from || "planned"
                      : "archived",
                })
              }
            >
              <Archive size={14} />
              {card.stage === "archived" ? "Restore task" : "Archive"}
            </Button>
          </div>
        </div>
        {firstRun && !canStart && (
          <p className="task-guidance">
            <AlertTriangle size={15} />
            {startReason || "Checking execution availability…"}
          </p>
        )}
      </div>
      <div className="task-detail-grid">
        <div className="task-main">
          <section className="task-body" aria-label="Task content">
            {editing ? (
              <form
                className="task-edit-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!editBase || staleEdit) return;
                  if (
                    await save({
                      revision: editBase.revision,
                      title:
                        title.trim() !== editBase.title
                          ? title.trim()
                          : undefined,
                      description:
                        description !== editBase.description
                          ? description
                          : undefined,
                    })
                  )
                    setEditing(false);
                }}
              >
                <p className="text-sm text-muted-foreground">
                  The title and description are visible to everyone in this
                  project.
                </p>
                {!!card.work.latest_attempt_id && (
                  <p className="task-guidance">
                    <AlertTriangle size={15} /> Edits update the plan only. To
                    change the next run, send instructions in the thread.
                  </p>
                )}
                <label>
                  Title
                  <Input
                    autoFocus
                    aria-label="Task title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={256}
                    required
                    disabled={busy}
                  />
                </label>
                <div className="task-description-heading">
                  <label htmlFor="task-description">Description</label>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-pressed={preview}
                    onClick={() => setPreview(!preview)}
                  >
                    {preview ? "Write" : "Preview"}
                  </Button>
                </div>
                {preview ? (
                  <TicketMarkdown content={description} />
                ) : (
                  <Textarea
                    id="task-description"
                    aria-label="Task description"
                    rows={12}
                    maxLength={60000}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    disabled={busy}
                  />
                )}
                <small className="text-muted-foreground">
                  Markdown supported
                </small>
                <div className="task-edit-actions">
                  {staleEdit && (
                    <div role="status">
                      The task changed while you were editing. Copy any draft
                      text you want to keep before loading the latest version.
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={loadDraft}
                      >
                        Load latest and discard draft
                      </Button>
                    </div>
                  )}
                  <Button
                    type="submit"
                    disabled={
                      busy ||
                      staleEdit ||
                      !title.trim() ||
                      (title.trim() === editBase?.title &&
                        description === editBase?.description)
                    }
                  >
                    Save changes
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <h3>Description</h3>
                {content ? (
                  <TicketMarkdown content={content} />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No description yet.
                  </p>
                )}
              </>
            )}
          </section>
          {canCompare && (
            <details
              className="task-body"
              onToggle={(e) => setCompare(e.currentTarget.open)}
            >
              <summary className="cursor-pointer text-sm font-medium">
                Last instruction sent to the agent · Private
              </summary>
              {compare &&
                (instruction.isError ? (
                  <ErrorNotice error={instruction.error} />
                ) : instruction.isPending ? (
                  <p role="status">Loading instruction…</p>
                ) : (
                  <TicketMarkdown
                    content={userMessage(instruction.data, {
                      parent_attempt_id: "followup",
                    })}
                  />
                ))}
            </details>
          )}
          <TaskDependencies
            card={card}
            cards={cards}
            entry={entry}
            busy={busy}
            memberLabel={memberLabel}
            onOpenTask={onOpenTask}
            onSave={save}
          />
        </div>
        <aside className="task-property-panel" aria-label="Task properties">
          <section>
            <div className="task-property-heading">
              <h3>Assignee</h3>
              {me && card.owner_id !== me.user_id && (
                <Button
                  variant="link"
                  size="sm"
                  className="task-inline-action p-0"
                  disabled={busy}
                  onClick={() => void save({ owner_id: me.user_id })}
                >
                  Assign to me
                </Button>
              )}
            </div>
            <SearchPicker
              label="Assignee"
              value={card.owner || "Unassigned"}
              disabled={busy || roster.isPending || roster.isError}
              options={[
                { value: "", label: "Unassigned" },
                ...members.map((m) => ({
                  value: m.user_id,
                  label: m.email,
                  detail:
                    m.role === "admin"
                      ? "Project administrator"
                      : "Project member",
                })),
              ]}
              onSelect={(owner_id) => void save({ owner_id })}
              placeholder="Find a project member…"
            />
            {roster.isError && <ErrorNotice error={roster.error} />}
          </section>
          <section>
            <h3>Priority</h3>
            <NativeSelect
              aria-label="Priority"
              value={card.priority || "normal"}
              disabled={busy}
              onChange={(e) => void save({ priority: e.target.value })}
            >
              <option value="high">↑ High</option>
              <option value="normal">Normal</option>
              <option value="low">↓ Low</option>
            </NativeSelect>
          </section>
          <section>
            <h3>Planning status</h3>
            <NativeSelect
              aria-label="Task status"
              value={card.stage}
              disabled={
                busy ||
                card.stage === "archived" ||
                !!card.work.latest_attempt_id
              }
              onChange={(e) =>
                void save({ stage: e.target.value as BoardStage })
              }
            >
              {columns.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.label}
                </option>
              ))}
              {card.stage === "archived" && (
                <option value="archived">Archived</option>
              )}
            </NativeSelect>
            {card.work.latest_attempt_id && (
              <p className="task-field-hint">
                Status follows the run and review.
              </p>
            )}
          </section>
          {card.work.kind === "software" &&
          card.work.file_space !== "worker" &&
          !["closed", "completed"].includes(card.work.state) ? (
            <LinkFeature
              projectId={card.project_id}
              workId={card.id}
              controller={card.work.controller_id}
            />
          ) : (
            <FeatureReview projectId={card.project_id} workId={card.id} />
          )}
          {card.design_ticket_id && (
            <section>
              <h3>Design source</h3>
              <Link
                className="task-inline-action"
                to="/projects/$projectId/$section"
                params={{ projectId: card.project_id, section: "design" }}
                search={{ view: "report" }}
              >
                Open design plan
              </Link>
              {!card.design_thread_deleted && (
                <Link
                  className="task-inline-action"
                  to="/projects/$projectId/$section"
                  params={{
                    projectId: card.project_id,
                    section: "conversations",
                  }}
                  search={{
                    view: "conversation",
                    proposal: card.design_ticket_id,
                    thread: card.design_thread_id,
                  }}
                >
                  View in conversation
                </Link>
              )}
            </section>
          )}
          <TaskRunDetails card={card} memberLabel={memberLabel} />
          {card.source && (
            <section className="task-repository">
              <h3>Repository issue</h3>
              <a
                className="task-inline-action"
                href={card.source.url}
                target="_blank"
                rel="noreferrer"
              >
                {card.source.repository} #{card.source.number}
                <ExternalLink size={12} />
              </a>
              <p className="task-field-hint">
                {card.dirty
                  ? "Local changes not synced"
                  : "Imported from repository"}
              </p>
              {canSync ? (
                <div className="task-sync-actions">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onSync("pull")}
                  >
                    Refresh from repository
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !card.dirty}
                    onClick={() => onSync("push")}
                  >
                    Push changes
                  </Button>
                  {card.dirty && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => onSync("pull", true)}
                    >
                      Use repository version
                    </Button>
                  )}
                </div>
              ) : (
                <p className="task-field-hint">
                  Ask a platform operator to sync repository changes.
                </p>
              )}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
