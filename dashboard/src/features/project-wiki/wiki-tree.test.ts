import { expect, test } from "vitest";
import {
  diagramPath,
  pageLink,
  pathError,
  wikiTree,
  movePage,
  parseLayout,
  emptyLayout,
} from "./wiki-tree";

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
  expect(pageLink("docs/ops", { path: "docs/ops/Run.md", title: "Run" })).toBe(
    "[Run](Run.md)",
  );
  expect(
    pageLink("docs/ops", {
      path: "docs/design/Plan [v2] (#1).md",
      title: "Plan [v2] (#1)",
    }),
  ).toBe("[Plan \\[v2\\] (#1)](../design/Plan%20%5Bv2%5D%20%28%231%29.md)");
});

test("moves and custom order keep their file paths and include new pages", () => {
  const files = [
    "docs/Notes.md",
    "docs/Teams/Start.md",
    "docs/Teams/Run.md",
  ].map(file);
  const layout = { ...emptyLayout, folders: ["docs/Empty"] };
  const tree = wikiTree(files, "", layout);
  const moved = movePage(
    layout,
    tree,
    "docs/Notes.md",
    "docs/Teams",
    "docs/Teams/Start.md",
  );
  const after = wikiTree(
    [...files, file("docs/Teams/About.md")],
    "",
    parseLayout(JSON.stringify(moved)),
  );
  expect(after.nodes.get("docs/Teams")?.pages.map((p) => p.title)).toEqual([
    "Run",
    "Notes",
    "Start",
    "About",
  ]);
  expect(after.root.pages).toHaveLength(0);
  expect(after.nodes.get("docs/Empty")?.count).toBe(0);
  expect(wikiTree(files, "teams/notes", moved).pages).toEqual([files[0]]);
  expect(movePage(moved, after, "docs/Notes.md", "docs/Missing")).toBe(moved);
  expect(wikiTree(files.slice(1), "", moved).root.count).toBe(2);
});

test("diagrams keep their place and link when renamed alongside documents", () => {
  const files = ["docs/Intro.md", "docs/Notes.md", "docs/Team/Guide.md"].map(
    file,
  );
  const diagram = { id: "diagram_1", title: "Map" };
  const tree = wikiTree(files, "", emptyLayout, undefined, [diagram]);
  expect(tree.root.pages.map((p) => p.title)).toEqual([
    "Intro",
    "Map",
    "Notes",
  ]);
  const moved = movePage(
    emptyLayout,
    tree,
    diagramPath(diagram.id),
    "docs/Team",
    "docs/Team/Guide.md",
  );
  const saved = parseLayout(JSON.stringify(moved));
  const after = wikiTree(files, "", saved, undefined, [
    { ...diagram, title: "Topology" },
  ]);
  const team = after.nodes.get("docs/Team")!;
  expect(team.pages.map((p) => p.title)).toEqual(["Topology", "Guide"]);
  expect(team.count).toBe(2);
  expect(pageLink("docs", team.pages[0])).toBe(
    "[Topology](?diagram=diagram_1)",
  );
  expect(wikiTree(files, "", saved).nodes.get("docs/Team")?.count).toBe(1);
});

test("invalid or ambiguous shared layouts fail closed", () => {
  for (const data of [
    null,
    {},
    { ...emptyLayout, folders: ["../private"] },
    { ...emptyLayout, order: { docs: ["docs/a.md"], "docs/x": ["docs/a.md"] } },
    { ...emptyLayout, order: { "docs/../other": [] } },
  ])
    expect(() => parseLayout(JSON.stringify(data))).toThrow("invalid");
});

test("shared icons accept a single emoji, including joined sequences", () => {
  const parse = (icon: string) =>
    parseLayout(
      JSON.stringify({ ...emptyLayout, icons: { "docs/Launch.md": icon } }),
    );
  for (const icon of ["🐳", "🏝️", "👩🏽‍💻", "🇬🇧"])
    expect(parse(icon).icons?.["docs/Launch.md"]).toBe(icon);
  for (const invalid of ["", "abc", "1", "🐳🐳"])
    expect(() => parse(invalid)).toThrow("invalid");
});
