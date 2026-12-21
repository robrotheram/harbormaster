import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FolderInput } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice, Form, Modal } from "@/shared/components";
import type { WorkItem } from "@/features/work/api";
import { outputsOnlyFor } from "@/features/work/thread-context";
import { useThreadBoard, useThreadTitles } from "@/features/work/thread-titles";
import { attachWork, buildSpacesKey, type BuildSpace } from "./api";
import { workspaceName } from "./build-launch";
import { isPersonalBuild } from "./use-build-spaces";

type Props = {
  project: string;
  spaces: BuildSpace[];
  space?: BuildSpace;
  items: WorkItem[];
  current?: boolean;
};

export function AddThread(props: Props) {
  const [open, setOpen] = useState(false);
  const grouped = new Set(props.spaces.flatMap((s) => s.work_ids));
  const items = props.items.filter(
    (t) =>
      isPersonalBuild(t) &&
      !t.archived &&
      t.file_space !== "worker" &&
      !grouped.has(t.id),
  );
  if (!items.length && (!open || props.current)) return null;
  return (
    <>
      <Button
        size="sm"
        variant={props.current ? "ghost" : "outline"}
        onClick={() => setOpen(true)}
      >
        <FolderInput />
        {props.current ? "Add to workspace" : "Add existing chat"}
      </Button>
      {open && (
        <ThreadPicker {...props} items={items} close={() => setOpen(false)} />
      )}
    </>
  );
}

function ThreadPicker({
  project,
  space,
  spaces,
  items,
  current,
  close,
}: Props & { close: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { cards } = useThreadBoard(project);
  const available = items.filter((t) => !outputsOnlyFor(cards.get(t.id)?.work));
  const titles = useThreadTitles(project, available, cards);
  const [work, setWork] = useState(current ? items[0].id : "");
  const [destination, setDestination] = useState(space?.id || "");
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const defaultName = workspaceName(titles.titles.get(work) || "New workspace");
  const add = useMutation({
    mutationFn: () =>
      attachWork(project, {
        id: destination || id,
        work,
        name: destination ? undefined : name.trim() || defaultName,
      }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: buildSpacesKey(project) });
      close();
      if (!space && !current)
        void navigate({
          to: "/projects/$projectId/$section",
          params: { projectId: project, section: "build" },
          search: { space: result.id },
        });
    },
    onError: () =>
      client.invalidateQueries({ queryKey: buildSpacesKey(project) }),
  });
  const valid =
    available.some((t) => t.id === work) &&
    (!destination || spaces.some((s) => s.id === destination));
  return (
    <Modal
      title={current ? "Add to workspace" : "Add existing chat"}
      closeDisabled={add.isPending}
      onClose={close}
    >
      <Form
        onSubmit={() => {
          if (valid && !add.isPending) add.mutate();
        }}
      >
        <p className="text-sm text-muted-foreground">
          Keep the same checkout and private conversation. This won’t start a
          new run.
        </p>
        {current ? (
          <p className="font-medium wrap-anywhere">{titles.titles.get(work)}</p>
        ) : (
          <label>
            Agent chat
            <NativeSelect
              value={work}
              disabled={add.isPending}
              onChange={(e) => setWork(e.target.value)}
            >
              <option value="">Choose a chat</option>
              {available.map((t) => (
                <option key={t.id} value={t.id}>
                  #{cards.get(t.id)?.number || t.id.slice(-7)} ·{" "}
                  {titles.titles.get(t.id)}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        {!space && spaces.length > 0 && (
          <label>
            Workspace
            <NativeSelect
              value={destination}
              disabled={add.isPending}
              onChange={(e) => setDestination(e.target.value)}
            >
              <option value="">New workspace</option>
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        {!destination && (
          <label>
            Private workspace name
            <Input
              maxLength={100}
              disabled={add.isPending}
              value={name}
              placeholder={defaultName}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        {add.error && <ErrorNotice error={add.error} />}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={add.isPending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={add.isPending || !valid}>
            Add to workspace
          </Button>
        </div>
      </Form>
    </Modal>
  );
}
