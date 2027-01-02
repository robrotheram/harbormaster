import type { Root } from "mdast";
import {
  createContext,
  isValidElement,
  useContext,
  useMemo,
  type ReactElement,
} from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { visualizationReference } from "./analysis";
import {
  reportReference,
  type ReportDocument,
  type ReportPart,
} from "./report-model";

function ReportVisual({ part }: { part: ReportPart }) {
  const { table, figure, item, note } = part;
  if (table) {
    return (
      <>
        {table.rows.length ? (
          <table>
            <caption>{item.title}</caption>
            <thead>
              <tr>
                {table.columns.map(({ name }) => (
                  <th scope="col" key={name}>
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, index) => (
                <tr key={index}>
                  {table.columns.map(({ name }, column) => (
                    <td key={name}>{String(row[column] ?? "Null")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>No rows are available.</p>
        )}
        {note && <p>{note}</p>}
      </>
    );
  }
  if (!figure) return <p>{note || "Visualization unavailable."}</p>;
  return (
    <figure>
      <img src={figure.src} alt={item.title} />
      {!!(
        figure.legend?.length ||
        figure.attribution ||
        figure.density ||
        note
      ) && (
        <figcaption>
          {!!figure.legend?.length && (
            <ul className="analysis-report-legend">
              {figure.legend.map(({ label, color }) => (
                <li key={label + color}>
                  <span
                    aria-hidden="true"
                    className="analysis-report-swatch"
                    style={{ backgroundColor: color }}
                  />
                  {label}
                </li>
              ))}
            </ul>
          )}
          {figure.density && (
            <div className="analysis-report-density">
              Lower density <span aria-hidden="true" /> Higher density
            </div>
          )}
          {figure.attribution && <div>{figure.attribution}</div>}
          {note && <div>{note}</div>}
        </figcaption>
      )}
    </figure>
  );
}

export type RenderBlock = (language: string, value: string) => React.ReactNode;

const ReportEmbeds = createContext<{
  image?: ImageRenderer;
  renderBlock?: RenderBlock;
  worker: string;
  preparing: boolean;
  parts: Map<string, ReportPart>;
}>({ worker: "", preparing: false, parts: new Map() });

function ReportCode({ children }: { children?: React.ReactNode }) {
  const { worker, preparing, parts, renderBlock } = useContext(ReportEmbeds);
  const code = isValidElement(children)
    ? (children as ReactElement<{ className?: string; children?: string }>)
    : undefined;
  if (renderBlock && code?.props.className?.startsWith("language-")) {
    const block = renderBlock(
      code.props.className.slice("language-".length),
      String(code.props.children ?? "").trimEnd(),
    );
    if (block != null) return <>{block}</>;
  }
  if (code?.props.className !== "language-harbormaster-visualization")
    return <pre>{children}</pre>;
  const reference = visualizationReference(
    String(code.props.children || ""),
    worker,
  );
  const part = reference && parts.get(reportReference(reference));
  if (part) return <ReportVisual part={part} />;
  return (
    <p role="status">
      {preparing && reference
        ? "Preparing visualization…"
        : "Visualization unavailable."}
    </p>
  );
}

const markdownComponents: NonNullable<
  Parameters<typeof Markdown>[0]["components"]
> = {
  img: function EmbeddedImage({ src, alt, width, height }) {
    const { image } = useContext(ReportEmbeds);
    return image ? (
      image(typeof src === "string" ? src : undefined, alt, width, height)
    ) : alt ? (
      <span>{alt}</span>
    ) : null;
  },
  pre: ReportCode,
};

type ImageRenderer = (
  src?: string,
  alt?: string,
  width?: string | number,
  height?: string | number,
) => React.ReactNode;
export function ReportContent({
  report,
  worker = "",
  preparing = false,
  renderBlock,
  resolveLink,
  transform,
  image,
}: {
  report: ReportDocument;
  worker?: string;
  preparing?: boolean;
  renderBlock?: RenderBlock;
  resolveLink?: (href: string) => string;
  transform?: (root: Root) => void;
  image?: ImageRenderer;
}) {
  const embeds = useMemo(
    () => ({
      image,
      renderBlock,
      worker,
      preparing,
      parts: new Map(
        report.parts.map((part) => [reportReference(part.item), part]),
      ),
    }),
    [image, worker, preparing, report.parts, renderBlock],
  );
  return (
    <ReportEmbeds.Provider value={embeds}>
      <Markdown
        skipHtml
        remarkPlugins={transform ? [remarkGfm, () => transform] : [remarkGfm]}
        components={
          resolveLink
            ? {
                ...markdownComponents,
                a: ({ href, children }) => (
                  <a href={href && resolveLink(href)}>{children}</a>
                ),
              }
            : markdownComponents
        }
      >
        {report.markdown}
      </Markdown>
    </ReportEmbeds.Provider>
  );
}
