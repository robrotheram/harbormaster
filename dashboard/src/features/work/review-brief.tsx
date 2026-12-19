import { useMemo } from "react";
import {
  ArrowDown,
  ChevronRight,
  MessageSquareText,
  MessageSquarePlus,
} from "lucide-react";
import { reportedPaths } from "./review-context";
import { Button } from "@/components/ui/button";

type Changed = { path: string };

export function ReviewBrief({
  request,
  handoff,
  files,
  viewed,
  onJump,
  onDraft,
}: {
  request: string;
  handoff: string;
  files: Changed[];
  viewed: string[];
  onJump: (path: string) => void;
  onDraft?: (question: string) => void;
}) {
  const mentioned = useMemo(
    () => reportedPaths(files, handoff),
    [files, handoff],
  );
  const named = new Set(mentioned);
  const remaining = files.filter((f) => !named.has(f.path)).map((f) => f.path);
  const next = [...remaining, ...mentioned].find((p) => !viewed.includes(p));
  if (!request && !handoff) return null;
  function draftQuestion() {
    const paths = remaining.slice(0, 8).map((path) => JSON.stringify(path));
    const question = paths.length
      ? "How do these changes relate to the request? " + paths.join(", ") + ". "
      : "";
    onDraft?.(
      question +
        "Which checks did you run, what were the results, and what is still unverified? Please explain without changing any files.",
    );
  }
  const group = (title: string, paths: string[]) =>
    paths.length > 0 && (
      <div className="review-brief-files">
        <small>{title}</small>
        {paths.map((path) => (
          <button
            key={path}
            title={path}
            data-viewed={viewed.includes(path)}
            onClick={() => onJump(path)}
          >
            {path}
          </button>
        ))}
      </div>
    );
  return (
    <div className="review-brief">
      <details>
        <summary>
          <ChevronRight />
          <MessageSquareText />
          <span>{handoff ? "Latest handoff" : "Latest request"}</span>
          {handoff && (
            <small>
              {mentioned.length} of {files.length} files mentioned
            </small>
          )}
        </summary>
        <div className="review-brief-body">
          {request && (
            <>
              <strong>Request</strong>
              <p>{request}</p>
            </>
          )}
          {handoff && (
            <>
              <strong>Agent reply</strong>
              <p>{handoff}</p>
              {group("Mentioned in the handoff", mentioned)}
              {group("Other changes", remaining)}
              {onDraft && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={draftQuestion}
                >
                  <MessageSquarePlus />{" "}
                  {remaining.length
                    ? "Draft a question about other changes"
                    : "Draft a verification question"}
                </Button>
              )}
            </>
          )}
        </div>
      </details>
      {next && (
        <Button
          size="xs"
          variant="ghost"
          title={next}
          onClick={() => onJump(next)}
        >
          Next unviewed <ArrowDown />
        </Button>
      )}
    </div>
  );
}
