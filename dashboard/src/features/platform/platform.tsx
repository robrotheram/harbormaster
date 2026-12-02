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
    body: "Open a project and choose Workspace → New thread. Describe the result you need, select a worker, and choose Start work. Follow the agent’s messages and activity in the conversation.",
  },
  {
    icon: ShieldCheck,
    title: "Review before accepting",
    body: "Track tasks in Overview. When a task is ready for review, choose Review to open its workspace and inspect the result. For worktree tasks, choose Approve and complete task to save the changes and merge them into Main checkout.",
  },
  {
    icon: Boxes,
    title: "Choose a project and worker",
    body: "Open a project, choose Workers, then select Create worker. In worker Settings, choose a network profile to control which services it can reach.",
  },
  {
    icon: Monitor,
    title: "Connect T3 desktop",
    body: "Use the desktop button on a worker row, then Open T3 desktop in the pairing dialog. You can also paste its one-use link into desktop Settings → Environments → Add environment. Follow the connection requirements shown in the pairing dialog.",
  },
  {
    icon: Network,
    title: "Choose what it can reach",
    body: "Open Platform → Network profiles in the sidebar. Assign one through worker Settings. Allowlist entries are exact host:port pairs. Fully open uses direct networking and DNS; stop the worker before switching that mode.",
  },
  {
    icon: Files,
    title: "Share a project file",
    body: "Open the source worker, select Settings, then choose Copy a file. Transfers stay within the project and preserve existing destination files. Private agent history is not copied.",
  },
  {
    icon: TerminalSquare,
    title: "Keep work available",
    body: "Worker Settings controls automatic idle shutdown. Opening it resets the timer; active runs and tracked background jobs prevent shutdown. Stopping preserves files and conversations.",
  },
];
export function GettingStarted() {
  return (
    <>
      <div className="page-title">
        <div>
          <h1>Getting started</h1>
        </div>
        <Button asChild>
          <Link to="/">Open projects</Link>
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
