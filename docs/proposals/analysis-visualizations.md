# Plan for satellite grids and linked lightning views

**Proposal only.** Raster imagery is the largest gap for the archive. Start with a projection and performance check on one satellite band. While that work proceeds, deliver linked selection and histogram controls for the 37-flash sample. Add playback once a single frame renders reliably. Build hierarchy navigation on the same observation IDs used for selection.

The grid size, flash count, and two-bin histogram come from the supplied description. Confirm them against the archive before treating them as test expectations.

## What Harbormaster supports today

| Capability | Current behavior | Missing capability |
| --- | --- | --- |
| Geographic layers | The [map guide](../content/docs/development/analysis.md) covers points, heatmaps, grids, hexagons, contours, screen grids, paths, polygons, and GeoJSON. | A georeferenced image layer that preserves the original pixel locations and missing values. |
| Selection | The [point renderer](../../dashboard/src/features/analysis/geo-points.tsx) shows a selected row. The [Analysis view](../../dashboard/src/features/analysis/analysis-visualizations.tsx) displays one selected artifact at a time. | A shared selection and a way to compare two artifacts. |
| Charts | The [chart renderer](../../dashboard/src/features/analysis/analysis-chart.tsx) plots precomputed histogram positions and counts. It supports temporal axes, series, and tooltips. | Rebinning from observations, logarithmic scales, and field-specific tooltips. |
| Time and hierarchy | Agents can prepare separate views for different timestamps or levels. | Ordered frames, gap handling, and navigation between parent and child observations. |

Reuse the existing density and shape layers. A density heatmap smooths observations as the map changes. A satellite pixel represents a measurement at a fixed location. Substituting one for the other changes the meaning of the data.

## Which tools to reuse

Use the dashboard's [existing dependencies](../../dashboard/package.json) for the first release. Keep [vis.gl](https://vis.gl/frameworks) and ECharts options in the dashboard. Artifact authors should describe the data, coordinate system, and intended interaction. The worker should validate those fields and return bounded results.

