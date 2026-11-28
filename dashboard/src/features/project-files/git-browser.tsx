import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { BrowserLayout, FilePreview, readTextPreview } from "./browser-layout";

type Repository = { id: string; repository: string; host: string };
type Entry = { name: string; kind: string; size?: number };
type Directory = { commit: string; items: Entry[]; more: boolean };

export function GitBrowser({ project }: { project: string }) {
  const endpoint = `/projects/${encodeURIComponent(project)}/repositories`;
  const queryKey = ["project", project, "repositories"];
  const cache = useQueryClient();
  const [manage, setManage] = useState(false);
  const [link, setLink] = useState("");
  const [repository, setRepository] = useState("");
  const repositories = useQuery({
    ...privateContentOptions,
    queryKey,
    queryFn: ({ signal }) =>
      request<{ items: Repository[] }>(endpoint, undefined, signal),
  });
  const connections = useQuery({
    ...privateContentOptions,
    queryKey: ["project-repository-connections"],
    queryFn: ({ signal }) =>
      request<{ items: Repository[] }>("/forge-connections", undefined, signal),
    enabled: manage,
    retry: false,
  });
  const update = useMutation({
    mutationFn: (input: { connection_id: string; enabled: boolean }) =>
      request(endpoint, input),
    onSuccess: async () => {
      setLink("");
      await cache.invalidateQueries({ queryKey });
    },
  });
  const items = repositories.data?.items ?? [];
  const active = items.find((item) => item.id === repository) ?? items[0];

  return (
    <div className="file-browser-stack gap-3">
      <div className="flex flex-wrap items-end gap-3">
        {active && (
          <label className="grid min-w-0 flex-1 gap-1 text-sm">
            Repository
            <select
              className="w-full min-w-0 truncate rounded-md border bg-background p-2"
              value={active.id}
              onChange={(event) => setRepository(event.target.value)}
            >
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.repository} ({item.host})
                </option>
              ))}
            </select>
          </label>
        )}
        <Button
          variant="outline"
          aria-label={manage ? "Done linking" : "Manage linked repositories"}
          aria-expanded={manage}
          onClick={() => setManage(!manage)}
        >
          <Link2 aria-hidden="true" />
          <span className="sm:hidden">{manage ? "Done" : "Manage links"}</span>
          <span className="hidden sm:inline">
            {manage ? "Done linking" : "Manage linked repositories"}
          </span>
        </Button>
      </div>
      {manage && (
        <div className="space-y-3 rounded-lg border p-4">
          <p className="text-sm text-muted-foreground">
            Platform operators can link connections for project members to
            browse.
          </p>
          {connections.error && <ErrorNotice error={connections.error} />}
          {update.error && <ErrorNotice error={update.error} />}
          {connections.data && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid min-w-0 flex-1 gap-1 text-sm max-sm:basis-full">
                Repository connection
                <select
                  className="w-full min-w-0 truncate rounded-md border bg-background p-2"
                  value={link}
                  onChange={(event) => setLink(event.target.value)}
                >
                  <option value="">Choose a connection</option>
                  {connections.data.items
                    .filter(
                      (item) =>
                        !items.some((existing) => existing.id === item.id),
                    )
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.repository} ({item.host})
                      </option>
                    ))}
                </select>
              </label>
              <Button
                disabled={!link || update.isPending}
                onClick={() =>
                  update.mutate({ connection_id: link, enabled: true })
                }
              >
                Link repository
              </Button>
              {active && (
                <Button
                  variant="outline"
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate({ connection_id: active.id, enabled: false })
                  }
                >
                  Unlink selected repository
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {repositories.isPending && (
        <p role="status" className="text-sm">
          Loading repositories…
        </p>
      )}
      {repositories.error && <ErrorNotice error={repositories.error} />}
      {repositories.isSuccess && !active && (
        <p className="text-sm text-muted-foreground">
          No Git repositories are linked to this project.
        </p>
      )}
      {active && (
        <RepositoryTree
          key={active.id}
          endpoint={`${endpoint}/${encodeURIComponent(active.id)}`}
          repository={active.repository}
        />
      )}
    </div>
  );
}

function RepositoryTree({
  endpoint,
  repository,
}: {
  endpoint: string;
  repository: string;
}) {
  const [branch, setBranch] = useState("");
  const [branchInput, setBranchInput] = useState("");
  const [folder, setFolder] = useState("");
  const [commit, setCommit] = useState("");
  const [page, setPage] = useState(1);
  const [file, setFile] = useState("");
  const query = new URLSearchParams({
    branch,
    folder,
    commit,
    page: String(page),
  });
  const tree = useQuery({
    ...privateContentOptions,
    queryKey: [endpoint, "tree", query.toString()],
    queryFn: ({ signal }) =>
      request<Directory>(`${endpoint}/tree?${query}`, undefined, signal),
    retry: false,
  });
  const fileQuery = new URLSearchParams(query);
  fileQuery.set("commit", tree.data?.commit ?? "");
  fileQuery.set("name", file);
  const fileURL = `/ui-api${endpoint}/file?${fileQuery}`;
  const preview = useQuery({
    ...privateContentOptions,
    queryKey: [fileURL],
    enabled: !!file && !!tree.data,
    retry: false,
    queryFn: ({ signal }) => readTextPreview(fileURL, signal),
  });
  function navigate(nextFolder: string, nextPage = 1) {
    setCommit(tree.data?.commit ?? commit);
    setFolder(nextFolder);
    setPage(nextPage);
    setFile("");
  }

  return (
    <div className="file-browser-stack gap-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const nextBranch = branchInput.trim();
          if (nextBranch === branch && !folder && !commit && page === 1)
            void tree.refetch();
          setBranch(nextBranch);
          setFolder("");
          setCommit("");
          setPage(1);
          setFile("");
        }}
      >
        <label className="grid min-w-0 flex-1 gap-1 text-sm">
          Branch
          <Input
            value={branchInput}
            maxLength={255}
            placeholder="Default branch"
            onChange={(event) => setBranchInput(event.target.value)}
          />
        </label>
        <Button type="submit" variant="outline">
          <GitBranch className="size-4" /> Browse branch
        </Button>
        {(tree.data || commit) && (
          <p className="px-1 text-xs text-muted-foreground max-sm:basis-full sm:pb-2">
            Commit{" "}
            <code title={tree.data?.commit ?? commit}>
              {(tree.data?.commit ?? commit).slice(0, 12)}
            </code>
          </p>
        )}
      </form>
      <BrowserLayout
        root={repository}
        folder={folder}
        items={tree.data?.items}
        selected={file}
        onFolder={navigate}
        onFile={(entry) => setFile(entry.name)}
        onBack={() => setFile("")}
        loading={tree.isPending}
        error={tree.error}
        retry={() => void tree.refetch()}
        previous={page > 1 ? () => navigate(folder, page - 1) : undefined}
        next={tree.data?.more ? () => navigate(folder, page + 1) : undefined}
        preview={
          <FilePreview
            path={
              file && tree.data
                ? [folder, file].filter(Boolean).join("/")
                : undefined
            }
            metadata={
              tree.data ? `Commit ${tree.data.commit.slice(0, 12)}` : undefined
            }
            url={preview.isSuccess ? fileURL : undefined}
            text={preview.data}
            loading={preview.isFetching}
            error={preview.error}
          />
        }
      />
    </div>
  );
}
