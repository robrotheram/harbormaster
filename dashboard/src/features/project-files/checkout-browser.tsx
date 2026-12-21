import { EditCheckout } from "./edit-checkout";
import { FileEditor, type useFileTabs } from "./file-tabs";
import { PathBrowser } from "./path-tree";
import { useContext, useEffect, useMemo, type ReactNode } from "react";
import {
  ArrowUpRight,
  BookMarked,
  FileText,
  GitBranch,
  GitCommitHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useQuery } from "@tanstack/react-query";
import { boardOptions } from "@/features/delivery/board-api";
import { workOptions } from "@/features/work/api";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { ProjectUploads, UploadedPreview, uploadKey } from "./project-uploads";
import { decodeBase64File } from "@/shared/file-content";
import { FilePreview } from "./browser-layout";
import { ServiceCheckouts } from "./service-checkouts";

export type Checkout = { id: string; label: string };

export function useCheckouts(project: string, enabled: boolean) {
  const work = useQuery({ ...workOptions(project), enabled });
  const board = useQuery({ ...boardOptions(project), enabled });
  const checkouts: Checkout[] = enabled
    ? [{ id: "main", label: "Main checkout" }]
    : [];
  for (const item of work.data ?? []) {
    if (enabled && item.file_space === "worktree") {
      checkouts.push({
        id: item.id,
        label:
          board.data?.items.find((card) => card.id === item.id)?.title ||
          item.id,
      });
    }
  }
  return { checkouts, error: work.error, retry: () => void work.refetch() };
}

