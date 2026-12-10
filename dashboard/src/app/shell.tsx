import { PersonalWorkProvider } from "@/features/work/personal-work";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Boxes,
  Plus,
  Server,
  Cable,
  BookOpen,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronRight,
  ChevronDown,
  Check,
  Sun,
  Moon,
  FolderGit2,
  Files,
  Factory as FactoryIcon,
  Settings2,
  Layers3,
  Presentation,
  ListChecks,
  Bot,
  X,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { SidebarTooltip } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Empty,
  ErrorNotice,
  Form,
  Modal,
  useRequestKey,
} from "@/shared/components";
import { keys } from "@/shared/query-keys";
import { projectsApi } from "@/features/projects/api";
import { HealthSummary } from "@/features/platform/health-summary";
import { usePlatformAdmin } from "@/features/auth/session";
import type { PlatformTab } from "@/features/platform/platform-page";
import { cn } from "@/lib/utils";
import { UserProfileMenu } from "@/features/auth/user-profile";
import type { DesignSidebarHost } from "@/features/design-room/sidebar";
import type { Project, Section } from "@/shared/types";
const DesignRoom = lazy(() => import("@/features/design-room/design-room"));
const ProjectFiles = lazy(() =>
  import("@/features/project-files/project-files").then((m) => ({
    default: m.ProjectFiles,
  })),
);
const ProjectSettings = lazy(() =>
  import("@/features/projects/settings").then((m) => ({
    default: m.ProjectSettings,
  })),
);
const WorkerPage = lazy(() =>
  import("@/features/workspaces/worker-page").then((m) => ({
    default: m.WorkerPage,
  })),
);
const Workspaces = lazy(() =>
  import("@/features/workspaces/workspaces").then((m) => ({
    default: m.Workspaces,
  })),
);
const PlatformPage = lazy(() =>
  import("@/features/platform/platform-page").then((m) => ({
    default: m.PlatformPage,
  })),
);
const Projects = lazy(() =>
  import("@/features/projects/projects").then((m) => ({ default: m.Projects })),
);
const GettingStarted = lazy(() =>
  import("@/features/platform/platform").then((m) => ({
    default: m.GettingStarted,
  })),
);
const Work = lazy(() =>
  import("@/features/work/work").then((m) => ({ default: m.Work })),
);
const ProjectCompanion = lazy(() =>
  import("@/features/project-assistant/companion").then((m) => ({
    default: m.ProjectCompanion,
  })),
);
const Delivery = lazy(() =>
  import("@/features/delivery/delivery").then((m) => ({ default: m.Delivery })),
);
const Connections = lazy(() =>
  import("@/features/connections/connections").then((m) => ({
    default: m.Connections,
  })),
);
const sections = [
  { id: "team", label: "Overview", icon: Layers3 },
  { id: "design", label: "Design room", icon: Presentation },
  { id: "work", label: "Workspace", icon: ListChecks },
  { id: "files", label: "Project files", icon: Files },
  { id: "workspaces", label: "Workers", icon: Boxes },
  { id: "settings", label: "Settings", icon: Settings2 },
  { id: "assistant", label: "Project assistant", icon: Bot },
] as const;

