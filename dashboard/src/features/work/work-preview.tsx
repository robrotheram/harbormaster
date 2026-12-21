import { TooltipButton } from "@/shared/tooltip-button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  useEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Globe,
  Monitor,
  RefreshCw,
  ExternalLink,
  FileText,
  MousePointer2,
  Settings2,
  Smartphone,
  Play,
  Terminal,
  MoreHorizontal,
  CircleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FullscreenButton } from "@/components/ui/fullscreen-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ErrorNotice, Form, Modal, useRequestKey } from "@/shared/components";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { APIError, request } from "@/shared/http";
import { exitFullscreenWithin } from "@/shared/fullscreen";
import { privateContentOptions } from "@/shared/private-content";

import { ApplicationLogs, type Application } from "./application-logs";

export type PreviewView = "web" | "output";

export function WorkPreview({
  project,
  workspace,
  revision,
  mode,
  view,
  onViewChange,
  onSelection,
  output,
  progress,
  renderReview,
}: {
  project: string;
  workspace: string;
  revision?: string;
  mode: "web" | "desktop";
  view?: PreviewView;
  onViewChange: (view: PreviewView) => void;
  onSelection: (text: string) => void;
  output?: ReactNode;
  progress?: ReactNode;
  renderReview?: (options: {
    frame: RefObject<HTMLIFrameElement | null>;
    origin: string;
    service: string;
  }) => ReactNode;
}) {
  const client = useQueryClient();
  const key = useRequestKey();
  const frame = useRef<HTMLIFrameElement>(null);
  const pane = useRef<HTMLElement>(null);
  const nonce = useRef("");
  const selectionMenuClosing = useRef(false);
  const popup = useRef<Window | null>(null);
  const [settings, setSettings] = useState(false);
  const [logs, setLogs] = useState(false);
  const [selectedID, setSelectedID] = useState("");
  const [directory, setDirectory] = useState(".");
  const [port, setPort] = useState("4173");
  const [command, setCommand] = useState(
    'python3 -m http.server "$PORT" --bind 127.0.0.1',
  );
  const [sequence, setSequence] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [externalDesktop, setExternalDesktop] = useState("");
  const [completedRevision, setCompletedRevision] = useState(revision);
  useEffect(() => {
    if (revision) setCompletedRevision(revision);
  }, [revision]);
  const [phone, setPhone] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const queryKey = ["project", project, "applications", workspace];
  const query = useQuery({
    ...privateContentOptions,
    queryKey,
    queryFn: ({ signal }) =>
      request<{ items: Application[]; workspace_stopped?: boolean }>(
        `/workspaces/${workspace}/applications`,
        undefined,
        signal,
      ),
    refetchInterval: 3000,
  });
  const [lastApplicationError, setLastApplicationError] = useState<{
    workspace: string;
    project: string;
    error: Error;
  }>();
  useEffect(() => {
    if (query.error)
      setLastApplicationError({ workspace, project, error: query.error });
    else if (query.isSuccess) setLastApplicationError(undefined);
  }, [project, workspace, query.error, query.isSuccess]);
  const applicationError =
    query.error ??
    (query.isPending &&
    lastApplicationError?.workspace === workspace &&
    lastApplicationError.project === project
      ? lastApplicationError.error
      : undefined);
  const transientDesktopError =
    mode === "desktop" &&
    query.error instanceof APIError &&
    (query.error.status === 0 || query.error.status >= 500);
  const apps = (
    query.isError && !transientDesktopError ? [] : query.data?.items || []
  ).filter((a) =>
    mode === "desktop"
      ? a.application.kind === "desktop"
      : a.application.kind !== "desktop",
  );
  const active = apps.filter((a) => a.state === "active");
  const selected = active.find((a) => a.id === selectedID) || active[0];
  const restartable = apps.find(
    (a) => a.application.kind !== "forward" && !!a.application.command,
  );
  const detected = useQuery({
    ...privateContentOptions,
    enabled: mode === "web",
    queryKey: ["project", project, "ports", workspace],
    queryFn: ({ signal }) =>
      request<{ items: { port: number; listener: string }[] }>(
        `/workspaces/${workspace}/ports`,
        undefined,
        signal,
      ),
    refetchInterval: 3000,
    retry: false,
  });
  const detectedPort = detected.data?.items.find(
    (port) =>
      !query.data?.items.some(
        (app) =>
          app.state === "active" &&
          app.application.kind === "desktop" &&
          app.application.port === port.port,
      ),
  );
  const tried = useRef(new Set<string>());
  const forward = useMutation({
    mutationFn: (port: { port: number; listener: string; manual?: boolean }) =>
      request(`/workspaces/${workspace}/applications`, {
        application: {
          kind: "forward",
          directory: ".",
          command: "",
          port: port.port,
          listener: port.listener,
        },
        ttl_seconds: 3600,
        idempotency_key: port.manual
          ? key({ listener: port.listener, sequence })
          : `forward-${port.listener}`,
      }),
    onSuccess: () => {
      setSequence((v) => v + 1);
      return client.invalidateQueries({ queryKey });
    },
  });
  useEffect(() => {
    if (mode !== "web" || query.isPending || query.isError || forward.isPending)
      return;
    const port = detected.data?.items.find(
      (p) =>
        !tried.current.has(p.listener) &&
        !query.data?.items.some(
          (a) =>
            a.application.listener === p.listener ||
            (a.state === "active" && a.application.port === p.port),
        ),
    );
    if (port) {
      tried.current.add(port.listener);
      forward.mutate(port);
    }
  }, [
    mode,
    query.data,
    query.isPending,
    query.isError,
    detected.data,
    forward.isPending,
    forward.mutate,
  ]);
  async function connect(id: string, embedded: boolean, signal?: AbortSignal) {
    const result = await request<{ preview_url: string }>(
      `/workspaces/${workspace}/services/${id}/connect`,
      { embedded },
      signal,
    );
    const url = new URL(result.preview_url);
    const suffix =
      window.location.protocol === "https:"
        ? "." + window.location.hostname
        : ".localhost";
    const label = url.hostname.endsWith(suffix)
      ? url.hostname.slice(0, -suffix.length)
      : "";
    if (
      url.protocol !== window.location.protocol ||
      url.port !== window.location.port ||
      !/^preview-[a-f0-9]{32}$/.test(label) ||
      url.username ||
      url.password
    )
      throw new Error("Invalid preview address");
    return result.preview_url;
  }
  const [connection, setConnection] = useState<{
    service: string;
    url: string;
  }>();
  const url = connection?.url || "";
  // A status poll can fail while the desktop's WebSocket is still healthy.
  const desktopConnected =
    mode === "desktop" && !!selected && connection?.service === selected.id;
  const desktopInSeparateTab =
    mode === "desktop" && !!selected && externalDesktop === selected.id;
  useEffect(() => {
    if (!detected.data?.items.length) forward.reset();
  }, [detected.data]);
  useEffect(() => {
    setInspecting(false);
    nonce.current = "";
    if (!url) return;
    const origin = new URL(url).origin;
    const receive = async (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== origin ||
        event.data?.type !== "workbench-selection" ||
        !nonce.current ||
        event.data.nonce !== nonce.current
      )
        return;
      const { selector, text, path } = event.data;
      if (
        typeof selector !== "string" ||
        typeof text !== "string" ||
        typeof path !== "string"
      )
        return;
      nonce.current = "";
      setInspecting(false);
      await exitFullscreenWithin(pane.current);
      onSelection(
        `Change ${selector.slice(0, 200)} on ${path.slice(0, 200)}${text ? ` ("${text.slice(0, 300)}")` : ""}: `,
      );
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [url, onSelection]);
  const mutation = useMutation({
    mutationFn: async (
      action: "start" | "restart" | "desktop" | "stop" | "open",
    ) => {
      if (action === "start" || action === "restart" || action === "desktop") {
        const application =
          action === "restart"
            ? restartable!.application
            : action === "desktop"
              ? {
                  kind: "desktop",
                  directory: ".",
                  command: "workbench-desktop",
                  port: 6080,
                }
              : { directory: directory.trim(), command, port: Number(port) };
        return request(`/workspaces/${workspace}/applications`, {
          application,
          ttl_seconds: 3600,
          idempotency_key: key({ application, sequence }),
        });
      }
      if (action === "stop")
        return request(
          `/workspaces/${workspace}/services/${selected!.id}/revoke`,
          {},
        );
      const tab = popup.current;
      if (!tab || tab.closed)
        throw new Error("Allow pop-ups to open the preview in a new tab.");
      const service = selected!.id;
      const next = await connect(service, false);
      if (tab.closed) return;
      if (mode === "desktop") setExternalDesktop(service);
      tab.location.replace(next);
    },
    onSuccess: async (_, action) => {
      if (action === "start" || action === "restart" || action === "desktop") {
        setSequence((v) => v + 1);
        setSettings(false);
      }
      await client.invalidateQueries({ queryKey });
    },
    onError: (_, action) => {
      if (action === "open") popup.current?.close();
    },
  });
  const result = output ?? progress;
  const showOutput =
    !!result &&
    (view === "output" ||
      (!view &&
        !selected &&
        !restartable &&
        !detectedPort &&
        !query.isPending &&
        !detected.isPending));
  const tabs = [
    { id: "web", text: "Web", icon: Globe },
    ...(result
      ? [
          {
            id: "output",
            text: output ? "Output" : "Progress",
            icon: FileText,
          } as const,
        ]
      : []),
  ] as const satisfies readonly {
    id: PreviewView;
    text: string;
    icon: typeof Globe;
  }[];
  return (
    <aside
      ref={pane}
      className="work-visual-pane"
      aria-label="Preview workspace"
      data-fullscreen-pane
    >
      <div className="visual-toolbar preview-toolbar">
        {mode === "desktop" ? (
          <span className="desktop-preview-label">
            <Monitor size={14} aria-hidden="true" /> Workspace desktop
          </span>
        ) : (
          <div className="visual-tabs" role="tablist" aria-label="Preview mode">
            {tabs.map((tab) => (
              <Button
                variant="ghost"
                className="h-auto rounded-none border-0"
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={(showOutput ? "output" : mode) === tab.id}
                onClick={() => {
                  if (tab.id === "output") exitFullscreenWithin(pane.current);
                  onViewChange(tab.id);
                }}
              >
                <tab.icon size={14} />
                {tab.text}
              </Button>
            ))}
          </div>
        )}
        {!showOutput && (
          <>
            {(mode === "web" || active.length > 1) && (
              <NativeSelect
                size="sm"
                className="truncate text-xs"
                wrapperClassName="flex-1"
                aria-label="Preview application"
                value={selected?.id || ""}
                onChange={(e) => {
                  setSelectedID(e.target.value);
                  setRefresh((v) => v + 1);
                }}
              >
                <option value="" disabled>
                  {mode === "desktop"
                    ? "Workspace desktop"
                    : "Application preview"}
                </option>
                {active.map((a) => (
                  <option key={a.id} value={a.id}>
                    {mode === "desktop"
                      ? "Linux desktop"
                      : a.application.directory}{" "}
                    · {a.application.port}
                  </option>
                ))}
              </NativeSelect>
            )}
            {selected?.ready &&
              url &&
              mode === "web" &&
              renderReview?.({
                frame,
                origin: new URL(url).origin,
                service: selected.id,
              })}
            {(mode === "web" || selected) && (
              <TooltipButton
                variant="ghost"
                size="icon-sm"
                aria-label="Reload preview"
                disabled={!selected?.ready || desktopInSeparateTab}
                onClick={() => setRefresh((v) => v + 1)}
              >
                <RefreshCw size={14} />
              </TooltipButton>
            )}
            <FullscreenButton
              target={pane}
              disabled={!url || desktopInSeparateTab}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <TooltipButton
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Preview options"
                >
                  <MoreHorizontal size={16} />
                </TooltipButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="preview-options-menu"
                onCloseAutoFocus={(event) => {
                  if (selectionMenuClosing.current) {
                    event.preventDefault();
                    selectionMenuClosing.current = false;
                  }
                }}
              >
                {mode === "web" && (
                  <>
                    <DropdownMenuItem asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={
                          phone ? "Desktop viewport" : "Phone viewport"
                        }
                        aria-pressed={phone}
                        onClick={() => setPhone(!phone)}
                      >
                        {phone ? (
                          <Monitor size={14} />
                        ) : (
                          <Smartphone size={14} />
                        )}{" "}
                        {phone ? "Desktop viewport" : "Phone viewport"}
                      </Button>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Select element to change"
                        title="Select an element, then describe your change in chat"
                        aria-pressed={inspecting}
                        disabled={!url}
                        onClick={() => {
                          selectionMenuClosing.current = true;
                          nonce.current = crypto.randomUUID();
                          frame.current?.contentWindow?.postMessage(
                            {
                              type: "workbench-select",
                              nonce: nonce.current,
                              enabled: !inspecting,
                            },
                            new URL(url).origin,
                          );
                          setInspecting(!inspecting);
                        }}
                      >
                        <MousePointer2 size={14} /> Select element to change
                      </Button>
                    </DropdownMenuItem>
                  </>
                )}
                <DropdownMenuItem asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Open preview in new tab"
                    disabled={
                      !selected?.ready ||
                      mutation.isPending ||
                      desktopInSeparateTab
                    }
                    onClick={() => {
                      popup.current = window.open("about:blank", "_blank");
                      if (popup.current) popup.current.opener = null;
                      mutation.mutate("open");
                    }}
                  >
                    <ExternalLink size={14} /> Open preview in new tab
                  </Button>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Application logs"
                    disabled={!apps.length}
                    onClick={() => setLogs(true)}
                  >
                    <Terminal size={14} /> Application logs
                  </Button>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Preview settings and logs"
                    onClick={() => {
                      if (selected && mode === "web") {
                        setDirectory(selected.application.directory);
                        setCommand(selected.application.command);
                        setPort(String(selected.application.port));
                      }
                      setSettings(true);
                    }}
                  >
                    <Settings2 size={14} /> Preview settings
                  </Button>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
      {showOutput && result}
      <div className="preview-surface" hidden={showOutput}>
        {!selected && !query.isError && mode === "web" && forward.isError && (
          <div className="visual-hint">
            <ErrorNotice error={forward.error} />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                tried.current.clear();
                forward.reset();
                detected.refetch();
              }}
            >
              Retry detection
            </Button>
          </div>
        )}
        {mutation.isError && !settings && (
          <ErrorNotice error={mutation.error} />
        )}
        {inspecting && (
          <p className="visual-inspecting">
            Click an element to describe a change in the conversation.
          </p>
        )}
        {applicationError && !desktopConnected && !desktopInSeparateTab ? (
          <PreviewUnavailable>
            <ErrorNotice
              error={applicationError}
              message="Harbormaster could not check which apps are running on the worker."
            />
            <Button
              type="button"
              variant="outline"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw
                aria-hidden="true"
                className={
                  query.isFetching ? "motion-safe:animate-spin" : undefined
                }
              />
              {query.isFetching ? "Checking…" : "Try again"}
            </Button>
            <span className="sr-only" role="status">
              {query.isFetching ? "Checking for running applications…" : ""}
            </span>
          </PreviewUnavailable>
        ) : query.data?.workspace_stopped ? (
          <PreviewUnavailable>
            <p>Start the worker to open its preview.</p>
            <Button asChild variant="outline">
              <Link
                to="/projects/$projectId/workspaces/$workerId"
                params={{ projectId: project, workerId: workspace }}
              >
                Open worker
              </Link>
            </Button>
          </PreviewUnavailable>
        ) : query.isPending ||
          (!selected && mode === "web" && forward.isPending) ? (
          <PreviewUnavailable>
            <PreviewStatus>
              {forward.isPending
                ? "Connecting to the detected app…"
                : "Checking for running applications…"}
            </PreviewStatus>
          </PreviewUnavailable>
        ) : selected ? (
          <div
            className={`visual-browser ${phone && mode === "web" ? "is-phone" : ""}`}
          >
            {desktopInSeparateTab ? (
              <PreviewUnavailable>
                <p>The desktop uses one viewer at a time.</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    popup.current = null;
                    setExternalDesktop("");
                  }}
                >
                  Return desktop to this tab
                </Button>
              </PreviewUnavailable>
            ) : selected.ready || desktopConnected ? (
              <ConnectedPreview
                key={`${selected.id}:${refresh}:${mode}:${mode === "web" ? completedRevision : ""}`}
                project={project}
                workspace={workspace}
                service={selected.id}
                title={
                  mode === "desktop"
                    ? "Workspace desktop"
                    : "Application preview"
                }
                frame={frame}
                connect={connect}
                onConnection={setConnection}
              />
            ) : (
              <PreviewUnavailable>
                <PreviewStatus>
                  {mode === "desktop"
                    ? "Starting desktop…"
                    : "Waiting for the app to respond…"}
                </PreviewStatus>
              </PreviewUnavailable>
            )}
          </div>
        ) : (
          <PreviewUnavailable
            title={
              mode === "desktop"
                ? "Desktop is stopped"
                : apps.length
                  ? "Preview unavailable"
                  : "No running app yet"
            }
            icon={
              mode === "desktop" ? Monitor : apps.length ? CircleAlert : Globe
            }
          >
            <p>
              {mode === "desktop"
                ? "Start the desktop session to open Linux apps from this workspace."
                : restartable
                  ? `The app on port ${restartable.application.port} is no longer connected. Restart it with its saved settings or check the logs.`
                  : apps.length
                    ? "The app is no longer connected. Ask the agent to start it again."
                    : detected.isError
                      ? "Ask the agent to start the app with preview enabled, or set it up in Preview settings."
                      : "Ask the agent to start your app in the workspace. Its running HTTP port will appear here automatically."}
            </p>
            <Button
              disabled={
                mutation.isPending || query.isPending || forward.isPending
              }
              onClick={() =>
                mode === "desktop"
                  ? mutation.mutate("desktop")
                  : detectedPort
                    ? forward.mutate({
                        ...detectedPort,
                        manual: true,
                      })
                    : restartable
                      ? mutation.mutate("restart")
                      : onSelection(
                          "Start this project’s web application inside the workspace using workbench-preview. Inspect the project to choose its launch command, verify it is ready, and keep it running for the Web preview.\n",
                        )
              }
            >
              <Play size={14} />
              {mode === "desktop"
                ? mutation.isPending
                  ? "Starting desktop…"
                  : "Start worker desktop"
                : detectedPort
                  ? "Open detected app"
                  : restartable
                    ? "Restart preview"
                    : "Ask agent to run app"}
            </Button>
            {apps.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setLogs(true)}>
                <Terminal aria-hidden="true" size={14} /> View application logs
              </Button>
            )}
            {mode === "web" && detected.isError && (
              <small>Automatic port detection is unavailable.</small>
            )}
          </PreviewUnavailable>
        )}
      </div>
      {logs && (
        <ApplicationLogs
          applications={apps}
          initialID={selected?.id || apps[0]?.id || ""}
          error={query.isError ? query.error : undefined}
          onClose={() => setLogs(false)}
          onDebug={async (message) => {
            setLogs(false);
            await exitFullscreenWithin(pane.current);
            onSelection(message);
          }}
        />
      )}
      {settings && (
        <Modal
          title={
            mode === "desktop" ? "Desktop session" : "Application settings"
          }
          onClose={() => setSettings(false)}
        >
          {selected && (
            <div className="visual-session-info">
              <span>
                Port {selected.application.port} ·{" "}
                {selected.ready ? "Ready" : "Starting"}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={mutation.isPending}
                onClick={() => mutation.mutate("stop")}
              >
                {selected.application.kind === "forward"
                  ? "Disconnect preview"
                  : "Stop app"}
              </Button>
            </div>
          )}
          {mode === "web" && selected?.application.kind !== "forward" && (
            <Form onSubmit={() => mutation.mutate("start")}>
              <label>
                Application directory
                <Input
                  value={directory}
                  onChange={(e) => setDirectory(e.target.value)}
                  required
                />
              </label>
              <label>
                Start command
                <Textarea
                  rows={3}
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  required
                />
              </label>
              <label>
                Port
                <Input
                  type="number"
                  min="1024"
                  max="65535"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  required
                />
              </label>
              <p className="visual-hint">
                Use $PORT in your command. Stop an existing app before reusing
                its port. Sessions run for one hour.
              </p>
              <Button
                disabled={
                  mutation.isPending || !directory.trim() || !command.trim()
                }
              >
                Start preview
              </Button>
            </Form>
          )}
          {mode === "desktop" && (
            <p className="visual-hint">
              Launch Wayland or X11 apps with{" "}
              <code>workbench-desktop run &lt;app&gt;</code> while the session
              is active.
            </p>
          )}
          <Button
            variant="outline"
            disabled={!apps.length}
            onClick={() => {
              setSettings(false);
              setLogs(true);
            }}
          >
            <Terminal size={14} />
            Open application logs
          </Button>
          {mutation.isError && <ErrorNotice error={mutation.error} />}
        </Modal>
      )}
    </aside>
  );
}

