import { useRef, useState } from "react";
import {
  FileChartColumn,
  FileSpreadsheet,
  UploadCloud,
  X,
  LoaderCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipButton } from "@/shared/tooltip-button";
import { bytes } from "@/shared/format";
import { cn } from "@/lib/utils";

function UploadArt() {
  return (
    <div aria-hidden="true" className="relative mb-4 h-20 w-28">
      <div className="absolute left-3 top-2 grid h-16 w-14 -rotate-[16deg] place-items-center rounded-lg border border-emerald-600/30 bg-card text-emerald-600 shadow-sm dark:text-emerald-400">
        <FileSpreadsheet className="size-8" strokeWidth={1.4} />
      </div>
      <div className="absolute right-3 top-1 grid h-16 w-14 rotate-[12deg] place-items-center rounded-lg border border-blue-500/40 bg-card text-blue-600 shadow-sm dark:text-blue-400">
        <FileChartColumn className="size-8" strokeWidth={1.4} />
      </div>
    </div>
  );
}

export function DatasetUpload({
  busy,
  submit,
  cancel,
  clearError,
}: {
  busy: boolean;
  submit: (file: File) => void;
  cancel: () => void;
  clearError: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [issue, setIssue] = useState("");
  const [drag, setDrag] = useState(false);
  function choose(files: FileList) {
    if (!files.length || busy) return;
    clearError();
    const next = files[0];
    const message =
      files.length !== 1
        ? "Choose one file at a time."
        : !/[.](csv|parquet)$/i.test(next.name)
          ? "Choose a CSV or Parquet file."
          : !next.size
            ? "This file is empty. Choose another file."
            : next.size > 1024 ** 3
              ? "This file exceeds 1 GiB. Choose a smaller file."
              : "";
    setIssue(message);
    setFile(message ? undefined : next);
  }
  return (
    <div className="grid min-w-0 gap-4">
      <Input
        ref={input}
        type="file"
        className="hidden"
        aria-label="CSV or Parquet file"
        accept=".csv,.parquet"
        disabled={busy}
        onChange={(e) => {
          if (e.target.files) choose(e.target.files);
          e.target.value = "";
        }}
      />
      <div
        className={cn(
          "relative flex min-h-64 min-w-0 flex-col items-center justify-center rounded-lg border border-dashed border-muted-foreground/40 bg-muted/20 px-4 py-7 text-center transition-colors @2xl:min-h-80",
          drag && "border-blue-500 bg-blue-500/10",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDrag(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            setDrag(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          choose(e.dataTransfer.files);
        }}
      >
        {file && !drag ? (
          <>
            <FileSpreadsheet
              aria-hidden="true"
              className="mb-3 size-10 text-emerald-600 dark:text-emerald-400"
              strokeWidth={1.5}
            />
            <strong className="max-w-full font-semibold [overflow-wrap:anywhere]">
              {file.name}
            </strong>
            <p className="mt-1 text-sm text-muted-foreground">
              {bytes(file.size)}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {busy ? (
                <>
                  <span
                    role="status"
                    className="flex items-center gap-2 text-sm"
                  >
                    <LoaderCircle
                      aria-hidden="true"
                      className="size-4 animate-spin"
                    />
                    Uploading and inspecting…
                  </span>
                  <Button variant="outline" onClick={cancel}>
                    Cancel upload
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    onClick={() => input.current?.click()}
                  >
                    Change file
                  </Button>
                  <Button onClick={() => submit(file)}>
                    <UploadCloud aria-hidden="true" />
                    Upload dataset
                  </Button>
                </>
              )}
            </div>
            {!busy && (
              <TooltipButton
                className="absolute right-2 top-2"
                size="icon"
                variant="ghost"
                aria-label="Remove selected file"
                onClick={() => {
                  setFile(undefined);
                  clearError();
                }}
              >
                <X aria-hidden="true" />
              </TooltipButton>
            )}
          </>
        ) : (
          <>
            <UploadArt />
            <p className="text-base font-semibold tracking-tight">
              {drag ? "Release to select this file" : "Drop a file here"}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              CSV or Parquet · Up to 1 GiB
            </p>
            <Button
              size="lg"
              className="mt-5"
              onClick={() => input.current?.click()}
            >
              <UploadCloud aria-hidden="true" />
              Browse files
            </Button>
          </>
        )}
      </div>
      {issue && (
        <p role="alert" className="text-sm text-destructive">
          {issue}
        </p>
      )}
    </div>
  );
}
