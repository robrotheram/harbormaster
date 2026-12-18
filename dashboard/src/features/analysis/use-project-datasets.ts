import { useQuery } from "@tanstack/react-query";
import { privateContentOptions } from "@/shared/private-content";
import { datasetAPI } from "./api";

export function projectDatasetsKey(project: string) {
  return ["project", project, "analysis-datasets"] as const;
}

export function useProjectDatasets(project: string, enabled = true) {
  return useQuery({
    ...privateContentOptions,
    queryKey: projectDatasetsKey(project),
    queryFn: ({ signal }) => datasetAPI(project).list(signal),
    enabled: enabled && !!project,
    retry: false,
  });
}
