import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorNotice, Modal } from "@/shared/components";
import type { DesignThread } from "./room-sync";

export type ThreadState = "active" | "archived" | "deleted";

export function DeleteThread({
  thread,
  revision,
  disabled,
  remove,
}: {
  thread: DesignThread;
  revision: number;
  disabled: boolean;
  remove: (revision: number) => Promise<void>;
}) {
  const [confirmation, setConfirmation] = useState<{
    title: string;
    revision: number;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function apply(base: number) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await remove(base);
      setConfirmation(undefined);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="justify-start text-muted-foreground"
        disabled={disabled || busy}
        aria-label={`Delete thread: ${thread.title}`}
        onClick={() => {
          setError(undefined);
          setConfirmation({ title: thread.title, revision });
        }}
      >
        <Trash2 /> Delete current thread
      </Button>
      {confirmation && (
        <Modal
          title={`Delete “${confirmation.title}”?`}
          closeDisabled={busy}
          onClose={() => {
            setConfirmation(undefined);
            setError(undefined);
          }}
        >
          <p className="text-sm text-muted-foreground">
            This permanently removes the thread from the project. Existing forks
            keep their inherited messages. Shared diagrams, documents and
            tickets stay in the project.{" "}
            {thread.id === "" &&
              "The main conversation will open with an empty history."}
          </p>
          {!!error && <ErrorNotice error={error} />}
          {revision !== confirmation.revision && (
            <p role="status">
              The room changed. Cancel and review the conversation before
              deleting.
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="outline"
              autoFocus
              disabled={busy}
              onClick={() => {
                setConfirmation(undefined);
                setError(undefined);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || disabled || revision !== confirmation.revision}
              onClick={() => void apply(confirmation.revision)}
            >
              Delete thread
            </Button>
          </div>
        </Modal>
      )}
      {!confirmation && !!error && <ErrorNotice error={error} />}
    </>
  );
}
