import {
  BROWSER_RUNTIME,
  createDuckDB,
  getPlatformFeatures,
  DuckDBDataProtocol,
  VoidLogger,
} from "duckdb-browser-blocking";
import wasm from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";

export type S3Query = {
  url: string;
  source: string;
  key?: string;
  sql: string;
};
export type S3Result = {
  columns: string[];
  rows: (string | null)[][];
  more: boolean;
  size: number;
  read: number;
};
type Metadata = { size: number; etag: string; format: "csv" | "parquet" };
const budget = 128 * 1024 * 1024;

// DuckDB's synchronous file API runs only in this disposable worker. The
// browser never sees a bucket credential, a signed URL, or a whole-file fallback.
function openObject({ url, source, key }: S3Query) {
  function request(range?: {
    offset: number;
    length: number;
    size: number;
    etag: string;
  }) {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, false);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("X-Workbench-Request", "1");
    xhr.responseType = range ? "arraybuffer" : "json";
    xhr.send(JSON.stringify({ source, key, ...range }));
    if (xhr.status !== 200)
      throw new Error(
        range
          ? "Couldn’t read this range. Check that the file hasn’t changed and try again."
          : "Couldn’t open the S3 object. Check the key and connection.",
      );
    return xhr.response;
  }
  const { size, etag, format } = request() as Metadata;
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    !etag ||
    !["csv", "parquet"].includes(format)
  )
    throw new Error("Choose a nonempty CSV or Parquet file.");
  let read = 0;
  // CSV detection and scanning can ask for the same block twice.
  let last: { offset: number; bytes: Uint8Array } | undefined;
  let error: string | undefined;
  const handle = {
    getSize: () => size,
    close() {},
    flush() {},
    read(buffer: Uint8Array, { at }: { at: number }) {
      const length = Math.min(buffer.byteLength, size - at);
      if (length <= 0) return 0;
      if (error) throw new Error(error);
      try {
        if (
          last &&
          at >= last.offset &&
          at + length <= last.offset + last.bytes.length
        ) {
          buffer.set(
            last.bytes.subarray(at - last.offset, at - last.offset + length),
          );
          return length;
        }
        if (read + length > budget)
          throw new Error(
            "Stopped at the 128 MiB read limit. Narrow the query or use a partitioned Parquet file.",
          );
        for (let pos = 0; pos < length;) {
          const chunk = Math.min(length - pos, 8 << 20);
          const part = request({ offset: at + pos, length: chunk, size, etag });
          if (!(part instanceof ArrayBuffer) || part.byteLength !== chunk)
            throw new Error("S3 returned an incomplete range.");
          last = { offset: at + pos, bytes: new Uint8Array(part) };
          buffer.set(last.bytes, pos);
          pos += chunk;
          read += chunk;
        }
        return length;
      } catch (e) {
        error = String(e instanceof Error ? e.message : e);
        throw e;
      }
    },
  };
  return {
    format,
    size,
    handle,
    get read() {
      return read;
    },
    get error() {
      return error;
    },
  };
}

async function query(input: S3Query): Promise<S3Result> {
  const sql = input.sql.trim().replace(/;$/, "");
  if (!/^(select|with)\b/i.test(sql) || sql.includes(";"))
    throw new Error("Enter a single SELECT or WITH query using source.");
  // Use native WebAssembly exceptions so failed SQL returns DuckDB's
  // diagnostic even when the dashboard disallows JavaScript eval.
  if (!(await getPlatformFeatures()).wasmExceptions)
    throw new Error(
      "Query in place needs a browser with WebAssembly exception handling.",
    );
  const file = openObject(input);
  const db = await createDuckDB(
    {
      mvp: { mainModule: "", mainWorker: "" },
      eh: { mainModule: wasm, mainWorker: "" },
    },
    new VoidLogger(),
    BROWSER_RUNTIME,
  );
  await db.instantiate(() => {});
  db.open({ maximumThreads: 1, filesystem: { allowFullHTTPReads: false } });
  const conn = db.connect();
  const name = "input." + file.format;
  db.registerFileHandle(
    name,
    file.handle,
    DuckDBDataProtocol.BROWSER_FSACCESS,
    true,
  );
  try {
    conn.query("SET memory_limit='256MiB'");
    if (file.format === "parquet") {
      conn.query(
        "SET custom_extension_repository='" + location.origin + "/app/duckdb'",
      );
      conn.query("LOAD parquet");
    }
    conn.query("SET autoinstall_known_extensions=false");
    conn.query("SET autoload_known_extensions=false");
    conn.query("SET allowed_paths=['" + name + "']");
    conn.query("SET enable_external_access=false");
    conn.query("SET lock_configuration=true");
    const reader =
      file.format === "csv"
        ? "read_csv('input.csv',sample_size=2048,buffer_size=1048576,maximum_line_size=65536)"
        : "read_parquet('input.parquet')";
    conn.query("CREATE VIEW source AS SELECT * FROM " + reader);
    // Keep decimals, dates and 64-bit integers exact across the Arrow boundary.
    const table = conn.query(
      "SELECT COLUMNS(*)::VARCHAR FROM (\n" + sql + "\n) AS results LIMIT 101",
    );
    const columns = table.schema.fields.map((f) => f.name);
    if (columns.length > 128) throw new Error("Select up to 128 columns.");
    const vectors = columns.map((_, i) => table.getChildAt(i)!);
    const rows = Array.from({ length: Math.min(table.numRows, 100) }, (_, i) =>
      vectors.map((v) => v.get(i) as string | null),
    );
    if (JSON.stringify([columns, rows]).length > 1024 * 1024)
      throw new Error(
        "The results are too large. Select fewer or shorter values.",
      );
    return {
      columns,
      rows,
      more: table.numRows > 100,
      read: file.read,
      size: file.size,
    };
  } catch (e) {
    if (file.error) throw new Error(file.error);
    throw e;
  }
}

self.onmessage = async ({ data }: { data: S3Query }) => {
  try {
    self.postMessage({ result: await query(data) });
  } catch (e) {
    self.postMessage({
      error:
        e instanceof Error
          ? e.message.slice(0, 800)
          : "DuckDB couldn’t run the query.",
    });
  }
};
