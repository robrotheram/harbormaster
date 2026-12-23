import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bot, Check } from "lucide-react";
import { capabilityOptions } from "@/features/delivery/capabilities";
import { Button } from "@/components/ui/button";
import { Modal } from "@/shared/components";
import { TooltipButton } from "@/shared/tooltip-button";
import { ReviewAgentCheck, useAgentReview } from "./review-agent-check";
import { likelyBinary, type reviewFocus } from "./review-focus";

export type ReviewPosition = {
  version: string;
  attempt: string;
  paths: string[];
  index: number;
};
type ReviewGuide = ReviewPosition & {
  suggestions: ReturnType<typeof reviewFocus>;
};

export function SuggestedFiles({
  guide,
  viewed,
  onPick,
}: {
  guide: ReviewGuide;
  viewed: string[];
  onPick: (path: string) => void;
}) {
  return (
    <section className="review-shortlist" aria-label="Suggested files">
      {guide.suggestions.map(({ path, reason }, i) => {
        const seen = viewed.includes(path);
        return (
          <Button
            key={path}
            variant="ghost"
            aria-pressed={i === guide.index}
            aria-label={path + " — " + reason + (seen ? ", viewed" : "")}
            onClick={() => onPick(path)}
          >
            {seen ? <Check aria-hidden /> : <span aria-hidden>{i + 1}</span>}
            <span className="min-w-0">
              <span className="block truncate" title={path} dir="rtl">
                <bdi>{path}</bdi>
              </span>
              <span className="block text-xs font-normal text-muted-foreground">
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
  guide,
  project,
  work,
  running,
  refreshing,
}: {
  guide: ReviewGuide;
  project: string;
  work: string;
  running: boolean;
  refreshing: boolean;
}) {
  const { suggestions, version, attempt } = guide;
  const [agent, setAgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const paths = suggestions
    .map((s) => s.path)
    .filter((path) => !likelyBinary(path));
  const { review } = useAgentReview(project, work, attempt, version);
  const capabilities = useQuery(capabilityOptions(project));
  const canStart =
    paths.length > 0 &&
    capabilities.isSuccess &&
    capabilities.data.can_start &&
    !running;
  if (!canStart) return null;
  const label = review ? "Agent review" : "Ask an agent";
  return (
    <>
      <TooltipButton
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        onClick={() => setAgent(true)}
        disabled={refreshing}
      >
        <Bot aria-hidden />
      </TooltipButton>
      {agent && (
        <Modal
          title={label}
          closeDisabled={busy}
          onClose={() => setAgent(false)}
        >
          <ReviewAgentCheck
            project={project}
            work={work}
            attempt={attempt}
            version={version}
            paths={paths}
            onBusyChange={setBusy}
          />
        </Modal>
      )}
    </>
  );
}
