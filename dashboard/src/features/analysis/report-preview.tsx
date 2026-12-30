import {
  createContext,
  isValidElement,
  useContext,
  useMemo,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { useIsFetching } from "@tanstack/react-query";
import { ReportImage } from "./report-image";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChevronDown, FileDown, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorNotice } from "@/shared/components";
import { TooltipButton } from "@/shared/tooltip-button";
import { visualizationReference } from "./api";
import { downloadReport, reportHTML } from "./report-export";
import {
  reportFilename,
  reportReference,
  type ReportDocument,
  type ReportPart,
} from "./report-model";
import "./report-document.css";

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

type RenderBlock = (language: string, value: string) => React.ReactNode;

const ReportEmbeds = createContext<{
  project: string;
  renderBlock?: RenderBlock;
  worker: string;
  preparing: boolean;
  parts: Map<string, ReportPart>;
}>({ project: "", worker: "", preparing: false, parts: new Map() });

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
  img: function EmbeddedImage({ src, alt }) {
    const { project } = useContext(ReportEmbeds);
    return (
      <ReportImage
        project={project}
        src={typeof src === "string" ? src : undefined}
        alt={alt}
      />
    );
  },
  pre: ReportCode,
};

export function ReportPreview({
  project,
  report,
  source,
  preparing = false,
  resolveLink,
  toolbarStart,
  renderToolbar,
  renderBlock,
  downloadMarkdown,
  onCopyToWiki,
  onEdit,
}: {
  project: string;
  report: ReportDocument;
  source: { path: string; worker: string };
  preparing?: boolean;
  resolveLink?: (href: string) => string;
  toolbarStart?: React.ReactNode;
  renderToolbar?: (exportMenu: React.ReactNode) => React.ReactNode;
  renderBlock?: RenderBlock;
  downloadMarkdown?: string;
  onCopyToWiki?: () => void;
  onEdit?: () => void;
}) {
  const loadingImages =
    useIsFetching({ queryKey: ["report-image", project] }) > 0;
  const article = useRef<HTMLElement>(null);
  const [error, setError] = useState<unknown>();
  const [exporting, setExporting] = useState(false);
  const filename = reportFilename(report.title);
  const embeds = useMemo(
    () => ({
      project,
      renderBlock,
      worker: source.worker,
      preparing,
      parts: new Map(
        report.parts.map((part) => [reportReference(part.item), part]),
      ),
    }),
    [project, source.worker, preparing, report.parts, renderBlock],
  );
  useEffect(() => {
    article.current?.focus({ preventScroll: true });
  }, [source.path]);

  async function exportPDF() {
    if (!article.current || exporting) return;
    const content = article.current;
    setError(undefined);
    setExporting(true);
    try {
      const { downloadReportPDF } = await import("./report-pdf");
      await downloadReportPDF(report.title, content, filename + ".pdf");
    } catch (cause) {
      setError(cause);
    } finally {
      setExporting(false);
    }
  }

  const exportMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size={renderToolbar ? "sm" : "default"}
          disabled={exporting}
        >
          <FileDown /> {exporting ? "Exporting…" : "Export"} <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={preparing || loadingImages}
          onSelect={() => void exportPDF()}
        >
          Download PDF
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={preparing || loadingImages}
          onSelect={() => {
            if (article.current)
              downloadReport(
                filename + ".html",
                reportHTML(report.title, article.current),
                "text/html;charset=utf-8",
              );
          }}
        >
          Download HTML
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            downloadReport(
              filename + ".md",
              downloadMarkdown ?? report.markdown,
              "text/markdown;charset=utf-8",
            )
          }
        >
          Download Markdown
        </DropdownMenuItem>
        {onCopyToWiki && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={onCopyToWiki}
              title="Open a private draft for review before publishing"
            >
              Copy to wiki
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {renderToolbar ? (
        renderToolbar(exportMenu)
      ) : (
        <header className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-6">
          {toolbarStart}
          <div className="flex items-center gap-2">
            {onEdit && (
              <TooltipButton
                aria-label="Edit report"
                size="icon"
                variant="outline"
                onClick={onEdit}
              >
                <Pencil />
              </TooltipButton>
            )}
            {exportMenu}
          </div>
        </header>
      )}
      {error !== undefined && (
        <div className="shrink-0 px-4 pb-3 sm:px-6">
          <ErrorNotice error={error} message="Could not export the PDF." />
        </div>
      )}
      <div
        role="region"
        aria-label="Report body"
        className="report-body min-h-0 flex-1 overflow-auto overscroll-contain px-4 pb-5 sm:px-6"
      >
        {report.parts.some((part) => part.unavailable) && (
          <p role="status" className="mb-3 text-sm text-muted-foreground">
            The report marks any results it could not load.
          </p>
        )}
        <div className="report-page-frame bg-muted/40 p-2 sm:p-5">
          <article
            aria-label="Report content"
            tabIndex={-1}
            ref={article}
            className="analysis-report-document border border-black/10"
          >
            <ReportEmbeds.Provider value={embeds}>
              <Markdown
                skipHtml
                remarkPlugins={[remarkGfm]}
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
          </article>
        </div>
      </div>
    </div>
  );
}
