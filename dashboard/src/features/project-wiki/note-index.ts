import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";
import type { SavedEntry } from "@/features/project-files/api";
import {
  diagramPath,
  pageName,
  parentFolder,
  planPath,
  type wikiTree,
} from "./wiki-tree";
import { properties } from "./note-properties";

export const noteParser = unified().use(remarkParse).use(remarkGfm);

export function resolvePath(source: string, url: string) {
  try {
    if (url === "?view=report") return planPath;
    if (/^\?diagram=[^&#]+$/.test(url))
      return diagramPath(decodeURIComponent(url.slice(9)));
    if (!url || /^[/?#]|^[a-z][\w+.-]*:/i.test(url)) return;
    const path = new URL(
      url,
      "https://wiki.invalid/" +
        source.split("/").map(encodeURIComponent).join("/"),
    ).pathname;
    if (path.startsWith("/docs/")) return decodeURIComponent(path.slice(1));
  } catch {
    return;
  }
}

export function wikiTokens(text: string) {
  return text.matchAll(
    /(?<!\\)(!)?\[\[([^\[\]#|\n]*)(?:#([^\[\]|\n]+))?(?:\|([^\[\]\n]+))?\]\]/g,
  );
}

export function describeNote(markdown: string) {
  const { body, aliases, tags, title, invalid } = properties(markdown);
  const tree = noteParser.parse(body);
  const links: string[] = [];
  const wiki: string[] = [];
  const refs = new Set<string>();
  const definitions = new Map<string, string>();
  const labels = new Set(tags);
  visit(tree, (node, _, parent) => {
    if (node.type === "link") links.push(node.url);
    if (node.type === "definition") definitions.set(node.identifier, node.url);
    if (node.type === "linkReference") refs.add(node.identifier);
    if (node.type === "code" && node.lang === "harbormaster-diagram")
      links.push("?diagram=" + node.value.trim().split("/").at(-1));
    if (
      node.type !== "text" ||
      parent?.type === "link" ||
      parent?.type === "linkReference"
    )
      return;
    const raw = body.slice(
      node.position!.start.offset,
      node.position!.end.offset,
    );
    for (const match of wikiTokens(raw)) wiki.push(match[2].trim());
    for (const match of raw.matchAll(
      /(?:^|\s)#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu,
    ))
      if (!/^\d+$/.test(match[1])) labels.add(match[1]);
  });
  for (const id of refs)
    if (definitions.has(id)) links.push(definitions.get(id)!);
  return { body, aliases, tags: [...labels], title, links, wiki, invalid };
}
export type NoteInfo = ReturnType<typeof describeNote>;
type Tree = ReturnType<typeof wikiTree>;
const normalize = (name: string) => name.normalize().toLowerCase().trim();

export function noteIndex(
  tree: Tree,
  notes: Map<string, NoteInfo>,
  files: SavedEntry[],
) {
  const names = new Map<string, Set<string>>();
  const images = new Map<string, SavedEntry>();
  const items = new Map(tree.items.map((item) => [item.path, item]));
  function register(key: string, path: string) {
    if (!key) return;
    const name = normalize(key);
    const paths = names.get(name) ?? new Set<string>();
    paths.add(path);
    names.set(name, paths);
  }
  for (const item of tree.items) {
    const note = notes.get(item.path);
    const file = pageName(item.path.split("/").at(-1)!);
    const folder = tree.locations.get(item.path)!.slice(5);
    for (const name of [
      item.title,
      note?.title,
      file,
      ...(note?.aliases ?? []),
    ]) {
      if (name) {
        register(name, item.path);
        if (folder) register(folder + "/" + name, item.path);
      }
    }
    register(pageName(item.path.slice(5)), item.path);
  }
  for (const file of files) {
    if (
      !file.path.startsWith("docs/") ||
      !/\.(png|jpe?g|gif|webp)$/i.test(file.path)
    )
      continue;
    images.set(file.path, file);
    register(file.name, file.path);
    register(file.path.slice(5), file.path);
  }
  function resolve(source: string, target: string) {
    if (!target) return source;
    if (/^\.\.?\//.test(target)) {
      const resolved = resolvePath(source, target);
      if (!resolved) return;
      target = resolved.slice(5);
    }
    const key = normalize(pageName(target));
    const candidates = names.get(key);
    if (!candidates) return;
    if (candidates.size === 1) return [...candidates][0];
    const local = [...candidates].filter(
      (path) => parentFolder(path) === parentFolder(source),
    );
    if (local.length === 1) return local[0];
  }
  const incoming = new Map<string, Set<string>>();
  for (const [source, note] of notes) {
    for (const target of [
      ...note.links.map((url) => resolvePath(source, url)),
      ...note.wiki.map((name) => resolve(source, name)),
    ]) {
      if (!target || target === source || !items.has(target)) continue;
      const links = incoming.get(target) ?? new Set<string>();
      links.add(source);
      incoming.set(target, links);
    }
  }
  return { resolve, incoming, images, items, notes };
}
export type NoteIndex = ReturnType<typeof noteIndex>;
