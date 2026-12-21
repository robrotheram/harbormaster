import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QueryErrorNotice } from "@/shared/components";
import { decodeBase64File, imageFileType } from "@/shared/file-content";
import { privateContentOptions } from "@/shared/private-content";
import { evidenceURL, type Artifact, type Attempt } from "./api";
import { FileViewer } from "../file-viewer/viewer";
import type { LineReference } from "../file-viewer/file-code";
import { wholeFileFromPatch } from "./file-diff";
import { MessageContent, WorkspaceImage } from "./message-content";
import { readOutput, readWorkspaceData } from "./read-output";

export type ReviewFile = {
  path: string;
  status?: string;
  source?: string;
  artifact?: Artifact;
  linked?: boolean;
};

export function FileInspector({
  file,
  patch,
  truncated,
  project,
  attempt,
  outputsOnly = false,
  onAsk,
  onAskAboutContent,
}: {
  file: ReviewFile;
  patch?: string;
  truncated: boolean;
  project: string;
  attempt: Attempt;
  outputsOnly?: boolean;
  onAsk?: (reference?: LineReference) => void;
  onAskAboutContent?: (message: string) => void;
}) {
  const image = !!imageFileType(file.path);
  const binary = /\.(?:pdf|zip|gz|exe|wasm|bin)$/i.test(file.path);
  const retainedURL = evidenceURL(file.artifact?.content_url);
  const captured = useMemo(() => {
    if (!file.status || file.source === undefined) return;
    try {
      return decodeBase64File(file.source);
    } catch {
      return undefined;
    }
  }, [file.status, file.source]);
  const snapshot = useMemo(() => {
    if (!file.status || captured) return captured?.text;
    // Legacy captures contain the full text for ordinary additions and deletions.
    return !truncated && !file.artifact && !file.linked && patch
      ? wholeFileFromPatch(patch, file.status)
      : undefined;
  }, [file.status, captured, file.artifact, file.linked, patch, truncated]);
  // A shared artifact may refer to the owner's private worker files.
  // Only follow retained image URLs and use the standalone Markdown viewer.
  const previewImage =
    image &&
    snapshot === undefined &&
    (!!file.artifact || !!file.linked) &&
    (!outputsOnly || !!retainedURL?.startsWith("/ui-api/"));
  const linked = !outputsOnly && !file.artifact && !!file.linked;
  const textEnabled =
    snapshot === undefined &&
    !previewImage &&
    !binary &&
    (linked ||
      (!!retainedURL?.startsWith("/ui-api/") &&
        (file.artifact?.size_bytes ?? 0) <= 262144));
  const text = useQuery({
    ...privateContentOptions,
    queryKey: [
      "project",
      project,
      "file-content",
      attempt.id,
      file.path,
      retainedURL,
    ],
    queryFn: ({ signal }) =>
      retainedURL
        ? readOutput(retainedURL, signal)
        : readWorkspaceData(project, attempt, file.path, signal),
    enabled: textEnabled,
    retry: false,
  });
  const content =
    snapshot ?? (textEnabled && !text.isError ? text.data : undefined);
  const downloadable = captured
    ? undefined
    : (snapshot ?? (linked ? content : undefined));
  const blob = useMemo(
    () =>
      downloadable === undefined
        ? undefined
        : new Blob([downloadable], { type: "text/plain;charset=utf-8" }),
    [downloadable],
  );
  const codeAsk = onAsk && (
    <Button type="button" size="sm" variant="outline" onClick={() => onAsk()}>
      <MessageSquare /> Explain this file
    </Button>
  );
  const unavailable = previewImage ? (
    <WorkspaceImage
      src={file.path}
      alt={file.path}
      project={project}
      attempt={attempt}
    />
  ) : textEnabled && text.isError ? (
    <QueryErrorNotice query={text} retrying={text.isFetching} />
  ) : textEnabled && text.isPending ? (
    <p role="status">Loading file…</p>
  ) : captured ? null : content === undefined ? (
    <p>
      {retainedURL
        ? "Download this file to inspect it."
        : file.status
          ? "Full contents are unavailable for this revision. Open Diff to review the captured changes."
          : "File contents are unavailable."}
    </p>
  ) : content.includes("\x00") ? (
    <p>This is a binary file. Download it to inspect it.</p>
  ) : null;
  return (
    <FileViewer
      path={file.path}
      file={captured ?? { text: content ?? null, blob }}
      url={snapshot === undefined ? retainedURL || undefined : undefined}
      initialSource
      before={file.status === "D" && snapshot !== undefined}
      onAsk={onAsk}
      diff={file.status ? { patch, truncated } : undefined}
      waiting={
        unavailable && (
          <div className="file-inspector-body">
            {unavailable}
            {codeAsk}
          </div>
        )
      }
      renderPreview={
        outputsOnly
          ? undefined
          : (value) => (
              <div className="file-inspector-body">
                {codeAsk}
                <MessageContent
                  content={value}
                  onAsk={onAskAboutContent}
                  embedData
                  project={project}
                  attempt={attempt}
                />
              </div>
            )
      }
    />
  );
}
