import {
  Outlet,
  redirect,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { DesktopSignIn } from "@/features/auth/desktop-sign-in";
import { ProjectShell } from "./shell";
import type { PlatformTab } from "@/features/platform/platform-page";
import { PageAccessibility } from "./page-accessibility";
import { RouteRecovery } from "./route-recovery";
const rootRoute = createRootRoute({
  component: () => (
    <>
      <PageAccessibility />
      <Outlet />
    </>
  ),
  notFoundComponent: () => <RouteRecovery missing />,
  errorComponent: () => <RouteRecovery />,
});
const desktopSignInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/desktop-sign-in",
  component: DesktopSignIn,
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => <ProjectShell globalPage="today" />,
});
const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects",
  component: () => <ProjectShell />,
});
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId/$section",
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    work?: string;
    space?: string;
    feature?: string;
    page?: string;
    diagram?: string;
    from?: "tree" | "document";
    proposal?: string;
    thread?: string;
    pane?: "document" | "tickets";
    attempt?: string;
    artifact?: string;
    dataset?: string;
    view?:
      | "tasks"
      | "workspace"
      | "files"
      | "datasets"
      | "report"
      | "review"
      | "tickets"
      | "suggestions"
      | "conversation";
    worker?: string;
    tab?: "general" | "members" | "audit";
  } => ({
    space:
      typeof search.space === "string" &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(search.space)
        ? search.space
        : undefined,
    feature:
      typeof search.feature === "string" &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(search.feature)
        ? search.feature
        : undefined,
    view:
      search.view === "tasks" ||
      search.view === "workspace" ||
      search.view === "files" ||
      search.view === "datasets" ||
      search.view === "report" ||
      search.view === "conversation" ||
      search.view === "tickets" ||
      search.view === "suggestions" ||
      search.view === "review"
        ? search.view
        : search.view === "saved" || search.view === "visualizations"
          ? "workspace"
          : undefined,
    tab:
      search.tab === "members" || search.tab === "audit"
        ? search.tab
        : undefined,
    attempt: typeof search.attempt === "string" ? search.attempt : undefined,
    dataset:
      search.view === "datasets" && typeof search.dataset === "string"
        ? search.dataset
        : undefined,
    artifact:
      (search.view === "workspace" || search.view === "visualizations") &&
      typeof search.artifact === "string"
        ? search.artifact
        : undefined,
    pane:
      search.view === "report" &&
      (search.pane === "document" || search.pane === "tickets")
        ? search.pane
        : undefined,
    diagram:
      typeof search.diagram === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(search.diagram)
        ? search.diagram
        : undefined,
    from:
      search.diagram && (search.from === "tree" || search.from === "document")
        ? search.from
        : undefined,
    page: typeof search.page === "string" ? search.page : undefined,
    thread:
      typeof search.thread === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(search.thread)
        ? search.thread
        : undefined,
    proposal:
      (search.view === "conversation" ||
        search.view === "report" ||
        search.view === "tickets" ||
        search.view === "suggestions") &&
      typeof search.proposal === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(search.proposal)
        ? search.proposal
        : undefined,
    work: typeof search.work === "string" ? search.work : undefined,
    worker: typeof search.worker === "string" ? search.worker : undefined,
  }),
  beforeLoad: ({ params, search }) => {
    if (
      ((params.section === "team" || params.section === "board") &&
        search.view === "suggestions" &&
        !search.work) ||
      (params.section === "design" &&
        (search.view === "conversation" ||
          search.view === "tickets" ||
          (search.view === "report" &&
            !search.page &&
            (search.pane === "tickets" ||
              (search.proposal && search.pane !== "document")))))
    )
      throw redirect({
        to: "/projects/$projectId/$section",
        params: { projectId: params.projectId, section: "conversations" },
        search: {
          view: "conversation",
          thread: search.thread,
          proposal: search.proposal,
        },
        replace: true,
      });
    if (params.section === "documentation")
      throw redirect({
        to: "/projects/$projectId/$section",
        params: { projectId: params.projectId, section: "design" },
        search: { view: "report", page: search.page },
        replace: true,
      });
    if (params.section === "overview")
      throw redirect({ to: "/platform", replace: true });
    if (params.section === "reviews" || params.section === "factory")
      throw redirect({
        to: "/projects/$projectId/$section",
        params: { projectId: params.projectId, section: "work" },
        search: {
          work: search.work,
          attempt: search.attempt,
          view: "workspace",
        },
        replace: true,
      });
  },
  component: () => {
    const { projectId, section } = projectRoute.useParams();
    return <ProjectShell projectID={projectId} section={section} />;
  },
});
const workerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId/workspaces/$workerId",
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    checkout?: string;
    panel?: "environment" | "datasets" | "settings" | "activity";
    tab?: "subscriptions";
  } => ({
    checkout:
      typeof search.checkout === "string" &&
      /^work_[a-zA-Z0-9_-]+$/.test(search.checkout)
        ? search.checkout
        : search.checkout === undefined
          ? undefined
          : "invalid",
    tab:
      search.panel === "settings" && search.tab === "subscriptions"
        ? "subscriptions"
        : undefined,
    panel:
      search.panel === "setup" || search.panel === "environment"
        ? "environment"
        : search.panel === "settings" ||
            search.panel === "activity" ||
            search.panel === "datasets"
          ? search.panel
          : undefined,
  }),
  beforeLoad: ({ params, search }) => {
    if (search.panel === "datasets")
      throw redirect({
        to: "/projects/$projectId/$section",
        params: { projectId: params.projectId, section: "datasets" },
        replace: true,
      });
  },
  component: () => {
    const { projectId, workerId } = workerRoute.useParams();
    const { panel } = workerRoute.useSearch();
    return (
      <ProjectShell
        projectID={projectId}
        section="workspaces"
        workerID={workerId}
        workerPanel={panel === "datasets" ? undefined : panel}
      />
    );
  },
});
const todayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/today",
  component: () => <ProjectShell globalPage="today" />,
});
const platformRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/platform",
  validateSearch: (search: Record<string, unknown>): { tab?: PlatformTab } => ({
    tab:
      search.tab === "services" || search.tab === "network-profiles"
        ? search.tab
        : undefined,
  }),
  component: () => (
    <ProjectShell
      globalPage="platform"
      platformTab={platformRoute.useSearch().tab ?? "workers"}
    />
  ),
});
const connectionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connection-profiles",
  beforeLoad: () => {
    throw redirect({
      to: "/platform",
      search: { tab: "network-profiles" },
      replace: true,
    });
  },
});
const managementRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connections",
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: "agents" | "repositories" | "matrix" } => ({
    tab:
      search.tab === "repositories" || search.tab === "matrix"
        ? search.tab
        : "agents",
  }),
  component: () => <ProjectShell globalPage="connections" />,
});
const repositoriesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/repositories",
  component: () => <ProjectShell globalPage="repositories" />,
});
const infrastructureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/infrastructure",
  beforeLoad: () => {
    throw redirect({ to: "/platform", replace: true });
  },
});
const workersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workers",
  beforeLoad: () => {
    throw redirect({ to: "/platform", replace: true });
  },
});
const servicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/platform-services",
  beforeLoad: () => {
    throw redirect({
      to: "/platform",
      search: { tab: "services" },
      replace: true,
    });
  },
});
const helpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help",
  component: () => <ProjectShell globalPage="help" />,
});
export const router = createRouter({
  routeTree: rootRoute.addChildren([
    indexRoute,
    desktopSignInRoute,
    projectsRoute,
    todayRoute,
    platformRoute,
    projectRoute,
    workerRoute,
    connectionsRoute,
    repositoriesRoute,
    managementRoute,
    infrastructureRoute,
    workersRoute,
    servicesRoute,
    helpRoute,
  ]),
  basepath: "/app",
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
