import { render, type RenderOptions } from "pele";

export const diagramOptions: RenderOptions = {
  links: false,
  images: false,
  maxEdges: 500,
  limit: 50000,
  outputLimit: 2000000,
};

export function diagramImage(source: string) {
  const { svg } = render(source, {
    ...diagramOptions,
    responsive: false,
    padding: 20,
  });
  return "data:image/svg+xml," + encodeURIComponent(svg);
}
