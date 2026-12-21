import { useState } from "react";
import { Check, FileText, X } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { request } from "@/shared/http";
import { formatBytes } from "./browser-layout";

import { encodeFile, type SavedEntry } from "./api";

type UploadItem = {
  file: File;
  key: string;
  path: string;
  entry?: SavedEntry;
  error?: string;
};

export function UploadFilesDialog({
  project,
  files,
  folder,
  onFinish,
  returnFocus,
}: {
  project: string;
  files: File[];
  folder: string;
  onFinish: (entries: SavedEntry[]) => void;
  returnFocus: () => void;
}) {
  const [items, setItems] = useState<UploadItem[]>(() =>
    files.map((file) => ({
      file,
      key: crypto.randomUUID(),
      path: [folder, file.name].filter(Boolean).join("/"),
    })),
  );
  const [sending, setSending] = useState(false);
  const pending = items.filter((item) => !item.entry);
  const finish = (rows: UploadItem[]) =>
    onFinish(rows.flatMap((row) => (row.entry ? [row.entry] : [])));
  async function upload() {
    setSending(true);
    const rows = [...items];
    for (let index = 0; index < rows.length; index++) {
      const item = rows[index];
      if (item.entry) continue;
      try {
        const entry = await request<SavedEntry>(
          `/projects/${encodeURIComponent(project)}/files`,
          {
            path: item.path,
            content: await encodeFile(item.file),
            idempotency_key: item.key,
          },
        );
        rows[index] = { ...item, entry, error: undefined };
      } catch (error) {
        rows[index] = {
          ...item,
          error: error instanceof Error ? error.message : "Upload failed.",
        };
      }
      setItems([...rows]);
    }
    setSending(false);
    if (rows.every((row) => row.entry)) finish(rows);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) finish(items);
      }}
    >
      <DialogContent
        className="upload-dialog"
        closeButtonDisabled={sending}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Upload project files</DialogTitle>
          <DialogDescription>
            Uploads have their own version history. Maximum 1 MiB per file.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void upload();
          }}
        >
          <ul className="upload-list">
            {items.map((item, index) => (
              <li key={index}>
                <div className="upload-item-title">
                  <FileText />
                  <span title={item.file.name}>{item.file.name}</span>
                  <small>{formatBytes(item.file.size)}</small>
                  {item.entry ? (
                    <Check aria-label="Uploaded" />
                  ) : (
                    <TooltipButton
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove ${item.file.name}`}
                      disabled={sending}
                      onClick={() => {
                        if (items.length === 1) finish([]);
                        else setItems(items.filter((row) => row !== item));
                      }}
                    >
                      <X aria-hidden="true" />
                    </TooltipButton>
                  )}
                </div>
                <Input
                  aria-label={`Project path for ${item.file.name}`}
                  required
                  maxLength={512}
                  disabled={sending || !!item.entry}
                  value={item.path}
                  onChange={(event) => {
                    setItems(
                      items.map((row) =>
                        row === item
                          ? {
                              ...row,
                              path: event.target.value,
                              key: crypto.randomUUID(),
                              error: undefined,
                            }
                          : row,
                      ),
                    );
                  }}
                />
                {item.error && (
                  <p className="text-xs text-destructive" role="alert">
                    {item.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <DialogFooter>
            <span role="status" className="upload-progress">
              {(sending || items.some((item) => item.entry)) &&
                `${items.length - pending.length} of ${items.length} uploaded`}
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={sending}
              onClick={() => finish(items)}
            >
              {items.some((item) => item.entry) ? "Done" : "Cancel"}
            </Button>
            <Button type="submit" disabled={sending || !pending.length}>
              {sending
                ? "Uploading…"
                : `Upload ${pending.length} ${pending.length === 1 ? "file" : "files"}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
