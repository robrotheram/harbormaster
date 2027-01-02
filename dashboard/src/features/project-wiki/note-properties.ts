import { isMap, isSeq, parseDocument } from "yaml";
import { reportTitle, renameReport } from "@rendering/report-model";

// Keep the original header byte-for-byte during ordinary dashboard edits.
export function splitNote(markdown: string) {
  const match =
    /^\uFEFF?---[ \t]*\r?\n((?:[\s\S]*?\n)?)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(
      markdown,
    );
  const header = match?.[0] ?? "";
  return {
    header,
    yaml: match?.[1] ?? "",
    body: markdown.slice(header.length),
  };
}

function list(value: unknown): string[] {
  if (isSeq(value))
    return value.items.flatMap((_, i) => listScalar(value.get(i)));
  return listScalar(value);
}
function listScalar(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value])
    .filter((item): item is string => typeof item === "string" && !!item.trim())
    .map((item) => item.trim());
}

export function properties(markdown: string) {
  const { yaml, body, header } = splitNote(markdown);
  const doc = parseDocument(yaml, { schema: "core" });
  const invalid =
    doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents));
  const get = (key: string) => (invalid ? undefined : doc.get(key));
  const title = get("title");
  return {
    body,
    header,
    doc,
    invalid,
    title:
      reportTitle(body) ||
      (typeof title === "string" ? title.trim() : undefined),
    aliases: list(get("aliases") ?? get("alias")),
    tags: list(get("tags")).map((tag) => tag.replace(/^#/, "")),
  };
}

export function renameNote(markdown: string, title: string) {
  const { header, body } = splitNote(markdown);
  return header + renameReport(body, title);
}

export function exportNote(
  markdown: string,
  title: string,
  aliases: string[],
  id: string,
  version: string | number,
  icon?: string,
  tags?: string[],
) {
  const { doc, invalid, body, aliases: existing } = properties(markdown);
  if (invalid)
    throw Error("Fix the YAML properties in “" + title + "” before exporting.");
  const names = [...new Set([...existing, ...aliases].filter(Boolean))];
  if (!doc.has("title")) doc.set("title", title);
  if (names.length) doc.set("aliases", names);
  if (tags?.length && !doc.has("tags")) doc.set("tags", tags);
  doc.set("harbormaster_id", id);
  doc.set("harbormaster_version", version);
  if (icon) doc.set("harbormaster_icon", icon);
  return "---\n" + doc.toString({ lineWidth: 0 }) + "---\n" + body;
}
