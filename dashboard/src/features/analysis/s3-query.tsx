import { useState, useRef, useEffect } from "react";
import { Play, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { bytes } from "@/shared/format";
import type { S3Query, S3Result } from "./s3-query.worker";

function resultFile(result: S3Result) {
  const quote = (value: string | null) =>
    value === null ? "" : '"' + value.replaceAll('"', '""') + '"';
  const csv = [result.columns, ...result.rows]
    .map((row) => row.map(quote).join(","))
    .join("\r\n");
  return new File([csv + "\r\n"], "query-result.csv", { type: "text/csv" });
}

function objectSize(size: number) {
  if (size < 2 ** 30) return bytes(size);
  return size >= 2 ** 40
    ? (size / 2 ** 40).toFixed(2) + " TiB"
    : (size / 2 ** 30).toFixed(2) + " GiB";
}

export function QueryInPlace({
  url,
  source,
  objectKey,
  busy,
  save,
  cancelSave,
  onBusy,
}: {
  url: string;
  source: string;
  objectKey?: string;
  busy: boolean;
  save: (file: File) => void;
  cancelSave: () => void;
  onBusy: (value: boolean) => void;
}) {
  const [sql, setSQL] = useState("SELECT * FROM source LIMIT 50");
  const [result, setResult] = useState<S3Result>();
  const [error, setError] = useState("");
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  useEffect(() => {
    setResult(undefined);
    setError("");
  }, [objectKey]);
  function start() {
    if (busy || cancel.current) return;
    setResult(undefined);
    setError("");
    const worker = new Worker(
      new URL("./s3-query.worker.ts", import.meta.url),
      { type: "module" },
    );
    const finish = () => {
      worker.terminate();
      window.clearTimeout(timeout);
      cancel.current = undefined;
      onBusy(false);
    };
    const timeout = window.setTimeout(() => {
      finish();
      setError("Query stopped after 90 seconds. Try a smaller selection.");
    }, 90000);
    cancel.current = finish;
    worker.onerror = () => {
      finish();
      setError("Couldn’t start DuckDB. Reload the page and try again.");
    };
    worker.onmessage = ({
      data,
    }: {
      data: { result?: S3Result; error?: string };
    }) => {
      finish();
      setError(data.error || "");
      setResult(data.result);
    };
    onBusy(true);
    worker.postMessage({ url, source, key: objectKey, sql } satisfies S3Query);
  }
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        start();
      }}
    >
      <label className="grid min-w-0 gap-2 text-sm font-medium">
        DuckDB SQL
        <Textarea
          disabled={busy}
          spellCheck={false}
          required
          value={sql}
          onChange={(event) => {
            setSQL(event.target.value);
            setResult(undefined);
            setError("");
          }}
          className="min-h-24 font-mono text-sm"
        />
      </label>
      <p className="text-xs leading-5 text-muted-foreground">
        Query <code>source</code> in this browser. Each query reads up to 128
        MiB and shows up to 100 rows. Parquet can skip data. CSV may require a
        full scan.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        {busy && (
          <Button
            type="button"
            variant="outline"
            onClick={() => (cancel.current ? cancel.current() : cancelSave())}
          >
            Cancel
          </Button>
        )}
        <Button disabled={busy || objectKey === "" || !sql.trim()}>
          <Play aria-hidden />
          {busy && cancel.current ? "Running…" : "Run query"}
        </Button>
      </div>
      {error && (
        <p
          role="alert"
          className="whitespace-pre-wrap text-sm text-destructive [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      )}
      {result && (
        <>
          <p role="status" className="text-sm text-muted-foreground">
            {result.more
              ? "First 100 rows"
              : result.rows.length +
                " " +
                (result.rows.length === 1 ? "row" : "rows")}{" "}
            · {bytes(result.read)} read · {objectSize(result.size)} file
          </p>
          <div className="max-h-72 min-w-0 overflow-auto rounded-md border">
            <Table aria-label="Query results">
              <TableHeader>
                <TableRow>
                  {result.columns.map((column, i) => (
                    <TableHead key={i}>{column}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.rows.map((row, i) => (
                  <TableRow key={i}>
                    {row.map((cell, j) => (
                      <TableCell
                        key={j}
                        className="max-w-64 truncate"
                        title={cell ?? undefined}
                      >
                        {cell ?? (
                          <span className="text-muted-foreground">NULL</span>
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {result.rows.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Saving shares the displayed rows with this project.
              </p>
              <Button
                type="button"
                disabled={busy}
                variant="outline"
                onClick={() => save(resultFile(result))}
              >
                <Save aria-hidden />
                Save {result.rows.length}{" "}
                {result.rows.length === 1 ? "row" : "rows"} as dataset
              </Button>
            </div>
          )}
        </>
      )}
    </form>
  );
}
