import { NativeSelect } from "@/components/ui/native-select";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  projectFileTreeOptions,
  type SavedEntry,
} from "@/features/project-files/api";
import { Modal, ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { imagePath, useReportImage } from "./report-image";

const stem = (name: string) =>
  name
    .replace(/\.[^.]+$/, "")
    .replace(/-[a-f0-9]{8}$/, "")
    .replace(/[_-]+/g, " ");
const uploadFile = (file: File) => ({ file, id: crypto.randomUUID() });
export function InsertImage({
  project,
  initialFile,
  close,
  insert,
}: {
  project: string;
  initialFile: File | null;
  close: () => void;
  insert: (text: string) => void;
}) {
  const cache = useQueryClient();
  const files = useQuery(projectFileTreeOptions(project));
  const images =
    files.data?.filter((entry) =>
      /\.(png|jpe?g|gif|webp)$/i.test(entry.name),
    ) ?? [];
  const [upload, setUpload] = useState(() =>
    initialFile ? uploadFile(initialFile) : undefined,
  );
  const [version, setVersion] = useState("");
  const [alt, setAlt] = useState(() => stem(initialFile?.name ?? ""));
  const inserted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const image = useReportImage(project, version, upload);
  async function save() {
    if (!image.data || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      let selected = version;
      if (upload) {
        const name =
          stem(upload.file.name)
            .replace(/[^a-zA-Z0-9]+/g, "-")
            .slice(0, 64) || "image";
        const saved = await request<SavedEntry>(
          `/projects/${encodeURIComponent(project)}/files`,
          {
            path: `docs/images/${name}-${upload.id.slice(0, 8)}.${image.data.type}`,
            base_version: "",
            content: image.data.content,
            idempotency_key: upload.id,
          },
        );
        selected = saved.version;
        void cache.invalidateQueries({
          queryKey: ["project", project, "files"],
        });
      }
      const description = alt.trim().replace(/[\\[\]*_`<>~]/g, "\\$&");
      inserted.current = true;
      insert(`![${description}](${imagePath(project, selected)})`);
    } catch (cause) {
      setError(cause);
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Insert image"
      onClose={close}
      closeDisabled={busy}
      onCloseAutoFocus={(event) => {
        if (inserted.current) event.preventDefault();
      }}
    >
      <form
        className="grid min-w-0 gap-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void save();
        }}
      >
        <label className="relative flex min-h-36 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed bg-muted/30 p-3 hover:bg-muted/60 focus-within:ring-2 focus-within:ring-ring">
          <Input
            type="file"
            aria-label="Upload image"
            className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:opacity-0"
            accept="image/png,image/jpeg,image/gif,image/webp"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setUpload(uploadFile(file));
              setVersion("");
              setAlt(stem(file.name));
              setError(undefined);
              event.target.value = "";
            }}
          />
          {image.data ? (
            <img
              alt="Image preview"
              className="max-h-44 rounded object-contain"
              src={image.data.src}
            />
          ) : (
            <Upload className="mb-1 size-5 text-muted-foreground" />
          )}
          <span className="font-medium">
            {image.isFetching
              ? "Loading…"
              : image.data
                ? "Choose another image"
                : "Choose or drop an image"}
          </span>
          <span className="text-xs text-muted-foreground">
            PNG, JPEG, GIF or WebP up to 1 MiB
          </span>
        </label>
        {files.isError && (
          <p role="status">
            Could not load Project files. You can still upload an image.
          </p>
        )}
        {images.length > 0 && (
          <label className="grid min-w-0 gap-2 font-medium">
            Project files
            <NativeSelect
              className="truncate font-normal"
              disabled={busy}
              value={version}
              onChange={(event) => {
                const entry = images.find(
                  (item) => item.version === event.target.value,
                );
                setVersion(event.target.value);
                setUpload(undefined);
                setAlt(stem(entry?.name ?? ""));
                setError(undefined);
              }}
            >
              <option value="">Choose an existing image</option>
              {images.map((entry) => (
                <option key={entry.version} value={entry.version}>
                  {entry.path}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        <label className="grid gap-2 font-medium">
          Alt text
          <Input
            placeholder="Describe the image"
            className="font-normal"
            value={alt}
            disabled={busy}
            onChange={(event) => setAlt(event.target.value)}
          />
        </label>
        {!version && (
          <p className="text-muted-foreground">
            Inserting uploads the image to shared Project files. It stays there
            if you discard the draft.
          </p>
        )}
        {(image.isError || !!error) && (
          <ErrorNotice error={image.error ?? error} />
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button disabled={!image.data || busy}>
            {busy ? "Inserting…" : "Insert image"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
