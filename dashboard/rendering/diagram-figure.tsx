import { memo, type ReactNode } from "react";
import { diagramImage } from "./diagram-render";

export const DiagramFigure = memo(function DiagramFigure({
  title,
  source,
  fallback,
}: {
  title: string;
  source: string;
  fallback?: ReactNode;
}) {
  try {
    return (
      <figure>
        <img alt={title} src={diagramImage(source)} data-rasterize="" />
      </figure>
    );
  } catch {
    if (fallback) return fallback;
    return (
      <p>
        Could not render this diagram. Edit the Mermaid source to correct it.
      </p>
    );
  }
});
