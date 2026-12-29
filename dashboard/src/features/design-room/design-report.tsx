import { memo, useMemo, type ComponentProps } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Pencil } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { ReportPreview } from "@/features/analysis/report-preview";
import type { DesignView } from "./room-sync";
import { diagramImage } from "./diagram-render";
import { useDocumentDiagrams } from "./document-diagrams";
import {
  diagramLanguage,
  diagramReport,
  missingDiagram,
} from "./report-diagrams";

const DiagramFigure = memo(function DiagramFigure({
  title,
  source,
}: {
  title: string;
  source: string;
}) {
  try {
    return (
      <figure>
        <img alt={title} src={diagramImage(source)} data-rasterize="" />
      </figure>
    );
  } catch {
    return (
      <p>
        Could not render this diagram. Edit the Mermaid source to correct it.
      </p>
    );
  }
});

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
  ...preview
}: Omit<
  ComponentProps<typeof ReportPreview>,
  "renderBlock" | "downloadMarkdown"
>) {
  const { diagrams } = useDocumentDiagrams();
  const download = useMemo(
    () => diagramReport(report.markdown, diagrams),
    [report.markdown, diagrams],
  );
  return (
    <ReportPreview
      {...preview}
      report={report}
      downloadMarkdown={download}
      renderBlock={(language, reference) => {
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
