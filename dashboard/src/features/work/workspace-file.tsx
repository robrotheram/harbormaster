import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { QueryErrorNotice } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { decodeBase64File } from "@/shared/file-content";
import { FileViewer } from "../file-viewer/viewer";
import { workApi } from "./api";
export function WorkspaceFile({
  project,
  work,
  workspace,
  path,
  revision,
  changed,
  patch,
  truncated,
}: {
  project: string;
  work: string;
  workspace: string;
  path: string;
  revision?: string;
  changed: boolean;
  patch?: string;
  truncated: boolean;
}) {
  const file = useQuery({
    ...privateContentOptions,
    queryKey: [
      "project",
      project,
      "workspace-file",
      work,
      workspace,
      path,
      revision,
    ],
    queryFn: ({ signal }) => workApi.file(project, work, path, signal),
  });
  const data = useMemo(
    () => file.data && decodeBase64File(file.data.content ?? ""),
    [file.data],
  );
  return (
    <FileViewer
      path={path}
      file={data}
      diff={changed ? { patch, truncated } : undefined}
      waiting={
        file.isError ? (
          <QueryErrorNotice query={file} retrying={file.isFetching} />
        ) : file.isPending ? (
          <p className="file-viewer-notice" role="status">
            Loading file…
          </p>
        ) : null
      }
    />
  );
}
