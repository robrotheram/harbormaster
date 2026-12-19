import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Modal, QueryErrorNotice } from "@/shared/components";
import { reviewFileQuery } from "../project-files/api";
import { FileViewer } from "../file-viewer/viewer";

export function ReviewSource({
  url,
  path,
  version,
  status,
  onClose,
}: {
  url: string;
  path: string;
  version: string;
  status: string;
  onClose: () => void;
}) {
  const [side, setSide] = useState<"before" | "after">(
    status === "D" ? "before" : "after",
  );
  const file = useQuery(reviewFileQuery(url, path, version, side));
  return (
    <Modal
      title="Reviewed file"
      wide
      className="sm:max-w-[92vw]"
      onClose={onClose}
    >
      <div className="flex min-w-0 h-[68dvh] flex-col overflow-auto">
        <FileViewer
          key={side}
          path={path}
          file={file.data}
          metadata={
            status === "A" ? "Added" : status === "D" ? "Deleted" : undefined
          }
          action={
            status !== "A" &&
            status !== "D" && (
              <div
                role="group"
                aria-label="File revision"
                className="flex rounded-md border p-0.5"
              >
                {(["before", "after"] as const).map((value) => (
                  <Button
                    key={value}
                    size="xs"
                    variant={side === value ? "secondary" : "ghost"}
                    aria-pressed={side === value}
                    onClick={() => setSide(value)}
                  >
                    {value === "before" ? "Before" : "After"}
                  </Button>
                ))}
              </div>
            )
          }
          waiting={
            file.isError ? (
              <QueryErrorNotice query={file} retrying={file.isFetching} />
            ) : file.isPending ? (
              <p role="status" className="file-viewer-notice">
                Loading file…
              </p>
            ) : null
          }
        />
      </div>
    </Modal>
  );
}
