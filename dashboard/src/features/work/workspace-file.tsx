import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { workApi } from "./api";
import { decodeBase64File, previewExcerpt } from "@/shared/file-content";
import { MarkdownPreview } from "@/shared/rendered-file";
import { FileCode, FileSource } from "./file-code";

const imageTypes = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["svg", "image/svg+xml"],
]);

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
  const [mode, setMode] = useState<"file" | "source" | "diff">("file");
  const showDiff = changed && mode === "diff";
  const [url, setURL] = useState("");
  const type = imageTypes.get(path.split(".").at(-1)?.toLowerCase() ?? "");
  const data = useMemo(
    () => file.data && decodeBase64File(file.data.content ?? ""),
    [file.data],
  );
  const markdown = /\.(md|markdown)$/i.test(path);
  const canRender =
    (markdown || type === "image/svg+xml") && typeof data?.text === "string";
  const excerpt = useMemo(
    () =>
      markdown && data?.text != null && mode === "file"
        ? previewExcerpt(data.text)
        : undefined,
    [data, markdown, mode],
  );
  useEffect(() => {
    if (!data) {
      setURL("");
      return;
    }
    const next = URL.createObjectURL(
      type ? data.blob.slice(0, data.blob.size, type) : data.blob,
    );
    setURL(next);
    return () => URL.revokeObjectURL(next);
  }, [data, type]);
  return (
    <>
      <header className="file-inspector-heading">
        <h3 title={path}>{path}</h3>
        {url && (
          <Button asChild variant="ghost" size="sm">
            <a href={url} download={path.split("/").at(-1)}>
              <Download /> Download
            </a>
          </Button>
        )}
        {(changed || canRender) && (
          <div className="file-mode" role="group" aria-label="File view">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={mode === "file"}
              onClick={() => setMode("file")}
            >
              {canRender ? "Preview" : "File"}
            </Button>
            {canRender && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={mode === "source"}
                onClick={() => setMode("source")}
              >
                Source
              </Button>
            )}
            {changed && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={showDiff}
                onClick={() => setMode("diff")}
              >
                Diff
              </Button>
            )}
          </div>
        )}
      </header>
      {showDiff && truncated && (
        <p className="file-viewer-notice" role="status">
          The captured diff is incomplete.
        </p>
      )}
      {showDiff ? (
        patch ? (
          <FileCode key="diff" path={path} content={patch} patch />
        ) : (
          <p className="file-viewer-notice">
            No text diff was captured for this file.
          </p>
        )
      ) : file.isError ? (
        <div className="file-inspector-body">
          <ErrorNotice
            error={file.error}
            onRetry={() => void file.refetch()}
            retrying={file.isFetching}
          />
        </div>
      ) : file.isPending ? (
        <p className="file-viewer-notice" role="status">
          Loading file…
        </p>
      ) : type && url && mode !== "source" ? (
        <div className="file-inspector-body">
          <span className="message-image">
            <img src={url} alt={path} />
          </span>
        </div>
      ) : excerpt !== undefined ? (
        <>
          <MarkdownPreview text={excerpt} />
          {excerpt.length !== data?.text?.length && (
            <p className="file-viewer-notice">
              This preview shows the beginning of the document. Open Source to
              read every section.
            </p>
          )}
        </>
      ) : data?.text != null ? (
        <FileSource path={path} content={data.text} />
      ) : (
        <p className="file-viewer-notice">Download this file to inspect it.</p>
      )}
    </>
  );
}
