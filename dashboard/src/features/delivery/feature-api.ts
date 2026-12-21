import { useQuery } from "@tanstack/react-query";
import { request, requireProject } from "@/shared/http";

export type FeatureBrief = {
  title: string;
  example: string;
  exclusions?: string;
  risk: "local" | "shared" | "critical";
  owner: string;
  reviewer?: string;
  services: string[];
  test_services: string[];
  contracts: string[];
  design?: string;
  design_revision?: number;
};
export type Feature = FeatureBrief & {
  id: string;
  project_id: string;
  revision: number;
  brief: number;
  updated_at: string;
  work_ids: string[];
  changed_services?: string[];
  freshness?: "stale" | "conflict" | "unavailable";
  conflicts?: string[];
  main_changes?: { name: string; before: string; after: string }[];
  current_versions?: Record<string, string>;
  stage:
    | "draft"
    | "building"
    | "testing"
    | "changes_requested"
    | "accepted"
    | "integrated"
    | "released"
    | "verified"
    | "abandoned";
  history: {
    action: string;
    actor: string;
    note?: string;
    at: string;
    brief: number;
    candidate?: number;
  }[];
  briefs?: FeatureBrief[];
  previous?: NonNullable<Feature["snapshot"]>[];
  snapshot?: {
    number: number;
    brief: number;
    versions: Record<string, string>;
    attempts: Record<string, string>;
    repositories: {
      name: string;
      tree: string;
      target: string;
      changed: boolean;
    }[];
    test_plan: string;
    environment?: string;
  };
};
export const featureKey = (project: string) =>
  ["project", project, "features"] as const;
export const featureURL = (project: string) =>
  "/projects/" + encodeURIComponent(project) + "/features";
export function useFeatures(project: string) {
  return useQuery({
    queryKey: featureKey(project),
    queryFn: async ({ signal }) => {
      const response = await request<{ items: Feature[] }>(
        featureURL(project),
        undefined,
        signal,
      );
      return { items: requireProject(response.items || [], project) };
    },
    refetchInterval: 10000,
  });
}
