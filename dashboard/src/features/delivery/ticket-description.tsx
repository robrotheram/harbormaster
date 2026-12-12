import { Fragment } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function TicketMarkdown({ content }: { content: string }) {
  return (
    <div className="message-markdown ticket-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {typeof children === "string" && children === href
                ? children.split(/(?<=\/)(?=[^/])/).map((segment, index) => (
                    <Fragment key={index}>
                      {index > 0 && <wbr />}
                      {segment}
                    </Fragment>
                  ))
                : children}
            </a>
          ),
          img: ({ src, alt }) => (
            <a href={src} target="_blank" rel="noopener noreferrer">
              {alt || "Open image"}
            </a>
          ),
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}
