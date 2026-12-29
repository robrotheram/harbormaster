import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice, Form, Modal } from "@/shared/components";
import { buildSpacesKey, renameSpace, type BuildSpace } from "./api";

export function RenameWorkspace({
  project,
  space,
  label,
  onRenamed,
}: {
  project: string;
  space: Pick<BuildSpace, "id" | "name">;
  label?: string;
  onRenamed?: () => void;
}) {
  const [name, setName] = useState(space.name);
  const [editing, setEditing] = useState(false);
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: () => renameSpace(project, space.id, name.trim()),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: buildSpacesKey(project) });
      onRenamed?.();
      setEditing(false);
    },
  });
  const valid = !!name.trim() && Array.from(name.trim()).length <= 100;
  return (
    <>
      <TooltipButton
        size="icon"
        variant="ghost"
        aria-label={`Rename workspace ${label ?? space.name}`}
        onClick={() => {
          change.reset();
          setName(space.name);
          setEditing(true);
        }}
      >
        <Pencil aria-hidden />
      </TooltipButton>
      {editing && (
        <Modal
          title={label ? "Rename workspace " + label : "Rename workspace"}
          className="wrap-anywhere"
          closeDisabled={change.isPending}
          onClose={() => setEditing(false)}
        >
          <Form
            onSubmit={() => {
              if (valid && !change.isPending) change.mutate();
            }}
          >
            <label>
              Private workspace name
              <Input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={change.isPending}
              />
            </label>
            {Array.from(name.trim()).length > 100 && (
              <p role="status">Use up to 100 characters.</p>
            )}
            {change.error && <ErrorNotice error={change.error} />}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditing(false)}
                disabled={change.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!valid || change.isPending}>
                Save name
              </Button>
            </div>
          </Form>
        </Modal>
      )}
    </>
  );
}
