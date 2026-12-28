import { useNavigate, useSearch } from "@tanstack/react-router";
import { Tabs } from "radix-ui";
import { Bot, FolderGit2, MessageSquare } from "lucide-react";
import { MatrixConnection } from "./matrix";
import { AgentSubscriptions } from "./subscriptions";
import { RepositoryConnections } from "@/features/delivery/connections";
import type { Project } from "@/shared/types";

export function Connections({
  projects,
  repositories = false,
  matrix,
}: {
  projects: Project[];
  repositories?: boolean;
  matrix?: boolean;
}) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { tab?: string };
  const selected =
    repositories || search.tab === "repositories"
      ? "repositories"
      : search.tab === "matrix" && matrix !== false
        ? "matrix"
        : "agents";
  return (
    <div className="min-w-0">
      <div className="page-title">
        <h1>Connections</h1>
      </div>
      <Tabs.Root
        value={selected}
        onValueChange={(tab) =>
          void navigate({
            to: "/connections",
            search: {
              tab: tab === "repositories" || tab === "matrix" ? tab : "agents",
            },
          })
        }
      >
        <Tabs.List aria-label="Connection categories" className="settings-tabs">
          <Tabs.Trigger value="agents">
            <Bot aria-hidden="true" className="size-4 shrink-0" />
            Agent subscriptions
          </Tabs.Trigger>
          <Tabs.Trigger value="repositories">
            <FolderGit2 aria-hidden="true" className="size-4 shrink-0" />
            Repositories
          </Tabs.Trigger>
          {matrix && (
            <Tabs.Trigger value="matrix">
              <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
              Matrix
            </Tabs.Trigger>
          )}
        </Tabs.List>
        {matrix && (
          <Tabs.Content
            value="matrix"
            className="pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MatrixConnection />
          </Tabs.Content>
        )}
        <Tabs.Content
          value="agents"
          className="pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AgentSubscriptions />
        </Tabs.Content>
        <Tabs.Content
          value="repositories"
          className="space-y-6 pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <p className="form-note">
            Repository connections are shared across the platform.
          </p>
          <RepositoryConnections projects={projects} embedded />
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
