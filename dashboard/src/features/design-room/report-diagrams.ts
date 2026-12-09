import type { RootContent } from "mdast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { visit } from "unist-util-visit";
import type { DesignView } from "./room-sync";

export const diagramLanguage = "harbormaster-diagram";
export const missingDiagram = "This whiteboard diagram is unavailable.";
export const diagramSnippet = (reference: string) =>
  ["```" + diagramLanguage, reference, "```"].join("\n");

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkStringify, { fence: "~" });

function figureBlocks(view: DesignView): RootContent[] {
  return [
    {
      type: "heading",
      depth: 3,
      children: [{ type: "text", value: view.title }],
    },
    { type: "code", lang: "mermaid", value: view.source.trimEnd() },
  ];
}

// Keep stable references in the shared document and materialize Mermaid for standalone downloads.
export function diagramReport(
  markup: string,
  diagrams: Map<string, DesignView>,
  appendRemaining: boolean,
) {
  if (!markup.includes(diagramLanguage) && !(appendRemaining && diagrams.size))
    return { remaining: [], download: markup };
  const tree = markdown.parse(markup);
  const placed = new Set<string>();
  visit(tree, "code", (node, index, parent) => {
    if (node.lang !== diagramLanguage || index === undefined || !parent) return;
    const ref = node.value.trim();
    const view = diagrams.get(ref);
    placed.add(ref);
    const blocks: RootContent[] = view
      ? figureBlocks(view)
      : [
          {
            type: "paragraph",
            children: [{ type: "text", value: missingDiagram }],
          },
        ];
    parent.children.splice(index, 1, ...blocks);
    return index + blocks.length;
  });
  const remaining = appendRemaining
    ? [...diagrams].filter(([ref]) => !placed.has(ref)).map(([, view]) => view)
    : [];
  if (remaining.length) {
    const title = "Architecture diagrams";
    tree.children.push({
      type: "heading",
      depth: 2,
      children: [{ type: "text", value: title }],
    });
    for (const view of remaining) tree.children.push(...figureBlocks(view));
  }
  return {
    remaining,
    download:
      placed.size || remaining.length ? markdown.stringify(tree) : markup,
  };
}
