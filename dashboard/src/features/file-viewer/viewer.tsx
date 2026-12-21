import { lazy, Suspense, useState, type ReactNode } from "react";
import { Download, FileCode2 } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { imageFileType, previewExcerpt } from "@/shared/file-content";
import { BinaryPreview, useBlobURL } from "./binary-preview";
import { WrapControl, useFileSettings } from "./controls";
import type { LineReference } from "./file-code";

const FileSource = lazy(async () => ({
  default: (await import("./file-code")).FileSource,
}));
const FileCode = lazy(async () => ({
  default: (await import("./file-code")).FileCode,
}));
const Markdown = lazy(async () => ({
  default: (await import("@/shared/rendered-file")).MarkdownPreview,
}));
const Svg = lazy(async () => ({
  default: (await import("@/shared/rendered-file")).SvgPreview,
}));

type Mode = "source" | "preview" | "diff";
type Props = {
  path: string;
  file?: { text: string | null; blob?: Blob; prefix?: Uint8Array };
  url?: string;
  metadata?: string;
  action?: ReactNode;
  sourcePicker?: ReactNode;
  waiting?: ReactNode;
  diff?: { patch?: string; truncated?: boolean };
  before?: boolean;
  onAsk?: (reference?: LineReference) => void;
  renderPreview?: (text: string) => ReactNode;
  initialSource?: boolean;
};

export function FileViewer({
  path,
  file,
  url,
  metadata,
  action,
  sourcePicker,
  waiting,
  diff,
  before,
  onAsk,
  renderPreview,
  initialSource,
}: Props) {
  const [choice, setChoice] = useState<Mode>();
  const { wrap } = useFileSettings();
  const name = path.split("/").at(-1);
  const local = useBlobURL(url ? undefined : file?.blob);
  const download = url || local;
  const text = file?.text;
  const type = imageFileType(path);
  const svg = type === "image/svg+xml";
  const markdown = /\.(md|markdown)$/i.test(path);
  const renderable =
    (markdown || (svg && file?.blob)) && typeof text === "string" && !!text;
  const patchFile =
    !diff && /\.(diff|patch)$/i.test(path) && typeof text === "string";
  const hasDiff = !!diff || patchFile;
  const mode =
    choice === "diff" && hasDiff
      ? "diff"
      : renderable && (choice === "preview" || (!choice && !initialSource))
        ? "preview"
        : "source";
  const patch = patchFile ? text : diff?.patch;
  const button = (value: Mode, label: string) => (
    <Button
      type="button"
      size="xs"
      variant={mode === value ? "secondary" : "ghost"}
      aria-pressed={mode === value}
      onClick={() => setChoice(value)}
    >
      {label}
    </Button>
  );
  function body() {
    if (waiting && (mode !== "diff" || patchFile)) return waiting;
    if (mode === "diff")
      return (
        <>
          {diff?.truncated && (
            <p role="status" className="file-viewer-notice">
              The captured diff is incomplete.
            </p>
          )}
          {patch ? (
            <FileCode
              key="diff"
              path={path}
              content={patch}
              patch
              wrapLines={wrap}
              lineFeedback={!patchFile}
              onAsk={onAsk}
            />
          ) : (
            <p className="file-viewer-notice">
              No text diff was captured for this file.
            </p>
          )}
        </>
      );
    if (mode === "preview" && svg && file?.blob)
      return <Svg blob={file.blob} name={name || path} />;
    if (mode === "preview" && text) {
      if (renderPreview) return renderPreview(text);
      const excerpt = previewExcerpt(text);
      return (
        <>
          <Markdown text={excerpt} />
          {excerpt.length !== text.length && (
            <p className="file-viewer-notice">
              This preview shows the beginning of the document. Open Source to
              read every section.
            </p>
          )}
        </>
      );
    }
    if (file?.blob && (text === null || (type && !svg)))
      return (
        <div className="review-binary">
          <BinaryPreview
            file={{ blob: file.blob, prefix: file.prefix }}
            path={path}
          />
        </div>
      );
    if (text === "")
      return <p className="file-viewer-notice">This file is empty.</p>;
    if (typeof text !== "string") return null;
    if (onAsk)
      return (
        <FileCode
          key="source"
          content={text}
          path={path}
          patch={false}
          wrapLines={wrap}
          sourceSide={before ? "before" : "after"}
          onAsk={onAsk}
        />
      );
    return (
      <FileSource key={path} path={path} content={text} wrapLines={wrap} />
    );
  }
  return (
    <>
      <header className="file-pane-toolbar">
        <h3 title={path}>
          <FileCode2 aria-hidden="true" />
          <span>{path}</span>
        </h3>
        {metadata && <small>{metadata}</small>}
        {(hasDiff || renderable) && (
          <div
            role="group"
            aria-label="File view"
            className="flex items-center rounded-md border p-0.5"
          >
            {renderable && button("preview", "Preview")}
            {button("source", renderable ? "Source" : "File")}
            {hasDiff && button("diff", "Diff")}
          </div>
        )}
        {mode !== "preview" &&
          (mode === "diff" ? !!patch : typeof text === "string") && (
            <WrapControl />
          )}
        {action}
        {download && (
          <TooltipButton
            asChild
            variant="ghost"
            size="icon-sm"
            aria-label="Download"
          >
            <a href={download} download={name}>
              <Download aria-hidden="true" />
            </a>
          </TooltipButton>
        )}
      </header>
      {sourcePicker}
      {before && mode !== "diff" && (
        <p className="file-viewer-notice">File contents before deletion</p>
      )}
      <Suspense
        fallback={
          <p className="file-viewer-notice" role="status">
            Opening file…
          </p>
        }
      >
        {body()}
      </Suspense>
    </>
  );
}
