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
import { APIError } from "@/shared/http";
import { workOptions } from "@/features/work/api";
import {
  canCorrectCheckout,
  memberOptions,
} from "@/features/work/responsibility";
import { changeWorktreeFile, editLimit, fileText } from "./worktree-files";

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
  const canEdit =
    canCorrectCheckout(work, roster) && file.blob.size <= editLimit;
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
  const [draft, setDraft] = useState(file.text.replaceAll("\r\n", "\n"));
  const [confirm, setConfirm] = useState(false);
  const message = fileText(draft, file.text);
  const dirty = message !== file.text;
  const size = new Blob([message]).size;
  const save = useMutation({
    mutationFn: () =>
      changeWorktreeFile(client, project, checkout, {
        action: "edit",
        path,
        attempt,
        original: file.blob,
        text: message,
      }),
    onSuccess: () => {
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
        {size > editLimit && (
          <p role="alert">Shorten the file to 1 MiB before saving.</p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={dismiss}>
            {confirm ? "Discard draft" : "Cancel"}
          </Button>
          <Button
            disabled={!dirty || size > editLimit || save.isPending || stale}
            onClick={() => save.mutate()}
          >
            {save.isPending ? "Saving…" : "Save to worktree"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
