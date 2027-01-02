import {
  exportNote,
  properties,
} from "@/features/project-wiki/note-properties";
import { useMemo, type ComponentProps } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Pencil } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { ReportPreview } from "@/features/analysis/report-preview";
import type { DesignView } from "./room-sync";
import { DiagramFigure } from "@rendering/diagram-figure";
import { useDocumentDiagrams } from "./document-diagrams";
import {
  diagramLanguage,
  diagramReport,
  missingDiagram,
} from "@rendering/report-diagrams";

function DiagramSection({ view }: { view: DesignView }) {
  const { project, edit, disabled } = useDocumentDiagrams();
  return (
    <section className="document-diagram">
      <div
        className="float-right ml-2 flex items-center gap-1"
        data-report-control=""
      >
        <TooltipButton
          size="icon-sm"
          variant="outline"
          disabled={disabled}
          aria-label={"Edit diagram " + view.title}
          onClick={() => edit(view)}
        >
          <Pencil aria-hidden="true" />
        </TooltipButton>
        <TooltipButton
          size="icon-sm"
          variant="outline"
          asChild
          aria-label={"Open diagram page " + view.title}
        >
          <Link
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "design" }}
            search={({ thread, page }) => ({
              thread,
              page,
              diagram: view.id,
              from: "document",
            })}
            resetScroll={false}
          >
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </TooltipButton>
      </div>
      <h3>{view.title}</h3>
      <DiagramFigure title={view.title} source={view.source} />
    </section>
  );
}

export function DesignReport({
  report,
  frontmatter = "",
  identity,
  ...preview
}: Omit<
  ComponentProps<typeof ReportPreview>,
  "renderBlock" | "downloadMarkdown"
> & {
  frontmatter?: string;
  identity?: { id: string; version: string | number };
}) {
  const { diagrams } = useDocumentDiagrams();
  const download = useMemo(() => {
    const text = frontmatter + diagramReport(report.markdown, diagrams);
    if (!identity || properties(text).invalid) return text;
    return exportNote(text, report.title, [], identity.id, identity.version);
  }, [
    frontmatter,
    report.markdown,
    report.title,
    diagrams,
    identity?.id,
    identity?.version,
  ]);
  return (
    <ReportPreview
      {...preview}
      report={report}
      downloadMarkdown={download}
      renderBlock={(language, reference) => {
        if (language === "mermaid")
          return (
            <DiagramFigure
              title="Mermaid diagram"
              source={reference}
              fallback={
                <pre>
                  <code>{reference}</code>
                </pre>
              }
            />
          );
        if (language !== diagramLanguage) return;
        const view = diagrams.get(reference.trim());
        return view ? (
          <DiagramSection view={view} />
        ) : (
          <p role="status">{missingDiagram}</p>
        );
      }}
    />
  );
}
