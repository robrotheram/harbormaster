+++
title = "Extend data analysis"
aliases = ["/docs/data-science-workbench-plan/"]
+++

1. Update the [artifact schema](../../../../internal/workspace/analysis/artifact-v1.schema.json).
2. Update semantic validation and data projection in [the worker analysis package](../../../../internal/workspace/analysis). Keep requests bounded. Resolve dataset IDs in project storage and query result IDs in private worker storage.
3. Update the typed renderer in [the frontend analysis feature](../../../../dashboard/src/features/analysis). Keep library-specific options in the frontend.
4. Run the worker and API tests with `go test ./internal/workspace/analysis ./internal/api`. Run `npm --prefix dashboard test` and `npm --prefix dashboard run typecheck`.

Use the [analysis API](../architecture/analysis-api.md) for the transport contract and the [data science guide](../data-science-workbench.md) for report and visualization workflows.

To check dataset persistence across worker replacement, build the workspace image and run the Docker test. It starts two containers in sequence with fresh private disks and one shared project volume.

```sh
docker build --file workspace/Dockerfile --target workspace --tag harbormaster-dataset-check:local .
HARBORMASTER_DATASET_TEST_IMAGE=harbormaster-dataset-check:local go test ./cmd/workspace -run TestProjectDatasetImage -count=1
```

## Analyze data in the agent shell

