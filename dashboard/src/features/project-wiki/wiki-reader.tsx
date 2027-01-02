import { Button } from "@/components/ui/button";
import type { Root, Blockquote, PhrasingContent, Paragraph } from "mdast";
import { toString } from "mdast-util-to-string";
import { SKIP, visit } from "unist-util-visit";
import { Link } from "@tanstack/react-router";
import { imagePath } from "@/features/analysis/report-image";
import {
  noteParser,
  resolvePath,
  wikiTokens,
  type NoteIndex,
} from "./note-index";
import { planPath, type PageItem } from "./wiki-tree";

function anchor(value: string) {
  return "wiki-" + value.trim().toLowerCase().normalize().replace(/\s+/g, "-");
}
function destination(path: string, heading?: string) {
  const suffix = heading ? "#" + encodeURIComponent(anchor(heading)) : "";
  return (
    (path === planPath
      ? "?view=report"
      : "?view=report&page=" + encodeURIComponent(path)) + suffix
  );
}

function callout(node: Paragraph) {
  const first = node.children[0];
  if (first?.type !== "text") return;
  const match = /^\[!([\w-]+)\][+-]?[ \t]*([^\n]*)\n?/i.exec(first.value);
  if (!match) return;
  const [, kind, label] = match;
  first.value = first.value.slice(match[0].length);
  node.children.unshift({
    type: "strong",
    children: [
      {
        type: "text",
        value: label.trim() || kind[0].toUpperCase() + kind.slice(1),
      },
    ],
  });
  return kind.toLowerCase();
}

function section(tree: Root, name: string) {
  const from = tree.children.findIndex(
    (node) =>
      node.type === "heading" && anchor(toString(node)) === anchor(name),
  );
  const heading = tree.children[from];
  if (heading?.type !== "heading") return [];
  const end = tree.children.findIndex(
    (node, i) =>
      i > from && node.type === "heading" && node.depth <= heading.depth,
  );
  return tree.children.slice(from, end < 0 ? undefined : end);
}

