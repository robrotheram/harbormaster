import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { Finding } from "./model";
import "./actions.css";

export type ActionKind = "changes" | "task" | "instructions" | "discuss";
export type Action = { kind: ActionKind; rows: Finding[] };

const copy = {
  changes: {
    title: "Request changes",
    field: "What needs to change?",
    detail: "This demo records your feedback locally. No agent starts.",
    submit: "Send change request",
  },
  task: {
    title: "Create task",
    field: "Description",
    detail: "The task stays in Planned until someone starts work.",
    submit: "Create task",
  },
  instructions: {
    title: "Draft instructions",
    field: "Instructions for the agent",
    detail: "Saving keeps your draft private. Nothing goes to an agent.",
    submit: "Save draft",
  },
  discuss: {
    title: "Discuss",
    field: "Comment",
    detail: "This comment appears in the review discussion.",
    submit: "Post comment",
  },
};

// Draft from the demo's structured fields only. Never include secret matches,
// unstructured scanner messages, or arbitrary remediation text.
function reference(row: Finding) {
  const location = [row.repo, row.path].filter(Boolean).join("/");
  return `${row.id} at ${location}${row.line ? ` (line ${row.line})` : ""}`;
}

function remediation(row: Finding) {
  const ref = reference(row);
  if (row.type === "Secret") return `Check ${ref}.`;
  if (row.type === "Configuration")
    return row.id === "DEMO-104"
      ? `Set a memory limit for ${ref}.`
      : `Review ${ref}.`;
  if (/^\d+\.\d+\.\d+$/.test(row.fix)) {
    return `Upgrade ${row.name} to ${row.fix} for ${ref}.`;
  }
  return `Review ${row.name} for ${ref}. No fix is listed.`;
}

function draft({ kind, rows }: Action, prior: string) {
  if (kind === "discuss") return "";
  const fixes = rows.map((row) => `• ${remediation(row)}`).join("\n");
  if (kind === "task")
    return ['Follow up on the "Reserve the last bike" review.', fixes]
      .filter(Boolean)
      .join("\n\n");
  if (kind === "changes") return fixes;
  if (!fixes || prior.includes(fixes)) return prior;
  return [
    prior,
    fixes,
    "Run the relevant tests and report any remaining issues.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function ActionDialog({
  action,
  onClose,
  onSubmit,
  priorDraft,
  canBlock,
}: {
  action: Action;
  onClose: () => void;
  onSubmit: (text: string, block: boolean) => void;
  priorDraft: string;
  canBlock: boolean;
}) {
  const { kind, rows } = action;
  const { title, field, detail, submit } = copy[kind];
  const [text, setText] = useState(() => draft(action, priorDraft));
  const [taskTitle, setTaskTitle] = useState(
    rows.length === 1
      ? `Investigate ${rows[0].id} in ${rows[0].repo}`
      : `Address ${rows.length} security findings in City Bikes`,
  );
  const [note, setNote] = useState("Comment");
  const [block, setBlock] = useState(false);
  const tooLong = kind === "changes" && text.length > 1000;
  const canSubmit =
    text.trim() && !tooLong && (kind !== "task" || taskTitle.trim());
  const finding = kind === "discuss" ? rows[0] : undefined;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="review-action-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {finding ? reference(finding) : detail}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSubmit) return;
            const prefix =
              kind === "task"
                ? taskTitle.trim()
                : note !== "Comment"
                  ? note
                  : "";
            onSubmit([prefix, text.trim()].filter(Boolean).join("\n\n"), block);
          }}
        >
          {kind === "task" && (
            <label>
              Title
              <Input
                required
                maxLength={256}
                value={taskTitle}
                onChange={(event) => setTaskTitle(event.target.value)}
              />
            </label>
          )}
          {finding && (
            <label>
              Note type
              <NativeSelect
                value={note}
                onChange={(event) => setNote(event.target.value)}
              >
                <option>Comment</option>
                <option>Possible false positive</option>
                <option>Accepted risk</option>
              </NativeSelect>
            </label>
          )}
          <label>
            {field}
            <Textarea
              required
              rows={kind === "discuss" ? 4 : 7}
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-invalid={tooLong}
              aria-describedby={
                kind === "changes" ? "change-length" : undefined
              }
            />
          </label>
          {kind === "changes" && (
            <small id="change-length" role={tooLong ? "alert" : undefined}>
              {tooLong
                ? "Shorten the draft to 1,000 characters or create a task."
                : `${text.length} / 1,000`}
            </small>
          )}
          {kind === "discuss" && canBlock && (
            <div>
              <label>
                <Checkbox
                  checked={block}
                  onCheckedChange={(value) => setBlock(value === true)}
                />
                Block integration
              </label>
              {block && (
                <small>
                  Approval and integration pause until this blocker is resolved.
                </small>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
