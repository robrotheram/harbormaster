// Match @duckdb/duckdb-wasm's bundled engine. Serve the signed extension
// locally so querying a private file never needs a third-party connection.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const dir = "duckdb/v1.4.3/wasm_eh";
const file = dir + "/parquet.duckdb_extension.wasm";
const checksum =
  "22765c8f7dc741cda2b571a66ac7bb355295d7d69a6c37e5315b265672984f55";
const valid = (data) =>
  createHash("sha256").update(data).digest("hex") === checksum;
if (!valid(await readFile("public/" + file).catch(() => Buffer.alloc(0)))) {
  const response = await fetch(
    "https://extensions.duckdb.org/" + file.slice("duckdb/".length),
    { signal: AbortSignal.timeout(60000) },
  );
  const data = Buffer.from(await response.arrayBuffer());
  if (!response.ok || !valid(data))
    throw new Error("Could not verify the DuckDB Parquet extension");
  await mkdir("public/" + dir, { recursive: true });
  await writeFile("public/" + file, data);
}
