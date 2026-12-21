import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  boardApi,
  boardOptions,
  type BoardCard,
} from "@/features/delivery/board-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ErrorNotice,
  QueryErrorNotice,
  Form,
  Modal,
} from "@/shared/components";

export function RenameThread({
  project,
  id,
  onClose,
}: {
  project: string;
  id: string;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<string>();
  const client = useQueryClient();
  const options = boardOptions(project);
  const board = useQuery(options);
  const card = board.data?.items.find((item) => item.id === id);
  // The conversation heading may contain the first line of a private
  // instruction. Only an existing shared name belongs in the board editor.
  const value = draft ?? card?.title ?? "";
  const name = value.trim();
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
  const canSave =
    !!card && !!name && name !== card.title && !tooLong && !save.isPending;
  return (
    <Modal
      title="Edit shared task title"
      onClose={onClose}
      closeDisabled={save.isPending}
    >
      <Form
        onSubmit={() => {
          if (canSave) save.mutate(card);
        }}
      >
        <label>
          Shared task title
          <Input
            autoFocus
            value={value}
            aria-describedby="shared-title-hint"
            onFocus={(event) => event.target.select()}
            onChange={(event) => setDraft(event.target.value)}
            disabled={save.isPending}
          />
        </label>
        <p className="text-sm text-muted-foreground" id="shared-title-hint">
          Everyone in this project can see this title on the task board.
        </p>
        {tooLong && (
          <p role="alert">Shorten the title to fit within 256 bytes.</p>
        )}
        <QueryErrorNotice query={board} />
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