export function CheckoutFiles({
  project,
  checkout,
  label,
  navigation,
  projectName,
  graph,
  closeGraph,
  tabs,
  onSelectFile,
  latestCommit,
  onLatestCommit,
  serviceNames,
  repository = "",
  nested = false,
  uploadsOnly = false,
}: {
  project: string;
  checkout: string;
  label: string;
  navigation: ReactNode;
  projectName: string;
  tabs: ReturnType<typeof useFileTabs>;
  onSelectFile: () => void;
  graph?: ReactNode;
  closeGraph: () => void;
  latestCommit?: { id: string; subject: string };
  onLatestCommit: () => void;
  repository?: string;
  serviceNames: string[];
  nested?: boolean;
  uploadsOnly?: boolean;
}) {
  const uploads = useContext(ProjectUploads)!;
  const treeUploads = checkout === "main" ? uploads.items : undefined;
  const path = tabs.active;
  const uploaded = treeUploads?.find((file) => uploadKey(file.entry) === path);
  const repoPrefix = nested ? repository + "/" : "";
  const endpoint = checkoutEndpoint(project, checkout);
  const key = ["project", project, "checkout", checkout];
  const listing = useQuery({
    ...privateContentOptions,
    enabled: !uploadsOnly,
    queryKey: [...key, "listing", repository],
    queryFn: ({ signal }) =>
      request<{ paths: string[]; truncated?: boolean }>(
        repository ? endpoint.replace(/files$/, "repository") : endpoint,
        repository ? { repository, files: true } : undefined,
        signal,
      ),
  });
  const selectedPath = uploaded?.path ?? path;
  const checkoutPaths = useMemo(
    () => new Set(listing.data?.paths),
    [listing.data],
  );
  const overviewPaths = useMemo(
    () => [
      ...new Set([
        ...checkoutPaths,
        ...(treeUploads ?? []).map((item) => item.path),
      ]),
    ],
    [checkoutPaths, treeUploads],
  );
  function select(id: string, inSecondPane = false) {
    const upload = treeUploads?.find((item) => uploadKey(item.entry) === id);
    tabs.open(
      {
        id,
        path: upload?.path ?? id,
        detail: upload ? "Upload" : label,
      },
      inSecondPane,
    );
    onSelectFile();
  }
  useEffect(() => {
    if (path && checkout === "main") {
      const fullPath = path.startsWith("\0")
        ? path.slice(1)
        : repoPrefix + path;
      uploads.selectFolder(fullPath.split("/").slice(0, -1).join("/"));
    }
  }, [path, checkout, repoPrefix, uploads.selectFolder]);
  function openFile(name: string) {
    const item = treeUploads?.find((item) => item.path === name);
    select(checkoutPaths.has(name) || !item ? name : uploadKey(item.entry));
  }
  function renderFile(path: string) {
    const uploaded = treeUploads?.find(
      (item) => uploadKey(item.entry) === path,
    );
    if (path.startsWith("\0") && !uploaded)
      return (
        <p role="status" className="p-3 text-sm">
          {uploads.loading ? "Loading upload…" : "This upload is unavailable."}
        </p>
      );
    const selectedPath = uploaded?.path ?? path;
    const copies =
      treeUploads?.filter((item) => item.path === selectedPath) ?? [];
    const hasCheckout = checkoutPaths.has(selectedPath);
    const sourcePicker =
      copies.length + Number(hasCheckout) > 1 ? (
        <label className="flex min-w-0 items-center gap-2 border-b px-4 py-1.5 text-xs whitespace-nowrap">
          File source
          <NativeSelect
            size="sm"
            wrapperClassName="w-auto"
            className="truncate text-xs"
            value={path}
            onChange={(e) => select(e.target.value, path === tabs.beside)}
          >
            {hasCheckout && <option value={selectedPath}>Checkout</option>}
            {copies.map((item) => (
              <option key={item.entry.path} value={uploadKey(item.entry)}>
                {copies.length === 1
                  ? "Project upload"
                  : "Upload · " + item.entry.path}
              </option>
            ))}
          </NativeSelect>
        </label>
      ) : undefined;
    return uploaded ? (
      <UploadedPreview
        sourcePicker={sourcePicker}
        project={project}
        entry={uploaded.entry}
        onVersion={uploads.newVersion}
      />
    ) : (
      <CheckoutPreview
        project={project}
        checkout={checkout}
        path={path}
        repoPath={repoPrefix + path}
        sourcePicker={sourcePicker}
      />
    );
  }
  return (
    <PathBrowser
      previewUploadFolder={
        checkout === "main" && !graph
          ? (uploaded?.entry.path ?? repoPrefix + path)
              .split("/")
              .slice(0, -1)
              .join("/")
          : undefined
      }
      heading={checkout === "main" ? undefined : label}
      uploads={treeUploads}
      uploadPrefix={checkout === "main" ? repoPrefix : undefined}
      onFolder={uploads.selectFolder}
      paths={listing.data?.paths}
      selected={selectedPath}
      previewOpen={!!graph || !!path}
      onFile={openFile}
      navigation={navigation}
      onBack={() => {
        tabs.deactivate();
        closeGraph();
      }}
      loading={
        (!uploadsOnly && listing.isPending) ||
        (checkout === "main" && uploads.loading)
      }
      error={listing.error || (checkout === "main" && uploads.error)}
      retry={() => {
        if (!uploadsOnly) void listing.refetch();
        if (checkout === "main") uploads.retry();
      }}
      preview={
        <FileEditor
          tabs={tabs}
          onSelect={(file) => select(file.id)}
          render={(file) => renderFile(file.id)}
          fallback={
            graph ?? (
              <section
                className="checkout-overview"
                aria-label="Repository overview"
              >
                <div className="checkout-cover">
                  <div className="checkout-identity">
                    <span className="checkout-emblem" aria-hidden="true">
                      <BookMarked />
                    </span>
                    <h2>{repository || projectName}</h2>
                    <p>
                      <GitBranch />
                      {uploadsOnly ? "Project uploads" : label}
                      {listing.data || uploadsOnly || treeUploads?.length ? (
                        <span className="file-total">
                          {overviewPaths.length.toLocaleString()}
                          {listing.data?.truncated && "+"}{" "}
                          {overviewPaths.length === 1 ? "file" : "files"}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <div className="overview-body">
                    {(!uploadsOnly && listing.isPending) ||
                    (checkout === "main" && uploads.loading) ? (
                      <p role="status">Reading files…</p>
                    ) : listing.isError ? (
                      <p>
                        The file list could not be loaded. Retry in the
                        Explorer.
                      </p>
                    ) : overviewPaths.length ? (
                      <>
                        <h3 className="sr-only">Open a file</h3>
                        {overviewPaths.slice(0, 4).map((item) => (
                          <Button
                            variant="ghost"
                            key={item}
                            className="overview-link"
                            onClick={() => openFile(item)}
                          >
                            <FileText />
                            <span className="truncate" title={item}>
                              {item}
                            </span>
                            <ArrowUpRight />
                          </Button>
                        ))}
                      </>
                    ) : (
                      <h3>
                        {uploadsOnly
                          ? "No project files yet"
                          : "This checkout is empty"}
                      </h3>
                    )}
                    {!uploadsOnly && checkout === "main" && (
                      <ServiceCheckouts
                        project={project}
                        names={serviceNames}
                      />
                    )}
                    {latestCommit && (
                      <div className="overview-revision">
                        <h3>Latest commit</h3>
                        <Button
                          variant="ghost"
                          className="overview-link"
                          onClick={onLatestCommit}
                        >
                          <GitCommitHorizontal />
                          <span className="truncate">
                            {latestCommit.subject}
                          </span>
                          <code>{latestCommit.id.slice(0, 8)}</code>
                          <ArrowUpRight />
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </section>
            )
          }
        />
      }
    />
  );
}

function CheckoutPreview({
  project,
  checkout,
  path,
  repoPath,
  sourcePicker,
}: {
  project: string;
  checkout: string;
  path: string;
  repoPath: string;
  sourcePicker?: ReactNode;
}) {
  const file = useCheckoutFile(project, checkout, repoPath);
  return (
    <FilePreview
      path={path}
      file={file.data}
      action={
        checkout !== "main" &&
        file.data?.text != null && (
          <EditCheckout
            key={repoPath}
            project={project}
            checkout={checkout}
            path={repoPath}
            file={{ text: file.data.text, blob: file.data.blob }}
          />
        )
      }
      sourcePicker={sourcePicker}
      loading={file.isPending}
      error={file.error}
    />
  );
}

function checkoutEndpoint(project: string, checkout: string) {
  return `/projects/${encodeURIComponent(project)}/checkouts/${encodeURIComponent(checkout)}/files`;
}

export function useCheckoutFile(
  project: string,
  checkout: string,
  path: string,
) {
  return useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "checkout", checkout, path],
    enabled: !!path,
    queryFn: async ({ signal }) => {
      const result = await request<{ content?: string }>(
        checkoutEndpoint(project, checkout),
        { path },
        signal,
      );
      return decodeBase64File(result.content ?? "");
    },
  });
}
