import { projectsApi } from "./api";
import { keys } from "@/shared/query-keys";
import { ProjectInvitations } from "./members";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Plus,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { Empty, ErrorNotice, useRequestKey } from "@/shared/components";
import type { Project } from "@/shared/types";
import { workOptions } from "@/features/work/api";
import { workStage } from "@/features/work/stages";
import {
  projectAgentStatus,
  workspaceOptions,
} from "@/features/workspaces/api";

export function Projects({
  projects,
  onCreate,
}: {
  projects: Project[];
  onCreate: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const requestKey = useRequestKey();
  const sample = useMutation({
    mutationFn: () =>
      projectsApi.create(
        "Sample project",
        requestKey({ name: "Sample project", sample: true }),
        true,
      ),
    onSuccess: async (project) => {
      client.setQueryData<Project[]>(keys.projects, (old) => [
        ...(old || []).filter((p) => p.id !== project.id),
        project,
      ]);
      await navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project.id, section: "team" },
      });
      await client.invalidateQueries({ queryKey: keys.projects });
    },
  });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const pageSize = 20;
  const visible = projects.filter((p) =>
    p.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const pageCount = Math.ceil(visible.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, pageCount - 1));
  const start = currentPage * pageSize;
  const shown = visible.slice(start, start + pageSize);
  const changeSearch = (value: string) => {
    setSearch(value);
    setPage(0);
  };
  const newProject = (
    <Button onClick={onCreate} disabled={sample.isPending}>
      <Plus />
      New project
    </Button>
  );
  return (
    <>
      <ProjectInvitations />
      <div className="page-title">
        <h1>Projects</h1>
        {!!projects.length && newProject}
      </div>
      {!!projects.length && (
        <div className="inventory-toolbar">
          <span aria-live="polite">
            {search.trim()
              ? `${visible.length} of ${projects.length}`
              : projects.length}{" "}
            {projects.length === 1 ? "project" : "projects"}
          </span>
          <div className="compact-search">
            <Search size={14} />
            <Input
              className="h-8 pl-8 text-xs md:text-xs shadow-none"
              aria-label="Search projects"
              placeholder="Find a project…"
              value={search}
              onChange={(e) => changeSearch(e.target.value)}
            />
          </div>
        </div>
      )}
      {!projects.length && sample.isError && (
        <ErrorNotice error={sample.error} />
      )}
      {!projects.length ? (
        <Empty
          title="Getting started"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {newProject}
              <Button
                variant="outline"
                disabled={sample.isPending}
                onClick={() => sample.mutate()}
              >
                {sample.isPending
                  ? "Adding sample project…"
                  : "Add sample project"}
              </Button>
            </div>
          }
        >
          The sample includes three planned tasks. No agents run automatically.
        </Empty>
      ) : !visible.length ? (
        <Empty
          title="No matching projects"
          action={
            <Button variant="outline" onClick={() => changeSearch("")}>
              Clear search
            </Button>
          }
        >
          Try a different project name.
        </Empty>
      ) : (
        <div className="project-inventory">
          <div className="project-inventory-head">
            <span>Project</span>
            <span>Work pipeline</span>
            <span>Project Agent</span>
            <span />
          </div>
          {shown.map((p) => (
            <ProjectRow key={p.id} project={p} />
          ))}
        </div>
      )}
      {pageCount > 1 && (
        <nav
          aria-label="Project pages"
          className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground"
        >
          <span aria-live="polite">
            Showing {start + 1}–{start + shown.length} of {visible.length}{" "}
            projects
          </span>
          <div className="flex items-center gap-2">
            <TooltipButton
              aria-label="Previous page"
              size="icon"
              variant="outline"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              <ChevronLeft aria-hidden />
            </TooltipButton>
            <TooltipButton
              aria-label="Next page"
              size="icon"
              variant="outline"
              disabled={currentPage + 1 === pageCount}
              onClick={() => setPage(currentPage + 1)}
            >
              <ChevronRight aria-hidden />
            </TooltipButton>
          </div>
        </nav>
      )}
    </>
  );
}
function ProjectRow({ project }: { project: Project }) {
  const work = useQuery(workOptions(project.id));
  const workers = useQuery(workspaceOptions(project.id));
  const counts = (id: string) =>
    work.data?.filter((w) => workStage(w.state) === id).length ?? 0;
  const blocked = counts("blocked");
  return (
    <Link
      to="/projects/$projectId/$section"
      params={{ projectId: project.id, section: "team" }}
      className="project-inventory-row"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="project-tile">
          {project.name.slice(0, 2).toUpperCase()}
        </span>
        <div className="min-w-0">
          <h2 className="truncate font-medium" title={project.name}>
            {project.name}
          </h2>
          {work.isSuccess && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {work.data.length} work item{work.data.length === 1 ? "" : "s"}
            </p>
          )}
        </div>
      </div>
      <div className="project-pipeline">
        {work.isPending || work.isError ? (
          <span className="text-muted-foreground">
            {work.isError ? "Work status unavailable" : "Loading work…"}
          </span>
        ) : (
          <>
            <span>
              <i className="stage-dot stage-running" />
              {counts("running")} active
            </span>
            <span>
              <i className="stage-dot stage-review" />
              {counts("review")} review
            </span>
            <span>
              <i className="stage-dot stage-done" />
              {work.data?.filter((item) =>
                ["completed", "accepted"].includes(item.state.toLowerCase()),
              ).length ?? 0}{" "}
              accepted
            </span>
            {!!work.data?.some((item) => item.state === "closed") && (
              <span>
                {work.data.filter((item) => item.state === "closed").length}{" "}
                closed
              </span>
            )}
            {blocked > 0 && (
              <span className="text-amber-600 dark:text-amber-400">
                {blocked} {blocked === 1 ? "needs" : "need"} attention
              </span>
            )}
          </>
        )}
      </div>
      <span className="project-worker-count">
        {workers.isError ? (
          "Unavailable"
        ) : workers.isPending ? (
          "Loading…"
        ) : (
          <>
            <span className="sm:hidden">Project Agent · </span>
            {projectAgentStatus(
              workers.data.find((w) => w.project_agent || w.shared),
            )}
          </>
        )}
      </span>
      <ArrowUpRight size={15} className="text-muted-foreground" />
    </Link>
  );
}
