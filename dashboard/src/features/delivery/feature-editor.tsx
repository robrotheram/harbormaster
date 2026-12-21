import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { readRoom } from "@/features/design-room/room-sync";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { Project } from "@/shared/types";
import type { Roster } from "@/features/work/responsibility";
import type { Feature, FeatureBrief } from "./feature-api";
import {
  featureTaskLimit,
  workspaceBrief,
  type PromotionTask,
} from "./feature-promotion";
import {
  mergeBrief,
  type BriefChoices,
  type BriefField,
} from "./feature-brief-merge";

export type DesignSource = Pick<FeatureBrief, "design" | "design_revision">;

export function useDesignPlan(project: string, enabled: boolean) {
  return useQuery({
    queryKey: ["feature-plan", project],
    enabled,
    retry: false,
    queryFn: async ({ signal }) => {
      const room = await readRoom(project, signal);
      return { design: room.report, design_revision: room.report_revision };
    },
  });
}

// Keep workflow state, history and version tokens out of the edit payload.
function editableBrief(feature: Feature): FeatureBrief {
  return {
    title: feature.title,
    example: feature.example,
    exclusions: feature.exclusions || "",
    owner: feature.owner || "",
    reviewer: feature.reviewer || "",
    services: feature.services || [],
    test_services: feature.test_services || [],
    risk: feature.risk,
    contracts: feature.contracts || [],
    design: feature.design,
    design_revision: feature.design_revision,
  };
}

