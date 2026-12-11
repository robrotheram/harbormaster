import type { SavedEntry } from "@/features/project-files/api";

export function pageName(name: string) {
  return name.replace(/\.(md|markdown)$/i, "");
}

export function parentFolder(path: string) {
  return path.slice(0, path.lastIndexOf("/"));
}

export type WikiFolder = {
  path: string;
  children: Map<string, WikiFolder>;
  pages: SavedEntry[];
  count: number;
};

export function wikiTree(files: SavedEntry[], query = "") {
  const root: WikiFolder = {
    path: "docs",
    children: new Map(),
    pages: [],
    count: 0,
  };
  const folders = [root.path];
  const pages = files
    .filter(
      (file) =>
        file.path.startsWith("docs/") &&
        /\.(md|markdown)$/i.test(file.name) &&
        pageName(file.path.slice(5)).toLocaleLowerCase().includes(query),
    )
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  for (const page of pages) {
    let folder = root;
    folder.count++;
    for (const name of page.path.split("/").slice(1, -1)) {
      let child = folder.children.get(name);
      if (!child) {
        child = {
          path: folder.path + "/" + name,
          children: new Map(),
          pages: [],
          count: 0,
        };
        folders.push(child.path);
        folder.children.set(name, child);
      }
      folder = child;
      folder.count++;
    }
    folder.pages.push(page);
  }
  return { root, folders, pages };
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

export function pageLink(folder: string, target: SavedEntry) {
  const from = folder.split("/");
  const to = target.path.split("/");
  while (from.length && to.length > 1 && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  const href =
    "../".repeat(from.length) +
    to
      .map(encodeURIComponent)
      .join("/")
      .replaceAll("(", "%28")
      .replaceAll(")", "%29");
  const label = pageName(target.name).replace(/[\\`*_\[\]<>~&]/g, "\\$&");
  return `[${label}](${href})`;
}
