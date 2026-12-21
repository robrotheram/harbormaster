import { Link } from "@tanstack/react-router";
import { MessageSquare, Pencil, TextCursorInput } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFeatures, type Feature } from "@/features/delivery/feature-api";
import type { Attempt, WorkItem } from "./api";

type Feedback = {
  note: string;
  feature?: Feature;
};

// A controller can fix a file on the same attempt. The old review note
// remains in history, but only the work item's current state reopens it.
export function correctionFeedback(
  item: WorkItem,
  attempt: Attempt,
  feature?: Feature,
): Feedback | undefined {
  if (attempt.id !== item.latest_attempt_id || attempt.work_item_id !== item.id)
    return;
  if (item.state === "changes_requested")
    return { note: attempt.review_feedback?.trim() ?? "" };
  if (
    item.state !== "awaiting_review" ||
    feature?.stage !== "changes_requested" ||
    feature.project_id !== item.project_id ||
    !feature.work_ids.includes(item.id) ||
    feature.snapshot?.brief !== feature.brief ||
    feature.snapshot.attempts[item.id] !== attempt.id
  )
    return;
  const failed = feature.history.findLast(
    (e) =>
      e.action === "fail" &&
      e.brief === feature.brief &&
      e.candidate === feature.snapshot?.number,
  );
  if (failed?.note) return { note: failed.note, feature };
}

export function correctionDraft(draft: string, { note, feature }: Feedback) {
  const instructions = [
    "Address the requested change and explain how to verify the fix.",
    feature && "Expected behavior\n" + feature.example,
    (feature ? "Tester feedback" : "Reviewer feedback") + "\n" + note,
  ]
    .filter(Boolean)
    .join("\n\n");
  if (!note || draft.includes(instructions)) return draft;
  return draft ? draft + "\n\n" + instructions : instructions;
}

export function CorrectionActions({
  item,
  attempt,
  controls,
  canEdit,
  busy,
  draft,
  onDraft,
  onDiscuss,
}: {
  item: WorkItem;
  attempt: Attempt;
  controls: boolean;
  canEdit: boolean;
  busy: boolean;
  draft: string;
  onDraft: (feedback: Feedback) => void;
  onDiscuss: () => void;
}) {
  const features = useFeatures(item.project_id);
  const feedback = correctionFeedback(
    item,
    attempt,
    features.isSuccess
      ? features.data.items.find((f) => f.work_ids.includes(item.id))
      : undefined,
  );
  if (!feedback) return null;
  const { note, feature } = feedback;
  const included = correctionDraft(draft, feedback) === draft;
  return (
    <section
      aria-label="Requested changes"
      className="flex max-h-[34dvh] min-w-0 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 overflow-auto border-b bg-muted/30 px-[var(--thread-gutter)] py-2 text-sm"
    >
      <div className="min-w-0 flex-[1_1_18rem]">
        <strong className="font-medium">
          {feature ? "Feature test feedback" : "Changes requested"}
        </strong>
        {feature && (
          <Link
            className="ml-2 text-xs underline underline-offset-2 wrap-anywhere"
            to="/projects/$projectId/$section"
            params={{ projectId: item.project_id, section: "team" }}
            search={{ feature: feature.id }}
          >
            Candidate {feature.snapshot?.number} · {feature.title}
          </Link>
        )}
        <p className="max-h-20 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          {note || "The controller can prepare the next revision."}
          {feature && (
            <span className="block">Expected · {feature.example}</span>
          )}
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {canEdit && (
          <Button asChild size="sm" variant="outline">
            <Link
              to="/projects/$projectId/$section"
              params={{ projectId: item.project_id, section: "files" }}
              search={{ work: item.id }}
              title="Open the task checkout and select a text file to edit"
            >
              <Pencil aria-hidden /> Fix it myself
            </Link>
          </Button>
        )}
        {controls && note && (
          <Button
            size="sm"
            variant="outline"
            className="h-auto min-h-7 max-w-full whitespace-normal"
            disabled={busy}
            onClick={() => onDraft(feedback)}
            title="Edit the instructions before sending them to your agent"
          >
            <TextCursorInput aria-hidden />
            {included
              ? "Edit draft"
              : draft.trim()
                ? "Add feedback to draft"
                : "Draft instructions from feedback"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDiscuss}>
          <MessageSquare aria-hidden /> Discuss
        </Button>
      </div>
    </section>
  );
}