export function FeatureEditor({
  project,
  feature,
  roster,
  busy,
  source,
  taskTitle,
  workspace,
  privateThreadLabels,
  onSave,
  onDirtyChange,
  onRebase,
  onCancel,
}: {
  project: Project;
  feature?: Feature;
  roster?: Roster;
  busy: boolean;
  source?: DesignSource;
  taskTitle?: string;
  workspace?: PromotionTask[];
  privateThreadLabels?: ReadonlyMap<string, string>;
  onSave: (brief: FeatureBrief, revision?: number, workIds?: string[]) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onRebase?: () => void;
  onCancel: () => void;
}) {
  const plan = useDesignPlan(project.id, !!feature || !!source);
  const initialTasks = workspace
    ?.filter((task) => !task.unavailable && !task.archived)
    .slice(0, featureTaskLimit);
  const [selected, setSelected] = useState(
    () => initialTasks?.map((task) => task.id) ?? [],
  );
  const invalidSelection =
    workspace &&
    (!selected.length ||
      workspace.some((task) => selected.includes(task.id) && task.unavailable));
  const [base, setBase] = useState<{ revision?: number; brief: FeatureBrief }>(
    () => ({
      revision: feature?.revision,
      brief: feature
        ? editableBrief(feature)
        : initialTasks
          ? workspaceBrief(project, roster?.user_id || "", initialTasks)
          : {
              title: taskTitle || "",
              example: "",
              exclusions: "",
              owner: roster?.user_id || "",
              reviewer: "",
              services:
                project.repositories?.length === 1
                  ? [project.repositories[0].name]
                  : [],
              test_services: [],
              risk: "local",
              contracts: [],
              design: source?.design,
              design_revision: source?.design_revision,
            },
    }),
  );
  const [brief, set] = useState(base.brief);
  const [contracts, setContracts] = useState(brief.contracts.join(", "));
  const draft = {
    ...brief,
    contracts: [
      ...new Set(
        contracts
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean),
      ),
    ],
  };
  function selectTask(id: string, checked: boolean) {
    if (!workspace || (checked && selected.length >= featureTaskLimit)) return;
    const tasks = workspace.filter((task) =>
      task.id === id ? checked : selected.includes(task.id),
    );
    const next = workspaceBrief(project, roster?.user_id || "", tasks);
    // Refresh generated fields, preserving deliberate edits to the brief.
    const { merged } = mergeBrief(
      base.brief,
      brief,
      next,
      { title: "mine", example: "mine", services: "mine", risk: "mine" },
      true,
    );
    setBase({ brief: next });
    set(merged);
    setSelected(tasks.map((task) => task.id));
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(base.brief);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const locked = !!feature && feature.risk !== "local" && !roster?.can_manage;
  const stale =
    feature &&
    (feature.revision !== base.revision ||
      (locked &&
        (feature.risk !== draft.risk ||
          (!!feature.reviewer && feature.reviewer !== draft.reviewer))));
  const closed =
    feature &&
    ["integrated", "released", "verified", "abandoned"].includes(feature.stage);
  const allowed =
    !!roster &&
    (!feature || roster.can_manage || roster.user_id === feature.owner);
  const sameTester =
    brief.risk !== "local" &&
    !!brief.reviewer &&
    brief.owner === brief.reviewer;
  const canSave =
    !invalidSelection &&
    allowed &&
    !closed &&
    !stale &&
    !sameTester &&
    (!feature || dirty) &&
    !!brief.title.trim() &&
    !!brief.example.trim();
  const members = roster?.items?.filter((m) => m.status === "active") || [];
  function scope(id: string, mode: string) {
    const edit = brief.services.filter((v) => v !== id),
      test = brief.test_services.filter((v) => v !== id);
    if (mode === "edit") edit.push(id);
    if (mode === "test") test.push(id);
    set({ ...brief, services: edit, test_services: test });
  }
  return (
    <form
      className="feature-edit"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave && !busy)
          onSave(draft, base.revision, workspace ? selected : undefined);
      }}
    >
      <fieldset disabled={busy}>
        {(closed || !allowed) && (
          <p role="alert" className="feature-alert">
            {closed
              ? "This feature is no longer open for editing."
              : "You no longer have permission to save this brief."}{" "}
            Copy any changes you want to keep before closing.
          </p>
        )}
        {workspace && (
          <div role="group" aria-label="Workspace tasks">
            <h3>Workspace tasks · {selected.length} selected</h3>
            <div className="mt-2 max-h-48 divide-y overflow-auto border-y">
              {workspace.map((task) => {
                const checked = selected.includes(task.id);
                const privateLabel =
                  !task.title && privateThreadLabels?.get(task.id);
                return (
                  <label key={task.id} className="workspace-feature-choice">
                    <Checkbox
                      checked={checked}
                      disabled={
                        !checked &&
                        (!!task.unavailable ||
                          selected.length >= featureTaskLimit)
                      }
                      onCheckedChange={(value) =>
                        selectTask(task.id, value === true)
                      }
                    />
                    <span>
                      {task.reference} {task.title || privateLabel}
                      <small className="block">
                        {task.unavailable ||
                          [
                            privateLabel && "Private title",
                            task.archived && "Archived",
                            task.activity,
                            ...task.services,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                      </small>
                    </span>
                  </label>
                );
              })}
            </div>
            {(invalidSelection || selected.length === featureTaskLimit) && (
              <p className="feature-hint pt-2" role="status">
                {invalidSelection
                  ? !selected.length
                    ? "Select at least one available task."
                    : "Deselect unavailable tasks to continue."
                  : `A feature can include up to ${featureTaskLimit} tasks.`}
              </p>
            )}
          </div>
        )}
        {taskTitle && (
          <p className="feature-hint">
            This will link the existing task “{taskTitle}”. Its instructions and
            issue sync settings stay unchanged.
          </p>
        )}
        <label>
          What should someone be able to do?
          <Input
            required
            autoFocus={!workspace}
            maxLength={256}
            value={brief.title}
            onChange={(e) => set({ ...brief, title: e.target.value })}
            placeholder="Cancel an order before it ships"
          />
        </label>
        <label>
          How will you know it works?
          <Textarea
            required
            maxLength={8000}
            rows={3}
            value={brief.example}
            onChange={(e) => set({ ...brief, example: e.target.value })}
            placeholder="If the first response times out, retrying returns stock once and refunds the customer once."
          />
        </label>
        {brief.design && (
          <details>
            <summary>Design plan · revision {brief.design_revision}</summary>
            <p>{brief.design}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                set({ ...brief, design: undefined, design_revision: undefined })
              }
            >
              Remove from brief
            </Button>
          </details>
        )}
        {plan.data?.design &&
          plan.data.design_revision !== brief.design_revision && (
            <details>
              <summary>
                Published design · revision {plan.data.design_revision}
              </summary>
              <p>{plan.data.design}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => set({ ...brief, ...plan.data })}
              >
                Use this design
              </Button>
            </details>
          )}
        {plan.error && (
          <p className="feature-hint">
            Could not check for a newer design.{" "}
            <Button
              variant="link"
              type="button"
              className="h-auto p-0 text-inherit underline"
              onClick={() => void plan.refetch()}
            >
              Check again
            </Button>
          </p>
        )}
        <label>
          Out of scope
          <Textarea
            rows={2}
            maxLength={4000}
            value={brief.exclusions}
            onChange={(e) => set({ ...brief, exclusions: e.target.value })}
            placeholder="Leave shipped orders and returns unchanged."
          />
        </label>
        {!!project.repositories?.length && (
          <div>
            <h3>Service scope</h3>
            {project.repositories.map(({ name }) => (
              <div key={name} className="feature-service">
                <strong>{name}</strong>
                <div className="feature-modes" role="group" aria-label={name}>
                  {(["Unchanged", "Test", "Edit"] as const).map((mode) => (
                    <Button
                      size="sm"
                      variant="ghost"
                      type="button"
                      key={mode}
                      aria-pressed={
                        mode ===
                        (brief.services.includes(name)
                          ? "Edit"
                          : brief.test_services.includes(name)
                            ? "Test"
                            : "Unchanged")
                      }
                      onClick={() => scope(name, mode.toLowerCase())}
                    >
                      {mode}
                    </Button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        <label>
          Shared contracts
          <Input
            value={contracts}
            onChange={(e) => setContracts(e.target.value)}
            placeholder="OrderStatus.v1, RefundRequested.v2"
          />
        </label>
        <div className="feature-fields">
          <label>
            Owner
            <NativeSelect
              value={brief.owner}
              onChange={(e) =>
                set({
                  ...brief,
                  owner: e.target.value,
                  reviewer:
                    brief.risk !== "local" && brief.reviewer === e.target.value
                      ? ""
                      : brief.reviewer,
                })
              }
            >
              {!members.length && <option value="">Local operator</option>}
              {members.map((m) => (
                <option
                  key={m.user_id}
                  value={m.user_id}
                  disabled={locked && feature?.reviewer === m.user_id}
                >
                  {m.email}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label>
            Risk
            <NativeSelect
              disabled={locked}
              value={brief.risk}
              onChange={(e) =>
                set({
                  ...brief,
                  risk: e.target.value as FeatureBrief["risk"],
                  reviewer:
                    e.target.value !== "local" && brief.reviewer === brief.owner
                      ? ""
                      : brief.reviewer,
                })
              }
            >
              <option value="local">Local and reversible</option>
              <option value="shared">Shared behavior</option>
              <option value="critical">Critical change</option>
            </NativeSelect>
          </label>
          <label>
            Tester
            <NativeSelect
              disabled={locked && !!feature?.reviewer}
              value={brief.reviewer}
              onChange={(e) => set({ ...brief, reviewer: e.target.value })}
            >
              <option value="">
                {brief.risk === "local" ? "Owner" : "Choose before testing"}
              </option>
              {members
                .filter(
                  (m) => m.user_id !== brief.owner || brief.risk === "local",
                )
                .map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.email}
                  </option>
                ))}
            </NativeSelect>
          </label>
        </div>
        <p className="feature-hint">
          {locked
            ? "Ask a project administrator to change the tester or risk."
            : brief.risk === "local"
              ? "The owner can test this change."
              : "A separate developer must test this change before integration."}{" "}
          {feature
            ? "Saving reopens testing. Existing agent instructions stay unchanged."
            : "Saving a brief does not start a worker."}
        </p>
        {sameTester && !stale && (
          <p role="alert" className="feature-alert">
            The owner and tester are now the same person. Choose a different
            owner or tester before saving.
          </p>
        )}
        {stale && feature && roster && allowed && !closed && (
          <BriefComparison
            key={feature.revision}
            feature={feature}
            roster={roster}
            base={base.brief}
            draft={draft}
            onApply={(latest, merged) => {
              setBase({ brief: latest, revision: feature.revision });
              set(merged);
              setContracts(merged.contracts.join(", "));
              onRebase?.();
            }}
          />
        )}
        <div className="feature-actions">
          <Button type="submit" disabled={!canSave}>
            {feature ? "Save brief" : "Create feature"}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

function BriefComparison({
  feature,
  roster,
  base,
  draft,
  onApply,
}: {
  feature: Feature;
  roster: Roster;
  base: FeatureBrief;
  draft: FeatureBrief;
  onApply: (latest: FeatureBrief, merged: FeatureBrief) => void;
}) {
  const [choices, choose] = useState<BriefChoices>({});
  const latest = editableBrief(feature);
  const { changes, merged, ready } = mergeBrief(
    base,
    draft,
    latest,
    choices,
    roster.can_manage,
  );
  function value(brief: FeatureBrief, field: BriefField) {
    switch (field) {
      case "services":
        return (
          "Edit · " +
          (brief.services.join(", ") || "None") +
          "\nTest · " +
          (brief.test_services.join(", ") || "None")
        );
      case "contracts":
        return brief.contracts.join(", ") || "None";
      case "owner":
      case "reviewer":
        return (
          roster.items.find((m) => m.user_id === brief[field])?.email ||
          brief[field] ||
          (field === "owner" ? "Local operator" : "Unassigned")
        );
      case "design":
        return brief.design
          ? "Revision " + brief.design_revision + "\n" + brief.design
          : "None";
      default:
        return brief[field] || "None";
    }
  }
  return (
    <section
      className="feature-alert grid min-w-0 gap-3"
      aria-label="Compare brief changes"
    >
      <div role="status">
        <h3>The feature changed while you were editing</h3>
        <p className="feature-hint">
          {ready
            ? "Apply your edits to the latest revision, then review the brief before saving."
            : "Choose which version to keep for each conflicting field. Your draft is still in the form above."}
        </p>
      </div>
      {changes.map(({ field, label, choice, conflict, restricted }) => (
        <div key={field} className="grid min-w-0 gap-2 border-t pt-2">
          <h3>{label}</h3>
          <div className="feature-fields">
            {(["latest", "mine"] as const).map((side) => (
              <div key={side} className="min-w-0">
                <span className="feature-hint">
                  {side === "latest" ? "Latest" : "My draft"}
                </span>
                <p className="max-h-36 overflow-auto">
                  {value(side === "latest" ? latest : draft, field)}
                </p>
              </div>
            ))}
          </div>
          {conflict ? (
            <div
              role="group"
              aria-label={label}
              className="feature-modes w-fit"
            >
              <Button
                size="sm"
                variant="ghost"
                type="button"
                aria-pressed={choice === "latest"}
                onClick={() => choose({ ...choices, [field]: "latest" })}
              >
                Keep latest
              </Button>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                aria-pressed={choice === "mine"}
                disabled={restricted}
                onClick={() => choose({ ...choices, [field]: "mine" })}
              >
                Keep mine
              </Button>
            </div>
          ) : (
            <p className="feature-hint">
              {choice === "mine"
                ? "Keeping my edit"
                : "Keeping the latest edit"}
            </p>
          )}
          {conflict && restricted && (
            <p className="feature-hint">
              Only a project administrator can change this field.
            </p>
          )}
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        className="h-auto whitespace-normal"
        disabled={!ready}
        onClick={() => onApply(latest, merged)}
      >
        Apply edits to revision {feature.revision}
      </Button>
    </section>
  );
}
