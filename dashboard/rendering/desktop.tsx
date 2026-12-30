import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ArtifactSpec, DataPage } from "./analysis";
import { chartImage } from "./chart-engine";
import { parseChartSpec } from "./chart-spec";
import { DiagramFigure } from "./diagram-figure";
import { diagramImage } from "./diagram-render";
import { diagramLanguage, missingDiagram } from "./report-diagrams";
import { ReportContent } from "./report-content";
import { reportHTML, reportPolicy } from "./report-export";
import { prepareReportParts } from "./report-generation";
import { reportReference, reportReferences } from "./report-model";
import { reportPDF } from "./report-pdf";
import { workChartOptions } from "./work-chart";

type DocumentInput = {
  title: string;
  markdown: string;
  worker?: string;
  diagrams?: Record<string, { title: string; source: string }>;
  visualizations?: {
    worker_id: string;
    spec: ArtifactSpec;
    page: DataPage;
    mapPNG?: string;
  }[];
};

function workChart(source: string, width?: number) {
  const spec = parseChartSpec(source);
  const src = chartImage(workChartOptions(spec), width);
  return { title: spec.title, src };
}

async function png(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const { naturalWidth: w, naturalHeight: h } = image;
  if (!w || !h) throw new Error("Missing image dimensions");
  const scale = Math.min(1.5, 4096 / w, 8192 / h, Math.sqrt(4000000 / (w * h)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(w * scale));
  canvas.height = Math.max(1, Math.floor(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Cannot rasterize image");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").split(",")[1];
}

async function documentExport(format: string, input: DocumentInput) {
  const {
    title,
    markdown,
    worker = "",
    diagrams = {},
    visualizations = [],
  } = input;
  const artifacts = new Map(
    visualizations
      .filter((v) => v.spec?.artifact_id)
      .map((v) => [
        reportReference({
          worker_id: v.worker_id,
          artifact_id: v.spec.artifact_id,
        }),
        v,
      ]),
  );
  function lookup(worker_id: string, artifact_id: string) {
    const artifact = artifacts.get(reportReference({ worker_id, artifact_id }));
    if (!artifact) throw new Error("Missing visualization");
    return artifact;
  }
  const parts = await prepareReportParts({
    items: reportReferences(markdown, worker),
    signal: new AbortController().signal,
    load: (worker) => ({
      spec: async (id) => lookup(worker, id).spec,
      data: async (id, { limit }) => {
        const { page } = lookup(worker, id);
        if (
          !Array.isArray(page?.rows) ||
          !Array.isArray(page.columns) ||
          !page.columns.every((column) => typeof column?.name === "string") ||
          !page.rows.every(Array.isArray)
        )
          throw new Error("Missing data page");
        return limit && page.rows.length > limit
          ? { ...page, rows: page.rows.slice(0, limit), has_more: true }
          : page;
      },
    }),
    captureMap: async (_spec, _page, _signal, item) => {
      const data = artifacts.get(reportReference(item))?.mapPNG;
      return data ? { src: "data:image/png;base64," + data } : null;
    },
  });
  function block(language: string, value: string) {
    if (language === diagramLanguage) {
      const key = value.trim();
      if (!Object.hasOwn(diagrams, key))
        return <p role="status">{missingDiagram}</p>;
      const view = diagrams[key];
      return (
        <section className="document-diagram">
          <h3>{view.title}</h3>
          <DiagramFigure
            title={view.title}
            source={view.source}
            fallback={
              <pre>
                <code>{view.source}</code>
              </pre>
            }
          />
        </section>
      );
    }
    if (language.toLowerCase() === "mermaid")
      return (
        <DiagramFigure
          title="Mermaid diagram"
          source={value}
          fallback={
            <pre>
              <code>{value}</code>
            </pre>
          }
        />
      );
    if (language === "workbench-chart") {
      try {
        const chart = workChart(value);
        return (
          <figure>
            <img alt={chart.title} src={chart.src} />
          </figure>
        );
      } catch {
        // Fall through to the original code block.
      }
    }
  }
  const article = document.createElement("article");
  article.className = "analysis-report-document";
  let renderError: unknown;
  const root = createRoot(article, {
    onUncaughtError: (error) => {
      renderError = error;
    },
  });
  try {
    flushSync(() =>
      root.render(
        <ReportContent
          report={{ title, markdown, parts }}
          worker={worker}
          renderBlock={block}
        />,
      ),
    );
    if (renderError) throw renderError;
    if (format === "html") return reportHTML(title, article);
    const pdf = await reportPDF(title, article);
    return await pdf.getBase64();
  } finally {
    root.unmount();
  }
}

export async function render(
  format: "html" | "pdf" | "chart" | "mermaid",
  input: DocumentInput | string,
  chartWidth?: number,
) {
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = reportPolicy;
  document.head.append(policy);
  if (typeof input === "string")
    return png(
      format === "chart"
        ? workChart(input, chartWidth || undefined).src
        : diagramImage(input),
    );
  return documentExport(format, input);
}
