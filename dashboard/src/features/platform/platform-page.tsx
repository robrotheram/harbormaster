import { lazy, Suspense } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Tabs } from "radix-ui";
import { Boxes, HeartPulse, Network } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import type { Project } from "@/shared/types";

const Workers = lazy(() =>
  import("./infrastructure").then((m) => ({ default: m.Infrastructure })),
);
const Services = lazy(() =>
  import("./services").then((m) => ({ default: m.PlatformServices })),
);
const NetworkProfiles = lazy(() =>
  import("@/features/connection-profiles/connection-profiles").then((m) => ({
    default: m.ConnectionProfiles,
  })),
);
const sections = [
  { id: "workers", label: "Workers", icon: Boxes },
  { id: "services", label: "Services", icon: HeartPulse },
  { id: "network-profiles", label: "Network profiles", icon: Network },
] as const;
export type PlatformTab = (typeof sections)[number]["id"];

export function PlatformPage({
  tab,
  projects,
  loadingProjects,
}: {
  tab: PlatformTab;
  projects?: Project[];
  loadingProjects: boolean;
}) {
  const navigate = useNavigate();
  const loading = (
    <Skeleton className="h-80 w-full" role="status">
      <span className="sr-only">Loading page…</span>
    </Skeleton>
  );
  return (
    <div className="min-w-0">
      <div className="page-title">
        <h1>Platform</h1>
      </div>
      <Tabs.Root
        value={tab}
        onValueChange={(value) =>
          void navigate({
            to: "/platform",
            search: {
              tab:
                value === "services" || value === "network-profiles"
                  ? value
                  : undefined,
            },
          })
        }
      >
        <Tabs.List aria-label="Platform sections" className="settings-tabs">
          {sections.map(({ id, label, icon: Icon }) => (
            <Tabs.Trigger key={id} value={id}>
              <Icon aria-hidden="true" />
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {sections.map(({ id }) => (
          <Tabs.Content
            key={id}
            value={id}
            className="min-w-0 pt-4 focus-visible:outline-ring"
          >
            <Suspense fallback={loading}>
              {id === "services" ? (
                <Services />
              ) : id === "network-profiles" ? (
                <NetworkProfiles />
              ) : projects ? (
                <Workers projects={projects} />
              ) : loadingProjects ? (
                loading
              ) : (
                <p className="text-sm text-muted-foreground">
                  Worker inventory is unavailable until the project list loads.
                </p>
              )}
            </Suspense>
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </div>
  );
}
