import type { SavedEntry } from "@/features/project-files/api";

export function pageName(name: string) {
  return name.replace(/\.(md|markdown)$/i, "");
}

export function parentFolder(path: string) {
  return path.slice(0, path.lastIndexOf("/"));
}

// Shared designs use stable layout keys alongside Markdown files.
export const planPath = "docs/.harbormaster-design-plan";
export const diagramPath = (id: string) => "docs/.harbormaster-diagram-" + id;
export type PageItem = { path: string; title: string; diagram?: string };

export type WikiFolder = {
  path: string;
  children: Map<string, WikiFolder>;
  pages: PageItem[];
  count: number;
};

export type WikiLayout = {
  format: 1;
  folders: string[];
  order: Record<string, string[]>;
  titles?: Record<string, string>;
  icons?: Record<string, string>;
};

export const emptyLayout: WikiLayout = { format: 1, folders: [], order: {} };

const emoji = new RegExp("^\\p{RGI_Emoji}$", "v");
export function isPageIcon(value: unknown): value is string {
  return typeof value === "string" && emoji.test(value);
}

export function parseLayout(text: string | null): WikiLayout {
  const invalid = new Error(
    "The wiki layout is invalid. Check docs/.harbormaster-wiki.json in Project files.",
  );
  let data;
  try {
    data = JSON.parse(text ?? "null");
  } catch {
    throw invalid;
  }
  const folder = (path: unknown) =>
    typeof path === "string" && !pathError(path, "a");
  if (
    data?.format !== 1 ||
    !Array.isArray(data.folders) ||
    !data.folders.every(folder) ||
    !data.order ||
    typeof data.order !== "object" ||
    Array.isArray(data.order)
  )
    throw invalid;
  if (
    data.icons !== undefined &&
    (!data.icons ||
      typeof data.icons !== "object" ||
      Array.isArray(data.icons) ||
      Object.entries(data.icons).some(
        ([path, icon]) => !path.startsWith("docs/") || !isPageIcon(icon),
      ))
  )
    throw invalid;
  if (
    data.titles !== undefined &&
    (!data.titles ||
      typeof data.titles !== "object" ||
      Array.isArray(data.titles) ||
      Object.entries(data.titles).some(
        ([path, title]) =>
          !path.startsWith("docs/") ||
          typeof title !== "string" ||
          !title.trim() ||
          /[\r\n]/.test(title),
      ))
  )
    throw invalid;
  const seen = new Set<string>();
  for (const [parent, paths] of Object.entries(data.order)) {
    if (!folder(parent) || !Array.isArray(paths)) throw invalid;
    for (const path of paths) {
      if (
        typeof path !== "string" ||
        !path.startsWith("docs/") ||
        seen.has(path)
      )
        throw invalid;
      seen.add(path);
    }
  }
  return data;
}

export function wikiTree(
  files: SavedEntry[],
  query = "",
  layout = emptyLayout,
  planTitle?: string,
  diagrams: readonly { id: string; title: string }[] = [],
  metadata?: Map<string, { aliases: string[]; tags: string[]; title?: string }>,
) {
  const root: WikiFolder = {
    path: "docs",
    children: new Map(),
    pages: [],
    count: 0,
  };
  const nodes = new Map([[root.path, root]]);
  const locations = new Map<string, string>();
  const ranks = new Map<string, number>();
  for (const [folder, paths] of Object.entries(layout.order)) {
    paths.forEach((path, index) => {
      locations.set(path, folder);
      ranks.set(path, index);
    });
  }
  const compare = new Intl.Collator(undefined, { numeric: true }).compare;
  const matches = (path: string) =>
    path.slice(5).toLocaleLowerCase().includes(query);
  const candidates = files
    .filter(
      (file) =>
        file.path.startsWith("docs/") && /\.(md|markdown)$/i.test(file.name),
    )
    .sort((a, b) => compare(a.path, b.path));
  function ensure(path: string): WikiFolder {
    const existing = nodes.get(path);
    if (existing) return existing;
    const parent = ensure(parentFolder(path));
    const node: WikiFolder = { path, children: new Map(), pages: [], count: 0 };
    parent.children.set(path.slice(parent.path.length + 1), node);
    nodes.set(path, node);
    return node;
  }
  for (const path of layout.folders) if (matches(path)) ensure(path);
  const pages: SavedEntry[] = [];
  const items: PageItem[] = [];
  function include(page: PageItem) {
    const folder = locations.get(page.path) ?? parentFolder(page.path);
    locations.set(page.path, folder);
    const info = metadata?.get(page.path);
    if (
      !matches(folder + "/" + page.title) &&
      ![
        info?.title,
        ...(info?.aliases ?? []),
        ...(info?.tags ?? []).map((tag) => "#" + tag),
      ].some((name) => name?.toLocaleLowerCase().includes(query))
    )
      return false;
    items.push(page);
    ensure(folder).pages.push(page);
    for (let at = folder; at; at = at === "docs" ? "" : parentFolder(at))
      nodes.get(at)!.count++;
    return true;
  }
  if (planTitle) {
    if (!ranks.has(planPath)) ranks.set(planPath, -1);
    include({ path: planPath, title: planTitle });
  }
  for (const { id, title } of diagrams)
    include({ path: diagramPath(id), title, diagram: id });
  for (const file of candidates) {
    if (
      include({
        path: file.path,
        title: layout.titles?.[file.path] ?? pageName(file.name),
      })
    )
      pages.push(file);
  }
  for (const node of nodes.values()) {
    node.children = new Map(
      [...node.children].sort(([a], [b]) => compare(a, b)),
    );
    node.pages.sort(
      (a, b) =>
        (ranks.get(a.path) ?? Infinity) - (ranks.get(b.path) ?? Infinity) ||
        compare(a.title, b.title),
    );
  }
  return {
    root,
    folders: [...nodes.keys()].sort(compare),
    pages,
    items,
    planTitle,
    diagrams,
    nodes,
    locations,
  };
}

