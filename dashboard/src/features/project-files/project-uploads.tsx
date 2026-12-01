import { createContext, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { FilePlus2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { privateContentOptions } from "@/shared/private-content";
import { FilePreview, formatBytes, readFilePreview } from "./browser-layout";
import type { SavedEntry } from "./upload-files";

export type TreeUpload = { path: string; entry: SavedEntry };
export const uploadKey = (entry: SavedEntry) => "\0" + entry.path;
export const ProjectUploads = createContext<{
  items: TreeUpload[];
  loading: boolean;
  error: unknown;
  retry: () => void;
  selectFolder: (folder: string) => void;
  newVersion: (entry: SavedEntry, trigger: HTMLButtonElement) => void;
} | null>(null);

export function UploadedPreview({
  project,
  entry,
  onVersion,
  sourcePicker,
}: {
  sourcePicker?: ReactNode;
  project: string;
  entry: SavedEntry;
  onVersion: (entry: SavedEntry, trigger: HTMLButtonElement) => void;
}) {
  const url = `/ui-api/projects/${encodeURIComponent(project)}/file-versions/${encodeURIComponent(entry.version)}/content`;
  const preview = useQuery({
    ...privateContentOptions,
    queryKey: [url],
    queryFn: ({ signal }) => readFilePreview(url, signal),
  });
  return (
    <FilePreview
      key={entry.path}
      sourcePicker={sourcePicker}
      path={entry.path}
      metadata={`Uploaded file · ${formatBytes(entry.size)}`}
      url={url}
      loading={preview.isPending}
      file={preview.data}
      error={preview.error}
      action={
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => onVersion(entry, e.currentTarget)}
        >
          <FilePlus2 />
          New version
        </Button>
      }
    />
  );
}
