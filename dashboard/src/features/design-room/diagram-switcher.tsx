import { useEffect, useRef, useState } from "react";
import { Layers, Pencil, Plus } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { DeleteAction } from "./delete-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DesignView } from "./room-sync";

export function DiagramSwitcher({
  diagrams,
  overviewTitle,
  active,
  disabled,
  onSelect,
  onSave,
  onDelete,
}: {
  diagrams: DesignView[];
  overviewTitle: string;
  active: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onDelete: () => Promise<void>;
  onSave: (title: string, rename: boolean) => Promise<boolean>;
}) {
  const views = overviewTitle
    ? [{ id: "", title: overviewTitle }, ...diagrams]
    : diagrams;
  const title = views.find((v) => v.id === active)?.title ?? "";
  const [draft, setDraft] = useState<{
    text: string;
    original: string | null;
  } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = list.current;
    const selected = strip?.querySelector<HTMLElement>('[data-active="true"]');
    if (strip && selected) {
      const offset =
        selected.getBoundingClientRect().left -
        strip.getBoundingClientRect().left;
      if (offset < 0) strip.scrollLeft += offset;
      else if (offset + selected.offsetWidth > strip.clientWidth)
        strip.scrollLeft += offset + selected.offsetWidth - strip.clientWidth;
    }
  }, [active, title, draft === null]);
  const rename = draft?.original != null;
  const conflict = rename && draft.original !== title;
  function close() {
    const action = rename ? "rename" : "new";
    setDraft(null);
    requestAnimationFrame(() =>
      list.current?.parentElement
        ?.querySelector<HTMLButtonElement>(`[data-diagram-action="${action}"]`)
        ?.focus(),
    );
  }
  if (draft) {
    const next = draft.text.trim();
    const tooLong = new TextEncoder().encode(next).length > 160;
    return (
      <form
        className="diagram-name-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            !disabled &&
            !conflict &&
            next &&
            !tooLong &&
            next !== draft.original &&
            (await onSave(next, rename))
          )
            close();
        }}
      >
        <Input
          autoFocus
          aria-label="Diagram name"
          placeholder="Diagram name"
          value={draft.text}
          disabled={disabled}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            }
          }}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        />
        <Button
          size="sm"
          disabled={
            disabled || conflict || !next || tooLong || next === draft.original
          }
        >
          {rename ? "Save name" : "Create diagram"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={close}
        >
          Cancel
        </Button>
        {(tooLong || conflict) && (
          <small role="status">
            {conflict
              ? `A teammate renamed this diagram to “${title}”. Cancel to review it.`
              : "Shorten the name to 160 bytes."}
          </small>
        )}
      </form>
    );
  }
  return (
    <nav className="diagram-navigation" aria-label="Diagrams">
      <div className="diagram-strip" ref={list}>
        {views.map((v) => (
          <div
            key={v.id}
            className="diagram-item"
            data-active={v.id === active}
          >
            <button
              type="button"
              aria-pressed={v.id === active}
              disabled={disabled}
              className="diagram-tab"
              title={v.title}
              onClick={(event) => {
                if (v.id === active) return;
                const pane = event.currentTarget.closest(".design-board-pane");
                onSelect(v.id);
                // Switching diagrams remounts the board. Keep the tab reachable
                // from the keyboard at its new position in the toolbar.
                requestAnimationFrame(() =>
                  pane
                    ?.querySelector<HTMLButtonElement>(
                      '.diagram-tab[aria-pressed="true"]',
                    )
                    ?.focus({ preventScroll: true }),
                );
              }}
            >
              <Layers size={15} aria-hidden="true" />
              <span>{v.title}</span>
            </button>
            {v.id === active && (
              <TooltipButton
                size="icon-sm"
                variant="ghost"
                data-diagram-action="rename"
                className="diagram-pencil"
                disabled={disabled}
                aria-label="Rename diagram"
                onClick={() => setDraft({ text: title, original: title })}
              >
                <Pencil size={14} aria-hidden="true" />
              </TooltipButton>
            )}
            {v.id === active && (
              <DeleteAction
                label="Delete diagram"
                name={v.title}
                disabled={disabled}
                description="This removes the diagram and its pinned notes from the shared whiteboard. References in documents will show that the diagram is unavailable."
                remove={onDelete}
              />
            )}
          </div>
        ))}
      </div>
      <TooltipButton
        data-diagram-action="new"
        variant="ghost"
        size="sm"
        aria-label="New diagram"
        disabled={disabled}
        onClick={() => setDraft({ text: "", original: null })}
      >
        <Plus size={16} />
        <span>New diagram</span>
      </TooltipButton>
    </nav>
  );
}
