import { type ReactNode, useState } from "react";
import { Tabs } from "radix-ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Download, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice, Form, Modal, useRequestKey } from "@/shared/components";
import { keys } from "@/shared/query-keys";
import { APIError, request } from "@/shared/http";
import type { Project } from "@/shared/types";
import { workPages } from "@/features/work/api";
import type { BoardCard } from "@/features/delivery/board-api";
import { downloadPlan, exportPlan, readPlan, type Plan } from "./plan";
import starter from "./london-weather.json";

function useCreateFromPlan({
  firstProjectOnly = false,
  onCreated,
}: {
  firstProjectOnly?: boolean;
  onCreated?: (project: Project) => void;
}) {
  const key = useRequestKey();
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (plan: Plan) =>
      request<Project>("/projects/import", {
        plan,
        ...(firstProjectOnly ? { first_project_only: true } : {}),
        idempotency_key: key(plan),
      }),
    onError: (error) => {
      if (error instanceof APIError && error.code === "PROJECT_ALREADY_EXISTS")
        void client.invalidateQueries({ queryKey: keys.projects });
    },
    onSuccess: async (project) => {
      client.setQueryData<Project[]>(keys.projects, (old) => [
        ...(old || []).filter((p) => p.id !== project.id),
        project,
      ]);
      if (onCreated) onCreated(project);
      else
        await navigate({
          to: "/projects/$projectId/$section",
          params: { projectId: project.id, section: "team" },
        });
      await client.invalidateQueries({ queryKey: keys.projects });
    },
  });
}

export function ProjectActions({
  showSample,
  onCreate,
}: {
  showSample: boolean;
  onCreate: () => void;
}) {
  const sample = useCreateFromPlan({ firstProjectOnly: true });
  return (
    <>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {showSample && (
          <Button
            variant="outline"
            disabled={sample.isPending}
            onClick={() => sample.mutate(starter)}
          >
            {sample.isPending ? "Adding sample project…" : "Add sample project"}
          </Button>
        )}
        <Button onClick={onCreate} disabled={sample.isPending}>
          <Plus aria-hidden />
          New project
        </Button>
      </div>
      {sample.isError && <ErrorNotice error={sample.error} />}
    </>
  );
}

export function NewProjectDialog({
  children,
  creating,
  onClose,
  onCreated,
}: {
  children: ReactNode;
  creating: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
}) {
  const importing = useCreateFromPlan({ onCreated });
  const pending = creating || importing.isPending;
  return (
    <Modal title="Create project" onClose={onClose} closeDisabled={pending}>
      <Tabs.Root defaultValue="blank" className="min-w-0">
        <Tabs.List aria-label="Project source" className="settings-tabs">
          <Tabs.Trigger value="blank" disabled={pending}>
            Blank project
          </Tabs.Trigger>
          <Tabs.Trigger value="import" disabled={pending}>
            Import project
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="blank" className="pt-4">
          {children}
        </Tabs.Content>
        <Tabs.Content
          value="import"
          forceMount
          className="pt-4 data-[state=inactive]:hidden"
        >
          <ImportProject create={importing} />
        </Tabs.Content>
      </Tabs.Root>
    </Modal>
  );
}

function ImportProject({
  create,
}: {
  create: ReturnType<typeof useCreateFromPlan>;
}) {
  const [plan, setPlan] = useState<Plan>();
  const load = useMutation({ mutationFn: readPlan, onSuccess: setPlan });
  return (
    <Form
      onSubmit={() => {
        if (plan && plan.name.trim() && !create.isPending)
          create.mutate({ ...plan, name: plan.name.trim() });
      }}
    >
      {!plan ? (
        <>
          <label>
            Project file (.json)
            <Input
              type="file"
              accept=".json,application/json"
              disabled={load.isPending}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) load.mutate(file);
              }}
            />
          </label>
          <p className="form-note">
            Use a JSON file exported from project settings. You can review the
            tasks before creating the project.
          </p>
          {load.isError && <ErrorNotice error={load.error} />}
        </>
      ) : (
        <>
          <label>
            Project name
            <Input
              autoFocus
              required
              maxLength={80}
              value={plan.name}
              disabled={create.isPending}
              onChange={(e) => {
                setPlan({ ...plan, name: e.target.value });
                create.reset();
              }}
            />
          </label>
          <ol className="max-h-52 list-decimal space-y-1 overflow-auto pl-8 text-sm wrap-anywhere">
            {plan.tasks.map((task, i) => (
              <li key={i}>{task.title}</li>
            ))}
          </ol>
          <p className="form-note">
            Creates a new project with {plan.tasks.length} planned{" "}
            {plan.tasks.length === 1 ? "task" : "tasks"}. No agents run
            automatically.
          </p>
          {create.isError && <ErrorNotice error={create.error} />}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={create.isPending}
              onClick={() => {
                create.reset();
                load.reset();
                setPlan(undefined);
              }}
            >
              Choose another file
            </Button>
            <Button
              type="submit"
              disabled={create.isPending || !plan.name.trim()}
            >
              {create.isPending ? "Creating…" : "Create project"}
            </Button>
          </div>
        </>
      )}
    </Form>
  );
}

export function ExportProject({ project }: { project: Project }) {
  const save = useMutation({
    mutationFn: async () =>
      exportPlan(
        project.name,
        await workPages<BoardCard>("/board", project.id),
      ),
    onSuccess: downloadPlan,
  });
  return (
    <>
      <div className="project-action-row">
        <div className="max-w-prose space-y-1">
          <p className="font-medium">
            Download the project name and visible, unarchived tasks as JSON.
          </p>
          <p className="text-sm text-muted-foreground">
            Files, repositories, credentials and run history stay here. Check
            task descriptions before sharing.
          </p>
        </div>
        <Button
          variant="outline"
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          <Download aria-hidden data-icon="inline-start" />
          {save.isPending ? "Exporting…" : "Export project"}
        </Button>
      </div>
      {save.isError && <ErrorNotice error={save.error} />}
    </>
  );
}
