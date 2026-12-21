import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Tabs } from "radix-ui";
import { RepositoryRemoteSettings } from "./repository-explorer";
import { CheckoutComparison } from "./checkout-comparison";
import type { Checkout } from "./checkout-browser";
import { GitBranch } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { FileEditor, useFileTabs, type OpenFile } from "./file-tabs";
import { BrowserLayout, FilePreview, readFilePreview } from "./browser-layout";

type Repository = { id: string; repository: string; host: string };
type Entry = { name: string; kind: string; size?: number };
type Directory = { commit: string; items: Entry[]; more: boolean };

export function repositoryOptions(project: string) {
  const endpoint = repositoryEndpoint(project);
  return {
    ...privateContentOptions,
    queryKey: ["project", project, "repositories"],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      request<{ items: Repository[] }>(endpoint, undefined, signal),
  };
}

function repositoryEndpoint(project: string) {
  return `/projects/${encodeURIComponent(project)}/repositories`;
}

export function ProjectRepositorySettings({
  project,
  children,
  localNames,
  current,
}: {
  project: string;
  children: ReactNode;
  localNames: string[];
  current?: string;
}) {
  const cache = useQueryClient();
  const [manage, setManage] = useState(false);
  const [section, setSection] = useState("remote");
  const [repository, setRepository] = useState("");
  const [link, setLink] = useState("");
  const repositories = useQuery(repositoryOptions(project));
  const connections = useQuery({
    ...privateContentOptions,
    queryKey: ["project-repository-connections"],
    queryFn: ({ signal }) =>
      request<{ items: Repository[] }>("/forge-connections", undefined, signal),
    enabled: manage && section === "links",
    retry: false,
  });
  const update = useMutation({
    mutationFn: (input: { connection_id: string; enabled: boolean }) =>
      request(repositoryEndpoint(project), input),
    onSuccess: async () => {
      setLink("");
      await cache.invalidateQueries({
        queryKey: repositoryOptions(project).queryKey,
      });
    },
  });
  const items = repositories.data?.items ?? [];
  return (
    <Dialog
      open={manage}
      onOpenChange={(open) => {
        setManage(open);
        if (open) {
          setSection(current === undefined ? "links" : "remote");
          setRepository(current ?? localNames[0] ?? "");
        }
        setLink("");
        update.reset();
      }}
    >
      {children}
      <DialogContent className="max-h-[90dvh] overflow-auto">
        <DialogTitle>Repository settings</DialogTitle>
        <DialogDescription className="sr-only">
          Configure Git remotes and linked repositories for this project.
        </DialogDescription>
        <Tabs.Root value={section} onValueChange={setSection}>
          <Tabs.List
            aria-label="Repository settings sections"
            className="settings-tabs mb-4"
          >
            {localNames.length > 0 && (
              <Tabs.Trigger value="remote">Git remote</Tabs.Trigger>
            )}
            <Tabs.Trigger value="links">Linked repositories</Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content value="remote" className="grid gap-3">
            {localNames.length > 1 ? (
              <label className="grid min-w-0 gap-1 text-sm">
                Repository
                <NativeSelect
                  className="truncate"
                  value={repository}
                  onChange={(e) => setRepository(e.target.value)}
                >
                  {localNames.map((name) => (
                    <option key={name} value={name}>
                      {name || "Project repository"}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            ) : (
              <p className="text-sm font-medium">
                {repository || "Project repository"}
              </p>
            )}
            <RepositoryRemoteSettings
              key={repository}
              project={project}
              repository={repository}
              onSaved={() => setManage(false)}
            />
          </Tabs.Content>
          <Tabs.Content value="links" className="grid gap-3">
            {repositories.error && <ErrorNotice error={repositories.error} />}
            {repositories.isSuccess && items.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No remote repositories are linked to this project.
              </p>
            )}
            {items.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 border-b pb-2 text-sm"
              >
                <span className="min-w-0 wrap-anywhere">
                  {item.repository} ({item.host})
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Unlink ${item.repository}`}
                  disabled={update.isPending || !connections.isSuccess}
                  onClick={() =>
                    update.mutate({ connection_id: item.id, enabled: false })
                  }
                >
                  Unlink
                </Button>
              </div>
            ))}
            {connections.error && <ErrorNotice error={connections.error} />}
            {update.error && <ErrorNotice error={update.error} />}
            {connections.data && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid min-w-0 flex-1 gap-1 text-sm max-sm:basis-full">
                  Repository connection
                  <NativeSelect
                    className="truncate"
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
                  </NativeSelect>
                </label>
                <Button
                  disabled={!link || update.isPending}
                  onClick={() =>
                    update.mutate({ connection_id: link, enabled: true })
                  }
                >
                  Link repository
                </Button>
              </div>
            )}
          </Tabs.Content>
        </Tabs.Root>
      </DialogContent>
    </Dialog>
  );
}

export function RepositoryTree({
  project,
  repository,
  checkouts,
  repositoryNames,
}: {
  project: string;
  repository: Repository;
  checkouts: Checkout[];
  repositoryNames: string[];
}) {
  const endpoint = `${repositoryEndpoint(project)}/${encodeURIComponent(repository.id)}`;
  const [branch, setBranch] = useState("");
  const [branchInput, setBranchInput] = useState("");
  const [folder, setFolder] = useState("");
  const [commit, setCommit] = useState("");
  const [page, setPage] = useState(1);
  const tabs = useFileTabs(JSON.stringify(["remote", repository.id, branch]));
  const active = tabs.files.find((file) => file.id === tabs.active);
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
  function openFile(name: string) {
    if (!tree.data) return;
    const fileQuery = new URLSearchParams(query);
    fileQuery.set("commit", tree.data.commit);
    fileQuery.set("name", name);
    tabs.open({
      id: `/ui-api${endpoint}/file?${fileQuery}`,
      path: [folder, name].filter(Boolean).join("/"),
      revision: tree.data.commit,
      detail: tree.data.commit.slice(0, 8),
    });
  }
  function navigate(nextFolder: string, nextPage = 1) {
    setCommit(tree.data?.commit ?? commit);
    setFolder(nextFolder);
    setPage(nextPage);
    tabs.deactivate();
  }

  return (
    <BrowserLayout
      controls={
        <form
          className="flex flex-wrap items-end gap-2 border-b px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            const nextBranch = branchInput.trim();
            if (nextBranch === branch && !folder && !commit && page === 1)
              void tree.refetch();
            setBranch(nextBranch);
            setFolder("");
            setCommit("");
            setPage(1);
            tabs.deactivate();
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
      }
      root={repository.repository}
      folder={folder}
      items={tree.data?.items}
      selected={
        active && active.path.split("/").slice(0, -1).join("/") === folder
          ? active.path.split("/").at(-1)
          : undefined
      }
      previewOpen={!!active}
      onFolder={navigate}
      onFile={(entry) => openFile(entry.name)}
      onBack={tabs.deactivate}
      loading={tree.isPending}
      error={tree.error}
      retry={() => void tree.refetch()}
      previous={page > 1 ? () => navigate(folder, page - 1) : undefined}
      next={tree.data?.more ? () => navigate(folder, page + 1) : undefined}
      preview={
        <FileEditor
          tabs={tabs}
          render={(file) => (
            <RemoteFile
              project={project}
              repository={repository}
              file={file}
              checkouts={checkouts}
              repositoryNames={repositoryNames}
            />
          )}
          fallback={
            <FilePreview
              emptyTitle={repository.repository}
              emptyHint={
                tree.isSuccess && !tree.data.items.length
                  ? "This folder has no files on the selected branch."
                  : "Select a file to preview or compare with a checkout."
              }
            />
          }
        />
      }
    />
  );
}

function RemoteFile({
  project,
  repository,
  file,
  checkouts,
  repositoryNames,
}: {
  project: string;
  repository: Repository;
  file: OpenFile;
  checkouts: Checkout[];
  repositoryNames: string[];
}) {
  const preview = useQuery({
    ...privateContentOptions,
    queryKey: [file.id],
    retry: false,
    queryFn: ({ signal }) => readFilePreview(file.id, signal),
  });
  return (
    <FilePreview
      path={file.path}
      action={
        typeof preview.data?.text === "string" &&
        checkouts.length > 0 && (
          <CheckoutComparison
            project={project}
            checkouts={checkouts}
            repositoryNames={repositoryNames}
            path={file.path}
            remote={preview.data.text}
            repository={repository.repository}
            commit={file.revision!}
          />
        )
      }
      metadata={`Commit ${file.revision!.slice(0, 12)}`}
      url={preview.isSuccess ? file.id : undefined}
      file={preview.data}
      loading={preview.isPending}
      error={preview.error}
    />
  );
}
