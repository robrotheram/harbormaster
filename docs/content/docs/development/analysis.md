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
| `chart` | Supports line, bar, scatter, histogram, and pie. Use quantitative Y values on axis charts. X supports temporal, quantitative, and nominal fields. Scatter and histogram use numeric X. Histograms use precomputed, equal-width bins. Set `encoding.series` to group rows. |
| `geo` | deck.gl renders numeric XY points. Geographic coordinates use longitude and latitude in EPSG:4326 and a MapLibre basemap. Projected coordinates use planar axes in the declared EPSG CRS. Cartesian coordinates use planar axes in the dataset's units. |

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
