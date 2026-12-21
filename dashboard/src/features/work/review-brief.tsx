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
  onAsk,
}: {
  request: string;
  handoff: string;
  files: Changed[];
  viewed: string[];
  onJump: (path: string) => void;
  onAsk?: (question: string) => void;
}) {
  const mentioned = useMemo(
    () => reportedPaths(files, handoff),
    [files, handoff],
  );
  const named = new Set(mentioned);
  const remaining = files.filter((f) => !named.has(f.path)).map((f) => f.path);
  const next = [...remaining, ...mentioned].find((p) => !viewed.includes(p));
  if (!request && !handoff && !onAsk) return null;
  function draftQuestion() {
    const paths = remaining
      .slice(0, 8)
      .map((path) => JSON.stringify(path))
      .filter((_, i, all) => all.slice(0, i + 1).join(", ").length <= 740);
    const question = paths.length
      ? "How do these changes relate to the request? " + paths.join(", ") + ". "
      : "";
    onAsk?.(
      question +
        "Which checks did you run, what were the results, and what is still unverified?",
    );
  }
  const group = (title: string, paths: string[]) =>
    paths.length > 0 && (
      <div className="review-brief-files">
        <small>{title}</small>
        {paths.map((path) => (
          <Button
            variant="ghost"
            className="h-auto whitespace-normal"
            key={path}
            title={path}
            data-viewed={viewed.includes(path)}
            onClick={() => onJump(path)}
          >
            {path}
          </Button>
        ))}
      </div>
    );
  return (
    <div className="review-brief">
      {(request || handoff) && (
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
                <strong>Agent report · Verify against the results</strong>
                <p>{handoff}</p>
                {group("Mentioned in the handoff", mentioned)}
                {group("Other changes", remaining)}
              </>
            )}
          </div>
        </details>
      )}
      {onAsk && (
        <div className="review-question">
          <Button variant="outline" size="sm" onClick={draftQuestion}>
            <MessageSquarePlus />
            Ask the team about this revision
          </Button>
          <small>Starts a discussion without running the agent.</small>
        </div>
      )}
      {(request || handoff) && next && (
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
