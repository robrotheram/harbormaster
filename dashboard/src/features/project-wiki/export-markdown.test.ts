import { expect, test, vi } from "vitest";
import { portableMarkdown } from "./export-markdown";

function context() {
  return {
    source: "docs/Start.md",
    output: "Guides/Start.md",
    titles: new Map(),
    paths: new Map([["docs/Next page.md", "Runbooks/Next page.md"]]),
    diagrams: new Map(),
    image: vi.fn(async () => "Attachments/image-1.png"),
    result: vi.fn(async () => undefined),
    warn: vi.fn(),
  };
}

test("preserves properties, examples and nested labels when rewriting moved links", async () => {
  const ctx = context();
  const untouched =
    "---\naliases: [Guide]\n---\n\n`[Next](Next%20page.md)`\n\n~~~text\n![example](img.png)\n~~~\n\n";
  const note =
    untouched +
    '[![a](img.png)](Next%20page.md#Setup "Next")\n\n[see][id]\n\n[id]: Next%20page.md';
  expect(await portableMarkdown(note, ctx)).toBe(
    untouched +
      '[![a](../Attachments/image-1.png)](../Runbooks/Next%20page.md#Setup "Next")\n\n[see][id]\n\n[id]: ../Runbooks/Next%20page.md',
  );
  expect(ctx.image).toHaveBeenCalledTimes(1);
  expect(ctx.warn).not.toHaveBeenCalled();
});

test("exports displayed table cells, sample notices, chart legends and attribution", async () => {
  const input = ["table", "map"]
    .map((id) => "```harbormaster-visualization\nworker/" + id + "\n```")
    .join("\n\n");
  const text = await portableMarkdown(input, {
    ...context(),
    async result(ref) {
      const item = {
        title: "Places",
        worker_id: "worker",
        artifact_id: "test",
      };
      if (ref.endsWith("table"))
        return {
          part: {
            item,
            table: {
              columns: [
                { name: "City", type: "string" },
                { name: "Count", type: "number" },
              ],
              rows: [["A|B", 0]],
              has_more: true,
              truncated: false,
              sampled: false,
              next_cursor: null,
            },
            note: "Showing the first row.",
          },
        };
      return {
        part: {
          item,
          figure: {
            src: "",
            legend: [{ label: "Water", color: "blue" }],
            attribution: "Survey",
          },
        },
        path: "Attachments/map.png",
      };
    },
  });
  expect(text).toContain("| A\\|B | 0 |");
  expect(text).toContain("Showing the first row.");
  expect(text).toContain("![Places](../Attachments/map.png)");
  expect(text).toContain("Water (blue)");
  expect(text).toContain("Survey");
});

test("retains the source and reports missing assets and unresolved links", async () => {
  const ctx = context();
  const text =
    "[Missing](lost.md)\n\n```harbormaster-diagram\nelsewhere/id\n```\n\n```harbormaster-visualization\nworker/chart\n```";
  expect(await portableMarkdown(text, ctx)).toBe(text);
  expect(ctx.warn).toHaveBeenCalledTimes(3);
});
