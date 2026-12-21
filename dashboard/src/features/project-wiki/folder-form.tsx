import { useEffect, useId, useRef, useState } from "react";
import {
  Check,
  CornerDownLeft,
  Folder,
  FolderOpen,
  FolderPlus,
  X,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice, Modal } from "@/shared/components";
import { parentFolder, pathError, type wikiTree } from "./wiki-tree";
import type { useWikiLayout } from "./use-wiki-layout";

export function displayFolder(path: string) {
  return path === "docs"
    ? "Pages (root)"
    : path.slice(5).split("/").join(" / ");
}

export function FolderForm({
  parent,
  inline = false,
  tree,
  state,
  close,
  created,
}: {
  parent: string;
  inline?: boolean;
  tree: ReturnType<typeof wikiTree>;
  state: ReturnType<typeof useWikiLayout>;
  close: () => void;
  created: (path: string) => void;
}) {
  const { layout, disabled, saving, save, error, clearError } = state;
  const [folder, setFolder] = useState(parent);
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);
  const help = useId();
  const destination = folder + "/" + name.trim();
  const problem = !tree.nodes.has(folder)
    ? "This parent folder is no longer available."
    : name.trim() &&
      (pathError(destination, "a") ||
        (tree.nodes.has(destination) ? "This folder already exists." : ""));
  const invalid = disabled || !name.trim() || !!problem;
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  async function submit() {
    if (invalid) return;
    const folders = new Set(layout.folders);
    for (let at = destination; at !== "docs"; at = parentFolder(at))
      folders.add(at);
    if (await save({ ...layout, folders: [...folders] })) {
      submitted.current = true;
      created(destination);
    }
  }
  const field = (
    <Input
      ref={input}
      autoFocus
      aria-label="Folder name"
      aria-invalid={!!problem}
      aria-describedby={help}
      autoComplete="off"
      spellCheck={false}
      value={name}
      maxLength={512}
      placeholder={inline ? "Folder name" : "e.g. Runbooks"}
      readOnly={saving}
      onChange={(e) => {
        setName(e.target.value);
        clearError();
      }}
    />
  );
  const feedback = (
    <>
      <div
        id={help}
        className="wiki-folder-help"
        role={problem ? "alert" : undefined}
      >
        {problem ||
          (!inline &&
            "Use / to create nested folders, like Engineering/Runbooks.")}
      </div>
      {!!error && <ErrorNotice error={error} />}
    </>
  );
  if (inline)
    return (
      <form
        className="wiki-inline-create"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing && !saving) {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      >
        <div className="wiki-name-row">
          <Folder aria-hidden="true" />
          {field}
          <TooltipButton
            type="submit"
            size="icon-xs"
            variant="ghost"
            aria-label="Create folder"
            tooltip="Create folder (Enter)"
            disabled={invalid}
          >
            <Check aria-hidden="true" />
          </TooltipButton>
          <TooltipButton
            size="icon-xs"
            variant="ghost"
            aria-label="Cancel folder creation"
            tooltip="Cancel (Esc)"
            disabled={saving}
            onClick={close}
          >
            <X aria-hidden="true" />
          </TooltipButton>
        </div>
        {feedback}
      </form>
    );
  return (
    <Modal
      title="New folder"
      className="wiki-folder-dialog"
      onClose={close}
      closeDisabled={saving}
      onCloseAutoFocus={(event) => {
        if (submitted.current) event.preventDefault();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="wiki-folder-field">
          Folder name
          <span>
            <FolderPlus aria-hidden="true" />
            {field}
          </span>
        </label>
        {feedback}
        <label className="wiki-parent">
          Parent folder
          <span>
            <FolderOpen aria-hidden="true" />
            <NativeSelect
              value={folder}
              disabled={saving}
              onChange={(e) => {
                setFolder(e.target.value);
                clearError();
              }}
            >
              {tree.folders.map((f) => (
                <option key={f} value={f}>
                  {displayFolder(f)}
                </option>
              ))}
            </NativeSelect>
          </span>
        </label>
        <footer>
          <Button
            type="button"
            variant="ghost"
            onClick={close}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={invalid}>
            {saving ? "Creating…" : "Create folder"}
            <CornerDownLeft aria-hidden="true" />
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
