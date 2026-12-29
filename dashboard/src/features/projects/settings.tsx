import { ExportProject } from "@/features/project-plans/controls";
import { ReviewPriorities } from "./review-priorities";
import { useUserSession } from "@/features/auth/session";
import { memberOptions } from "@/features/work/responsibility";
import { ProjectAudit } from "@/features/history/project-audit";
import { WorkerLimitSetting } from "@/features/workspaces/worker-limit";
import { featureKey } from "@/features/delivery/feature-api";
import { ProjectMembers } from "./members";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Tabs } from "radix-ui";
import { Check, ClipboardList, Copy, Settings2 } from "lucide-react";
import { projectsApi } from "./api";
import { keys } from "@/shared/query-keys";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useState } from "react";
import { ErrorNotice, Modal, Form } from "@/shared/components";
import { APIError, request } from "@/shared/http";
import type { Project } from "@/shared/types";

function ProjectIdentifier({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <span className="shrink-0">Project ID</span>
      <code className="min-w-0 select-all truncate" title={id}>
        {id}
      </code>
      <TooltipButton
        variant="ghost"
        size="icon-sm"
        aria-label="Copy project ID"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(id);
            setCopied(true);
            setError(false);
          } catch {
            setError(true);
          }
        }}
      >
        {copied && !error ? <Check aria-hidden /> : <Copy aria-hidden />}
      </TooltipButton>
      {copied && !error && (
        <span role="status" className="sr-only">
          Project ID copied.
        </span>
      )}
      {error && <span role="alert">Select the ID to copy it.</span>}
    </div>
  );
}

export function ProjectSettings({ project }: { project: Project }) {
  const session = useUserSession();
  const members = useQuery(memberOptions(project.id));
  const canAudit =
    session.status === "local" ||
    (members.data?.can_manage === true && !members.isError);
  const search = useSearch({ from: "/projects/$projectId/$section" });
  const navigate = useNavigate();
  return (
    <div className="min-w-0">
      <div className="page-title">
        <h1>Project settings</h1>
        <ProjectIdentifier key={project.id} id={project.id} />
      </div>
      <Tabs.Root
        value={canAudit && search.tab === "audit" ? "audit" : "general"}
        onValueChange={(tab) =>
          void navigate({
            to: "/projects/$projectId/$section",
            params: { projectId: project.id, section: "settings" },
            search: {
              tab: tab === "audit" ? tab : undefined,
            },
          })
        }
      >
        <Tabs.List aria-label="Project settings" className="settings-tabs">
          <Tabs.Trigger value="general">
            <Settings2 aria-hidden="true" className="size-4 shrink-0" />
            General
          </Tabs.Trigger>
          {canAudit && (
            <Tabs.Trigger value="audit">
              <ClipboardList aria-hidden="true" className="size-4 shrink-0" />
              Audit
            </Tabs.Trigger>
          )}
        </Tabs.List>
        <Tabs.Content
          value="general"
          className="pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <GeneralSettings key={project.id} project={project} />
        </Tabs.Content>
        {canAudit && (
          <Tabs.Content
            value="audit"
            className="pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ProjectAudit key={project.id} project={project} />
          </Tabs.Content>
        )}
      </Tabs.Root>
    </div>
  );
}
const reviewRules = {
  "": "Approve and integrate locally in Harbormaster. Linked CI checks are informational. GitHub or GitLab enforces its own merge rules.",
  provider:
    "Approve and merge in GitHub or GitLab under the repository’s rules. Harbormaster shows CI status and disables local approval and integration.",
};

