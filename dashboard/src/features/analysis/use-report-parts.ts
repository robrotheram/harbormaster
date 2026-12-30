import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { privateContentOptions } from "@/shared/private-content";
import { prepareReportParts } from "./report-generation";
import { reportReferences, reportReference } from "@rendering/report-model";

export function useReportParts(
  project: string,
  markdown: string,
  worker: string,
) {
  const items = useMemo(
    () => reportReferences(markdown, worker),
    [markdown, worker],
  );
  const parts = useQuery({
    ...privateContentOptions,
    queryKey: [
      "project",
      project,
      "report-visuals",
      items.map(reportReference),
    ],
    enabled: items.length > 0,
    retry: false,
    queryFn: ({ signal }) => prepareReportParts({ project, items, signal }),
  });
  return {
    parts: parts.data ?? [],
    preparing: items.length > 0 && parts.isPending,
  };
}
