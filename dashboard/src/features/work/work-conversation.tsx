import { usePersonalWork } from "./personal-work";
import {
  isPersonalBuild,
  spaceForWork,
  useBuildSpaces,
} from "@/features/build/use-build-spaces";
import { outputsOnlyFor } from "./thread-context";
import { ThreadPanelLayout } from "./thread-panel";
import { ProjectThreadList } from "./project-threads";
import { AgentOptions, useAgentTarget } from "./project-agent";
import { useThreadBoard, useThreadTitles } from "./thread-titles";
import { useState, useEffect, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice, Form, useRequestKey } from "@/shared/components";
import type { Project } from "@/shared/types";
import { WorkConversation } from "./work-thread";
import { workApi, workKeys, workOptions, type WorkItem } from "./api";
import { startsInWorkspace, workProfiles, type WorkProfile } from "./profiles";

export function Work({ project }: { project: Project }) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const personal = usePersonalWork();
  const selected = search.work ?? personal.lastThread;
  useEffect(() => {
    personal.setLastThread(selected);
  }, [selected]);
  const query = useQuery(workOptions(project.id));
  const current = query.data?.find((i) => i.id === selected);
  const { cards } = useThreadBoard(project.id);
  const spaces = useBuildSpaces(project.id);
  const shared = outputsOnlyFor(cards.get(selected)?.work);
  const personalBuild = isPersonalBuild(current) && !shared;
  const space =
    personalBuild && spaces.isSuccess
      ? spaceForWork(spaces.data, selected)
      : undefined;
  const { titles } = useThreadTitles(
    project.id,
    current && !shared ? [current] : [],
    cards,
  );
  const [worklist, setWorklist] = useState(false);
  function select(id: string, openWorkspace = false) {
    setWorklist(false);
    void navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project.id, section: "work" },
      search: { work: id, view: openWorkspace ? "workspace" : undefined },
    });
  }
  function resetFilters() {
    personal.setThreadFilters({
      term: "",
      stage: "all",
      workspace: "",
      limit: 20,
    });
  }
  const render = (compact: boolean, hideButton?: ReactNode) => (
    <ProjectThreadList
      project={project.id}
      active={selected ? "work:" + selected : ""}
      compact={compact}
      hideButton={hideButton}
      onSelect={() => setWorklist(false)}
    />
  );
  return (
    <div className="work-page">
      <h1 className="sr-only">Project work</h1>
      <ThreadPanelLayout
        active={!personalBuild && !(selected && query.isPending)}
        hasConversation={!!selected}
        preference="thread"
        worklist={worklist}
        setWorklist={setWorklist}
        renderList={(hide) => render(false, hide)}
        renderCompact={() => render(true)}
      >
        {(mobileSwitch) =>
          selected ? (
            <WorkConversation
              build={
                personalBuild
                  ? {
                      space,
                      spaces: spaces.isSuccess ? spaces.data : undefined,
                    }
                  : undefined
              }
              mobileThreadSwitch={mobileSwitch}
              key={selected}
              project={project}
              id={selected}
              title={titles.get(selected)}
              owner={cards.get(selected)?.owner}
              taskNumber={cards.get(selected)?.number}
              onArchiveChange={(archived) => {
                if (archived && personalBuild)
                  void navigate({
                    to: "/projects/$projectId/$section",
                    params: { projectId: project.id, section: "build" },
                    search: { space: space?.id },
                  });
                else if (archived) select("");
                else resetFilters();
              }}
            />
          ) : (
            <div className="new-thread-surface">
              <NewConversation
                project={project}
                onCreated={(item) => {
                  personal.focusComposer.current = item.id;
                  resetFilters();
                  select(item.id, startsInWorkspace(item.kind));
                }}
              />
            </div>
          )
        }
      </ThreadPanelLayout>
    </div>
  );
}
function NewConversation({
  project,
  onCreated,
}: {
  project: Project;
  onCreated: (item: WorkItem) => void;
}) {
  const target = useAgentTarget(project.id);
  const [kind, setKind] = useState<WorkProfile>("software");
  const [outputs, setOutputs] = useState("");
  const key = useRequestKey();
  const client = useQueryClient();
  const outputPaths = outputs
    .split(/\r?\n/)
    .map((path) => path.trim())
    .filter(Boolean);
  const tooManyOutputs = outputPaths.length > 32;
  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        project_id: project.id,
        workspace_id: target.workspace,
        ...target.selection,
        reasoning_effort: target.selection?.reasoning_effort || undefined,
        empty_thread: true as const,
        kind,
        artifact_paths: outputPaths,
      };
      return workApi.create(payload, key(payload));
    },
    onSuccess: async (item) => {
      await client.invalidateQueries({ queryKey: workKeys.list(project.id) });
      await client.invalidateQueries({
        queryKey: ["project", project.id, "workspaces"],
      });
      onCreated(item);
    },
  });
  const canSend = !mutation.isPending && target.canSubmit && !tooManyOutputs;
  return (
    <section className="conversation-new" aria-label="New work conversation">
      <h2 className="conversation-intro">New thread</h2>
      <p className="text-sm text-muted-foreground">
        Your team can review changes and retained files. Only you and
        administrators can read the chat.
      </p>
      <Form
        onSubmit={() => {
          if (canSend) mutation.mutate();
        }}
      >
        <AgentOptions target={target} pending={mutation.isPending} />
        <div className="conversation-new-options">
          <label>
            Work profile
            <NativeSelect
              aria-label="Work profile"
              value={kind}
              onChange={(e) => setKind(e.target.value as WorkProfile)}
              disabled={mutation.isPending}
            >
              {workProfiles.map(({ kind, label }) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
        <details className="conversation-output-settings">
          <summary>Keep specific output files</summary>
          <label>
            Retained output paths
            <Textarea
              rows={3}
              aria-invalid={tooManyOutputs || undefined}
              aria-describedby="new-work-outputs-help"
              value={outputs}
              onChange={(e) => setOutputs(e.target.value)}
              placeholder={"outputs/report.md\noutputs/results.json"}
              disabled={mutation.isPending}
            />
          </label>
          <p id="new-work-outputs-help">
            One worker file per line, up to 32. Ask the agent to create these
            files. Each run saves a separate copy for review.
          </p>
          {tooManyOutputs && (
            <p className="text-sm text-destructive" role="alert">
              You selected {outputPaths.length} output files. Keep at most 32
              paths before creating the thread.
            </p>
          )}
        </details>

        {mutation.isError && <ErrorNotice error={mutation.error} />}
        <div className="mt-3 flex justify-end">
          <Button disabled={!canSend}>
            {mutation.isPending ? "Creating…" : "Create thread"}
          </Button>
        </div>
      </Form>
    </section>
  );
}
