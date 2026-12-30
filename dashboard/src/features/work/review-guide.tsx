import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, Check } from "lucide-react";
import { capabilityOptions } from "@/features/delivery/capabilities";
import { Button } from "@/components/ui/button";
import { Modal } from "@/shared/components";
import { TooltipButton } from "@/shared/tooltip-button";
import { ReviewAgentCheck, useAgentReview } from "./review-agent-check";
import { PriorityRating, priorityDescription } from "./review-brief";
import { likelyBinary, type FilePriority } from "./review-focus";

export type ReviewPosition = {
  version: string;
  attempt: string;
  paths: string[];
  index: number;
};
type ReviewGuide = ReviewPosition & {
  suggestions: FilePriority[];
};

export function SuggestedFiles({
  guide,
  viewed,
  showRatings,
  onPick,
}: {
  guide: ReviewGuide;
  viewed: string[];
  showRatings: boolean;
  onPick: (path: string) => void;
}) {
  return (
    <section className="review-shortlist" aria-label="Suggested files">
      {guide.suggestions.map((row, i) => {
        const { path, reason } = row;
        const seen = viewed.includes(path);
        return (
          <Button
            key={path}
            variant="ghost"
            aria-pressed={i === guide.index}
            aria-description={priorityDescription(row, showRatings)}
            title={priorityDescription(row, showRatings)}
            aria-label={path + " — " + reason + (seen ? ", viewed" : "")}
            onClick={() => onPick(path)}
          >
            {seen ? <Check aria-hidden /> : <span aria-hidden>{i + 1}</span>}
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1">
                <span
                  className="min-w-0 flex-1 truncate"
                  title={path}
                  dir="rtl"
                >
                  <bdi>{path}</bdi>
                </span>
                <PriorityRating priority={row} show={showRatings} />
              </span>
              <span className="block text-xs font-normal whitespace-normal wrap-anywhere text-muted-foreground">
                {reason}
              </span>
            </span>
          </Button>
        );
      })}
    </section>
  );
}

export function AgentReviewButton({
  attempt,
  version,
  paths,
  inline = false,
  project,
  work,
  running,
  refreshing,
}: {
  attempt: string;
  version: string;
  paths: string[];
  inline?: boolean;
  project: string;
  work: string;
  running: boolean;
  refreshing: boolean;
}) {
  const [agent, setAgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const textPaths = paths.filter((path) => !likelyBinary(path));
  const { review } = useAgentReview(project, work, attempt, version);
  const capabilities = useQuery(capabilityOptions(project));
  const canStart =
    textPaths.length > 0 &&
    capabilities.isSuccess &&
    capabilities.data.can_start &&
    !running;
  const check = (
    <ReviewAgentCheck
      project={project}
      work={work}
      attempt={attempt}
      version={version}
      paths={canStart ? textPaths : []}
      onBusyChange={setBusy}
    />
  );
  if (inline && review && !agent)
    return (
      <section className="grid gap-2 border-t pt-3" aria-label="Agent findings">
        <h3 className="flex items-center gap-2">
          <Bot aria-hidden /> Agent findings
        </h3>
        {check}
      </section>
    );
  if (!canStart) return null;
  const label = review ? "Agent review" : "Ask an agent";
  return (
    <>
      {inline ? (
        <Button
          variant="outline"
          size="sm"
          disabled={refreshing}
          onClick={() => setAgent(true)}
        >
          <Bot aria-hidden /> {label}
        </Button>
      ) : (
        <TooltipButton
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          onClick={() => setAgent(true)}
          disabled={refreshing}
        >
          <Bot aria-hidden />
        </TooltipButton>
      )}
      {agent && (
        <Modal
          title={label}
          closeDisabled={busy}
          onClose={() => setAgent(false)}
        >
          {check}
        </Modal>
      )}
    </>
  );
}
