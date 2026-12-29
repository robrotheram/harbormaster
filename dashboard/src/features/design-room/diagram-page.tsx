import { useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Pencil, Workflow } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { DeleteAction } from "./delete-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/shared/components";

export function DiagramName({
  title,
  close,
  save,
}: {
  title?: string;
  close: () => void;
  save: (name: string) => Promise<boolean>;
}) {
  const [original] = useState(title);
  const [text, setText] = useState(title ?? "");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const name = text.trim();
  const conflict = original !== title;
  const tooLong = new TextEncoder().encode(name).length > 160;
  const disabled = !name || name === title || tooLong || conflict || saving;
  return (
    <Modal
      title={original ? "Rename diagram" : "New diagram"}
      onClose={close}
      closeDisabled={saving}
    >
      <form
        className="grid gap-4 text-sm"
        onSubmit={async (event) => {
          event.preventDefault();
          if (disabled) return;
          setSaving(true);
          if (await save(name)) close();
          else {
            setFailed(true);
            setSaving(false);
          }
        }}
      >
        <label className="grid gap-2 font-medium">
          Diagram name
          <Input
            autoFocus
            value={text}
            disabled={saving}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {tooLong && <p role="alert">Shorten the name to 160 bytes.</p>}
        {conflict && (
          <p role="alert">
            This diagram changed. Close and reopen it to see the latest name.
          </p>
        )}
        {failed && !conflict && (
          <p role="alert">
            Could not save this name. Check for a duplicate or a recent change
            and try again.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={close}
          >
            Cancel
          </Button>
          <Button disabled={disabled}>
            {original ? "Save name" : "Create diagram"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// Keep the current page mounted for unsaved edits without treating it as a
// return destination. A diagram without a page is already standalone.
export function standaloneDiagram(diagram: string, page?: string) {
  return { diagram, page, from: page ? ("tree" as const) : undefined };
}

export function DiagramPageHeader({
  project,
  title,
  disabled,
  onRename,
  onDelete,
}: {
  project: string;
  title: string;
  disabled: boolean;
  onRename: (name: string) => Promise<boolean>;
  onDelete: () => Promise<void>;
}) {
  const [renaming, setRenaming] = useState(false);
  const { from, page } = useSearch({ strict: false });
  // Older shared links specify a return page without an explicit origin.
  const showBack = from === "document" || (!from && !!page);
  return (
    <>
      {showBack && (
        <Button size="sm" variant="ghost" asChild>
          <Link
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "design" }}
            search={({ thread, page }) => ({ view: "report", thread, page })}
            resetScroll={false}
          >
            <ArrowLeft aria-hidden="true" /> Back to document
          </Link>
        </Button>
      )}
      {title && (
        <div className="flex min-w-0 items-center gap-1">
          <Workflow
            className="mr-1 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <h2 className="truncate text-sm font-semibold" title={title}>
            {title}
          </h2>
          <TooltipButton
            size="icon-sm"
            variant="ghost"
            disabled={disabled}
            aria-label="Rename diagram"
            onClick={() => setRenaming(true)}
          >
            <Pencil aria-hidden="true" />
          </TooltipButton>
          <DeleteAction
            label="Delete diagram"
            name={title}
            disabled={disabled}
            description="This removes the diagram and its pinned notes. Documents that use it will show that the diagram is unavailable."
            remove={onDelete}
          />
          {renaming && (
            <DiagramName
              title={title}
              save={onRename}
              close={() => setRenaming(false)}
            />
          )}
        </div>
      )}
    </>
  );
}
