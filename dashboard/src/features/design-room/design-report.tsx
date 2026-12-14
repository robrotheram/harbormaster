import { memo, useMemo, type ComponentProps } from "react";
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
        Could not render this diagram. Open its source on the whiteboard to
        correct it.
      </p>
    );
  }
});

function DiagramSection({ view }: { view: DesignView }) {
  return (
    <section>
      <h3>{view.title}</h3>
      <DiagramFigure title={view.title} source={view.source} />
    </section>
  );
}

export function DesignReport({
  report,
  appendRemaining = false,
  ...preview
}: Omit<
  ComponentProps<typeof ReportPreview>,
  "renderBlock" | "downloadMarkdown" | "appendix"
> & { appendRemaining?: boolean }) {
  const { diagrams } = useDocumentDiagrams();
  const prepared = useMemo(
    () => diagramReport(report.markdown, diagrams, appendRemaining),
    [report.markdown, diagrams, appendRemaining],
  );
  return (
    <ReportPreview
      {...preview}
      report={report}
      appendix={
        prepared.remaining.length > 0 && (
          <section aria-label="Architecture diagrams">
            <h2>Architecture diagrams</h2>
            {prepared.remaining.map((view) => (
              <DiagramSection key={view.id} view={view} />
            ))}
          </section>
        )
      }
      downloadMarkdown={prepared.download}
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