export function ProjectShell({
  projectID,
  platformTab = "workers",
  section = "work",
  globalPage,
  workerID,
  workerPanel,
}: {
  projectID?: string;
  workerID?: string;
  workerPanel?: "environment" | "datasets" | "settings" | "activity";
  platformTab?: PlatformTab;
  section?: string;
  globalPage?: "platform" | "help" | "repositories" | "connections";
}) {
  const projects = useQuery({
    queryKey: keys.projects,
    queryFn: ({ signal }) => projectsApi.list(signal),
    staleTime: 15000,
  });
  const navigate = useNavigate();
  const [create, setCreate] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [designSidebar, setDesignSidebar] = useState<HTMLDivElement | null>(
    null,
  );
  const mobileTrigger = useRef<HTMLButtonElement>(null);
  const pathname = useLocation({ select: (location) => location.pathname });
  const mobileOpenedAt = useRef(pathname);
  const isAdmin = usePlatformAdmin();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("workbench.sidebar-collapsed") !== "false";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("workbench.sidebar-collapsed", String(collapsed));
    } catch {}
  }, [collapsed]);
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem("workbench.theme") !== "light";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    try {
      localStorage.setItem("workbench.theme", dark ? "dark" : "light");
    } catch {}
  }, [dark]);
  const project = projects.data?.find((p) => p.id === projectID);
  const platform = globalPage === "platform";
  const help = globalPage === "help" || section === "help";
  const repositories =
    globalPage === "connections" ||
    globalPage === "repositories" ||
    section === "repositories";
  const isGlobal = platform || repositories || help || !projectID;
  const selected = sections.find(
    (s) =>
      s.id ===
      (section === "homes"
        ? "workspaces"
        : section === "board"
          ? "team"
          : section),
  );
  const heading = platform
    ? "Platform"
    : repositories
      ? "Connections"
      : help
        ? "Docs"
        : !projectID
          ? "Projects"
          : project?.name || "Project";
  const inProject = !isGlobal && !!project;
  const projectsBlocked =
    projects.isError && (!projects.data || (!isGlobal && !project));
  const independentPage = platform || help || repositories;
  const [lastProjectID, setLastProjectID] = useState(() => {
    try {
      return localStorage.getItem("workbench.last-project") || "";
    } catch {
      return "";
    }
  });
  // Global pages retain the user's project context. Resolve it against the
  // current list so a removed or inaccessible project never leaves dead links.
  const navigationProject =
    project ||
    projects.data?.find((p) => p.id === lastProjectID) ||
    projects.data?.[0];
  useEffect(() => {
    if (!navigationProject) return;
    setLastProjectID(navigationProject.id);
    try {
      localStorage.setItem("workbench.last-project", navigationProject.id);
    } catch {}
  }, [navigationProject?.id]);
  const sidebarTooltips = collapsed && !mobile;
  const sidebarAction = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const factoryNavigation = (
    <nav
      aria-label="Factory navigation"
      className="shrink-0 px-2.5 pt-3 space-y-1"
    >
      {(
        [
          {
            to: "/",
            label: "Projects",
            icon: FolderGit2,
            active: !projectID && !globalPage,
          },
          {
            to: "/connections",
            label: "Connections",
            icon: Cable,
            active: repositories,
          },
          {
            to: "/platform",
            label: "Platform",
            icon: Server,
            active: platform,
          },
        ] as const
      )
        .filter((item) => item.to !== "/platform" || isAdmin)
        .map((item) => (
          <SidebarTooltip
            key={item.to}
            label={item.label}
            enabled={sidebarTooltips}
          >
            <Link
              to={item.to}
              aria-label={item.label}
              aria-current={item.active ? "page" : undefined}
              className={cn("factory-nav", item.active && "is-active")}
              onClick={() => setMobile(false)}
            >
              <item.icon />
              <span className="rail-label">{item.label}</span>
            </Link>
          </SidebarTooltip>
        ))}
    </nav>
  );
  const navigation = (
    <div className="factory-rail">
      <div className="factory-brand-row">
        <Link
          to="/"
          className="factory-brand"
          aria-label="Workbench Software factory"
          title="Workbench"
          onClick={() => setMobile(false)}
        >
          <span className="brand-symbol">
            <FactoryIcon size={18} />
          </span>
          <span className="rail-label">
            Workbench <small>Software factory</small>
          </span>
        </Link>
        {!mobile && (
          <SidebarTooltip label={sidebarAction}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="sidebar-collapse ml-auto hidden lg:inline-flex"
              aria-label={sidebarAction}
              aria-expanded={!collapsed}
              aria-controls="factory-sidebar"
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </Button>
          </SidebarTooltip>
        )}
      </div>
      {navigationProject ? (
        <>
          <div className="project-switcher">
            <DropdownMenu>
              <SidebarTooltip
                label={`Switch project: ${navigationProject.name}`}
                enabled={sidebarTooltips}
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    className="project-switcher-button"
                    aria-label={`Switch project: ${navigationProject.name}`}
                  >
                    <span className="project-glyph" aria-hidden="true">
                      <FolderGit2 size={14} />
                    </span>
                    <span className="rail-label truncate">
                      {navigationProject.name}
                    </span>
                    <ChevronDown className="rail-label ml-auto size-4 shrink-0" />
                  </Button>
                </DropdownMenuTrigger>
              </SidebarTooltip>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel>Projects</DropdownMenuLabel>
                {projects.data?.map((p) => (
                  <DropdownMenuItem key={p.id} asChild>
                    <Link
                      to="/projects/$projectId/$section"
                      params={{
                        projectId: p.id,
                        section: inProject ? selected?.id || "work" : "work",
                      }}
                      onClick={() => setMobile(false)}
                    >
                      <span className="flex-1 truncate">{p.name}</span>
                      {p.id === navigationProject.id && <Check size={14} />}
                    </Link>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    setCreate(true);
                    setMobile(false);
                  }}
                >
                  <Plus size={16} /> New project
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <nav aria-label="Project navigation" className="project-section-list">
            {sections.map((item) =>
              item.id === "design" && inProject && section === "design" ? (
                <div className="design-nav-section" key={item.id}>
                  <h2 className="design-nav-heading">
                    <item.icon aria-hidden="true" size={16} />
                    <span className="rail-label">{item.label}</span>
                    {sidebarTooltips && (
                      <span className="sr-only">{item.label}</span>
                    )}
                  </h2>
                  <div ref={setDesignSidebar} />
                </div>
              ) : (
                <SidebarTooltip
                  key={item.id}
                  label={item.label}
                  enabled={sidebarTooltips}
                >
                  <Link
                    to="/projects/$projectId/$section"
                    params={{
                      projectId: navigationProject.id,
                      section: item.id,
                    }}
                    className={cn(
                      "factory-nav project-section-nav",
                      inProject && section === item.id && "is-active",
                    )}
                    aria-label={item.label}
                    aria-current={
                      inProject && section === item.id ? "page" : undefined
                    }
                    onClick={() => setMobile(false)}
                  >
                    <item.icon size={16} />
                    <span className="rail-label">{item.label}</span>
                  </Link>
                </SidebarTooltip>
              ),
            )}
          </nav>
        </>
      ) : null}
      <div className="rail-bottom">
        <div className="project-global-links">{factoryNavigation}</div>
        <UserProfileMenu sidebarTooltip={sidebarTooltips} />
      </div>
    </div>
  );
  return (
    <div className="factory-app" data-sidebar-collapsed={collapsed}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <aside id="factory-sidebar" className="factory-sidebar">
        {!mobile && navigation}
      </aside>
      <Sheet open={mobile} onOpenChange={setMobile}>
        <SheetContent
          side="left"
          className="w-[272px] max-w-[calc(100vw-32px)] p-0"
          showCloseButton={false}
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (mobileOpenedAt.current === pathname)
              mobileTrigger.current?.focus();
          }}
        >
          <SheetTitle className="sr-only">Factory navigation</SheetTitle>
          {mobile && navigation}
          <SheetClose
            className="absolute top-[5px] right-2 inline-flex size-11 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Close navigation"
          >
            <X className="size-4" />
          </SheetClose>
        </SheetContent>
      </Sheet>
      <div className="factory-body">
        <header className="factory-header">
          <div className="project-identity flex min-w-0 items-center gap-2.5">
            <Button
              ref={mobileTrigger}
              variant="ghost"
              size="icon-lg"
              className="shell-toggle size-[44px] lg:hidden [&_svg]:size-[18px]"
              aria-label="Open navigation"
              onClick={() => {
                mobileOpenedAt.current = pathname;
                setMobile(true);
              }}
            >
              <Menu />
            </Button>
            {isGlobal && (
              <>
                <span className="hidden text-muted-foreground sm:inline">
                  Factory
                </span>
                <ChevronRight className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
              </>
            )}
            <div className="min-w-0">
              <span className="block truncate font-medium" title={heading}>
                {heading}
              </span>
              {inProject && selected && (
                <span className="block truncate text-xs text-muted-foreground sm:hidden">
                  {selected.label}
                </span>
              )}
            </div>
            {inProject && selected && (
              <>
                <ChevronRight className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
                <span className="hidden truncate text-muted-foreground sm:inline">
                  {selected.label}
                </span>
              </>
            )}
          </div>

          <div className="shell-utilities flex shrink-0 items-center gap-1 sm:gap-2">
            <HealthSummary />
            <Button
              asChild
              variant="ghost"
              className="docs-link h-auto min-h-[44px] w-[44px] gap-2 p-0 sm:w-auto sm:px-2.5 lg:min-h-[36px]"
            >
              <Link
                to="/help"
                aria-label="Docs"
                title="Docs"
                aria-current={help ? "page" : undefined}
              >
                <BookOpen size={16} />
                <span className="hidden sm:inline">Docs</span>
              </Link>
            </Button>
            <Button
              variant="ghost"
              size="icon-lg"
              className="size-[44px] lg:size-[36px] [&_svg]:size-[18px]"
              aria-label={
                dark ? "Switch to light theme" : "Switch to dark theme"
              }
              onClick={() => setDark(!dark)}
            >
              {dark ? <Sun /> : <Moon />}
            </Button>
          </div>
        </header>

        <main id="main" tabIndex={-1} className="factory-main">
          <Suspense
            fallback={
              <Skeleton className="h-80 w-full" role="status">
                <span className="sr-only">Loading page…</span>
              </Skeleton>
            }
          >
            {projects.isError && (independentPage || !projectsBlocked) && (
              <ProjectListNotice
                key={projects.error.message}
                error={projects.error}
                hasCachedList={!!projects.data}
                onRetry={() => void projects.refetch()}
                retrying={projects.isFetching}
              />
            )}
            {platform ? (
              isAdmin ? (
                <PlatformPage
                  tab={platformTab}
                  projects={projects.data}
                  loadingProjects={projects.isPending}
                />
              ) : (
                <section>
                  <div className="page-title">
                    <h1>Platform access required</h1>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Platform administration is available to platform operators.
                  </p>
                  <Button asChild variant="outline" className="mt-4">
                    <Link to="/">Open Projects</Link>
                  </Button>
                </section>
              )
            ) : help ? (
              <GettingStarted />
            ) : repositories ? (
              <Connections
                projects={projects.data || []}
                repositories={
                  globalPage === "repositories" || section === "repositories"
                }
              />
            ) : projects.isPending ? (
              <div
                className="loading-placeholder"
                role="status"
                aria-label="Loading projects"
              >
                <p className="mb-4 text-sm text-muted-foreground">
                  Loading projects…
                </p>
                <Skeleton aria-hidden="true" className="h-80 w-full" />
              </div>
            ) : projectsBlocked ? (
              <section aria-labelledby="projects-unavailable">
                <div className="page-title">
                  <div>
                    <h1 id="projects-unavailable">Projects unavailable</h1>
                    <p>
                      Workbench could not retrieve the project list. Try again
                      to continue.
                    </p>
                  </div>
                </div>
                <ErrorNotice
                  error={projects.error}
                  onRetry={() => void projects.refetch()}
                  retrying={projects.isFetching}
                />
                <Button asChild variant="outline">
                  <Link to="/help">Open help</Link>
                </Button>
              </section>
            ) : !projectID ? (
              <Projects
                projects={projects.data || []}
                onCreate={() => setCreate(true)}
              />
            ) : !project ? (
              <section aria-labelledby="unavailable-project">
                <div className="page-title">
                  <h1 id="unavailable-project">Project unavailable</h1>
                </div>
                <Empty
                  title="Choose another project"
                  action={
                    <Button asChild>
                      <Link to="/">Open Projects</Link>
                    </Button>
                  }
                >
                  This project may have been removed or your access may have
                  changed. Open Projects to choose an available project.
                </Empty>
              </section>
            ) : selected ? (
              <PersonalWorkProvider key={project.id}>
                {workerID ? (
                  <WorkerPage
                    key={workerID}
                    project={project}
                    workerID={workerID}
                    panel={workerPanel}
                  />
                ) : (
                  <ProjectView
                    key={project.id}
                    project={project}
                    theme={dark ? "dark" : "light"}
                    section={selected.id}
                    designSidebar={{
                      element: designSidebar,
                      tooltips: sidebarTooltips,
                      close: () => setMobile(false),
                    }}
                  />
                )}
              </PersonalWorkProvider>
            ) : (
              <section aria-labelledby="unavailable-page">
                <div className="page-title">
                  <h1 id="unavailable-page">Page unavailable</h1>
                </div>
                <Empty
                  title="Return to project work"
                  action={
                    <Button asChild>
                      <Link
                        to="/projects/$projectId/$section"
                        params={{ projectId: project.id, section: "work" }}
                      >
                        Open Workspace
                      </Link>
                    </Button>
                  }
                >
                  This page is no longer available. Your project's work is
                  available from the navigation.
                </Empty>
              </section>
            )}
          </Suspense>
        </main>
      </div>
      {create && (
        <CreateProject
          onClose={() => setCreate(false)}
          onCreated={(p) => {
            setCreate(false);
            navigate({
              to: "/projects/$projectId/$section",
              params: { projectId: p.id, section: "work" },
            });
          }}
        />
      )}
    </div>
  );
}
function ProjectListNotice({
  error,
  hasCachedList,
  onRetry,
  retrying,
}: {
  error: Error;
  hasCachedList: boolean;
  onRetry: () => void;
  retrying: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <section
      aria-label="Project list status"
      tabIndex={0}
      className="project-list-status mb-5 [&>[role=alert]]:mb-0"
    >
      <ErrorNotice
        title={
          hasCachedList
            ? "Could not refresh projects"
            : "Could not load projects"
        }
        message={
          hasCachedList
            ? "Your edits are still here. You can keep using the last loaded project list."
            : "You can continue using this page while project navigation is unavailable."
        }
        error={error}
        onRetry={onRetry}
        retrying={retrying}
        onDismiss={() => {
          setDismissed(true);
          document.getElementById("main")?.focus({ preventScroll: true });
        }}
      />
    </section>
  );
}
function ProjectView({
  designSidebar,
  theme,
  project,
  section,
}: {
  designSidebar: DesignSidebarHost;
  project: Project;
  section: Section;
  theme: "light" | "dark";
}) {
  if (section === "design")
    return (
      <DesignRoom project={project.id} theme={theme} sidebar={designSidebar} />
    );
  if (section === "team") return <Delivery project={project} />;
  if (section === "settings") return <ProjectSettings project={project} />;
  if (section === "work") return <Work project={project} />;
  if (section === "files")
    return (
      <ProjectFiles
        key={project.id}
        project={project.id}
        repositories={project.repositories}
        projectName={project.name || project.id}
      />
    );
  if (section === "assistant") return <ProjectCompanion project={project} />;
  return <Workspaces project={project} />;
}