function ReviewPolicySetting({ project }: { project: Project }) {
  const client = useQueryClient();
  // Older projects may still return "ci". Keep the stored value for the
  // concurrency check while displaying the corresponding local choice.
  const previous = project.review_policy ?? "";
  const current = previous === "provider" ? "provider" : "";
  type Change = { policy: keyof typeof reviewRules; previous: typeof previous };
  const [draft, setDraft] = useState<Change>();
  const stale = draft && draft.previous !== previous;
  const value = draft && !stale ? draft.policy : current;
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: keys.projects }),
      client.invalidateQueries({ queryKey: featureKey(project.id) }),
    ]);
  const save = useMutation({
    mutationFn: (change: Change) =>
      request<Project>(
        `/projects/${encodeURIComponent(project.id)}/review-policy`,
        change,
      ),
    onSuccess: async (updated) => {
      await client.cancelQueries({ queryKey: keys.projects });
      client.setQueryData<Project[]>(keys.projects, (items) =>
        items?.map((p) =>
          p.id === updated.id
            ? { ...p, review_policy: updated.review_policy }
            : p,
        ),
      );
      setDraft(undefined);
      await refresh();
    },
    onError: async (error) => {
      if (error instanceof APIError && error.code === "REVIEW_POLICY_CHANGED") {
        setDraft(undefined);
        await refresh();
      }
    },
  });
  return (
    <section className="settings-panel" aria-labelledby="project-review-policy">
      <form
        className="project-name-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft && value !== current && !save.isPending) save.mutate(draft);
        }}
      >
        <label className="min-w-0">
          <span id="project-review-policy">Project review policy</span>
          <NativeSelect
            aria-describedby="review-policy-help"
            value={value}
            disabled={save.isPending}
            onChange={(event) => {
              setDraft({
                policy: event.target.value === "provider" ? "provider" : "",
                previous,
              });
              save.reset();
            }}
          >
            <option value="">Local review</option>
            <option value="provider">GitHub or GitLab review</option>
          </NativeSelect>
        </label>
        <Button disabled={save.isPending || value === current}>
          {save.isPending ? "Saving…" : "Save policy"}
        </Button>
        <p
          id="review-policy-help"
          className="form-note max-w-prose"
          aria-live="polite"
        >
          Applies to every worktree in this project. {reviewRules[value]}
        </p>
        {stale && (
          <p role="alert">
            The project policy changed. Review the current selection before
            choosing another policy.
          </p>
        )}
        {save.isError && (
          <div className="col-span-full">
            <ErrorNotice error={save.error} />
          </div>
        )}
        {save.isSuccess && current === save.variables.policy && (
          <p role="status">Review policy saved.</p>
        )}
      </form>
    </section>
  );
}

