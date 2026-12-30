import { useEffect, useRef, useState } from "react";
import { ReportContent, type RenderBlock } from "@rendering/report-content";
import { useIsFetching } from "@tanstack/react-query";
import { ReportImage } from "./report-image";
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
import { downloadReport, reportHTML } from "@rendering/report-export";
import { reportFilename, type ReportDocument } from "@rendering/report-model";
import "@rendering/report-document.css";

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
  useEffect(() => {
    article.current?.focus({ preventScroll: true });
  }, [source.path]);

  async function exportPDF() {
    if (!article.current || exporting) return;
    const content = article.current;
    setError(undefined);
    setExporting(true);
    try {
      const { downloadReportPDF } = await import("@rendering/report-pdf");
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
            <ReportContent
              report={report}
              worker={source.worker}
              preparing={preparing}
              renderBlock={renderBlock}
              resolveLink={resolveLink}
              image={(src, alt) => (
                <ReportImage project={project} src={src} alt={alt} />
              )}
            />
          </article>
        </div>
      </div>
    </div>
  );
}