function PreviewStatus({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2">
      <RefreshCw
        aria-hidden="true"
        size={14}
        className="shrink-0 motion-safe:animate-spin"
      />
      {children}
    </p>
  );
}

function PreviewUnavailable({
  children,
  title = "Preview unavailable",
  icon: Icon = CircleAlert,
}: {
  children: ReactNode;
  title?: string;
  icon?: typeof CircleAlert;
}) {
  return (
    <div className="visual-empty">
      <div className="preview-recovery">
        <h3>
          <Icon aria-hidden="true" size={18} />
          {title}
        </h3>
        {children}
      </div>
    </div>
  );
}

// Connection tickets are single-use. Each iframe mount needs its own ticket,
// including when application readiness changes or the user reopens this view.
function ConnectedPreview({
  project,
  workspace,
  service,
  title,
  frame,
  connect,
  onConnection,
}: {
  project: string;
  workspace: string;
  service: string;
  title: string;
  frame: RefObject<HTMLIFrameElement | null>;
  connect: (
    id: string,
    embedded: boolean,
    signal?: AbortSignal,
  ) => Promise<string>;
  onConnection: (connection?: { service: string; url: string }) => void;
}) {
  const [instance] = useState(() => crypto.randomUUID());
  const connection = useQuery({
    ...privateContentOptions,
    queryKey: [
      "project",
      project,
      "preview-connection",
      workspace,
      service,
      instance,
    ],
    queryFn: ({ signal }) => connect(service, true, signal),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const url = connection.isError ? "" : connection.data || "";
  useEffect(() => {
    onConnection(url ? { service, url } : undefined);
    return () => onConnection(undefined);
  }, [service, url, onConnection]);
  if (connection.isError)
    return (
      <PreviewUnavailable>
        <ErrorNotice
          error={connection.error}
          message="Harbormaster could not reach the app. Check that it is running, then reconnect the preview."
        />
        <Button
          variant="outline"
          disabled={connection.isFetching}
          onClick={() => void connection.refetch()}
        >
          {connection.isFetching ? "Reconnecting…" : "Reconnect preview"}
        </Button>
      </PreviewUnavailable>
    );
  if (!url)
    return (
      <PreviewUnavailable>
        <PreviewStatus>Connecting preview…</PreviewStatus>
      </PreviewUnavailable>
    );
  return (
    <iframe
      ref={frame}
      src={url}
      title={title}
      sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals allow-pointer-lock"
      allow="fullscreen"
    />
  );
}
