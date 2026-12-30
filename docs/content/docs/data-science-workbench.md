+++
title = "Analyze project data"
+++

## Upload and explore a dataset

1. In the project sidebar, open **Datasets** to see the shared files. Choose **Add data**.
2. Select **File upload**. Drop a CSV or Parquet file up to 1 GiB into the upload area or select **Browse files**. Review the name and size, then select **Upload dataset**. Everyone in the project can use the uploaded data.
3. The preview opens automatically. Sort by a column, apply a filter or copy the dataset ID. Choose **Back to datasets** to search by filename, format or ID.
4. Open a **Research / Data Science** thread. Select the dataset in **Analysis**, or use **Datasets** in the thread to browse the same project collection.

Harbormaster starts your Project Agent as needed to inspect and query files. The project keeps the datasets when workers stop or are replaced. Derived query results and visualization specifications stay on their originating worker.

Older files stored only on a worker remain private. To share one with the project, upload the original file from **Datasets**.

## Delete a dataset

Select the trash button beside a dataset or in its preview. Confirm **Delete dataset** to remove it for everyone in the project. Visualizations that depend on it may stop working. The saved connection and the original object in S3 stay intact. To delete only a private connection, open **Add data**, choose the service and select the trash button beside the connection.

## Add a private connection

1. Open **Datasets**. Under **Add data**, select PostgreSQL, Elasticsearch, S3 or Snowflake. If you already have connections for that service, select **Add connection**.
2. Give the connection a name that contains no secrets. Enter read-only credentials for a public TLS endpoint. For public S3 objects, select **Public bucket (no AWS credentials)** instead.
3. Select **Save connection**. Harbormaster encrypts the connection details and keeps credentials hidden. The first import or query checks access.
4. Enter the data to fetch and select **Import snapshot**. For public S3, you can [add the bucket](#use-a-public-s3-bucket) or [query the file in place](#query-an-s3-file-in-place). To reuse a connection later, select the service under **Add data** and search by name.

You can save several connections for the same service. Use distinct names such as `Sales staging` and `Sales production`. If names match, the list shows a short connection ID beside each name.

| Service | Connection details | Enter for each import |
| --- | --- | --- |
| PostgreSQL | A URL like `postgresql://user:password@db.example.org/analytics`. Percent-encode special characters. Harbormaster verifies the server certificate and hostname. | A SELECT or WITH query |
| Elasticsearch | HTTPS endpoint and encoded API key | Index, comma-separated top-level fields and optional query JSON |
| S3 | Bucket and region. For private objects, add access keys and an optional session token. For compatible storage, supply a custom HTTPS endpoint and choose path-style addressing if required. | No key for a public bucket. For a single file, enter a CSV or Parquet object key. |
| Snowflake | HTTPS account URL, bearer token, warehouse and optional role, database and schema | A SELECT or WITH query. Each import may consume warehouse credits. |

Only your account can use the saved connection in this project. People sharing the local operator login share that account. **Everyone in the project can read imported data.** Check your query or object before importing. Keep secrets out of queries and results.

For a dataset imported through your S3 connection, select the pencil on its row or **Edit S3 connection** in the preview. You can also open **Add data**, choose **S3**, select your connection and use the pencil. Editing affects future imports. Existing snapshots stay unchanged.

You can rename a connection without re-entering S3 keys. To change a private bucket, region, endpoint or addressing style, select **Change destination or replace credentials** and enter new keys. Public buckets require no keys. For other services, use the pencil on the connection and enter all credentials again. The trash button removes the saved connection and leaves earlier snapshots available. Revoke credentials at the source service if needed.

S3 imports preserve CSV or Parquet files up to 1 GiB. Query snapshots accept up to 10,000 rows and 16 MiB. Narrow the query if the result exceeds the limit. Import again to capture newer results. Select **File upload** to return to file uploads.

Your operator may also provide [shared sources](development/analysis.md#configure-project-data-sources) that run a fixed query or import a specific object.

## Use a public S3 bucket

1. Open **Datasets → Add data → S3** and choose a connection saved with **Public bucket (no AWS credentials)**.
2. Under **Use bucket**, check the address and select **Add bucket**. Everyone in the project can see the bucket name, region and any custom endpoint. The saved connection stays private.
3. Select **Explore with AI** or choose the bucket in a research thread. Ask the workspace to discover files and inspect their native format. For example, use `noaa-goes19` in `us-east-1` and ask “List the files under `ABI-L2-ACMF/2026/003/02/` and inspect the dimensions and quality flags in the first NetCDF file.”

The workspace reads live data on demand. Adding a bucket saves only its address and settings. Editing or deleting the connection leaves existing references unchanged. Delete the dataset to remove the reference. Workers start with network access blocked. The [worker’s connection profile](user-guide.md#change-a-workers-network-access) must allow HTTPS to the bucket host, such as `noaa-goes19.s3.us-east-1.amazonaws.com` for the example above. A bucket can permit reads while denying listings.

Use **Copy file** or **Query in place** for a single tabular object. These options also work with credentialed connections. Only anonymous connections support whole-bucket references.

## Query an S3 file in place

Open **Datasets → Add data → S3**, choose a connection and select **Query in place**. For a private connection, enter a single CSV or Parquet object key. A project connection already points to a specific file.

DuckDB runs in your browser. Use `source` as the table name and select **Run query**. For example, connect to the public bucket `noaa-gsod-pds` in `us-east-1` and enter `2022/03772099999.csv`. To see Heathrow’s five hottest July days in Fahrenheit, run

```sql
SELECT "DATE", "MAX" AS high_f
FROM source
WHERE "DATE" BETWEEN '2022-07-01' AND '2022-07-31'
  AND "MAX" < 9999
ORDER BY high_f DESC
LIMIT 5
```

The result shows the file size and how many bytes the query read. On a large Parquet file, select only the necessary columns and filter on values such as dates so [DuckDB can skip unrelated data](https://duckdb.org/docs/stable/core_extensions/httpfs/https). A CSV scan or a sort may need the entire file even for a short result. Each query stops after 128 MiB of reads or 90 seconds. Requests may incur S3 charges.

Results stay in the browser until you choose **Save … as dataset**. That shares only the displayed rows, up to 100, as a CSV for the project. To keep an entire file up to 1 GiB, select **Copy file → Import snapshot**.

## Ask an agent to analyze the data

If you want to practise with a small file, save these lines as `temperature.csv` and upload it.

```csv
date,temperature_c
2026-11-01,12
2026-11-02,14
2026-11-03,11
```

Open a **Research / Data Science** thread in the same project. In your message, paste the dataset ID copied from the preview. Ask the agent to chart the temperature by date and explain which day was warmest. Open **Analysis** to inspect the result.

## Explore and delete visualizations

Open **Analysis** in a data science task to browse the charts, maps, and tables the agent has registered on its worker. Results appear automatically, including visualizations the agent created for a report.

Select **New visualization** to describe a new result to the agent. To experiment with an existing result, select it and choose **Ask agent to edit**. The agent registers the revision as a separate visualization. Select the pencil beside the title to edit the title or description for your account.

For a satellite band or flood depth, ask the agent for a [raster map](development/analysis.md#map-a-raster-band). Zoom in to load more detail. **Cell averages** shows the mean of valid values in each displayed cell. **Source pixels** shows individual values. Select a pixel on the map or enter its **Column** and **Row** and choose **Inspect**. Both start at zero in the upper left. Transparent gaps indicate missing data.

Choose a chart or map from **Visualizations** to open it on its own. If a scatter plot and a map share linked observation IDs, select a point in one and switch to the other to see it highlighted. On a scatter plot, turn on **Select area** and drag a rectangle to select several points. **Clear selection** removes the highlights.

On a map with child observations, choose an observation to explore its groups and events. Select **Back** to return to the previous level.

For an adjustable histogram, supply individual readings. Change **Bins** and select **Apply**. **Log bins** spaces intervals by powers of ten and excludes nonpositive readings. Precomputed histogram totals retain their original intervals. On maps with a timeline, select a UTC observation time or use the playback controls. Static reports use the first frame and registered chart settings.

To remove a result, select **Delete visualization** and confirm. The project keeps the dataset and the worker keeps the derived data. Reports and replies that reference the deleted visualization show it as unavailable.

## Build and export a report

Open **Report** in a data science task. When the agent updates the same report file, Harbormaster keeps one entry. Use the **Report version** menu to preview or export an earlier captured version.

1. Select **New report** or open the latest version of an existing report and select the **Edit report** pencil.
2. Set the title and write your findings. Use the formatting toolbar for headings, lists, links, and other Markdown formatting.
3. Find a table, chart, or map under **Visualizations**, select **Copy Markdown**, and paste the snippet on a blank line where the result should appear. You can paste a result more than once.
4. Select **Save and preview** to save the Markdown to the worker and review the report.
5. Open **Export** and choose **Download PDF**, **Download HTML**, or **Download Markdown**. Choose **Copy to wiki** to open the selected version as a private draft.

Select a visualization name in the editor to open that result in **Analysis**. Results labeled **Used in report** have an **Ask agent to edit in report** action. The agent registers the revision and updates the existing report.

HTML and PDF include up to 25 rows per referenced table and static views of the charts and maps. PDF uses an A4 layout with selectable text and numbered pages. The Markdown keeps figure references in `worker_id/artifact_id` form. Open the Markdown in the project's file viewer to render those references while the originating worker and its data are available.

For command-line analysis and visualization specifications, see the [developer analysis guide](development/analysis.md#analyze-data-in-the-agent-shell).
