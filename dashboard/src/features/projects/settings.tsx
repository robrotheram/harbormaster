import { ExportProject } from "@/features/project-plans/controls";
import { ReviewPriorities } from "./review-priorities";
import { usePlatformAdmin, useUserSession } from "@/features/auth/session";
import { memberOptions } from "@/features/work/responsibility";
import { ProjectAudit } from "@/features/history/project-audit";
import { WorkerLimitSetting } from "@/features/workspaces/worker-limit";
import { featureKey } from "@/features/delivery/feature-api";
import { ProjectMembers } from "./members";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Tabs } from "radix-ui";
import {
  Check,
  ClipboardList,
  Copy,
  Settings2,
  Trash2,
  Users,
} from "lucide-react";
import { projectsApi } from "./api";
import { keys } from "@/shared/query-keys";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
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
        value={
          search.tab === "audit" && !canAudit
            ? "general"
            : (search.tab ?? "general")
        }
        onValueChange={(tab) =>
          void navigate({
            to: "/projects/$projectId/$section",
            params: { projectId: project.id, section: "settings" },
            search: {
              tab: tab === "members" || tab === "audit" ? tab : undefined,
            },
          })
        }
      >
        <Tabs.List aria-label="Project settings" className="settings-tabs">
          <Tabs.Trigger value="general">
            <Settings2 aria-hidden="true" className="size-4 shrink-0" />
            General
          </Tabs.Trigger>
          <Tabs.Trigger value="members">
            <Users aria-hidden />
            Members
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
        <Tabs.Content
          value="members"
          className="pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ProjectMembers key={project.id} project={project.id} />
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

function ReviewPolicySetting({ project }: { project: Project }) {
  const client = useQueryClient();
  // Older projects may still return "ci". Keep the stored value for the
  // concurrency check while displaying the corresponding local choice.
  const previous = project.review_policy ?? "";
  const current = previous === "ci" ? "" : previous;
  type Change = { policy: typeof current; previous: typeof previous };
  const [draft, setDraft] = useState<{
    previous: typeof previous;
    provider: boolean;
    waitForCI: boolean;
  }>();
  const stale = draft && draft.previous !== previous;
  const { provider, waitForCI } =
    draft && !stale
      ? draft
      : {
          provider: current === "provider",
          waitForCI: current === "require_ci",
        };
  const value = provider ? "provider" : waitForCI ? "require_ci" : "";
  function select(next: { provider?: boolean; waitForCI?: boolean }) {
    setDraft({ provider, waitForCI, previous, ...next });
    save.reset();
  }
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
      <h3 id="project-review-policy" className="settings-panel-title">
        Review policy
      </h3>
      <div className="grid justify-items-start gap-3">
        <div>
          <label className="min-h-8">
            <Checkbox
              aria-describedby="review-ci-help"
              checked={!provider && waitForCI}
              disabled={save.isPending || provider}
              onCheckedChange={(checked) =>
                select({ waitForCI: checked === true })
              }
            />
            Wait for CI builds to pass
          </label>
          <p className="form-note pl-6" id="review-ci-help">
            {provider
              ? "GitHub or GitLab controls required checks."
              : "Require passing checks on linked changes before local approval and integration."}
          </p>
        </div>
        <div>
          <label className="min-h-8">
            <Checkbox
              aria-describedby="review-provider-help"
              checked={provider}
              disabled={save.isPending}
              onCheckedChange={(checked) =>
                select({ provider: checked === true })
              }
            />
            Review and merge on GitHub or GitLab
          </label>
          <p className="form-note pl-6" id="review-provider-help">
            Disables local approval and integration for every task in this
            project.
          </p>
        </div>
        <Button
          size="lg"
          disabled={save.isPending || value === current}
          onClick={() => save.mutate({ policy: value, previous })}
        >
          {save.isPending ? "Saving…" : "Save policy"}
        </Button>
        {stale && (
          <p role="alert">
            The review policy changed. Check the current settings before saving.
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
      </div>
    </section>
  );
}

function AppDeployments({ project }: { project: Project }) {
  const queryClient = useQueryClient();
  const canRetry = usePlatformAdmin();
  const setup = useMutation({
    mutationFn: () =>
      request(`/projects/${encodeURIComponent(project.id)}/namespace`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.projects }),
  });
  return (
    <div className="space-y-2 border-t pt-3">
      <details className="open:space-y-2">
        <summary className="w-fit text-sm leading-6 font-medium">
          App deployments
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {project.namespace_ready ? "Setup complete" : "Setup incomplete"}
          </span>
        </summary>
        <p className="max-w-prose text-sm text-muted-foreground">
          Kubernetes groups this project’s apps in a separate space called a
          namespace. Use this name to find them in the cluster.
        </p>
        <code className="select-all wrap-anywhere">
          {project.deployment_namespace}
        </code>
      </details>
      {!project.namespace_ready &&
        (canRetry ? (
          <Button
            variant="outline"
            onClick={() => setup.mutate()}
            disabled={setup.isPending}
          >
            {setup.isPending
              ? "Preparing deployments…"
              : "Retry deployment setup"}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            Ask a platform administrator to finish setup before deploying apps.
          </p>
        ))}
      {setup.isError && <ErrorNotice error={setup.error} />}
    </div>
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
  const retainedApps =
    "Any shared agent, deployed apps and their Kubernetes namespace stay in place.";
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
            size="lg"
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
        {project.deployment_namespace && <AppDeployments project={project} />}
      </section>
      {canManage && <ReviewPolicySetting project={project} />}
      {canManage && <ReviewPriorities project={project} />}
      {canManage && <WorkerLimitSetting project={project.id} />}
      <section aria-label="Project actions" className="settings-panel">
        <ExportProject project={project} />
        <div className="project-action-row border-t pt-4">
          <div className="max-w-prose space-y-1">
            <p className="font-medium">
              Remove this project from Harbormaster.
            </p>
            <p className="text-sm text-muted-foreground">
              Project workers and active runs stop.{" "}
              {project.deployment_namespace
                ? retainedApps
                : "Private disks and saved evidence remain on the host."}
            </p>
          </div>
          <Button
            variant="destructive"
            disabled={!canManage || deletion.isPending}
            onClick={() => {
              setConfirmation("");
              deletion.reset();
              setConfirming(true);
            }}
          >
            <Trash2 aria-hidden="true" data-icon="inline-start" />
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
            Remove <strong>{project.name}</strong> from Harbormaster. All its
            workers will stop, including any active runs.{" "}
            {project.deployment_namespace && retainedApps}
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
            <label>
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
                <Trash2 aria-hidden="true" data-icon="inline-start" />
                {deletion.isPending ? "Deleting project…" : "Delete project"}
              </Button>
            </div>
          </Form>
        </Modal>
      )}
    </div>
  );
}