function CreateProject({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (project: Project) => void;
}) {
  const [repositories, setRepositories] = useState<
    { name: string; remote: string }[]
  >([]);
  const [name, setName] = useState(""),
    key = useRequestKey(),
    queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        repositories: repositories.map((r) => ({
          name: r.name.trim(),
          remote: r.remote.trim(),
        })),
      };
      return projectsApi.create(
        payload.name,
        key(payload),
        false,
        payload.repositories,
      );
    },
    onSuccess: async (project) => {
      await queryClient.invalidateQueries({ queryKey: keys.projects });
      onCreated(project);
    },
  });
  const close = () => {
    if (!mutation.isPending) onClose();
  };
  const canCreate = !!name.trim() && !mutation.isPending;
  return (
    <Modal
      title="Create project"
      onClose={close}
      closeOnEscape={!mutation.isPending}
      closeDisabled={mutation.isPending}
    >
      <Form
        onSubmit={() => {
          if (canCreate) mutation.mutate();
        }}
      >
        <p className="form-note">
          A project keeps its workers, conversations, memory and credentials
          separate. Give it a name that makes that boundary clear.
        </p>
        <label>
          Project name
          <Input
            autoFocus
            required
            maxLength={80}
            placeholder="Vulnerability research"
            value={name}
            disabled={mutation.isPending}
            onChange={(event) => {
              setName(event.target.value);
              mutation.reset();
            }}
          />
        </label>
        <fieldset className="grid gap-3" disabled={mutation.isPending}>
          <legend className="text-sm font-medium">Git repositories</legend>
          {!repositories.length && (
            <p className="form-note">
              Start with an empty Git repository, or add named repositories for
              your project. Each task gets a worktree in every repository.
            </p>
          )}
          {repositories.map((repo, index) => (
            <div className="grid gap-2 rounded border p-3" key={index}>
              <label>
                Repository name
                <Input
                  required
                  pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,62}"
                  maxLength={63}
                  placeholder="api"
                  value={repo.name}
                  onChange={(e) =>
                    setRepositories(
                      repositories.map((r, i) =>
                        i === index ? { ...r, name: e.target.value } : r,
                      ),
                    )
                  }
                />
              </label>
              <label>
                HTTPS clone URL (optional)
                <Input
                  type="url"
                  placeholder="https://github.com/team/api.git"
                  value={repo.remote}
                  onChange={(e) =>
                    setRepositories(
                      repositories.map((r, i) =>
                        i === index ? { ...r, remote: e.target.value } : r,
                      ),
                    )
                  }
                />
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  setRepositories(repositories.filter((_, i) => i !== index))
                }
              >
                Remove repository
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            disabled={repositories.length >= 16}
            onClick={() =>
              setRepositories([...repositories, { name: "", remote: "" }])
            }
          >
            Add repository
          </Button>
        </fieldset>
        {mutation.isError && <ErrorNotice error={mutation.error} />}
        <div className="form-actions">
          <Button
            variant="outline"
            type="button"
            onClick={close}
            disabled={mutation.isPending}
          >
            Cancel
          </Button>
          <Button variant="default" disabled={!canCreate}>
            {mutation.isPending ? "Creating…" : "Create project"}
          </Button>
        </div>
      </Form>
    </Modal>
  );
}
