import { zipSync, strToU8 } from "fflate";
import { readRoom, type Room } from "@/features/design-room/room-sync";
import { imageData, imagePath } from "@/features/analysis/report-image";
import { prepareReportParts } from "@/features/analysis/report-generation";
import {
  projectFileTreeOptions,
  type SavedEntry,
} from "@/features/project-files/api";
import { base64Bytes, readFilePreview } from "@/shared/file-content";
import { reportMarkdown, type ReportPart } from "@rendering/report-model";
import { visualizationReference } from "@rendering/analysis";
import {
  emptyLayout,
  planPath,
  relativeLink,
  type WikiFolder,
  pageName,
  parentFolder,
  parseLayout,
  wikiTree,
} from "./wiki-tree";
import {
  describeNote,
  noteIndex,
  resolvePath,
  type NoteInfo,
} from "./note-index";
import { exportNote, properties } from "./note-properties";
import { mermaid, portableMarkdown, literal } from "./export-markdown";

const layoutPath = "docs/.harbormaster-wiki.json";

function publicFile(file: SavedEntry) {
  return (
    file.path.startsWith("docs/") &&
    !file.path.split("/").some((part) => part.startsWith("."))
  );
}

// Allocate folder and note names together. A Windows device name, a hidden
// directory or a case-only collision must not hide or overwrite another note.
function allocator() {
  const used = new Set<string>();
  return (parent: string, name: string, ext = "") => {
    let base =
      name
        .normalize()
        .replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, "_")
        .replace(/^[. ]+|[. ]+$/g, "")
        .replaceAll("%%", "_") || "Untitled";
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) base = "_" + base;
    base = Array.from(base).slice(0, 220).join("");
    while (strToU8(base).length > 220)
      base = Array.from(base).slice(0, -1).join("");
    let path = parent + base + ext;
    for (let i = 2; used.has(path.toLowerCase()); i++)
      path = parent + base + " (" + i + ")" + ext;
    used.add(path.toLowerCase());
    return path;
  };
}

function designs(room: Room) {
  return [
    ...(room.overview_title === ""
      ? []
      : [
          {
            id: "overview",
            title: room.overview_title ?? "Overview",
            source: room.source,
          },
        ]),
    ...(room.diagrams ?? []),
  ];
}

