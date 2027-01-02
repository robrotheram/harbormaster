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
import {
  canJoinBuildSpace,
  spaceWorker,
  threadWorker,
} from "./use-build-spaces";

type Props = {
  project: string;
  spaces: BuildSpace[];
  space?: BuildSpace;
  items: WorkItem[];
};

export function AddThread(props: Props) {
  const [open, setOpen] = useState(false);
  const grouped = new Set(props.spaces.flatMap((s) => s.work_ids));
  const work = new Map(props.items.map((item) => [item.id, item]));
  const targets = new Map(
    props.spaces.map((s) => [s.id, spaceWorker(s, work)]),
  );
  const matches = (space: BuildSpace, item: WorkItem) =>
    !space.work_ids.length || targets.get(space.id) === threadWorker(item);
  const items = props.items.filter(
    (t) =>
      canJoinBuildSpace(t) &&
      !t.archived &&
      t.file_space !== "worker" &&
      !grouped.has(t.id) &&
      (!props.space || matches(props.space, t)),
  );
  if (!items.length && !open) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <FolderInput />
        Add existing chat
      </Button>
      {open && (
        <ThreadPicker
          {...props}
          matches={matches}
          items={items}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ThreadPicker({
  project,
  space,
  spaces,
  items,
  close,
  matches,
}: Props & {
  matches: (space: BuildSpace, item: WorkItem) => boolean;
  close: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { cards } = useThreadBoard(project);
  const available = items.filter((t) => !outputsOnlyFor(cards.get(t.id)?.work));
  const titles = useThreadTitles(project, available, cards);
  const [work, setWork] = useState("");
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
      if (!space)
        void navigate({
          to: "/projects/$projectId/$section",
          params: { projectId: project, section: "build" },
          search: { space: result.id },
        });
    },
    onError: () =>
      client.invalidateQueries({ queryKey: buildSpacesKey(project) }),
  });
  const selected = available.find((t) => t.id === work);
  const choices = spaces.filter((s) => !selected || matches(s, selected));
  const valid =
    !!selected && (!destination || choices.some((s) => s.id === destination));
  return (
    <Modal
      title="Add existing chat"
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
        <label>
          Agent chat
          <NativeSelect
            value={work}
            disabled={add.isPending}
            onChange={(e) => {
              setWork(e.target.value);
              if (!space) setDestination("");
            }}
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
        {!space && spaces.length > 0 && (
          <label>
            Workspace
            <NativeSelect
              value={destination}
              disabled={add.isPending}
              onChange={(e) => setDestination(e.target.value)}
            >
              <option value="">New workspace</option>
              {choices.map((s) => (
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
