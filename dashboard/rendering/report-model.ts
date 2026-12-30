import {
  visualizationReference,
  type ArtifactSpec,
  type DataPage,
  type VisualizationReference,
} from "./analysis";

export type ReportDraft = {
  title: string;
  findings?: string;
};

export type ReportFigure = {
  src: string;
  attribution?: string;
  legend?: { label: string; color: string }[];
  density?: boolean;
};

export type ReportSource = VisualizationReference & {
  title?: string;
  type?: ArtifactSpec["type"];
};

export type ReportPart = {
  item: ReportSource & { title: string };
  table?: DataPage;
  figure?: ReportFigure;
  note?: string;
  unavailable?: boolean;
};

export type ReportDocument = {
  title: string;
  markdown: string;
  parts: ReportPart[];
};

export const defaultReportDraft: ReportDraft = {
  title: "Analysis report",
};

const reportHeading = /^\s*# +(.+?) *(?: +#+)? *(?:\r?\n|$)/;

export function reportTitle(markdown: string) {
  return reportHeading
    .exec(markdown)?.[1]
    .replace(/\\([!`#&()[\]*_<>~.\\|{}])/g, "$1");
}

// Change just the heading, keeping whitespace and line endings in the body.
export function renameReport(markdown: string, title: string) {
  const heading = reportHeading.exec(markdown)?.[0];
  const line = reportMarkdown(title, "").trimEnd();
  if (!heading) return line + "\n\n" + markdown;
  return (
    line + (heading.match(/\r?\n$/)?.[0] ?? "") + markdown.slice(heading.length)
  );
}

export function reportDraft(markdown: string, path: string): ReportDraft {
  const heading = reportHeading.exec(markdown);
  const name = path
    .split("/")
    .at(-1)
    ?.replace(/\.(?:md|markdown)$/i, "");
  return {
    ...defaultReportDraft,
    title: reportTitle(markdown) || name || defaultReportDraft.title,
    findings: markdown
      .slice(heading?.[0].length ?? 0)
      .replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, ""),
  };
}

export function reportReference(item: VisualizationReference) {
  return `${item.worker_id}/${item.artifact_id}`;
}

function visitVisualizations(
  lines: string[],
  worker: string,
  visit: (
    reference: VisualizationReference,
    start: number,
    end: number,
  ) => void,
) {
  let fence:
    | { marker: string; length: number; reference: boolean; body: string[] }
    | undefined;
  for (const [index, line] of lines.entries()) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && delimiter) {
      fence = {
        marker: delimiter[1][0],
        length: delimiter[1].length,
        reference: delimiter[2].trim() === "harbormaster-visualization",
        body: [],
      };
    } else if (
      fence &&
      delimiter &&
      delimiter[1][0] === fence.marker &&
      delimiter[1].length >= fence.length &&
      !delimiter[2].trim()
    ) {
      if (fence.reference) {
        const reference = visualizationReference(fence.body.join("\n"), worker);
        if (reference?.worker_id)
          visit(reference, index - fence.body.length, index);
      }
      fence = undefined;
    } else if (fence?.reference) fence.body.push(line);
  }
}

export function reportReferences(markdown: string, worker: string) {
  const references = new Map<string, VisualizationReference>();
  visitVisualizations(markdown.split(/\r?\n/), worker, (reference) =>
    references.set(reportReference(reference), reference),
  );
  return [...references.values()];
}

// A project page has no default worker. Keep the reference, never the worker's result data.
export function projectReportMarkdown(markdown: string, worker: string) {
  const lines = markdown.split(/\r?\n/);
  visitVisualizations(lines, worker, (reference, start, end) => {
    for (let i = start; i < end; i++) {
      if (lines[i].trim()) {
        lines[i] = reportReference(reference);
        break;
      }
    }
  });
  return lines.join("\n");
}

export function reportFindings(reply: string) {
  return reply
    .replaceAll("\r\n", "\n")
    .replace(
      /^ {0,3}```(?:harbormaster-visualization|workbench-chart)[^\n]*\n[\s\S]*?^ {0,3}```[ \t]*$/gm,
      "",
    )
    .trim();
}

export function reportSnippet(item: VisualizationReference) {
  return ["```harbormaster-visualization", reportReference(item), "```"].join(
    "\n",
  );
}

export function reportDataNote(page: DataPage, table: boolean) {
  const notes: string[] = [];
  if (page.sampled)
    notes.push(
      `Based on a sample of ${page.rows.length.toLocaleString()} rows.`,
    );
  if (table && page.has_more)
    notes.push(`Showing the first ${page.rows.length.toLocaleString()} rows.`);
  if (page.truncated)
    notes.push(
      "Some rows or values were clipped to fit the worker response limit.",
    );
  return notes.join(" ");
}

export function reportMarkdown(title: string, findings: string) {
  const heading = title
    .replace(/[\r\n\t]/g, " ")
    .replace(/[\\`*_\[\]{}<>()#!|~&]/g, "\\$&");
  return findings ? `# ${heading}\n\n${findings}\n` : `# ${heading}\n`;
}

export function reportFilename(title: string) {
  return (
    title
      .trim()
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
      .slice(0, 90)
      .replace(/^-+|-+$/g, "") || "analysis-report"
  );
}
