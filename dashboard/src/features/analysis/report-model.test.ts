import { expect, test } from "vitest";
import {
  projectReportMarkdown,
  reportTitle,
  renameReport,
  reportMarkdown,
  reportReferences,
  reportSnippet,
} from "@rendering/report-model";

test("authored reports resolve only real visualization blocks", () => {
  const markdown = [
    "````md",
    "```harbormaster-visualization",
    "example",
    "```",
    "````",
    "```harbormaster-visualization",
    "chart_live",
    "```",
    "~~~harbormaster-visualization",
    "ws_other/geo_live",
    "~~~",
    "```harbormaster-visualization",
    "../secret",
    "```",
  ].join("\n");
  expect(reportReferences(markdown, "ws_one")).toEqual([
    { worker_id: "ws_one", artifact_id: "chart_live" },
    { worker_id: "ws_other", artifact_id: "geo_live" },
  ]);
});

test("repeated copied snippets preserve placement and resolve the same result once", () => {
  const table = { worker_id: "ws_one", artifact_id: "table_one" };
  const snippet = reportSnippet(table);
  const markdown = reportMarkdown(
    "Report",
    `${snippet}\n\nCompare with the first table.\n\n${snippet}`,
  );
  expect(markdown.split(snippet)).toHaveLength(3);
  expect(reportReferences(markdown, "another_worker")).toEqual([table]);
});

test("renaming keeps the body and escapes Markdown in a page title", () => {
  const title = "Deploy [v2] & `rollback`";
  const body = "\r\n- one\r\n# Later heading\r\n";
  const renamed = renameReport("# Original\r\n" + body, title);
  expect(renamed).toBe("# Deploy \\[v2\\] \\& \\`rollback\\`\r\n" + body);
  expect(reportTitle(renamed)).toBe(title);
  expect(renameReport("Body\n", "Release")).toBe("# Release\n\nBody\n");
});

test("wiki drafts qualify worker charts and leave fenced examples intact", () => {
  const example = "````md\n```harbormaster-visualization\nexample\n```\n````";
  const snippet = "~~~harbormaster-visualization\ncounts\n~~~";
  const text = projectReportMarkdown([example, snippet].join("\n"), "ws_one");
  expect(text).toContain(example);
  expect(reportReferences(text, "")).toEqual([
    { worker_id: "ws_one", artifact_id: "counts" },
  ]);
});