| Job | Reuse | Work Harbormaster still needs |
| --- | --- | --- |
| Map and camera | The [existing map renderer](../../dashboard/src/features/analysis/geo-points.tsx) uses MapLibre GL JS and [`MapLibreOverlay`](https://deck.gl/docs/api-reference/maplibre/overview). | Keep one map mounted while selection, viewport data, or frames change. Update its layers through `setProps`. |
| Vector features | Use `ScatterplotLayer` for observations and the existing [`GeoJsonLayer`, `PathLayer`, and `PolygonLayer` helpers](../../dashboard/src/features/analysis/geo-geometry.ts) for boundaries and tracks. | Carry stable IDs through picking and highlight the matching features. |
| Spatial summaries | Keep the [deck.gl aggregation layers](../../dashboard/src/features/analysis/geo-aggregation.ts) and [MapLibre heatmap fallback](../../dashboard/src/features/analysis/geo-heatmap-fallback.ts). | Distinguish a selected aggregate from an individual flash. |
| Satellite and flood imagery | Use [`BitmapLayer`](https://deck.gl/docs/api-reference/layers/bitmap-layer) from the installed `@deck.gl/layers` package. | Prepare the projected image, map values to colors and transparency, and resolve a picked location to its source value. |
| Charts and tables | Use the [ECharts engine](../../dashboard/src/features/work/chart-engine.ts), [data table](../../dashboard/src/features/analysis/data-table.tsx), and worker DuckDB queries. | Connect chart selections to the map, compute bins, and page through child observations. |
| Reports | [`captureReportMap`](../../dashboard/src/features/analysis/report-map.tsx) already mounts the interactive map renderer for snapshots. | Wait for the requested frame and include its time, legend, units, and attribution. |

Keep two optional deck.gl packages out of the initial dashboard dependency list. Evaluate [`TileLayer`](https://deck.gl/docs/api-reference/geo-layers/tile-layer) from `@deck.gl/geo-layers` if the window benchmark calls for tiles. Evaluate [`DataFilterExtension`](https://deck.gl/docs/api-reference/extensions/data-filter-extension) from `@deck.gl/extensions` if profiling shows that filtering loaded points slows playback. Record the measured improvement and bundle cost before adding either package.

## 1. Prove that one satellite band maps correctly

A 5,424 × 5,424 band contains 29,419,776 pixels. The [worker](../../internal/workspace/analysis/artifact.go) samples geographic rows at 5,000 points. The [analysis API](../content/docs/architecture/analysis-api.md#limits) caps each response at 1 MiB and each query at eight seconds. A worker runs one DuckDB query at a time.

1. Inspect one source file in the worker. Record the object key and version, timestamp, band, dimensions, projection parameters, axis order, scaling, quality flags, units, and missing-value rules. Check whether the flood product uses a different grid.
2. Start with a continuous, north-up band in EPSG:4326 or EPSG:3857. If the source uses satellite scan angles, reproject from its metadata. Verify landmark positions against an independent reference. Preserve the transform needed to identify the original measurement.
3. Benchmark windowed reads of a worker-local derived result. Compare them with precomputed lower-resolution levels if reads exceed the deadline. Measure preparation time, stored bytes, cold overview latency, zoom latency, and peak memory on a supported worker.
4. Propose a raster variant of the existing `geo` artifact. Declare the grid dimensions, outer bounds, coordinate system, value field, units, color stops, and missing-value policy. Keep source access behind the existing artifact ID and project authorization.

**Decision point.** Proceed with on-demand reads if representative windows fit the limits. Otherwise, prepare tiled overviews in the worker. A 384 × 384 single-band float32 preview uses 786,432 bytes after base64 encoding, leaving room for metadata. Verify the complete response size and keep source pixel reads separate.

## 2. Deliver the lightning views

### Linked selection

Use one derived table with a stable flash ID for the first scatter plot and point map. Check whether IDs repeat across files. Include the source observation in the key if needed. Preserve large IDs as strings.

Add an optional link group and ID field to both artifact encodings. Project that field through the worker. Keep selection in the parent Analysis view, scoped to the project, worker, and link group. Offer a paired view on desktop and preserve selection when switching views on a phone.

Handle map clicks through the existing `ScatterplotLayer` picking callback. Register ECharts' `BrushComponent` in the chart engine for rectangular selection. Translate chart indices to flash IDs before sharing them. Draw the selected flashes in a second point layer above the original points. Use the same IDs to highlight the matching chart symbols.

**Acceptance.** Selecting one or more scatter points highlights the same flashes on the map. Selecting a map point identifies its scatter point. Clearing restores both views. Reordering rows leaves matches unchanged. For larger inputs, use a shared sample or report unmatched IDs. Chart and map samples can differ because their row limits differ.

### Histogram and chart controls

Retrieve the raw flash energies before enabling a bin count control. Two aggregate counts cannot recover the distribution inside either interval. Keep existing precomputed histograms readable. Add an observation-based mode that computes counts over the full source in DuckDB. Use a bounded bin count, include empty intervals, and include the maximum in the final interval.

Extend the existing `chartOptions` builder with ECharts log axes and tooltips. Keep the current bar series for histogram counts. Show how many zero, negative, or missing observations the selected scale excludes. Include units, bounds, and counts in histogram tooltips. Show the flash ID, time, and energy on scatter points.

**Acceptance.** For the sample, bin totals plus excluded rows account for all 37 flashes at every bin count. Test equal values, exact boundaries, nulls, and nonpositive energies. Verify that existing two-bin artifacts still render unchanged.

## 3. Render rasters in the dashboard and reports

Draw a `BitmapLayer` in the existing overlay above the basemap. Keep the offline basemap available. Align the image with the map projection before drawing it. Keep a fixed color scale across zoom levels. Render missing pixels transparently. Show when the view displays averages.

Use the picked bitmap coordinates and the displayed window bounds to locate the source grid cell. On a downsampled overview, use the precise map click location to resolve the source cell within the displayed pixel. Fetch its value through the artifact data route. Use the same lookup for keyboard inspection. Cancel superseded requests as the map moves.

If the benchmark favors tiles, use `TileLayer.getTileData` to request authorized tiles through the dashboard API. Pass the cancellation signal through to the request. Render each tile with the same `BitmapLayer` and color scale. Keep tile requests within the worker's query capacity.

**Acceptance.** Check the corners, an interior landmark, a masked cell, and a valid zero against the source. Repeat after zooming. Verify the legend, timestamp, and transparent gaps in [static report exports](../../dashboard/src/features/analysis/report-generation.ts). Defer categorical masks until the renderer supports a category-preserving resampling rule.

## 4. Play observations in time order

Build a frame index with UTC timestamps, source references, and expected cadence where known. Reuse the current viewport and scale. Add play, pause, step, and seek controls. Label missing intervals and failed loads separately. Keep the displayed timestamp tied to the visible frame. Limit prefetch to one frame and prioritize user requests.

For raster playback, replace the bitmap image under a stable layer ID. For the 37 flashes, filter the loaded observations by time and update the existing point layer. For larger datasets, request the time window in the worker before sampling so the active interval has representative coverage.

**Acceptance.** Test out-of-order inputs, a missing interval, a failed frame, and rapid seeking. A late response must never replace a newer frame. Export a single labeled frame.

## 5. Navigate flashes, groups, and events

Confirm that the archive includes both parent relationships. Register the keys for each level and reuse the selection scope. Use the existing table's equality filter and cursor paging to fetch children by parent ID. Project the matching coordinates into the point layer. Show the current path and counts. Restore the parent selection and map extent on return.

**Acceptance.** Compare child counts with a full-source query. Test repeated IDs across files, orphaned events, and a flash with no groups. If parent keys are absent, report that limitation. Avoid inferring parentage from proximity.

## Release checks

For each increment, update the [artifact schema](../../internal/workspace/analysis/artifact-v1.schema.json), worker validation, [data projection](../../internal/workspace/analysis/engine.py), [dashboard types](../../dashboard/src/features/analysis/api.ts), and [agent guidance](../../internal/workspace/native.go) as needed. Preserve existing version 1.0 artifacts. Reject unknown fields and out-of-range requests. Keep query results private to the originating worker.

Run the [development checks](../content/docs/development/_index.md#check-your-changes), including DuckDB integration tests and focused Playwright tests at desktop and phone widths. Verify that selecting a flash or advancing a frame preserves the map camera and visible groups. Exercise the existing heatmap fallback and vector layers alongside the raster tests. Check keyboard use, missing workers, and offline exports. Run `make check` and `make docs-build` before release.
