import {
  Boxes,
  Monitor,
  Network,
  Files,
  ShieldCheck,
  TerminalSquare,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

const guides = [
  {
    icon: TerminalSquare,
    title: "Start with a conversation",
    body: "In a project, choose Agents → New thread. Create the thread, then send the Project Agent your instructions.",
  },
  {
    icon: ShieldCheck,
    title: "Review before accepting",
    body: "Open Review from Overview. Inspect the result and use Discussion for questions. For a worktree, select Finish review, then Approve. The controller then selects Integrate to merge the approved changes into local Main.",
  },
  {
    icon: Boxes,
    title: "Choose a project and worker",
    body: "Open a project, choose Agents, then select Create worker. In worker Settings, choose a network profile to control which services it can reach.",
  },
  {
    icon: Monitor,
    title: "Connect T3 desktop",
    body: "In worker Settings, choose Connect T3 desktop, then Open T3 desktop. To pair manually, paste the one-use link in desktop Settings → Environments → Add environment.",
  },
  {
    icon: Network,
    title: "Choose what it can reach",
    body: "Create a profile in Platform → Network profiles. Assign it in worker Settings. Allowlist entries are exact host:port pairs. Stop the worker before switching to or from Fully open, which uses direct networking and DNS.",
  },
  {
    icon: Files,
    title: "Share a project file",
    body: "Open the source worker, select Settings, then choose Copy a file. Transfers stay within the project and preserve existing destination files. Private agent history is not copied.",
  },
  {
    icon: TerminalSquare,
    title: "Keep work available",
    body: "Set idle shutdown in worker Settings. Opening the worker resets the timer. Active runs and tracked jobs keep it running. Stopping preserves files and conversations.",
  },
];
export function GettingStarted() {
  return (
    <>
      <div className="page-title">
        <h1>Getting started</h1>
        <Button asChild>
          <Link to="/projects">Open projects</Link>
        </Button>
      </div>
      <div className="grid min-w-0 gap-6 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="dashboard-panel min-w-0">
          {guides.map((item) => (
            <section
              key={item.title}
              className="flex min-w-0 flex-col items-start gap-3 border-b p-4 last:border-0 sm:flex-row"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground">
                <item.icon className="size-4" />
              </span>
              <div className="min-w-0">
                <h2 className="settings-panel-title">{item.title}</h2>
                <p className="mt-2 max-w-prose text-sm leading-6 text-muted-foreground">
                  {item.body}
                </p>
              </div>
            </section>
          ))}
        </div>
        <aside className="min-w-0 space-y-5">
          <section className="settings-panel">
            <h2 className="settings-panel-title">Operator troubleshooting</h2>
            <p className="text-sm leading-6 text-muted-foreground">
              Open Connections → Agent subscriptions to save your provider
              login. To load it onto a worker, open that worker’s Settings →
              Subscriptions.
            </p>
            <p className="text-sm leading-6 text-muted-foreground">
              If a login expires, refresh it in the provider’s CLI and import
              the updated login.
            </p>
          </section>
          <section className="settings-panel">
            <ShieldCheck className="mb-3 size-5 text-muted-foreground" />
            <h2 className="settings-panel-title">Workspace storage</h2>
            <p className="text-sm leading-6 text-muted-foreground">
              Private workspaces keep project files and agent state separate. In
              shared-workspace mode, all projects use the same files,
              conversations and connection settings.
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}
