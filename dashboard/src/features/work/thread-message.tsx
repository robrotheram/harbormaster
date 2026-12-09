import type { ReactNode } from "react";

export function ThreadMessage({
  user,
  speaker,
  children,
  footer,
}: {
  user?: boolean;
  speaker: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <article
      className={`conversation-message ${user ? "is-user" : "is-agent"}`}
    >
      <div className="conversation-speaker">{speaker}</div>
      <div className="conversation-message-body">{children}</div>
      {footer}
    </article>
  );
}
