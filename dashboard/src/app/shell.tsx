import { NewProjectDialog } from "@/features/project-plans/controls";
import { TooltipButton } from "@/shared/tooltip-button";
import { SpaceNavigation } from "@/features/build/space-navigation";
import {
  isPersonalBuild,
  spaceForWork,
  useBuildSpaces,
} from "@/features/build/use-build-spaces";
import { workOptions } from "@/features/work/api";
import { PersonalWorkProvider } from "@/features/work/personal-work";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  type LucideIcon,
  BotMessageSquare,
  ListTodo,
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
  Database,
  Factory as FactoryIcon,
  Settings2,
  Layers3,
  PanelsTopLeft,
  Presentation,
  MessagesSquare,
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
  QueryErrorNotice,
  Form,
  useRequestKey,
} from "@/shared/components";
import { keys } from "@/shared/query-keys";
import { projectsApi } from "@/features/projects/api";
import { ProjectInvitations } from "@/features/projects/members";
import { HealthSummary } from "@/features/platform/health-summary";
import { usePlatformAdmin } from "@/features/auth/session";
import type { PlatformTab } from "@/features/platform/platform-page";
import { cn } from "@/lib/utils";
import { UserProfileMenu } from "@/features/auth/user-profile";
import type { DesignSidebarHost } from "@/features/design-room/sidebar";
import type { Project, Section } from "@/shared/types";
const DesignRoom = lazy(() => import("@/features/design-room/design-room"));
const ProjectDatasets = lazy(() =>
  import("@/features/analysis/project-datasets").then((m) => ({
    default: m.ProjectDatasets,
  })),
);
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
const Today = lazy(() => import("@/features/today/today"));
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
const Conversations = lazy(() =>
  import("@/features/work/project-threads").then((m) => ({
    default: m.Conversations,
  })),
);
const Work = lazy(() =>
  import("@/features/work/work").then((m) => ({ default: m.Work })),
);
const Delivery = lazy(() =>
  import("@/features/delivery/delivery").then((m) => ({ default: m.Delivery })),
);
const Connections = lazy(() =>
  import("@/features/connections/connections").then((m) => ({
    default: m.Connections,
  })),
);
const BuildPage = lazy(() => import("@/features/build/build-page"));
const sections = [
  { id: "team", label: "Overview", icon: Layers3 },
  { id: "conversations", label: "Conversations", icon: MessagesSquare },
  { id: "build", label: "Workspaces", icon: PanelsTopLeft },
  { id: "design", label: "Design room", icon: Presentation },
  { id: "files", label: "Project files", icon: Files },
  { id: "datasets", label: "Datasets", icon: Database },
  { id: "workspaces", label: "Agents", icon: BotMessageSquare },
  { id: "settings", label: "Settings", icon: Settings2 },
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
  workerPanel?: "environment" | "settings" | "activity";
  platformTab?: PlatformTab;
  section?: string;
  globalPage?: "today" | "platform" | "help" | "repositories" | "connections";
}) {
  const today = globalPage === "today";
  const { data: features } = useQuery<{ today: boolean; matrix: boolean }>({
    queryKey: ["dashboard-features"],
    enabled: false,
  });
  const projects = useQuery({
    queryKey: keys.projects,
    queryFn: async ({ signal, client }) => {
      const index = await projectsApi.list(signal);
      if (!signal.aborted)
        client.setQueryData(["dashboard-features"], {
          today: index.today_enabled === true,
          matrix: index.matrix_enabled === true,
        });
      return index.items;
    },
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
  const designChat = useLocation({
    select: (l) => section === "design" && l.search.view === "conversation",
  });
  const workId = useLocation({
    select: (l) => (section === "work" ? l.search.work : undefined),
  });
  // Observe the work page's list without starting another poll in the shell.
  const spaces = useBuildSpaces(projectID ?? "", {
    enabled: false,
    subscribed: !!workId,
  });
  const grouped = !!spaceForWork(spaces.data, workId);
  const { data: personalBuild } = useQuery({
    ...workOptions(projectID ?? ""),
    enabled: false,
    subscribed: !!workId,
    select: (items) =>
      !!workId &&
      isPersonalBuild(
        items.find((i) => i.id === workId),
        grouped,
      ),
  });
  const workspaceTool = useLocation({
    select: (l) =>
      section === "work" &&
      !!l.search.work &&
      ["workspace", "files", "review", "report", "datasets"].includes(
        l.search.view ?? "",
      ),
  });
  const selected = sections.find(
    (s) =>
      s.id ===
      (workspaceTool || personalBuild
        ? "build"
        : section === "work" || designChat
          ? "conversations"
          : section === "homes"
            ? "workspaces"
            : section === "board"
              ? "team"
              : section),
  );
  const heading = today
    ? "Today"
    : platform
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
  const independentPage = today || platform || help || repositories;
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
  function navLink(
    { label, icon: Icon }: { label: string; icon: LucideIcon },
    active: boolean,
    route:
      | { to: "/" | "/today" | "/connections" | "/platform" }
      | {
          to: "/projects/$projectId/$section";
          params: { projectId: string; section: Section };
        },
  ) {
    const projectLink = "params" in route;
    return (
      <SidebarTooltip
        key={projectLink ? route.params.section : route.to}
        label={label}
        enabled={sidebarTooltips}
      >
        <Link
          {...route}
          aria-label={label}
          aria-current={active ? "page" : undefined}
          className={cn(
            "factory-nav",
            projectLink && "project-section-nav",
            active && "is-active",
          )}
          onClick={() => setMobile(false)}
        >
          <Icon size={projectLink ? 16 : undefined} />
          <span className="rail-label">{label}</span>
        </Link>
      </SidebarTooltip>
    );
  }
  const factoryNavigation = (
    <nav
      aria-label="Harbormaster navigation"
      className="shrink-0 px-2.5 pt-3 space-y-1"
    >
      {features?.today &&
        navLink({ label: "Today", icon: ListTodo }, today, { to: "/today" })}
      {navLink(
        { label: "Projects", icon: FolderGit2 },
        !projectID && !globalPage,
        { to: "/" },
      )}
      {navLink({ label: "Connections", icon: Cable }, repositories, {
        to: "/connections",
      })}
      {isAdmin &&
        navLink({ label: "Platform", icon: Server }, platform, {
          to: "/platform",
        })}
    </nav>
  );
  const navigation = (
    <div className="factory-rail">
      <div className="factory-brand-row">
        <Link
          to="/"
          className="factory-brand"
          aria-label="Harbormaster"
          title="Harbormaster"
          onClick={() => setMobile(false)}
        >
          <span className="brand-symbol">
            <FactoryIcon size={18} />
          </span>
          <span className="rail-label">Harbormaster</span>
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
                        section: inProject ? selected?.id || "team" : "team",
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
              item.id === "build" ? (
                <div className="min-w-0 shrink-0" key={item.id}>
                  {navLink(item, inProject && selected?.id === item.id, {
                    to: "/projects/$projectId/$section",
                    params: {
                      projectId: navigationProject.id,
                      section: item.id,
                    },
                  })}
                  {inProject && !sidebarTooltips && (
                    <SpaceNavigation
                      project={navigationProject.id}
                      active={selected?.id === item.id}
                      close={() => setMobile(false)}
                    />
                  )}
                </div>
              ) : item.id === "design" && inProject && section === "design" ? (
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
                navLink(item, inProject && selected?.id === item.id, {
                  to: "/projects/$projectId/$section",
                  params: { projectId: navigationProject.id, section: item.id },
                })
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
    <PersonalWorkProvider key={projectID || ""}>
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
            <SheetTitle className="sr-only">Harbormaster navigation</SheetTitle>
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
              <TooltipButton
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
              </TooltipButton>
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
              <TooltipButton
                asChild
                variant="ghost"
                size="icon-lg"
                aria-label="Docs"
                className="docs-link size-[44px] lg:size-[36px]"
              >
                <Link to="/help" aria-current={help ? "page" : undefined}>
                  <BookOpen size={16} />
                </Link>
              </TooltipButton>
              <TooltipButton
                variant="ghost"
                size="icon-lg"
                className="size-[44px] lg:size-[36px] [&_svg]:size-[18px]"
                aria-label={
                  dark ? "Switch to light theme" : "Switch to dark theme"
                }
                onClick={() => setDark(!dark)}
              >
                {dark ? <Sun /> : <Moon />}
              </TooltipButton>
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
              {today ? (
                <Today />
              ) : platform ? (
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
                      Platform administration is available to platform
                      operators.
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
                  matrix={features?.matrix}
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
                        Harbormaster could not retrieve the project list. Try
                        again to continue.
                      </p>
                    </div>
                  </div>
                  <QueryErrorNotice
                    query={projects}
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
                <ProjectInvitations project={projectID}>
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
                </ProjectInvitations>
              ) : selected ? (
                workerID ? (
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
                    section={
                      section === "work" || section === "design"
                        ? section
                        : selected.id
                    }
                    designSidebar={{
                      element: designSidebar,
                      tooltips: sidebarTooltips,
                      close: () => setMobile(false),
                    }}
                  />
                )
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
                params: { projectId: p.id, section: "team" },
              });
            }}
          />
        )}
      </div>
    </PersonalWorkProvider>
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
  if (section === "build") return <BuildPage project={project} />;
  if (section === "settings") return <ProjectSettings project={project} />;
  if (section === "conversations")
    return <Conversations project={project.id} />;
  if (section === "work") return <Work project={project} />;
  if (section === "datasets")
    return (
      <div className="min-w-0 space-y-4">
        <header className="page-title">
          <h1>Datasets</h1>
        </header>
        <ProjectDatasets key={project.id} project={project.id} />
      </div>
    );
  if (section === "files")
    return (
      <ProjectFiles
        key={project.id}
        project={project.id}
        repositories={project.repositories}
        projectName={project.name || project.id}
      />
    );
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
    <NewProjectDialog
      onClose={close}
      onCreated={onCreated}
      creating={mutation.isPending}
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
    </NewProjectDialog>
  );
}