| Command | Result |
| --- | --- |
| `workbench-analysis list` | Metadata for the project's datasets |
| `workbench-analysis schema ID` | Schema, format, size, and checksum for a dataset or result |
| `workbench-analysis path ID` | Local path for DuckDB or Python |
| `workbench-analysis preview ID REQUEST.json` | Bounded preview using the [preview request format](../architecture/analysis-api.md#preview-requests) |
| `workbench-analysis ingest FILE` | Upload a CSV or Parquet file for everyone in the project |
| `workbench-analysis register-result FILE` | Logical ID for a CSV or Parquet query result |
| `workbench-analysis artifact ID` | Registered visualization specification |
| `workbench-analysis register-artifact SPEC.json` | Validated artifact, or an error describing the invalid field or reference |

For a public S3 reference, use `workbench-analysis schema ID` to inspect the destination. In `/opt/workbench-analysis/bin/python`, open the dataset by ID and request a bounded listing. The client uses unsigned requests through the worker’s usual network policy.

```python
import sys
from workbench_s3 import open_bucket

client, bucket = open_bucket(sys.argv[1])
page = client.list_objects_v2(Bucket=bucket, Prefix="", Delimiter="/", MaxKeys=50)
print(page.get("CommonPrefixes", []))
for obj in page.get("Contents", []):
    print(obj["Key"], obj["Size"], obj["ETag"])
```

Narrow the prefix before fetching data. Check object sizes and use ranges or temporary files for selected objects. For NetCDF, open the temporary file with `netCDF4.Dataset` and slice the variables you need. Record the keys and ETags alongside any derived tables.

Use `/opt/workbench-analysis/bin/python` to import `duckdb` in the worker. Write derived data to a temporary directory outside the Git checkout. For example, create histogram input from a Parquet dataset with a named DuckDB relation.

```python
import sys
import duckdb

source, output = sys.argv[1:]
with duckdb.connect(config={"threads": 1}) as db:
	db.read_parquet(source).create_view("sensor")
	bins = db.sql("""
		SELECT floor(temperature / 5) * 5 AS bin, count(*) AS readings
		FROM sensor
		WHERE temperature IS NOT NULL
		GROUP BY bin
		ORDER BY bin
	""")
	bins.write_parquet(output)
```

Register the Parquet file with `workbench-analysis register-result`. Pass its result ID to the artifact spec.

## Define and reference a visualization

[Artifact schema 1.0](../../../../internal/workspace/analysis/artifact-v1.schema.json) defines the allowed fields. Register the JSON specification in the worker before referencing its ID in a report or reply. IDs are immutable within the worker. Use a new artifact ID for a revised specification.

```json
{
	"schema_version": "1.0",
	"artifact_id": "temperature_histogram",
	"type": "chart",
	"title": "Temperature distribution",
	"data": {
		"source_type": "query_result",
		"reference": "result_REPLACE_WITH_REGISTERED_ID"
	},
	"visualization": {
		"chart_type": "histogram",
		"encoding": {
			"x": {"field": "bin", "type": "quantitative", "label": "Temperature bin"},
			"y": {"field": "readings", "type": "quantitative"}
		}
	}
}
```

| Type | Data and rendering |
| --- | --- |
| `table` | Optional column projection, page size, sorting, and filtering. Headers show DuckDB types. |
| `chart` | Supports line, bar, scatter, histogram, and pie. Use quantitative Y values on axis charts. X supports temporal, quantitative, and nominal fields. Scatter and histogram use numeric X. Histograms accept precomputed bins or raw readings with a bin count. Set `encoding.series` to group rows. |
| `geo` | deck.gl renders points, shapes, spatial aggregations and raster bands. Geographic coordinates use longitude and latitude in EPSG:4326 and a MapLibre basemap. Projected coordinates use planar axes in the declared EPSG CRS. Cartesian coordinates use planar axes in the dataset's units. |

Use a fenced block with language `harbormaster-visualization` and the artifact ID on its own line.

````markdown
## Temperature distribution

There were two readings in the highest temperature bin.

```harbormaster-visualization
temperature_histogram
```
````

The Markdown renderer resolves the ID against the worker attached to the attempt. If the spec or its data is missing, it displays an unavailable-data message. Geographic maps load streets and labels from OpenFreeMap in Web Mercator. The browser sends the displayed tile coordinates to OpenFreeMap when a geographic map opens. The map falls back to the bundled Natural Earth land layer if the provider is unavailable. [OpenFreeMap quick start](https://openfreemap.org/quick_start/) Points beyond the Mercator latitude limit are omitted from the map. [MapLibre integration in deck.gl](https://deck.gl/docs/api-reference/maplibre/overview)

## Set chart colors and gridlines

Use `visualization.style.category_colors` to set category colors on a pie or an ungrouped bar chart with nominal X values. The keys match the category values. For grouped or numeric axis charts, use `style.series_colors` keyed by series value. For a single series, use the Y label or field name as the key. Use six-digit hex colors such as `#d98d59`.

Set `style.gridlines.x` and `style.gridlines.y` to control the gridlines on axis charts. By default, the Y axis draws gridlines.

For a pie, aggregate the data to one row per category with a nonnegative total. Set `chart_type` to `pie` and supply `encoding.category` and `encoding.value` as column names. The pie needs complete totals for its percentages.

## Link a scatter plot and a point map

Set `link` on the artifact envelope beside `data` and `visualization`. Use `{"group":"lightning","id":"flash_id","peer":"flash_map"}` on the scatter artifact. On the map, use the same group and point `peer` back at the scatter artifact ID. Register the chart and map as separate artifacts on the same worker. **Analysis** displays one artifact at a time and carries the selected IDs between them. Use stable, unique IDs across files. Preserve large identifiers as text. Each view keeps its own sample and reports absent selections. Add up to eight extra field names in the scatter plot's `encoding.tooltip` array.

For adjustable bins, set `visualization` to `{"chart_type":"histogram","bins":10,"encoding":{"x":{"field":"energy","type":"quantitative","label":"Energy (J)"}}}`. Omit Y and use raw observations. The worker counts the full source, including empty intervals. A constant series produces one bin. Existing X and Y histograms keep their original intervals.

## Map a raster band

Prepare a continuous, north-up band as Parquet in row order. Each input row contains a zero-based column, row and numeric measurement. The upper left is (0, 0). Register the file with `workbench-analysis register-result` and use its ID in the spec.

```json
{
  "schema_version": "1.0",
  "artifact_id": "cloud_temperature",
  "type": "geo",
  "title": "Cloud temperature",
  "data": {"source_type": "query_result", "reference": "result_REPLACE_WITH_REGISTERED_ID"},
  "visualization": {
    "geometry": "raster",
    "coordinate_system": {"type": "geographic", "crs": "EPSG:4326"},
    "view": {"mode": "map"},
    "encoding": {"x": "col", "y": "row", "value": "temperature"},
    "width": 5424,
    "height": 5424,
    "bounds": [-100, 20, -70, 45],
    "domain": [200, 300],
    "colors": ["#263366", "#008c8c", "#ffcc62"],
    "unit": "K",
    "nodata": -9999
  }
}
```

Replace the illustrative bounds and dimensions with those of the prepared grid. Dimensions range from 1 to 65,536. Bounds are outer edges in west, south, east, north order. Use degrees for geographic EPSG:4326 or metres for projected EPSG:3857. Stay within Web Mercator coverage and split grids at the antimeridian. Reproject satellite scan angles using the file's projection metadata before registering the band.

Use two to twelve evenly spaced hex colors over an increasing numeric domain. Values outside it use the nearest endpoint color. Nulls, non-finite values, an optional numeric `nodata` sentinel and absent pixels leave gaps. The worker ignores fractional and out-of-range indices. It averages duplicate values and downsamples large windows to [at most 384 × 384 cells](../architecture/analysis-api.md#visualization-controls). Avoid category codes because averaging can change their meaning.

## Add observation times and child tables

For point and raster maps, set the top-level `timeline` to `{"field":"stamp","frames":["2026-01-01T00:00:00Z","2026-01-01T00:01:00Z"],"cadence_seconds":60}`. Provide up to 256 strictly increasing RFC3339 timestamps. Use matching VARCHAR text or a TIMESTAMPTZ column. Set the optional cadence to flag gaps. Use the same grid, units, and color scale across raster frames.

For a point map, register filterable child tables on the same worker. Include the parent ID, child ID and coordinates in each table. Use the parent map's coordinate system and unique keys. Set the following `hierarchy` on the artifact envelope. Each of the one to four levels uses the preceding ID to filter the next table.

```json
{
  "id": "flash_id",
  "levels": [
    {"label":"Groups", "artifact_id":"groups", "parent":"flash_id", "id":"group_id", "x":"lon", "y":"lat"},
    {"label":"Events", "artifact_id":"events", "parent":"group_id", "id":"event_id", "x":"lon", "y":"lat"}
  ]
}
```

## Map observation density

Set `geometry` to `point` and `layer` to `heatmap` on a geographic `geo` artifact. Use EPSG:4326 longitude and latitude. With no weight field, every observation contributes equally. For aggregated observations, provide a numeric count field in `encoding.weight`. Rows with nonpositive or missing weights are skipped. The optional `radius_px` sets smoothing from 8 to 100 screen pixels and defaults to 35. Colors represent relative density for the current view and can change with zoom. The standard geo data limit and sampling indicator also apply. [deck.gl HeatmapLayer](https://deck.gl/docs/api-reference/aggregation-layers/heatmap-layer)

## Toggle observation groups

Set `encoding.group` to a grouping column on a point or heatmap artifact. Grouped heatmaps use a distinct color and scale density separately per layer. The map shows a labeled checkbox for each displayed group. Existing point maps with a text or boolean color column use that column for the controls. The map groups small categories into **Other categories** when there are more than 12. Toggles preserve the current map view.

## Use additional geographic layers

Use EPSG:4326 and map view for these layers. Aggregation layers accept numeric longitude and latitude with an optional numeric weight field.

| Layer | Settings and behavior |
| --- | --- |
| `grid` | Sum weights in square cells. `cell_size_m` defaults to 250 metres. |
| `hexagon` | Sum weights in hexagons. `radius_m` defaults to 250 metres. |
| `contour` | Draw lines at summed weights from `thresholds`, which defaults to `[1, 5, 10]`. `cell_size_m` defaults to 250 metres. Use a coarser grid for large geographic extents. |
| `screen_grid` | Sum weights in cells measured in screen pixels. `cell_size_px` defaults to 32 pixels. Bins change with the view. |

On interactive `grid` and `hexagon` maps, select **3D columns** to tilt the map. Column height and color use the same sum of weights. Heights scale with the cell size and the range of sums in the layer. Hover over a cell to read its sum. Report snapshots stay flat.

For shape layers, set `geometry` to `path`, `polygon`, or `geojson` and set `encoding.shape` to a JSON text column. Each row must contain one shape.

- A path is an array of at least two longitude and latitude pairs.
- A polygon is an array of closed rings. Put the outer ring first, followed by any holes.
- A GeoJSON row contains one Geometry or one Feature with a Point, MultiPoint, LineString, MultiLineString, Polygon, or MultiPolygon. Split FeatureCollections into separate rows before registering them.

The renderer excludes invalid shapes and caps the total at 20,000 vertices per artifact. Split or simplify long features to fit the existing data cell limit of 4,096 characters. [deck.gl layer catalog](https://deck.gl/docs/api-reference/layers)

## Publish a report

Use the work conversation to review and refine the report. After approval, commit the Markdown, artifact specs, SQL or Python scripts, and a dataset dependency manifest through the project's existing Git workflow. Include each dataset's name, format, SHA-256, processing script and query references, visualization schema version, and processing parameters in the manifest. Link the manifest from the report. Keep raw and derived data outside the checkout.

After the worker is deleted, retrieve committed reports, specs, and processing code from the Git remote. To restore an interactive result, find the dataset in the project, verify its checksum, rerun the analysis, and register the spec with the new result ID. Upload the original file only if the project lacks a copy.

## Analysis API

See the [analysis API](../architecture/analysis-api.md) for routes, request fields, and query limits.

## Configure project data sources

Users can [add their own connections](../data-science-workbench.md#add-a-private-connection) without a configuration file or restart. The control plane stores encrypted settings in the metadata database using the credential keyring. Keep the previous key available until users replace their credentials. The project, user, connection ID and service are bound to each encrypted record. Deleting a project removes its connection records.

User connections use the public destination policy on every network dial. Private network addresses, HTTP endpoints, redirects and PostgreSQL file parameters are blocked. PostgreSQL accepts URLs with no options or `sslmode=require` or `sslmode=verify-full`, and enforces full TLS verification in all cases. Use read-only roles and restrict access at each service.

### Optional shared sources

To provision fixed, shared sources, the control plane reads a JSON array from `PROJECT_DATA_SOURCES_FILE` at startup. Leave it unset to use personal connections alone. Mount the file as a read-only secret on the control plane alone. Keep it outside the checkout. Restart the control plane after changing the file or rotating credentials.

Each entry grants everyone in one project access to one object or the results of a fixed query. Use the project's ID and a unique source ID within that project. The source ID becomes the filename with the dataset extension. Use letters, digits, underscores and hyphens, starting with a letter or digit. The dashboard displays the name and service type.

```json
[
  {
    "project": "default",
    "id": "daily_sales",
    "name": "Daily sales",
    "kind": "postgresql",
    "url": "postgresql://reader:REPLACE_ME@db.example.org/analytics?sslmode=verify-full",
    "sql": "SELECT day, revenue FROM reporting.daily_sales ORDER BY day DESC LIMIT 365"
  },
  {
    "project": "default",
    "id": "recent_errors",
    "name": "Errors in the last hour",
    "kind": "elasticsearch",
    "url": "https://search.example.org:9200",
    "api_key": "REPLACE_WITH_ENCODED_KEY",
    "index": "app-errors",
    "fields": ["@timestamp", "service", "message"],
    "query": {"range": {"@timestamp": {"gte": "now-1h"}}}
  },
  {
    "project": "default",
    "id": "orders",
    "name": "Orders archive",
    "kind": "s3",
    "region": "eu-west-2",
    "bucket": "example-analytics",
    "key": "exports/orders.parquet",
    "access_key": "REPLACE_WITH_ACCESS_KEY_ID",
    "secret_key": "REPLACE_WITH_SECRET_ACCESS_KEY"
  },
  {
    "project": "default",
    "id": "monthly_sales",
    "name": "Monthly sales",
    "kind": "snowflake",
    "url": "https://org-account.snowflakecomputing.com",
    "token": "REPLACE_WITH_PROGRAMMATIC_ACCESS_TOKEN",
    "warehouse": "REPORTING_WH",
    "database": "ANALYTICS",
    "schema": "PUBLIC",
    "role": "REPORT_READER",
    "sql": "SELECT month, revenue FROM monthly_sales ORDER BY month DESC LIMIT 24"
  }
]
```

Include only the entries you need. Omitting Snowflake requires no Snowflake credentials, driver or account.

For Docker Compose, save the following as a separate override file and include it with your usual Compose files. Replace the host path with the path to your secret.

```yaml
services:
  controlplane:
    environment:
      PROJECT_DATA_SOURCES_FILE: /run/secrets/project_sources
    secrets:
      - project_sources
secrets:
  project_sources:
    file: /absolute/path/to/sources.json
```

Allow the control plane to reach each endpoint and trust its TLS certificate. Worker network profiles do not govern these requests. Use dedicated read-only credentials and expose only data suitable for all project members. Remove the entry before reusing a project ID.

- PostgreSQL runs the SQL in a read-only transaction. Use a role restricted to the required views and give each result column a distinct name.
- Elasticsearch uses HTTPS and an encoded API key with read access to one index. Choose top-level source fields in CSV order. Objects and arrays become JSON text. Omit `query` to match all documents. The connector rejects partial searches and checks the exact hit count.
- S3 streams one CSV or Parquet object up to 1 GiB within the 10-minute upload timeout. For public objects, set `"anonymous": true` and omit all credential fields. For authenticated access, grant only `s3:GetObject` for the configured key. Include `session_token` for temporary credentials. For AWS, omit `url`. For a compatible service such as MinIO or RustFS, add `"url": "https://objects.example.org"` and `"path_style": true`. Use `"allow_http": true` only for local HTTP testing. The endpoint must return the object length.
- Snowflake sends one fixed SQL statement to the account URL using a [bearer token](https://docs.snowflake.com/en/developer-guide/sql-api/authenticating). Specify a warehouse. Database, schema and role are optional. Restrict the token to a read-only role with access to the required views. Each import executes the statement and can consume warehouse credits. Harbormaster checks [result partitions](https://docs.snowflake.com/en/developer-guide/sql-api/handling-responses) before saving the CSV.
- The control plane allows two concurrent imports. PostgreSQL, Elasticsearch and Snowflake reads time out after 30 seconds. Query results may contain up to 10,000 rows and 256 columns. The CSV and the combined JSON responses each have a 16 MiB limit.
- DuckDB infers column types from CSV. Nulls, missing fields and empty strings can become indistinguishable. Check the preview for identifiers with leading zeros or values requiring exact precision.

To verify the configuration, open **Datasets** in the assigned project, select the service under **Add data**, choose the source by name and select **Import snapshot**. Compare the preview with the source query. A successful import stores the dataset on the project dataset volume. The browser and worker receive no connection credentials.
