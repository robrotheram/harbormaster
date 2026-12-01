import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { boardOptions } from "@/features/delivery/board-api";
import { workOptions } from "@/features/work/api";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import {
  BrowserLayout,
  type BrowserEntry,
  FilePreview,
} from "./browser-layout";

export function CheckoutBrowser({ project }: { project: string }) {
  const work = useQuery(workOptions(project));
  const board = useQuery(boardOptions(project));
  const [checkout, select] = useState("main");
  return (
    <>
      <label className="flex items-center gap-3 text-sm">
        Checkout
        <select
          className="min-w-0 max-w-full rounded border bg-background p-2"
          value={checkout}
          onChange={(e) => select(e.target.value)}
        >
          <option value="main">Main checkout</option>
          {work.data
            ?.filter((item) => item.file_space === "worktree")
            .map((item) => (
              <option key={item.id} value={item.id}>
                {board.data?.items.find((card) => card.id === item.id)?.title ||
                  item.id}
              </option>
            ))}
        </select>
      </label>
      <CheckoutFiles key={checkout} project={project} checkout={checkout} />
    </>
  );
}

function CheckoutFiles({
  project,
  checkout,
}: {
  project: string;
  checkout: string;
}) {
  const [folder, setFolder] = useState("");
  const [path, select] = useState("");
  const endpoint = `/projects/${encodeURIComponent(project)}/checkouts/${encodeURIComponent(checkout)}/files`;
  const key = ["project", project, "checkout", checkout];
  const listing = useQuery({
    ...privateContentOptions,
    queryKey: key,
    queryFn: ({ signal }) =>
      request<{ paths: string[]; truncated?: boolean }>(
        endpoint,
        undefined,
        signal,
      ),
  });
  const file = useQuery({
    ...privateContentOptions,
    queryKey: [...key, path],
    enabled: !!path,
    queryFn: async ({ signal }) => {
      const result = await request<{ content?: string }>(
        endpoint,
        { path },
        signal,
      );
      const bytes = Uint8Array.from(atob(result.content ?? ""), (ch) =>
        ch.charCodeAt(0),
      );
      let text: string | null = null;
      if (!bytes.includes(0)) {
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          /* Binary file */
        }
      }
      return {
        text,
        blob: new Blob([bytes], { type: "application/octet-stream" }),
      };
    },
  });
  const [download, setDownload] = useState<{ path: string; url: string }>();
  useEffect(() => {
    if (!file.data) return;
    const url = URL.createObjectURL(file.data.blob);
    setDownload({ path, url });
    return () => URL.revokeObjectURL(url);
  }, [file.data, path]);
  const entries = new Map<string, BrowserEntry>();
  const prefix = folder ? folder + "/" : "";
  for (const p of listing.data?.paths ?? []) {
    if (!p.startsWith(prefix)) continue;
    const [name, ...parts] = p.slice(prefix.length).split("/");
    entries.set(name, { name, kind: parts.length ? "folder" : "file" });
  }
  return (
    <>
      {listing.data?.truncated && (
        <p role="status" className="text-sm text-muted-foreground">
          Showing the first 1,000 files.
        </p>
      )}
      <BrowserLayout
        root={checkout === "main" ? "Main checkout" : `task/${checkout}`}
        folder={folder}
        items={listing.data ? [...entries.values()] : undefined}
        selected={path.split("/").at(-1)}
        onFolder={(f) => {
          setFolder(f);
          select("");
        }}
        onFile={(entry) => select(prefix + entry.name)}
        onBack={() => select("")}
        loading={listing.isPending}
        error={listing.error}
        retry={() => void listing.refetch()}
        preview={
          <FilePreview
            path={path}
            text={file.data?.text}
            loading={!!path && file.isPending}
            error={file.error}
            url={download?.path === path ? download.url : undefined}
          />
        }
      />
    </>
  );
}
