import { expect, test } from "vitest";
import {
  diagramReport,
  diagramSnippet,
  missingDiagram,
} from "@rendering/report-diagrams";

const overview = {
  id: "overview",
  title: "System [overview]",
  source: "flowchart LR\n A --> B",
};
const detail = {
  id: "detail",
  title: "Request",
  source: "sequenceDiagram\n A->>B: Read",
};
const diagrams = new Map([
  ["room/overview", overview],
  ["room/detail", detail],
]);

test("reports export only embedded diagrams in the order they appear", () => {
  const snippet = diagramSnippet("room/detail");
  const markup = [
    snippet,
    "Between",
    snippet,
    "````md\n" + diagramSnippet("room/overview") + "\n````",
  ].join("\n\n");
  const download = diagramReport(markup, diagrams);
  expect(download.split(detail.source)).toHaveLength(3);
  expect(download.indexOf(detail.source)).toBeLessThan(
    download.indexOf("Between"),
  );
  expect(download).not.toContain(overview.source);
  expect(download).toContain(diagramSnippet("room/overview"));
});

test("wiki pages export referenced drawings only and handle a missing or foreign reference", () => {
  const markup =
    "> " +
    diagramSnippet("elsewhere/overview").replaceAll("\n", "\n> ") +
    "\n\n" +
    diagramSnippet("room/detail");
  const download = diagramReport(markup, diagrams);
  expect(download).toContain("> " + missingDiagram);
  expect(download).toContain(detail.source);
  expect(download).not.toContain(overview.source);
  expect(download).not.toContain("harbormaster-diagram");
});
