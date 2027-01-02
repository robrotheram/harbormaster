import type { Project } from "@/shared/types";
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
export type EvidencePath = {
  work_id: string;
  repository: string;
  path: string;
};
export type ReviewPolicy = NonNullable<Project["review_policy"]>;
export type CandidateBuild = {
  app_url: string;
  expires_at: string;
  services: { name: string; tree: string; digest: string; url?: string }[];
  actor: string;
  at: string;
};
export type ReviewLink = { connection_id: string; number: number };
export type Feature = FeatureBrief & {
  id: string;
  project_id: string;
  revision: number;
  brief: number;
  updated_at: string;
  work_ids: string[];
  review_policy?: ReviewPolicy;
  targets?: Record<string, string>;
  reviews?: Record<string, ReviewLink>;
  review_links_confirmed?: boolean;
  file_delta?: {
    previous: number;
    changed: EvidencePath[];
    removed: EvidencePath[];
  };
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
    build?: CandidateBuild;
    evidence?: {
      files: (EvidencePath & { status: string; fingerprint: string })[];
      truncated?: boolean;
    };
    repositories: {
      branch?: string;
      source_head?: string;
      name: string;
      tree: string;
      target: string;
      changed: boolean;
    }[];
    landed?: Record<string, string>;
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
      const response = await request<{
        items: Feature[];
        review_policy?: ReviewPolicy;
      }>(featureURL(project), undefined, signal);
      const review_policy = response.review_policy ?? "";
      return {
        review_policy,
        items: requireProject(response.items || [], project).map((f) => ({
          ...f,
          review_policy,
        })),
      };
    },
    refetchInterval: 10000,
  });
}
