import { expect, test } from "vitest";
import { pageLink, pathError, wikiTree } from "./wiki-tree";

function file(path: string) {
  return {
    name: path.split("/").at(-1)!,
    path,
    kind: "file" as const,
    version: "1",
    size: 1,
  };
}

test("wiki folders count only Markdown descendants and retain matching ancestors", () => {
  const files = [
    "docs/start.md",
    "docs/ops/Review.MARKDOWN",
    "docs/ops/on call/Review.md",
    "docs/ops/chart.png",
    "private.md",
  ].map(file);
  const tree = wikiTree(files);
  expect(tree.folders).toEqual(["docs", "docs/ops", "docs/ops/on call"]);
  expect(tree.root.count).toBe(3);
  expect(tree.root.children.get("ops")?.count).toBe(2);
  expect(wikiTree(files, "on call/review").pages).toEqual([files[2]]);
});

test("wiki paths enforce project file depth, UTF-8 size and reserved names", () => {
  expect(pathError("docs" + "/a".repeat(14), "ok")).toBe("");
  expect(pathError("docs", "é".repeat(252))).toBe("");
  expect(pathError("docs", "é".repeat(253))).toBeTruthy();
  expect(pathError("docs", "bad/title")).toBeTruthy();
  for (const folder of [
    "docs" + "/a".repeat(15),
    "docs/.",
    "docs/../private",
    "docs/ops//deploy",
    "docs/.git",
    "docs/.env.local",
    "docs/a\\b",
    "other",
  ])
    expect(pathError(folder, "Title")).toBeTruthy();
});

test("links use relative paths and escape Markdown and URL characters", () => {
  expect(pageLink("docs/ops", file("docs/ops/Run.md"))).toBe("[Run](Run.md)");
  expect(pageLink("docs/ops", file("docs/design/Plan [v2] (#1).md"))).toBe(
    "[Plan \\[v2\\] (#1)](../design/Plan%20%5Bv2%5D%20%28%231%29.md)",
  );
});