export async function exportVault(
  project: string,
  current: string | undefined,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const list = () => projectFileTreeOptions(project).queryFn({ signal });
  const [files, room] = await Promise.all([list(), readRoom(project, signal)]);
  const entries = new Map(
    files.filter(publicFile).map((file) => [file.path, file]),
  );
  async function read(file: SavedEntry) {
    const { text } = await readFilePreview(
      imagePath(project, file.version),
      signal,
    );
    if (text === null)
      throw Error("Cannot read " + file.path + " as Markdown.");
    return text;
  }
  const layoutEntry = files.find((f) => f.path === layoutPath);
  const layout = layoutEntry
    ? parseLayout(await read(layoutEntry))
    : emptyLayout;
  const views = designs(room);
  const diagrams = new Map(
    views.map((view) => [project + "/" + view.id, view]),
  );
  const plan = room.report?.trim() ? room.report : undefined;
  const tree = wikiTree(
    [...entries.values()],
    "",
    layout,
    plan && (properties(plan).title || "Design plan"),
    views,
  );

  const items = tree.items.filter((item) => !current || item.path === current);
  if (!items.length)
    throw Error(
      current
        ? "This page has no published content to export."
        : "There are no published pages to export.",
    );
  const info = new Map<string, NoteInfo>();
  const sources = new Map<string, string>();
  let sourceSize = 0;
  for (const item of items) {
    const file = entries.get(item.path);
    const source = file
      ? await read(file)
      : item.path === planPath
        ? plan
        : undefined;
    if (source === undefined) continue;
    sourceSize += file?.size ?? source.length;
    if (sourceSize > 128 * 1024 * 1024)
      throw Error(
        "The export exceeds 128 MiB. Export individual pages instead.",
      );
    sources.set(item.path, source);
    const note = describeNote(source);
    info.set(item.path, note);
    if (note.title) item.title = note.title;
  }
  const indexData = noteIndex(tree, info, [...entries.values()]);
  const titles = new Map(tree.items.map((item) => [item.path, item.title]));
  const archive: Record<string, Uint8Array> = Object.create(null);
  let size = 0;
  function add(path: string, data: Uint8Array) {
    size += data.byteLength;
    if (size > 128 * 1024 * 1024)
      throw Error(
        "The export exceeds 128 MiB. Export individual pages instead.",
      );
    archive[path] = data;
    return path;
  }
  const allocate = allocator();
  const home = current ? undefined : allocate("", "Home", ".md");
  const folders = new Map([["docs", ""]]);
  if (!current)
    for (const folder of tree.folders.slice(1)) {
      const parent = folders.get(parentFolder(folder))!;
      const name = allocate(parent, folder.split("/").at(-1)!) + "/";
      folders.set(folder, name);
      add(name, new Uint8Array());
    }
  const paths = new Map<string, string>();
  // Give stored files precedence over generated notes in the same folder.
  for (const item of [...items].sort(
    (a, b) => Number(entries.has(b.path)) - Number(entries.has(a.path)),
  )) {
    const parent = current ? "" : folders.get(tree.locations.get(item.path)!)!;
    const file = entries.get(item.path);
    paths.set(
      item.path,
      allocate(parent, file ? pageName(file.name) : item.title, ".md"),
    );
  }
  const assets = allocate("", "Attachments") + "/";
  const images = new Map<string, string>();
  const results = new Map<string, { part: ReportPart; path?: string }>();
  const warnings = new Set<string>();
  const notes = [];
  for (const [index, item] of items.entries()) {
    signal.throwIfAborted();
    progress(`Preparing page ${index + 1} of ${items.length}…`);
    const output = paths.get(item.path)!;
    const warn = (message: string) => {
      warnings.add(output + " — " + message);
    };
    const file = entries.get(item.path);
    const view = item.diagram && diagrams.get(project + "/" + item.diagram);
    if (view && !view.source?.trim()) warn("Diagram has no Mermaid source");
    const source = view
      ? reportMarkdown(
          view.title,
          view.source?.trim() ? mermaid(view.source) : "",
        )
      : sources.get(item.path)!;
    const text = await portableMarkdown(source, {
      index: indexData,
      source: item.path,
      output,
      paths,
      titles,
      diagrams,
      warn,
      async image(url) {
        const pinned = url.match(/\/(pf_[a-zA-Z0-9_-]+)\/content$/)?.[1];
        const local = resolvePath(item.path, url);
        const version =
          pinned && imagePath(project, pinned) === url
            ? pinned
            : local && /\.(png|jpe?g|gif|webp)$/i.test(local)
              ? entries.get(local)?.version
              : undefined;
        if (!version) return;
        if (images.has(version)) return images.get(version);
        let data;
        try {
          const response = await fetch(imagePath(project, version), {
            signal,
            cache: "no-store",
          });
          if (!response.ok) return;
          data = await imageData(new File([await response.blob()], "image"));
        } catch {
          signal.throwIfAborted();
          return;
        }
        const name = add(
          assets + "image-" + (images.size + 1) + "." + data.type,
          base64Bytes(data.content),
        );
        images.set(version, name);
        return name;
      },
      async result(reference) {
        if (results.has(reference)) return results.get(reference);
        const [part] = await prepareReportParts({
          project,
          items: [visualizationReference(reference, "")!],
          signal,
        });
        const src = part.figure?.src;
        let path;
        const prefix = assets + "figure-" + (results.size + 1);
        if (src?.startsWith("data:image/svg+xml,"))
          path = add(
            prefix + ".svg",
            strToU8(decodeURIComponent(src.slice(src.indexOf(",") + 1))),
          );
        else if (src?.startsWith("data:image/png;base64,"))
          path = add(
            prefix + ".png",
            base64Bytes(src.slice(src.indexOf(",") + 1)),
          );
        else if (!part.table) part.unavailable = true;
        // Release the data URL once its bytes belong to the archive.
        if (part.figure) part.figure.src = "";
        results.set(reference, { part, path });
        return { part, path };
      },
    });
    if (file && !file.file_id)
      throw Error(
        "The server did not provide a stable file ID. Refresh the project before exporting.",
      );
    const id =
      project + "/" + (file?.file_id ?? (view ? "diagram/" + view.id : "plan"));
    const version =
      file?.version ?? (view ? room.revision : (room.report_revision ?? 0));
    const aliases =
      pageName(output.split("/").at(-1)!) === item.title ? [] : [item.title];
    const bytes = strToU8(
      exportNote(
        text,
        item.title,
        aliases,
        id,
        version,
        layout.icons?.[item.path],
        info.get(item.path)?.tags,
      ),
    );
    add(output, bytes);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    notes.push({
      path: item.path,
      file: output,
      title: item.title,
      icon: layout.icons?.[item.path],
      id,
      version,
      sha256: Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join(""),
    });
  }
  signal.throwIfAborted();
  if (home) {
    const lines = ["# Project documentation", ""];
    function outline(folder: WikiFolder, indent: string) {
      for (const child of folder.children.values()) {
        lines.push(
          indent + "- **" + literal(child.path.split("/").at(-1)!) + "**",
        );
        outline(child, indent + "  ");
      }
      for (const page of folder.pages) {
        const icon = layout.icons?.[page.path] || (page.diagram ? "◇" : "");
        const label = literal(titles.get(page.path)!);
        lines.push(
          indent +
            "- " +
            (icon ? icon + " " : "") +
            "[" +
            label +
            "](" +
            relativeLink([], paths.get(page.path)!) +
            ")",
        );
      }
    }
    outline(tree.root, "");
    add(
      home,
      strToU8(
        exportNote(
          lines.join("\n") + "\n",
          "Project documentation",
          [],
          project + "/home",
          1,
        ),
      ),
    );
  }
  progress("Checking published versions…");
  const [latest, updated] = await Promise.all([
    list(),
    readRoom(project, signal),
  ]);
  const versions = (rows: SavedEntry[]) =>
    rows
      .filter((f) =>
        current
          ? f.path === current
          : f.path === layoutPath ||
            (publicFile(f) && /\.(md|markdown)$/i.test(f.path)),
      )
      .map((f) => [f.path, f.version]);
  if (
    JSON.stringify(versions(files)) !== JSON.stringify(versions(latest)) ||
    updated.report_revision !== room.report_revision ||
    updated.revision !== room.revision
  )
    warnings.add(
      "The wiki changed during export. Download this copy or export again for the latest changes.",
    );
  add(
    ".harbormaster/manifest.json",
    strToU8(
      JSON.stringify(
        {
          format: 1,
          home,
          project,
          notes,
          images: Object.fromEntries(images),
          warnings: [...warnings],
          order: current
            ? undefined
            : Object.fromEntries(
                [...tree.nodes].map(([path, node]) => [
                  folders.get(path),
                  node.pages.map((p) => paths.get(p.path)),
                ]),
              ),
        },
        null,
        2,
      ),
    ),
  );
  signal.throwIfAborted();
  return {
    bytes: zipSync(archive, { level: 1 }),
    warnings: [...warnings],
    filename: current
      ? pageName(paths.get(current)!) + ".zip"
      : project + "-documentation.zip",
  };
}
