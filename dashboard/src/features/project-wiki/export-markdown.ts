import type { Code, Definition, Image, Link, Text } from "mdast";
import {
  noteParser,
  resolvePath,
  wikiTokens,
  type NoteIndex,
} from "./note-index";
import { splitNote } from "./note-properties";
import { visit } from "unist-util-visit";
import { diagramLanguage, type DesignView } from "@rendering/report-diagrams";
import type { ReportPart } from "@rendering/report-model";
import { visualizationReference } from "@rendering/analysis";
import { pageName, parentFolder, planPath, relativeLink } from "./wiki-tree";

export function literal(value: string) {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_\[\]{}<>()#!|~&]/g, "\\$&");
}

export function mermaid(source: string) {
  const fence = "`".repeat(
    Math.max(
      3,
      ...Array.from(source.matchAll(/`{3,}/g), (m) => m[0].length + 1),
    ),
  );
  return [fence + "mermaid", source.trimEnd(), fence].join("\n");
}

function snapshot(part: ReportPart, image?: string) {
  const { item, table, figure, note } = part;
  const lines = ["**" + literal(item.title) + "**", ""];
  if (table) {
    const row = (cells: string[]) => "| " + cells.join(" | ") + " |";
    lines.push(
      row(table.columns.map((c) => literal(c.name))),
      row(table.columns.map(() => "---")),
    );
    for (const values of table.rows)
      lines.push(
        row(
          table.columns.map((_, index) =>
            literal(String(values[index] ?? "Null")),
          ),
        ),
      );
  } else if (figure && image) {
    lines.push("![" + literal(item.title) + "](" + image + ")", "");
    for (const entry of figure.legend ?? [])
      lines.push(
        "- " + literal(entry.label) + " (" + literal(entry.color) + ")",
      );
    if (figure.density) lines.push("Lower density to higher density");
    if (figure.attribution) lines.push("", literal(figure.attribution));
  }
  if (note) lines.push("", literal(note));
  return lines.join("\n");
}

type Context = {
  index?: NoteIndex;
  source: string;
  output: string;
  paths: Map<string, string>;
  titles: Map<string, string>;
  diagrams: Map<string, DesignView>;
  image: (url: string) => Promise<string | undefined>;
  result: (
    reference: string,
  ) => Promise<{ part: ReportPart; path?: string } | undefined>;
  warn: (message: string) => void;
};

// Replace only the source ranges that need a portable destination. Serializing
// the entire tree would change YAML, whitespace, and Obsidian-specific syntax.
export async function portableMarkdown(markdown: string, ctx: Context) {
  const { header, body } = splitNote(markdown);
  const start = header.length;
  const tree = noteParser.parse(body);
  const nodes: (Code | Link | Image | Definition | Text)[] = [];
  const imageRefs = new Set<string>();
  visit(tree, (node, _, parent) => {
    if (
      node.type === "text" &&
      node.value.includes("[[") &&
      parent?.type !== "link" &&
      parent?.type !== "linkReference"
    )
      nodes.push(node);
    if (node.type === "imageReference") imageRefs.add(node.identifier);
    if (
      node.type === "code" ||
      node.type === "link" ||
      node.type === "image" ||
      node.type === "definition"
    )
      nodes.push(node);
  });
  const edits: { from: number; to: number; text: string }[] = [];
  const href = (path: string) =>
    relativeLink(ctx.output.split("/").slice(0, -1), path);
  for (const node of nodes) {
    const from = start + node.position!.start.offset!;
    const to = start + node.position!.end.offset!;
    if (node.type === "text") {
      if (!ctx.index) continue;
      for (const match of wikiTokens(markdown.slice(from, to))) {
        const [raw, embed, name, heading, label] = match;
        if (!name) continue;
        const target = ctx.index.resolve(ctx.source, name.trim());
        const file = target && ctx.index.images.get(target);
        const path = file
          ? await ctx.image(
              relativeLink(parentFolder(ctx.source).split("/"), file.path),
            )
          : target && ctx.paths.get(target);
        if (!path) {
          ctx.warn("Unresolved link: " + name);
          continue;
        }
        const note = file ? path : pageName(path);
        const display =
          label ||
          (!embed && name !== note
            ? [name, heading].filter(Boolean).join(" › ")
            : "");
        const text =
          (embed || "") +
          "[[" +
          note +
          (heading ? "#" + heading : "") +
          (display ? "|" + display : "") +
          "]]";
        edits.push({
          from: from + match.index,
          to: from + match.index + raw.length,
          text,
        });
      }
      continue;
    }
    if (node.type === "code") {
      const ref = node.value.trim();
      if (node.lang === diagramLanguage) {
        const view = ctx.diagrams.get(ref);
        if (!view?.source?.trim()) ctx.warn("Diagram unavailable");
        else
          edits.push({
            from,
            to,
            text: "### " + literal(view.title) + "\n\n" + mermaid(view.source),
          });
      } else if (node.lang === "harbormaster-visualization") {
        const parsed = visualizationReference(ref, "");
        const result = parsed?.worker_id && (await ctx.result(ref));
        if (!result || result.part.unavailable)
          ctx.warn("Report result unavailable");
        else
          edits.push({
            from,
            to,
            text: snapshot(result.part, result.path && href(result.path)),
          });
      }
      continue;
    }
    const image =
      node.type === "image" ||
      (node.type === "definition" && imageRefs.has(node.identifier));
    const target = resolvePath(ctx.source, node.url);
    const path = image
      ? await ctx.image(node.url)
      : target && ctx.paths.get(target);
    if (!path) {
      if (image)
        ctx.warn(
          "Image not included" +
            (node.type === "image" && node.alt ? ": " + node.alt : ""),
        );
      else if (
        target &&
        (/\.m(?:d|arkdown)$/i.test(target) || node.url.startsWith("?"))
      )
        ctx.warn(
          "Linked page not included: " +
            (ctx.titles.get(target) ??
              (target === planPath ? "Design plan" : target)),
        );
      continue;
    }
    const hash = node.url.indexOf("#");
    const url = href(path) + (hash < 0 ? "" : node.url.slice(hash));
    const raw = markdown.slice(from, to);
    // Skip the label, which can itself contain an image link.
    const labelEnd =
      node.type === "link" && node.children.length
        ? node.children.at(-1)!.position!.end.offset! + start - from
        : 0;
    const match = (node.type === "definition" ? /\]:\s*/ : /\]\(\s*/).exec(
      raw.slice(labelEnd),
    );
    if (!match) continue;
    const offset = labelEnd + match.index + match[0].length;
    const suffix = node.type === "definition" ? "" : ")";
    const title = node.title
      ? ' "' + node.title.replace(/["\\]/g, "\\$&") + '"'
      : "";
    edits.push({ from: from + offset, to, text: url + title + suffix });
  }
  let cursor = 0;
  const chunks: string[] = [];
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    chunks.push(markdown.slice(cursor, edit.from), edit.text);
    cursor = edit.to;
  }
  return chunks.join("") + markdown.slice(cursor);
}
