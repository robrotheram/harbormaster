import { useRef, useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import type { DesignThread } from "./room-sync";
export function DesignThreadTitle({
  thread,
  busy,
  rename,
}: {
  thread: DesignThread;
  busy: boolean;
  rename: (previous: string, name: string) => Promise<boolean>;
}) {
  const [edit, setEdit] = useState<{ original: string; value: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    setEdit(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  if (edit) {
    const name = edit.value.trim();
    const valid = name && new TextEncoder().encode(name).length <= 160;
    return (
      <form
        className="design-thread-title-edit"
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            valid &&
            !busy &&
            (name === edit.original || (await rename(edit.original, name)))
          )
            close();
        }}
      >
        <h1 id="design-room-title" className="sr-only">
          {thread.title}
        </h1>
        <Input
          aria-label="Thread name"
          maxLength={160}
          autoFocus
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !busy) {
              e.preventDefault();
              close();
            }
          }}
          value={edit.value}
          onChange={(e) => setEdit({ ...edit, value: e.target.value })}
        />
        <TooltipButton
          type="submit"
          size="icon-sm"
          variant="ghost"
          aria-label="Save thread name"
          disabled={!valid || busy}
        >
          <Check aria-hidden="true" />
        </TooltipButton>
        <TooltipButton
          size="icon-sm"
          variant="ghost"
          aria-label="Cancel rename"
          disabled={busy}
          onClick={close}
        >
          <X aria-hidden="true" />
        </TooltipButton>
      </form>
    );
  }
  return (
    <div className="design-thread-title">
      <h1 id="design-room-title" title={thread.title}>
        {thread.title}
      </h1>
      {!!thread.id && (
        <TooltipButton
          ref={trigger}
          variant="ghost"
          size="icon-xs"
          aria-label="Rename thread"
          disabled={busy}
          onClick={() =>
            setEdit({ original: thread.title, value: thread.title })
          }
        >
          <Pencil aria-hidden="true" />
        </TooltipButton>
      )}
    </div>
  );
}
