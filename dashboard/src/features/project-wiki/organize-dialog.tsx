import { useState } from "react";
import { Button } from "@/components/ui/button";
import { displayFolder, FolderForm } from "./folder-form";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice, Modal } from "@/shared/components";
import type { wikiTree } from "./wiki-tree";
import type { useWikiLayout } from "./use-wiki-layout";

export type Dialog = { kind: "create" | "move" | "remove"; path: string };

export function OrganizeDialog({
  dialog,
  tree,
  state,
  move,
  close,
  created,
}: {
  dialog: Dialog;
  tree: ReturnType<typeof wikiTree>;
  state: ReturnType<typeof useWikiLayout>;
  move: (
    path: string,
    to: { folder: string; before?: string },
  ) => Promise<void>;
  close: () => void;
  created: (folder: string) => void;
}) {
  const { kind, path } = dialog;
  const { layout, disabled, saving, save, error } = state;
  const [folder, setFolder] = useState(
    kind === "move" ? tree.locations.get(path)! : path,
  );

  const [before, setBefore] = useState("");

  const siblings =
    tree.nodes.get(folder)?.pages.filter((p) => p.path !== path) ?? [];
  if (kind === "create")
    return (
      <FolderForm
        parent={path}
        tree={tree}
        state={state}
        close={close}
        created={created}
      />
    );
  const title = kind === "move" ? "Move page" : "Remove folder";
  const current = tree.nodes.get(path);
  const invalid =
    disabled ||
    (kind === "move"
      ? !tree.nodes.has(folder) ||
        !tree.locations.has(path) ||
        (!!before && !siblings.some((p) => p.path === before))
      : !current || current.count > 0 || current.children.size > 0);
  async function submit() {
    if (invalid) return;
    if (kind === "move")
      return move(path, { folder, before: before || undefined });
    if (kind === "remove") {
      if (
        await save({
          ...layout,
          folders: layout.folders.filter((f) => f !== path),
        })
      )
        close();
      return;
    }
  }
  return (
    <Modal title={title} onClose={close} closeDisabled={saving}>
      <form
        className="wiki-organize"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {kind === "remove" ? (
          <p>Remove “{displayFolder(path)}” from the wiki?</p>
        ) : (
          <>
            <p>
              Moving{" "}
              <strong>{tree.items.find((p) => p.path === path)?.title}</strong>{" "}
              keeps its URL and existing links intact.
            </p>
            <label>
              Destination
              <NativeSelect
                value={folder}
                disabled={saving}
                onChange={(e) => {
                  setFolder(e.target.value);
                  setBefore("");
                }}
              >
                {tree.folders.map((f) => (
                  <option key={f} value={f}>
                    {displayFolder(f)}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label>
              Position
              <NativeSelect
                disabled={saving}
                value={before}
                onChange={(e) => setBefore(e.target.value)}
              >
                <option value="">Last in folder</option>
                {siblings.map((p) => (
                  <option key={p.path} value={p.path}>
                    Before {p.title}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </>
        )}
        {!!error && <ErrorNotice error={error} />}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={close}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant={kind === "remove" ? "destructive" : "default"}
            disabled={invalid}
          >
            {saving ? "Saving…" : title}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
