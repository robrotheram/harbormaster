+++
title = "Analysis API"
+++

Use `/v1/projects/{id}/analysis` for datasets and `/v1/workspaces/{id}/analysis` for visualization artifacts. The dashboard substitutes `/ui-api` for `/v1`. The control plane checks project access and resolves the caller’s Project Agent for dataset requests. The worker runs DuckDB against the project volume. Project dataset requests fail if the worker lacks the project mount or runs an older image.

Project members share dataset IDs, schemas and source files. Query results, temporary files and visualization specifications stay on the originating worker. Worker-local files from before the switch stay private.

## Routes

| Method | Path | Body |
| --- | --- | --- |
| GET | `/sources` | |
| POST | `/sources` | `name`, `kind`, write-only `connection` object and optional `id` for replacement |
| POST | `/sources/delete` | `{"id":"conn_example"}` |
| POST | `/import` | `{"source":"conn_example","target":{"sql":"SELECT 42 AS answer"}}` |
| POST | `/s3-read` | Project route only. Send `source`, an object `key` for personal connections and optional range fields. |
| GET | `/datasets` | |
| POST | `/datasets/upload?name=sensors.parquet` | File bytes as `application/octet-stream` |
| GET | `/datasets/{dataset}/schema` | |
| POST | `/datasets/{dataset}/preview` | Preview request |
| POST | `/datasets/{dataset}/delete` | Project route only. Send `{}` to delete the shared snapshot. |
| GET | `/artifacts` | |
| GET | `/artifacts/{artifact}` | |
| POST | `/artifacts/{artifact}/data` | Table page controls, visualization controls, or an empty object for the default view |
| POST | `/artifacts/{artifact}/delete` | Empty object |

The project-only `/sources` route returns `items` with `id`, `name` and `kind` (`postgresql`, `elasticsearch`, `s3` or `snowflake`). Personal entries include `personal: true` and require the owning user or local operator account and current project access. Listing and managing connections do not start a worker. The list omits connection settings.

The sources list can include `links`, a map from dataset IDs to the caller’s private S3 connection IDs. Use `GET /v1/projects/{id}/analysis/sources?edit={connection_id}` for the owner’s editable S3 settings. This returns bucket, region, endpoint URL, path style and anonymous mode. To rename a private S3 connection, send `keep_credentials: true` with unchanged destination settings and omit all keys and tokens.

For [personal connections](../data-science-workbench.md#add-a-private-connection), send the service settings in `connection`. Use the [configuration field names](../development/analysis.md#configure-project-data-sources) for the service, with the query or object supplied separately at import. Send `target.sql` for PostgreSQL and Snowflake, `target.key` for S3 or `target.index`, `target.fields` (array) and optional `target.query` (object) for Elasticsearch. Omit `target` for a fixed operator source.

To share a public bucket, POST `/import` with `{"source":"conn_example","bucket":{"bucket":"noaa-goes19","region":"us-east-1","url":"","path_style":false}}`. Omit `target`. The destination must match the caller’s saved anonymous S3 connection. The worker stores the public settings under `s3` with `format: "s3"`. No objects are downloaded or checked at registration. The reference occupies one dataset slot, has zero stored object bytes, an empty checksum and no columns. Preview and direct visualization requests return `422 ANALYSIS_NOT_TABULAR`. Register a derived table to visualize data.

The dashboard uses `/s3-read` to run DuckDB in a browser worker. A request with only `source` and the optional personal `key` returns `size`, `etag` and `format` from object metadata. Send the same identifiers with that `size` and `etag`, a zero-based `offset` and a positive `length` up to 8 MiB to read a range as `application/octet-stream`. Each request checks project and connection access. The control plane uses S3 `If-Match` and verifies the returned range, size and entity tag. A changed object requires a fresh query. The browser limits reads to 128 MiB per query. This route never starts a project worker or stores a dataset. Explicitly saved results use the usual dataset upload route.

The project-only `/import` route returns the same dataset metadata as a file upload. It rejects unknown sources (404), oversized results (413), empty results (422), busy import slots (429) and upstream failures (502).

Browser POSTs require the existing `X-Workbench-Request: 1` header. Include the current `project_id` when calling the dashboard API. The project ID must match the project in the route.

Use `GET /v1/projects/{id}/analysis/visualization-details` to list the current user's title and description edits. Send a POST to the same path with `worker_id`, `artifact_id`, and the fields to change. Send an empty description to clear it.

## Preview requests

A preview request accepts `limit`, `cursor`, `columns`, `sort`, and `filters`. Sort entries contain `field` and `direction`. Filter entries contain `field`, `op`, and, when required, a scalar `value`. Operators are `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `contains`, `is_null`, and `is_not_null`. Multiple filters use AND. Use strings for exact integers beyond JavaScript's safe integer range.

The response contains `columns`, `rows`, `next_cursor`, `has_more`, `sampled`, and `truncated`. Pass the returned cursor with the same request to read another page. Changing the filters, sort order, projection, or limit starts a new query. Ordered pages use the source row position as a tie breaker. Later sorted pages can require rescanning the source.

## Visualization controls

Send these fields only to the artifact data route. The [visualization specification](../development/analysis.md#link-a-scatter-plot-and-a-point-map) determines which controls are available.

| Control | Request and response |
| --- | --- |
| Raw histogram | Override `bins` with an integer from 1 to 100 and set `log_bins` to a boolean. Each row contains lower bound, upper bound, and count. Only the final bin includes its upper bound. The optional `excluded` count covers missing, non-finite, and log-incompatible values. |
| Timeline | `frame` is a zero-based index into the registered list and defaults to zero. The worker filters before sampling or averaging. |
| Filtered table | Send `include_total: true` with filters on a filterable table to get the full matching row count in `total`. |
| Raster | Send `{}` for an overview or `{"window":{"x":100,"y":200,"width":64,"height":32}}` for a source window. Use a 1 × 1 window for pixel inspection. A raster with a timeline also accepts `frame`. |

The window origin is the upper left in zero-based source pixels. The entire window must fit. The response has empty `columns` and `rows` and a `raster` object with `width`, `height`, and `float32_le`. Decode the base64 string as little-endian 32-bit floats in row-major order. NaN means no data. Each output dimension is the smaller of the requested dimension and 384. Each cell contains the arithmetic mean of valid values assigned to it. The worker assigns each axis by taking the floor of the position within the window times the output size divided by the window size.

## Limits

A worker accepts one upload and runs one DuckDB query at a time. It queues at most three additional queries within the query deadline. Uploads have a 1 GiB file limit and a 10-minute deadline. Each project can store up to 4 GiB across 128 datasets. Workers serialize uploads to the same project. Each worker has a separate 4 GiB and 128-file limit for query results. Queries have an 8-second deadline and a 1 MiB response cap. Tables return up to 500 rows. Charts return up to 2,000 rows. Geo artifacts return up to 5,000 points. Scatter and non-raster geo layers use a seeded reservoir sample for larger data. Table responses can return fewer rows when the byte cap applies. Queries that exceed the DuckDB memory or spill budget return an error. Dataset metadata uses native DuckDB type names.
