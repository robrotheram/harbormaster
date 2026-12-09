import { expect, test } from "vitest";
import {
  diagramReport,
  diagramSnippet,
  missingDiagram,
} from "./report-diagrams";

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

test("report figures keep their positions and named diagrams are drawn once in the appendix", () => {
  const snippet = diagramSnippet("room/detail");
  const markup = [
    snippet,
    "Between",
    snippet,
    "````md\n" + diagramSnippet("room/overview") + "\n````",
  ].join("\n\n");
  const { remaining, download } = diagramReport(markup, diagrams, true);
  expect(remaining).toEqual([overview]);
  expect(download.split(detail.source)).toHaveLength(3);
  expect(download.indexOf(detail.source)).toBeLessThan(
    download.indexOf("Between"),
  );
  expect(download.indexOf(overview.source)).toBeGreaterThan(
    download.indexOf("## Architecture diagrams"),
  );
  expect(download).toContain(diagramSnippet("room/overview"));
});

test("wiki pages export referenced drawings only and handle a missing or foreign reference", () => {
  const markup =
    "> " +
    diagramSnippet("elsewhere/overview").replaceAll("\n", "\n> ") +
    "\n\n" +
    diagramSnippet("room/detail");
  const { remaining, download } = diagramReport(markup, diagrams, false);
  expect(remaining).toEqual([]);
  expect(download).toContain("> " + missingDiagram);
  expect(download).toContain(detail.source);
  expect(download).not.toContain(overview.source);
  expect(download).not.toContain("harbormaster-diagram");
});
