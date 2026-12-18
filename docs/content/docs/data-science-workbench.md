+++
title = "Analyze project data"
+++

## Upload and explore a dataset

1. In the project sidebar, open **Datasets**.
2. Choose a CSV or Parquet file up to 1 GiB and select **Upload dataset**. Everyone in the project can use the uploaded data.
3. Select the dataset to preview rows, sort by a column, or apply a filter.
4. Open a **Research / Data Science** thread. Select the dataset in **Analysis**, or use **Datasets** in the thread to browse the same project collection.

Harbormaster starts your Project Agent as needed to inspect and query files. The project keeps the datasets when workers stop or are replaced. Derived query results and visualization specifications stay on their originating worker.

Older files stored only on a worker remain private. To share one with the project, upload the original file from **Datasets**.

## Ask an agent to analyze the data

If you want to practise with a small file, save these lines as `temperature.csv` and upload it.

```csv
date,temperature_c
2026-11-01,12
2026-11-02,14
2026-11-03,11
```

Open a **Research / Data Science** thread in the same project. In your message, paste the dataset ID shown in **Datasets**. Ask the agent to chart the temperature by date and explain which day was warmest. Open **Analysis** to inspect the result.

## Explore and delete visualizations

Open **Analysis** in a data science task to browse the charts, maps, and tables the agent has registered on its worker. Results appear automatically, including visualizations the agent created for a report.

Select **New visualization** to describe a new result to the agent. To experiment with an existing result, select it and choose **Ask agent to edit**. The agent registers the revision as a separate visualization. Select the pencil beside the title to edit the title or description for your account.

To remove a result, select **Delete visualization** and confirm. The project keeps the dataset and the worker keeps the derived data. Reports and replies that reference the deleted visualization show it as unavailable.

## Build and export a report

Open **Report** in a data science task. When the agent updates the same report file, Harbormaster keeps one entry. Use the **Report version** menu to preview or export an earlier captured version.

1. Select **New report** or open an existing report and select **Edit**.
2. Set the title and write your findings. Use the formatting toolbar for headings, lists, links, and other Markdown formatting.
3. Find a table, chart, or map under **Visualizations**, select **Copy Markdown**, and paste the snippet on a blank line where the result should appear. You can paste a result more than once.
4. Select **Save and preview** to save the Markdown to the worker and review the report.
5. Open **Export** and choose **Download PDF**, **Download HTML**, or **Download Markdown**.

Select a visualization name in the editor to open that result in **Analysis**. Results labeled **Used in report** have an **Ask agent to edit in report** action. The agent registers the revision and updates the existing report.

HTML and PDF include up to 25 rows per referenced table and static views of the charts and maps. PDF uses an A4 layout with selectable text and numbered pages. The Markdown keeps figure references in `worker_id/artifact_id` form. Open the Markdown in the project's file viewer to render those references while the originating worker and its data are available.

For command-line analysis and visualization specifications, see the [developer analysis guide](development/analysis.md#analyze-data-in-the-agent-shell).
