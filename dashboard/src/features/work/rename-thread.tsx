import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  boardApi,
  boardOptions,
  type BoardCard,
} from "@/features/delivery/board-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice, Form, Modal } from "@/shared/components";

export function RenameThread({
  project,
  id,
  title,
  onClose,
}: {
  project: string;
  id: string;
  title?: string;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(title ?? "");
  const client = useQueryClient();
  const options = boardOptions(project);
  const board = useQuery(options);
  const card = board.data?.items.find((item) => item.id === id);
  const name = draft.trim();
  const tooLong = new TextEncoder().encode(name).length > 256;
  const save = useMutation({
    mutationFn: (current: BoardCard) => boardApi.save(current, undefined, name),
    onSuccess: (updated) => {
      client.setQueryData(
        options.queryKey,
        (old: typeof board.data) =>
          old && {
            items: old.items.map((item) => (item.id === id ? updated : item)),
          },
      );
      onClose();
    },
    onSettled: () => client.invalidateQueries({ queryKey: options.queryKey }),
  });
  const canSave = !!card && !!name && !tooLong && !save.isPending;
  return (
    <Modal
      title="Rename thread"
      onClose={onClose}
      closeDisabled={save.isPending}
    >
      <Form
        onSubmit={() => {
          if (canSave) save.mutate(card);
        }}
      >
        <label>
          Thread title
          <Input
            autoFocus
            value={draft}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setDraft(event.target.value)}
            disabled={save.isPending}
          />
        </label>
        {tooLong && (
          <p role="alert">Shorten the title to fit within 256 bytes.</p>
        )}
        {board.isError && (
          <ErrorNotice
            error={board.error}
            onRetry={() => void board.refetch()}
          />
        )}
        {save.isError && <ErrorNotice error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={save.isPending}
          >
            Cancel
          </Button>
          <Button disabled={!canSave}>
            {save.isPending ? "Saving…" : "Save title"}
          </Button>
        </div>
      </Form>
    </Modal>
  );
}
