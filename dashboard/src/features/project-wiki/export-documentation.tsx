import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice, Modal } from "@/shared/components";
import { TooltipButton } from "@/shared/tooltip-button";
import { downloadReport } from "@rendering/report-export";
import type { exportVault } from "./export-vault";
import type { PageItem } from "./wiki-tree";

type Archive = Awaited<ReturnType<typeof exportVault>>;

export function ExportDocumentation({
  project,
  current,
}: {
  project: string;
  current?: PageItem;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <TooltipButton
        variant="ghost"
        size="icon-sm"
        aria-label="Export documentation"
        onClick={() => setOpen(true)}
      >
        <Download aria-hidden="true" />
      </TooltipButton>
      {open && (
        <ExportDialog
          key={project}
          project={project}
          current={current}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ExportDialog({
  project,
  current,
  close,
}: {
  project: string;
  current?: PageItem;
  close: () => void;
}) {
  const [page, setPage] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<unknown>();
  const [ready, setReady] = useState<Archive>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function cancel() {
    request.current?.abort();
    close();
  }
  function download(result: Archive) {
    downloadReport(result.filename, result.bytes, "application/zip");
    close();
  }
  async function prepare() {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError(undefined);
    setProgress("Reading published pages…");
    try {
      const { exportVault } = await import("./export-vault");
      signal.throwIfAborted();
      const result = await exportVault(
        project,
        page || undefined,
        signal,
        setProgress,
      );
      signal.throwIfAborted();
      if (result.warnings.length) setReady(result);
      else download(result);
    } catch (cause) {
      if (!signal.aborted) setError(cause);
    } finally {
      if (!signal.aborted) setProgress("");
    }
  }
  return (
    <Modal title="Export documentation" onClose={cancel}>
      <label className="grid gap-2 text-sm font-medium">
        Include
        <NativeSelect
          value={page}
          disabled={!!progress}
          onChange={(event) => {
            setPage(event.target.value);
            setReady(undefined);
            setError(undefined);
          }}
        >
          <option value="">Entire wiki</option>
          {current && (
            <option value={current.path}>Current page · {current.title}</option>
          )}
        </NativeSelect>
      </label>
      <p className="text-sm text-muted-foreground">
        {page
          ? "Only the published page and its embedded content are included."
          : "Includes published pages, the design plan, diagrams and embedded content. Private drafts stay out of the ZIP."}{" "}
        Extract the ZIP and open the folder as an Obsidian vault.
      </p>
      {progress && (
        <p role="status" className="text-sm">
          {progress}
        </p>
      )}
      {error != null && <ErrorNotice error={error} />}
      {ready && (
        <div role="alert" className="space-y-2 text-sm">
          <p className="font-medium">Review before downloading</p>
          <ul className="max-h-40 list-disc overflow-y-auto pl-5 wrap-anywhere">
            {ready.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={cancel}>
          Cancel
        </Button>
        {ready && (
          <Button
            variant="outline"
            onClick={() => {
              setReady(undefined);
              void prepare();
            }}
          >
            Retry
          </Button>
        )}
        <Button
          disabled={!!progress}
          onClick={() => (ready ? download(ready) : void prepare())}
        >
          <Download aria-hidden="true" />
          {progress ? "Preparing…" : ready ? "Download anyway" : "Download ZIP"}
        </Button>
      </div>
    </Modal>
  );
}
