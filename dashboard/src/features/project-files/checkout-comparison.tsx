import { lazy, Suspense, useState } from "react";
import { GitCompareArrows } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/shared/components";
import { type Checkout, useCheckoutFile } from "./checkout-browser";

const MultiFileDiff = lazy(async () => ({
  default: (await import("@pierre/diffs/react")).MultiFileDiff,
}));

export function CheckoutComparison({
  project,
  checkouts,
  repositoryNames,
  repository,
  commit,
  path,
  remote,
}: {
  project: string;
  checkouts: Checkout[];
  repositoryNames: string[];
  repository: string;
  commit: string;
  path: string;
  remote: string;
}) {
  const [choice, setChoice] = useState("");
  const [repo, setRepo] = useState(
    repositoryNames.find((name) => name === repository.split("/").at(-1)) ??
      repositoryNames[0],
  );
  const checkout = checkouts.find((item) => item.id === choice) ?? checkouts[0];
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <GitCompareArrows />
          Compare with checkout
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-4xl">
        <DialogTitle>Compare with checkout</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {path} in {repository} at {commit.slice(0, 12)}
        </DialogDescription>
        <label className="grid gap-1 text-sm">
          Local checkout
          <select
            className="h-9 min-w-0 truncate rounded-md border bg-background px-2"
            value={checkout.id}
            onChange={(e) => setChoice(e.target.value)}
          >
            {checkouts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        {repositoryNames.length > 1 && (
          <label className="grid gap-1 text-sm">
            Project repository
            <select
              className="h-9 rounded-md border bg-background px-2"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
            >
              {repositoryNames.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
        <Comparison
          project={project}
          checkout={checkout.id}
          path={repositoryNames.length > 1 ? [repo, path].join("/") : path}
          remote={remote}
        />
      </DialogContent>
    </Dialog>
  );
}

function Comparison({
  project,
  checkout,
  path,
  remote,
}: {
  project: string;
  checkout: string;
  path: string;
  remote: string;
}) {
  const file = useCheckoutFile(project, checkout, path);
  if (file.error)
    return (
      <div className="space-y-2 text-sm">
        <p>Could not read this path in the selected checkout.</p>
        <ErrorNotice error={file.error} onRetry={() => void file.refetch()} />
      </div>
    );
  if (!file.data) return <p role="status">Loading checkout file…</p>;
  const local = file.data.text;
  if (local === null)
    return (
      <p role="status">
        The checkout file is binary. Choose a text file to compare.
      </p>
    );
  if (local === remote)
    return <p role="status">The text matches in both files.</p>;
  if (Math.max(local.length, remote.length) > 200000)
    return (
      <p role="status">
        The files differ. This file is too large for an inline diff.
      </p>
    );
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Removed lines are from the remote. Added lines are from the checkout.
      </p>
      <div
        role="region"
        aria-label="File differences"
        className="min-h-0 overflow-auto"
      >
        <Suspense fallback={<p>Loading differences…</p>}>
          <MultiFileDiff
            oldFile={{ name: path, contents: remote }}
            newFile={{ name: path, contents: local }}
            options={{
              diffStyle: "unified",
              disableFileHeader: true,
              overflow: "wrap",
            }}
          />
        </Suspense>
      </div>
    </>
  );
}