function GeneralSettings({ project }: { project: Project }) {
  const queryClient = useQueryClient();
  const session = useUserSession();
  const members = useQuery(memberOptions(project.id));
  const canManage =
    session.status === "local" ||
    (members.data?.can_manage === true && !members.isError);
  const navigate = useNavigate();
  const [name, setName] = useState(project.name);
  const [saved, setSaved] = useState(false);
  const validName =
    !!name.trim() &&
    new TextEncoder().encode(name.trim()).length <= 80 &&
    !/[\r\n\0]/.test(name);
  const rename = useMutation({
    mutationFn: () => projectsApi.rename(project.id, name.trim()),
    onSuccess: async (updated) => {
      setName(updated.name);
      setSaved(true);
      queryClient.setQueryData<Project[]>(keys.projects, (items) =>
        items?.map((p) => (p.id === updated.id ? updated : p)),
      );
      await queryClient.invalidateQueries({ queryKey: keys.projects });
    },
  });
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const namespace = useMutation({
    mutationFn: () =>
      request(`/projects/${encodeURIComponent(project.id)}/namespace`, {}),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const deletion = useMutation({
    mutationFn: () =>
      request(`/projects/${encodeURIComponent(project.id)}/delete`, {
        confirm_id: project.id,
      }),
    onSuccess: async () => {
      await queryClient.cancelQueries({ queryKey: keys.project(project.id) });
      queryClient.removeQueries({ queryKey: keys.project(project.id) });
      queryClient.setQueryData<Project[]>(keys.projects, (old) =>
        old?.filter((p) => p.id !== project.id),
      );
      try {
        if (localStorage.getItem("workbench.last-project") === project.id)
          localStorage.removeItem("workbench.last-project");
      } catch {}
      await navigate({ to: "/projects" });
      await queryClient.invalidateQueries({ queryKey: keys.projects });
    },
  });
  return (
    <div className="space-y-4">
      {!canManage && !members.isPending && (
        <p className="text-sm text-muted-foreground">
          Only project administrators can rename or delete this project.
        </p>
      )}
      <section aria-labelledby="project-details" className="settings-panel">
        <h2 id="project-details" className="sr-only">
          Project details
        </h2>
        <form
          className="project-name-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              canManage &&
              validName &&
              !rename.isPending &&
              name.trim() !== project.name
            )
              rename.mutate();
          }}
        >
          <label>
            Project name
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSaved(false);
              }}
              disabled={!canManage || rename.isPending}
              required
              aria-describedby="project-name-help"
            />
          </label>
          <Button
            disabled={
              !canManage ||
              !validName ||
              name.trim() === project.name ||
              rename.isPending
            }
          >
            {rename.isPending ? "Saving…" : "Save name"}
          </Button>
          <p id="project-name-help" className="form-note">
            Renaming keeps your workers and history.
          </p>
          {!validName && name.trim() && (
            <p role="alert" className="text-sm text-destructive">
              Use a shorter name without line breaks.
            </p>
          )}
          {rename.isError && <ErrorNotice error={rename.error} />}
          {saved && <p role="status">Project renamed.</p>}
        </form>
        {project.deployment_namespace && (
          <dl className="project-setting-facts">
            <dt className="text-muted-foreground">Application namespace</dt>
            <dd className="min-w-0 space-y-2">
              <p className="identifier">{project.deployment_namespace}</p>
              <p className="text-sm text-muted-foreground">
                {project.namespace_ready
                  ? "Ready for application deployments. The agent workspace is shared."
                  : "Namespace setup is incomplete."}
              </p>
              {!project.namespace_ready && (
                <Button
                  onClick={() => namespace.mutate()}
                  disabled={namespace.isPending}
                >
                  {namespace.isPending
                    ? "Preparing namespace…"
                    : "Retry namespace setup"}
                </Button>
              )}
              {namespace.isError && <ErrorNotice error={namespace.error} />}
            </dd>
          </dl>
        )}
      </section>
      <ExportProject project={project} />
      {canManage && <ReviewPolicySetting project={project} />}
      {canManage && <ReviewPriorities key={project.id} project={project} />}
      {canManage && <WorkerLimitSetting project={project.id} />}
      <ProjectMembers project={project.id} />
      <section aria-labelledby="delete-project" className="settings-panel">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="delete-project" className="sr-only">
              Delete project
            </h2>
            <p className="max-w-prose text-sm leading-6 text-muted-foreground">
              {project.deployment_namespace
                ? "Remove this project from Harbormaster. The shared agent, deployment namespace and deployed applications are retained."
                : "Remove this project and stop all its workers, including any active runs. Private disks and saved evidence remain on the host."}
            </p>
          </div>
          <Button
            className="text-destructive"
            variant="outline"
            disabled={!canManage || deletion.isPending}
            onClick={() => {
              setConfirmation("");
              deletion.reset();
              setConfirming(true);
            }}
          >
            {deletion.isPending ? "Deleting project…" : "Delete project"}
          </Button>
        </div>
      </section>
      {confirming && (
        <Modal
          title="Delete project?"
          onClose={() => {
            if (!deletion.isPending) setConfirming(false);
          }}
          closeOnEscape={!deletion.isPending}
          closeDisabled={deletion.isPending}
        >
          <p className="break-words text-sm">
            Remove <strong>{project.name}</strong> from Harbormaster.
            {project.deployment_namespace
              ? " The shared agent, deployment namespace and deployed applications are retained."
              : " All its workers will stop, including any active runs."}
          </p>
          <p className="text-sm text-muted-foreground">
            Private disks and saved evidence remain on the host. You cannot
            restore the project from this screen.
          </p>
          <Form
            onSubmit={() => {
              if (
                canManage &&
                confirmation === project.name &&
                !deletion.isPending
              )
                deletion.mutate();
            }}
          >
            <label className="block space-y-2 text-sm">
              <span>Type the project name to confirm</span>
              <Input
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                disabled={!canManage || deletion.isPending}
              />
            </label>
            {deletion.isError && <ErrorNotice error={deletion.error} />}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={deletion.isPending}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={
                  !canManage ||
                  deletion.isPending ||
                  confirmation !== project.name
                }
              >
                {deletion.isPending ? "Deleting project…" : "Delete project"}
              </Button>
            </div>
          </Form>
        </Modal>
      )}
    </div>
  );
}
