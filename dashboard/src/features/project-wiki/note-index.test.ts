import { test, expect } from "vitest";
import { describeNote, noteIndex, noteParser } from "./note-index";
import { exportNote, properties, renameNote } from "./note-properties";
import { wikiTree } from "./wiki-tree";
import { wikiReader } from "./wiki-reader";
import { toString } from "mdast-util-to-string";

function graph(pages: Record<string, string>) {
  const files = Object.keys(pages).map((path) => ({
    path,
    name: path.split("/").at(-1)!,
    kind: "file" as const,
    version: path,
    size: 1,
  }));
  const notes = new Map(
    Object.entries(pages).map(([path, text]) => [path, describeNote(text)]),
  );
  return noteIndex(wikiTree(files), notes, files);
}

test("properties survive rename and export, and pasted IDs cannot replace the stored one", () => {
  const yaml =
    "---\r\naliases: [Runbook, DR]\r\ntags:\r\n  - ops/recovery\r\nharbormaster_id: forged\r\ncustom: true\r\n---\r\n";
  const text = renameNote(yaml + "# Old\r\nBody", "New");
  expect(text).toBe(yaml + "# New\r\nBody");
  const note = properties(
    exportNote(text, "New", ["DR", "New"], "project/file_1", "pf_3"),
  );
  expect(note.aliases).toEqual(["Runbook", "DR", "New"]);
  expect(note.tags).toEqual(["ops/recovery"]);
  expect(note.doc.get("custom")).toBe(true);
  expect(note.doc.get("harbormaster_id")).toBe("project/file_1");
  expect(() =>
    exportNote("---\nkey: [broken\n---\nhello", "One", [], "id", 1),
  ).toThrow("Fix the YAML");
});

test("resolve aliases and paths without guessing between ambiguous basenames or reading code", () => {
  const index = graph({
    "docs/Team/Note.md": "---\naliases: [A team]\n---\n# Guide",
    "docs/Other/Note.md": "# Guide",
    "docs/Start.md":
      "[[A team|alias]] [[Team/Note#Title]] [one](Team/Note.md) #one/two\n\n`[[Other/Note]] #ignore`\n\n~~~\n[[Other/Note]]\n~~~",
  });
  expect(index.resolve("docs/Start.md", "Note")).toBeUndefined();
  expect(index.resolve("docs/Team/Test.md", "Note")).toBe("docs/Team/Note.md");
  expect(index.resolve("docs/Start.md", "A team")).toBe("docs/Team/Note.md");
  expect(index.notes.get("docs/Start.md")?.tags).toEqual(["one/two"]);
  expect([...index.incoming.get("docs/Team/Note.md")!]).toEqual([
    "docs/Start.md",
  ]);
  expect(index.incoming.has("docs/Other/Note.md")).toBe(false);
});

test("cyclic note embeds stop at the first repeated page", () => {
  const index = graph({ "docs/A.md": "![[B]]", "docs/B.md": "From B. ![[A]]" });
  const tree = noteParser.parse("![[B]]");
  wikiReader(index, "project", "docs/A.md")(tree);
  expect(toString(tree)).toBe("BFrom B. A");
});
