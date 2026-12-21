import { useState } from "react";
import { Trash2 } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { ErrorNotice, Modal } from "@/shared/components";
import { APIError } from "@/shared/http";

export function DeleteAction({
  label,
  name,
  description,
  disabled,
  remove,
}: {
  label: string;
  name: string;
  description: string;
  disabled?: boolean;
  remove: () => Promise<void>;
}) {
  const [target, setTarget] = useState<{
    name: string;
    remove: () => Promise<void>;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const stale = error instanceof APIError && error.status === 409;
  return (
    <>
      <TooltipButton
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          setError(undefined);
          setTarget({ name, remove });
        }}
      >
        <Trash2 aria-hidden="true" />
      </TooltipButton>
      {target && (
        <Modal
          title={`Delete “${target.name}”?`}
          closeDisabled={busy}
          onClose={() => setTarget(undefined)}
        >
          <p className="text-sm text-muted-foreground">{description}</p>
          {error != null && (
            <ErrorNotice
              error={error}
              message={
                stale
                  ? "The shared version changed. Close this dialog and review it before deleting."
                  : undefined
              }
            />
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              autoFocus
              variant="outline"
              disabled={busy}
              onClick={() => setTarget(undefined)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy || stale}
              onClick={async () => {
                setBusy(true);
                setError(undefined);
                try {
                  await target.remove();
                  setTarget(undefined);
                } catch (cause) {
                  setError(cause);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Deleting…" : label}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
