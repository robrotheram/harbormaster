import { useState } from "react";
import { Pencil } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Textarea } from "@/components/ui/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/shared/components";
import { request, APIError } from "@/shared/http";
import { boardKey } from "@/features/delivery/board-api";
import { featureKey } from "@/features/delivery/feature-api";
import { workOptions, workKeys } from "@/features/work/api";
import {
  canCorrectCheckout,
  memberOptions,
} from "@/features/work/responsibility";
import { repositoryEndpoint } from "./api";

const limit = 16 * 1024;
type File = { text: string; blob: Blob };
type Props = { project: string; checkout: string; path: string; file: File };

export function EditCheckout(props: Props) {
  const { project, checkout, file } = props;
  const work = useQuery(workOptions(project)).data?.find(
    (w) => w.id === checkout,
  );
  const roster = useQuery(memberOptions(project)).data;
  const [original, setOriginal] = useState<File & { attempt: string }>();
  const [saved, setSaved] = useState<string>();
  const canEdit = canCorrectCheckout(work, roster) && file.blob.size <= limit;
  return (
    <>
      {saved && saved === work?.latest_attempt_id && (
        <Button asChild size="sm" variant="ghost">
          <Link
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "work" }}
            search={{ work: checkout, view: "review" }}
          >
            Review correction
          </Link>
        </Button>
      )}
      {canEdit && work && (
        <TooltipButton
          variant="outline"
          size="icon-sm"
          aria-label="Edit file"
          onClick={() =>
            setOriginal({ ...file, attempt: work.latest_attempt_id! })
          }
        >
          <Pencil aria-hidden="true" />
        </TooltipButton>
      )}
      {original && (
        <Editor
          {...props}
          file={original}
          attempt={original.attempt}
          onSaved={() => setSaved(original.attempt)}
          close={() => setOriginal(undefined)}
        />
      )}
    </>
  );
}

function Editor({
  project,
  checkout,
  path,
  file,
  attempt,
  onSaved,
  close,
}: Props & { attempt: string; onSaved: () => void; close: () => void }) {
  const client = useQueryClient();
  const endpoint = repositoryEndpoint(project, checkout);
  const [draft, setDraft] = useState(file.text.replaceAll("\r\n", "\n"));
  const [confirm, setConfirm] = useState(false);
  const message = file.text.includes("\r\n")
    ? draft.replaceAll("\n", "\r\n")
    : draft;
  const dirty = message !== file.text;
  const size = new Blob([message]).size;
  const save = useMutation({
    mutationFn: async () => {
      if (!crypto.subtle)
        throw new Error(
          "Open the dashboard over HTTPS to check the original file before saving.",
        );
      const bytes = await file.blob.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const version = Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      const bom =
        new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength)).join(",") ===
        "239,187,191";
      await request(endpoint, {
        review: {
          action: "edit",
          path,
          attempt,
          version,
          message: (bom ? "\uFEFF" : "") + message,
        },
      });
    },
    onSuccess: async () => {
      await Promise.all(
        [
          ["project", project, "checkout", checkout, path],
          [endpoint],
          workKeys.list(project),
          boardKey(project),
          featureKey(project),
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      );
      onSaved();
      close();
    },
  });
  const stale =
    save.error instanceof APIError &&
    save.error.code === "WORKTREE_REVIEW_CHANGED";
  function dismiss() {
    if (save.isPending) return;
    if (dirty && !confirm) {
      setConfirm(true);
      return;
    }
    if (stale)
      void client.invalidateQueries({
        queryKey: ["project", project, "checkout", checkout, path],
      });
    close();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent
        className="max-h-[94dvh] overflow-auto sm:max-w-4xl"
        closeButtonDisabled={save.isPending}
      >
        <DialogHeader>
          <DialogTitle className="break-all pr-6">Edit {path}</DialogTitle>
          <DialogDescription>
            Save to task/{checkout}. Changing the file requires a fresh review
            and a new test for any linked feature. Main stays unchanged.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label="File contents"
          autoFocus
          value={draft}
          disabled={save.isPending}
          onChange={(e) => {
            setDraft(e.target.value);
            setConfirm(false);
          }}
          className="h-[52dvh] min-w-0 field-sizing-fixed resize-y bg-muted/30 p-3 font-mono text-sm leading-relaxed"
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        {stale ? (
          <p role="alert">
            Someone changed this file. Copy your draft before closing to reload
            the latest contents.
          </p>
        ) : (
          save.error && <ErrorNotice error={save.error} />
        )}
        {size > limit && (
          <p role="alert">Shorten the file to 16 KiB before saving.</p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={dismiss}>
            {confirm ? "Discard draft" : "Cancel"}
          </Button>
          <Button
            disabled={!dirty || size > limit || save.isPending || stale}
            onClick={() => save.mutate()}
          >
            {save.isPending ? "Saving…" : "Save to worktree"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
