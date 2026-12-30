import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ErrorNotice, Modal } from "@/shared/components";
import { APIError } from "@/shared/http";
import type { DesignView } from "./room-sync";
import { diagramImage } from "@rendering/diagram-render";

const starter = "flowchart LR\n  A[Start] --> B[Review]\n  B --> C[Done]";

export function DiagramEditor({
  view,
  changed,
  close,
  save,
}: {
  view?: DesignView;
  changed?: boolean;
  close: () => void;
  save: (title: string, source: string) => Promise<void>;
}) {
  const [name, setName] = useState(view?.title ?? "");
  const [source, setSource] = useState(view?.source ?? starter);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const title = name.trim();
  const tooLong = new TextEncoder().encode(title).length > 160;
  const preview = useMemo(() => {
    if (!source.trim())
      return { message: "Enter Mermaid source to preview the diagram." };
    if (new TextEncoder().encode(source).length > 50000)
      return { message: "Shorten the diagram to 50 KB." };
    try {
      return { src: diagramImage(source) };
    } catch {
      return { message: "Check the Mermaid syntax to see a preview." };
    }
  }, [source]);
  const valid =
    !!title && !tooLong && !!preview.src && !changed && source !== view?.source;
  async function publish() {
    if (!valid || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await save(title, source);
    } catch (cause) {
      setError(cause);
      setBusy(false);
    }
  }
  return (
    <Modal
      wide
      title={view ? "Edit diagram" : "Create diagram"}
      onClose={close}
      closeDisabled={busy}
      onCloseAutoFocus={(event) => {
        if (busy && !view) event.preventDefault();
      }}
    >
      <form
        className="grid gap-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void publish();
        }}
      >
        {view ? (
          <p className="font-medium break-words">{view.title}</p>
        ) : (
          <label className="grid gap-2 font-medium">
            Diagram name
            <Input
              autoFocus
              placeholder="e.g. Review process"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
            />
          </label>
        )}
        {tooLong && <p role="alert">Shorten the name to 160 bytes.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 gap-2 font-medium">
            Mermaid source
            <Textarea
              autoFocus={!!view}
              className="h-52 field-sizing-fixed resize-none font-mono font-normal"
              spellCheck={false}
              value={source}
              disabled={busy}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          <div className="grid min-w-0 gap-2">
            <span className="font-medium">Preview</span>
            <div className="grid h-52 place-items-center overflow-auto rounded-md border bg-white p-3 text-center text-slate-700">
              {preview.src ? (
                <img
                  alt="Diagram preview"
                  className="max-h-full max-w-full"
                  src={preview.src}
                />
              ) : (
                <p role="status">{preview.message}</p>
              )}
            </div>
          </div>
        </div>
        <p className="text-muted-foreground">
          {view
            ? "Publishing updates this design in every document that uses it."
            : "This creates a shared diagram page and inserts it into your draft."}
        </p>
        {changed && (
          <p role="alert">
            This diagram changed while you were editing. Copy your changes and
            reopen the latest version.
          </p>
        )}
        {!!error && !changed && (
          <ErrorNotice
            error={error}
            message={
              error instanceof APIError && error.status === 409
                ? "The project changed. Review your diagram and try again."
                : undefined
            }
          />
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" type="button" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button disabled={busy || !valid}>
            {view
              ? busy
                ? "Publishing…"
                : "Publish diagram"
              : busy
                ? "Creating…"
                : "Create and insert"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