// A page keeps its file path and relative links when its place in the wiki changes.
export function movePage(
  layout: WikiLayout,
  tree: ReturnType<typeof wikiTree>,
  path: string,
  folder: string,
  before?: string,
): WikiLayout {
  const source = tree.locations.get(path);
  if (
    !source ||
    !tree.nodes.has(source) ||
    !tree.nodes.has(folder) ||
    path === before
  )
    return layout;
  const order = { ...layout.order };
  const siblings = (parent: string) =>
    tree.nodes
      .get(parent)!
      .pages.map((p) => p.path)
      .filter((p) => p !== path);
  const target = siblings(folder);
  const index = before ? target.indexOf(before) : target.length;
  if (index < 0) return layout;
  target.splice(index, 0, path);
  if (
    source === folder &&
    target.every((item, i) => tree.nodes.get(folder)!.pages[i].path === item)
  )
    return layout;
  order[source] = siblings(source);
  if (!order[source].length) delete order[source];
  order[folder] = target;
  const folders = new Set(layout.folders);
  if (source !== "docs" && source !== folder) folders.add(source);
  return { ...layout, folders: [...folders], order };
}

// Match the project file API's path limits, including docs and the extension.
export function pathError(folder: string, title: string) {
  const parts = folder.split("/");
  if (parts.length > 15) return "Use at most 14 folders under docs.";
  if (
    parts[0] !== "docs" ||
    parts.some(
      (part) =>
        !part.trim() ||
        part !== part.trim() ||
        part === "." ||
        part === ".." ||
        /[\\\u0000-\u001f]/.test(part),
    )
  )
    return "Separate folder names with a single slash. Avoid leading or trailing spaces, . and ..";
  if (/[\\/\u0000-\u001f]/.test(title))
    return "Enter a page title without slashes or control characters.";
  const filename = title + ".md";
  if (
    [...parts, filename].some(
      (part) =>
        [".git", ".t3", ".codex", ".claude", ".env"].includes(part) ||
        (part.startsWith(".env.") &&
          part !== ".env.example" &&
          part !== ".env.sample"),
    )
  )
    return "This path contains a reserved name. Choose another name.";
  if (new TextEncoder().encode(folder + "/" + filename).length > 512)
    return "Shorten the title or folders to keep the full path within 512 bytes.";
  return "";
}

export function pageLink(folder: string, target: PageItem) {
  const label = target.title.replace(/[\\`*_\[\]<>~&]/g, "\\$&");
  if (target.diagram)
    return `[${label}](?diagram=${encodeURIComponent(target.diagram)})`;
  if (target.path === planPath) return `[${label}](?view=report)`;
  return `[${label}](${relativeLink(folder.split("/"), target.path)})`;
}

export function relativeLink(from: string[], path: string) {
  const to = path.split("/");
  while (from.length && to.length > 1 && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return (
    "../".repeat(from.length) +
    to
      .map(encodeURIComponent)
      .join("/")
      .replaceAll("(", "%28")
      .replaceAll(")", "%29")
  );
}