// Transform only the wiki's reader tree. The editor and downloads retain the
// original Markdown, including unsupported syntax and examples inside code.
export function wikiReader(index: NoteIndex, project: string, path: string) {
  return (root: Root) => {
    let remaining = 32;
    const ids = new Set<string>();
    function transform(tree: Root, source: string, stack: string[]) {
      const embeds = new Map<Paragraph, Blockquote["children"]>();
      visit(tree, (node, i, parent) => {
        if (node.type === "heading" && stack.length === 1) {
          const base = anchor(toString(node));
          let id = base;
          for (let n = 2; ids.has(id); n++) id = base + "-" + n;
          ids.add(id);
          node.data = { hProperties: { id } };
        }
        if (
          node.type === "blockquote" &&
          node.children[0]?.type === "paragraph"
        ) {
          const kind = callout(node.children[0]);
          if (kind)
            node.data = {
              hProperties: {
                className: ["wiki-callout", "wiki-callout-" + kind],
              },
            };
        }
        if (
          node.type === "link" ||
          node.type === "definition" ||
          node.type === "image"
        ) {
          const target = resolvePath(source, node.url);
          const image = target && index.images.get(target);
          if (image) {
            node.url = imagePath(project, image.version);
            return;
          }
          const hash = node.url.indexOf("#");
          if (
            node.url.startsWith("#") ||
            (target && index.notes.has(target) && !node.url.startsWith("?"))
          ) {
            try {
              const heading =
                hash < 0 ? "" : decodeURIComponent(node.url.slice(hash + 1));
              node.url =
                node.url.startsWith("#") && source === path
                  ? "#" + encodeURIComponent(anchor(heading))
                  : destination(target || source, heading);
            } catch {
              /* Leave malformed destinations as authored. */
            }
          }
          return;
        }
        if (
          node.type !== "text" ||
          i === undefined ||
          !parent ||
          parent.type === "link" ||
          parent.type === "linkReference"
        )
          return;
        const children: PhrasingContent[] = [];
        let cursor = 0;
        for (const match of wikiTokens(node.value)) {
          const [raw, embed, name, heading, label] = match;
          const target = index.resolve(source, name.trim());
          if (!target) continue;
          const image = index.images.get(target);
          const item = index.items.get(target);
          if (!item && !image) continue;
          if (match.index > cursor)
            children.push({
              type: "text",
              value: node.value.slice(cursor, match.index),
            });
          cursor = match.index + raw.length;
          if (image) {
            const dimensions = /^(\d{1,4})(?:x(\d{1,4}))?$/.exec(label ?? "");
            const url = imagePath(project, image.version);
            if (embed)
              children.push({
                type: "image",
                url,
                alt: dimensions ? image.name : label || image.name,
                data: dimensions
                  ? {
                      hProperties: {
                        width: dimensions[1],
                        height: dimensions[2],
                      },
                    }
                  : undefined,
              });
            else
              children.push({
                type: "link",
                url,
                children: [{ type: "text", value: label || image.name }],
              });
            continue;
          }
          const url = item?.diagram
            ? "?diagram=" + encodeURIComponent(item.diagram)
            : target === path && heading
              ? "#" + encodeURIComponent(anchor(heading))
              : destination(target, heading);
          const link: PhrasingContent = {
            type: "link",
            url,
            children: [
              {
                type: "text",
                value: label || [name, heading].filter(Boolean).join(" › "),
              },
            ],
          };
          children.push(link);
          if (
            !embed ||
            parent.type !== "paragraph" ||
            stack.includes(target) ||
            stack.length >= 5 ||
            remaining <= 0
          )
            continue;
          const note = index.notes.get(target);
          const blocks = embeds.get(parent) ?? [];
          if (item?.diagram)
            blocks.push({
              type: "code",
              lang: "harbormaster-diagram",
              value: project + "/" + item.diagram,
            });
          else if (note) {
            remaining--;
            const inner = noteParser.parse(note.body);
            if (heading) inner.children = section(inner, heading);
            else if (
              inner.children[0]?.type === "heading" &&
              inner.children[0].depth === 1
            )
              inner.children.shift();
            transform(inner, target, [...stack, target]);
            blocks.push(...(inner.children as Blockquote["children"]));
          }
          embeds.set(parent, blocks);
        }
        if (!cursor) return;
        if (cursor < node.value.length)
          children.push({ type: "text", value: node.value.slice(cursor) });
        parent.children.splice(i, 1, ...children);
        return [SKIP, i + children.length];
      });
      visit(tree, "paragraph", (node, i, parent) => {
        const content = embeds.get(node);
        if (!content?.length || !parent || i === undefined) return;
        parent.children.splice(i + 1, 0, {
          type: "blockquote",
          data: { hProperties: { className: ["wiki-embed"] } },
          children: content,
        });
        return [SKIP, i + 2];
      });
    }
    transform(root, path, [path]);
  };
}

export function LinkedPages({
  index,
  path,
  project,
  search,
}: {
  index: NoteIndex;
  path: string;
  project: string;
  search: (query: string) => void;
}) {
  const info = index.notes.get(path);
  const links = [...(index.incoming.get(path) ?? [])]
    .map((key) => index.items.get(key))
    .filter((item): item is PageItem => !!item);
  if (
    !links.length &&
    !info?.tags.length &&
    !info?.aliases.length &&
    !info?.invalid
  )
    return null;
  return (
    <aside className="wiki-related" aria-label="Page details">
      {info?.invalid && (
        <p role="alert">Check the YAML properties at the top of this page.</p>
      )}
      {!!info?.aliases.length && <p>Aliases · {info.aliases.join(", ")}</p>}
      {!!info?.tags.length && (
        <div className="flex flex-wrap gap-x-3">
          {info.tags.map((tag) => (
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0 text-sm text-inherit"
              key={tag}
              onClick={() => search("#" + tag)}
            >
              #{tag}
            </Button>
          ))}
        </div>
      )}
      {!!links.length && (
        <details open>
          <summary>Linked pages ({links.length})</summary>
          <ul>
            {links.map((item) => (
              <li key={item.path}>
                <Link
                  to="/projects/$projectId/$section"
                  params={{ projectId: project, section: "design" }}
                  search={{
                    view: "report",
                    page: item.path === planPath ? undefined : item.path,
                  }}
                >
                  {index.notes.get(item.path)?.title || item.title}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  );
}
