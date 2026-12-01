import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownPreview({ text }: { text: string }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-background">
      <article
        aria-label="Markdown preview"
        className="message-markdown file-markdown"
      >
        <Markdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            a: ({ href, children }) =>
              href && /^(https?:\/\/|mailto:)/i.test(href) ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              ) : (
                <span>{children}</span>
              ),
            img: ({ alt }) => <span>{alt}</span>,
          }}
        >
          {text}
        </Markdown>
      </article>
    </div>
  );
}

export function SvgPreview({ blob, name }: { blob: Blob; name: string }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState("");
  useEffect(() => {
    const resource = URL.createObjectURL(
      blob.slice(0, blob.size, "image/svg+xml"),
    );
    setUrl(resource);
    return () => URL.revokeObjectURL(resource);
  }, [blob]);
  return (
    <div
      role="region"
      aria-label="SVG preview"
      className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 sm:p-8"
    >
      {url &&
        (failed === url ? (
          <p className="text-sm text-muted-foreground">
            This SVG could not be rendered. Open Source to inspect the file.
          </p>
        ) : (
          <img
            className="file-svg"
            src={url}
            alt={name}
            onError={() => setFailed(url)}
          />
        ))}
    </div>
  );
}
