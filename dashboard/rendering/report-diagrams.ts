import type { RootContent } from "mdast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { visit } from "unist-util-visit";

export type DesignView = { id: string; title: string; source: string };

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
) {
  if (!markup.includes(diagramLanguage)) return markup;
  const tree = markdown.parse(markup);
  let placed = false;
  visit(tree, "code", (node, index, parent) => {
    if (node.lang !== diagramLanguage || index === undefined || !parent) return;
    const ref = node.value.trim();
    const view = diagrams.get(ref);
    placed = true;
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
  return placed ? markdown.stringify(tree) : markup;
}
