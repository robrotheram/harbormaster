import {
  useState,
  useContext,
  useEffect,
  useId,
  useRef,
  useLayoutEffect,
  lazy,
  Suspense,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronRight,
  ChevronsLeftRight,
  GitBranch,
  GitCommitHorizontal,
  History,
  GitGraph,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CommitGraph, useCommitHistory, type Commit } from "./commit-graph";
import { ErrorNotice } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { request } from "@/shared/http";
import { CheckoutFiles, type Checkout } from "./checkout-browser";
import { CompactExplorerAction, ExplorerSources } from "./explorer-frame";
import { FileEditor, useFileTabs } from "./file-tabs";
import { PathBrowser } from "./path-tree";

const FileCode = lazy(async () => ({
  default: (await import("@/features/work/file-code")).FileCode,
}));

type View = {
  checked_at?: string;
  remote_head?: string;
  commits?: Commit[];
  more?: boolean;
  paths?: string[];
  patch?: string;
  truncated?: boolean;
  remote?: string;
  tracking?: string;
  ahead?: number;
  behind?: number;
};
function endpoint(project: string, checkout: string) {
  return `/projects/${encodeURIComponent(project)}/checkouts/${encodeURIComponent(checkout)}/repository`;
}
function useView(
  project: string,
  checkout: string,
  repository: string,
  query: { offset?: number; commit?: string; path?: string },
  enabled = true,
) {
  const url = endpoint(project, checkout);
  return useQuery({
    ...privateContentOptions,
    queryKey: [url, repository, query],
    queryFn: ({ signal }) =>
      request<View>(url, { repository, ...query }, signal),
    enabled,
    retry: false,
  });
}

function ExplorerSection({
  label,
  icon,
  count,
  open,
  onToggle,
  action,
  children,
}: {
  label: string;
  icon: ReactNode;
  count?: number;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  const contentId = useId();
  return (
    <div className="explorer-section">
      <div className="explorer-section-header">
        <button
          type="button"
          className="explorer-disclosure"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={onToggle}
        >
          <ChevronRight className="section-chevron" aria-hidden="true" />
          {icon}
          {label}
          {count !== undefined && (
            <span className="section-count">{count}</span>
          )}
        </button>
        {action}
      </div>
      <div id={contentId} className="explorer-section-body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}

export function RepositoryExplorer({
  sections,
  toggleSection,
  project,
  repository,
  checkout,
  checkouts,
  onCheckout,
  nested,
  projectName,
  initialPath,
  uploadsOnly,
}: {
  project: string;
  repository: string;
  checkout: Checkout;
  checkouts: Checkout[];
  onCheckout: (id: string) => void;
  nested: boolean;
  projectName: string;
  initialPath: string;
  sections: { worktrees: boolean; commits: boolean };
  toggleSection: (section: "worktrees" | "commits") => void;
  uploadsOnly: boolean;
}) {
  const { setNavOpen } = useContext(ExplorerSources)!;
  const tabs = useFileTabs(
    JSON.stringify(["checkout", checkout.id, repository]),
  );
  const revealed = initialPath;
  const opened = useRef(false);
  useEffect(() => {
    if (revealed && !opened.current) {
      opened.current = true;
      tabs.open({
        id: revealed,
        path:
          nested && revealed.slice(1).startsWith(repository + "/")
            ? revealed.slice(repository.length + 2)
            : revealed.slice(1),
        detail: "Upload",
      });
    }
  }, [tabs, revealed, repository, nested]);
  const [graph, setGraph] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [commit, setCommit] = useState<Commit>();
  const [lastCommit, setLastCommit] = useState<string>();
  const history = useCommitHistory(
    endpoint(project, checkout.id),
    repository,
    !uploadsOnly,
  );
  const pages = history.data?.pages;
  const page = pages?.[pageIndex];
  const stream = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = stream.current;
    const row = list?.querySelector<HTMLElement>("[aria-current]");
    if (!list || !row) return;
    const sidebar = list.closest(".explorer-scroll");
    const historyPanel = list.closest(".explorer-history");
    function revealSelection() {
      for (const panel of [list, historyPanel, sidebar]) {
        if (!(panel instanceof HTMLElement) || !panel.clientHeight) continue;
        const bounds = panel.getBoundingClientRect();
        const selected = row!.getBoundingClientRect();
        if (selected.top < bounds.top)
          panel.scrollTop -= Math.ceil(bounds.top - selected.top);
        else if (selected.bottom > bounds.bottom)
          panel.scrollTop += Math.ceil(selected.bottom - bounds.bottom);
      }
    }
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    for (const element of [
      sidebar?.querySelector(".explorer-roots"),
      historyPanel,
      list,
    ]) {
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [commit, page]);
  function selectCommit(item: Commit) {
    setPageIndex(
      Math.max(
        0,
        pages?.findIndex((p) => p.commits?.some((c) => c.id === item.id)) ?? 0,
      ),
    );
    setLastCommit(item.id);
    setCommit(item);
  }
  function openGraph() {
    tabs.deactivate();
    setCommit(undefined);
    setGraph(true);
  }
  async function olderPage() {
    if (pages?.[pageIndex + 1]) setPageIndex(pageIndex + 1);
    else {
      const result = await history.fetchNextPage();
      if (result.data?.pages[pageIndex + 1]) setPageIndex(pageIndex + 1);
    }
  }
  const graphAction = (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="Commit graph"
      title="Commit graph"
      aria-pressed={graph && !commit}
      onClick={openGraph}
    >
      <GitGraph aria-hidden="true" />
    </Button>
  );
  const navigation = (
    <div aria-label="Repository navigation" className="explorer-history">
      <ExplorerSection
        label="Worktrees"
        icon={<GitBranch aria-hidden="true" />}
        count={checkouts.length}
        open={sections.worktrees}
        onToggle={() => toggleSection("worktrees")}
      >
        <div className="explorer-worktrees">
          {checkouts.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={
                item.id === checkout.id && !commit && !graph
                  ? "location"
                  : undefined
              }
              className="worktree-row"
              onClick={() => {
                setGraph(false);
                onCheckout(item.id);
                setCommit(undefined);
              }}
            >
              <span className="worktree-node" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </button>
          ))}
        </div>
      </ExplorerSection>
      <ExplorerSection
        label="Commits"
        icon={<History aria-hidden="true" />}
        open={sections.commits}
        onToggle={() => toggleSection("commits")}
        action={graphAction}
      >
        {history.isPending && <p role="status">Loading history…</p>}
        {history.error && (
          <ErrorNotice
            error={history.error}
            onRetry={() =>
              void (history.isFetchNextPageError
                ? olderPage()
                : history.refetch())
            }
          />
        )}
        <div ref={stream} className="commit-stream">
          {page?.commits?.map((item) => (
            <button
              type="button"
              key={item.id}
              aria-current={commit?.id === item.id ? "location" : undefined}
              className="commit-row"
              onClick={() => selectCommit(item)}
            >
              <span aria-hidden="true" className="commit-node" />
              <span className="truncate" title={item.subject}>
                {item.subject}
              </span>
              <span className="commit-byline">
                <code>{item.id.slice(0, 8)}</code>
                <span className="truncate">{item.author}</span>
              </span>
            </button>
          ))}
        </div>
        {history.isSuccess && !page?.commits?.length && (
          <p className="explorer-note">No commits in this history.</p>
        )}
        {page?.truncated && (
          <p className="text-xs">The history response was truncated.</p>
        )}
        <div className="flex gap-1">
          {pageIndex > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setPageIndex(pageIndex - 1)}
            >
              Newer
            </Button>
          )}
          {page?.more && (
            <Button
              size="sm"
              variant="ghost"
              disabled={history.isFetchingNextPage}
              onClick={olderPage}
            >
              Older
            </Button>
          )}
        </div>
      </ExplorerSection>
    </div>
  );
  return (
    <CompactExplorerAction.Provider value={graphAction}>
      {commit ? (
        <CommitFiles
          key={commit.id}
          project={project}
          checkout={checkout.id}
          repository={repository}
          commit={commit}
          returnLabel={graph ? "Back to graph" : "Back to files"}
          onReturn={() => {
            setCommit(undefined);
            if (!graph) {
              tabs.deactivate();
              setNavOpen(true);
            }
          }}
          navigation={navigation}
        />
      ) : (
        <CheckoutFiles
          key={checkout.id}
          tabs={tabs}
          onSelectFile={() => setGraph(false)}
          graph={
            graph ? (
              <CommitGraph
                repository={repository}
                label={checkout.label}
                history={history}
                selected={lastCommit}
                onSelect={selectCommit}
              />
            ) : undefined
          }
          closeGraph={() => setGraph(false)}
          project={project}
          checkout={checkout.id}
          repository={repository}
          nested={nested}
          label={checkout.label}
          projectName={projectName}
          uploadsOnly={uploadsOnly}
          latestCommit={pages?.[0]?.commits?.[0]}
          onLatestCommit={() => {
            const latest = pages?.[0]?.commits?.[0];
            if (latest) selectCommit(latest);
          }}
          navigation={uploadsOnly ? undefined : navigation}
        />
      )}
    </CompactExplorerAction.Provider>
  );
}

function CommitFiles({
  project,
  checkout,
  repository,
  commit,
  navigation,
  returnLabel,
  onReturn,
}: {
  project: string;
  checkout: string;
  repository: string;
  commit: Commit;
  navigation: ReactNode;
  returnLabel: string;
  onReturn: () => void;
}) {
  const tabs = useFileTabs(
    JSON.stringify(["commit", checkout, repository, commit.id]),
  );
  const [previewOpen, setPreviewOpen] = useState(true);
  const files = useView(project, checkout, repository, { commit: commit.id });
  const first = files.data?.paths?.[0];
  const initialized = useRef(false);
  useEffect(() => {
    if (!initialized.current && first) {
      initialized.current = true;
      if (!tabs.files.length) tabs.open({ id: first, path: first });
    }
  }, [first, tabs]);
  const returnButton = (
    <Button variant="outline" size="sm" onClick={onReturn}>
      <ArrowLeft />
      {returnLabel}
    </Button>
  );
  return (
    <PathBrowser
      heading={`Changed files · ${commit.id.slice(0, 8)}`}
      paths={files.data?.paths}
      selected={tabs.active}
      previewOpen={previewOpen}
      backLabel="Changed files"
      navigation={
        <>
          {!previewOpen && <div className="p-2 md:hidden">{returnButton}</div>}
          {navigation}
        </>
      }
      onFile={(value) => {
        tabs.open({ id: value, path: value });
        setPreviewOpen(true);
      }}
      onBack={() => setPreviewOpen(false)}
      loading={files.isPending}
      error={files.error}
      retry={() => void files.refetch()}
      preview={
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
          <header className="commit-header flex-wrap">
            <span className="commit-header-icon">
              <GitCommitHorizontal />
            </span>
            <div className="min-w-0">
              <h2>{commit.subject}</h2>
              <p>
                <code>{commit.id.slice(0, 8)}</code>
                {commit.author}
                <time dateTime={commit.date}>{commit.date.slice(0, 10)}</time>
              </p>
            </div>
            <div className="ml-auto">{returnButton}</div>
          </header>
          <FileEditor
            tabs={tabs}
            compactSingleFile
            render={(file, toolbarHost) => (
              <CommitPatch
                project={project}
                checkout={checkout}
                repository={repository}
                commit={commit.id}
                toolbarHost={toolbarHost}
                path={file.path}
              />
            )}
            fallback={
              <p className="m-auto p-4 text-sm text-muted-foreground">
                {files.isPending
                  ? "Loading changed files…"
                  : files.error
                    ? "Changed files could not be loaded."
                    : first
                      ? "Select a changed file to view its diff."
                      : "This commit has no changed files."}
              </p>
            }
          />
        </div>
      }
    />
  );
}

function CommitPatch({
  project,
  checkout,
  repository,
  commit,
  path,
  toolbarHost,
}: {
  project: string;
  checkout: string;
  repository: string;
  commit: string;
  path: string;
  toolbarHost: HTMLElement | null;
}) {
  const patch = useView(project, checkout, repository, { commit, path });
  const heading = !toolbarHost && (
    <h3 className="diff-path" title={path}>
      <ChevronsLeftRight />
      <span className="truncate">{path}</span>
    </h3>
  );
  return (
    <>
      {!patch.data && heading}
      {patch.error && (
        <ErrorNotice error={patch.error} onRetry={() => void patch.refetch()} />
      )}
      {patch.isPending && <p role="status">Loading changes…</p>}
      {patch.data && (
        <>
          {patch.data.truncated && <p>Showing the beginning of this diff.</p>}
          <Suspense fallback={<p>Loading diff…</p>}>
            <FileCode
              path={path}
              content={patch.data.patch || "No textual changes."}
              patch
              lineFeedback={false}
              toolbarHeading={heading}
              toolbarHost={toolbarHost}
            />
          </Suspense>
        </>
      )}
    </>
  );
}

export function RepositoryRemoteSettings({
  project,
  repository,
  onSaved,
}: {
  project: string;
  repository: string;
  onSaved: () => void;
}) {
  const [edit, setEdit] = useState<string>();
  const settings = useView(project, "main", repository, {});
  const [branch, setBranch] = useState("");
  const compare = useMutation({
    mutationFn: () =>
      request<View>(endpoint(project, "main"), {
        repository,
        compare: true,
        branch: branch.trim(),
      }),
  });
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      request(endpoint(project, "main"), { repository, remote: edit?.trim() }),
    onSuccess: async () => {
      await cache.invalidateQueries({
        queryKey: [endpoint(project, "main"), repository],
      });
      setEdit(undefined);
      onSaved();
    },
  });
  return (
    <>
      {settings.error && (
        <ErrorNotice
          error={settings.error}
          onRetry={() => void settings.refetch()}
        />
      )}
      {settings.isPending && <p>Loading settings…</p>}
      {settings.data && (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label className="grid gap-1 text-sm">
            Origin URL
            <Input
              type="url"
              pattern="https://.+"
              placeholder="https://github.com/team/repo.git"
              value={edit ?? settings.data.remote ?? ""}
              onChange={(e) => {
                setEdit(e.target.value);
                compare.reset();
              }}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            {settings.data.tracking
              ? `Compared with locally fetched ${settings.data.tracking}: ${settings.data.ahead ?? 0} ahead, ${settings.data.behind ?? 0} behind.`
              : "No upstream tracking branch is available. Fetch and configure the upstream in the project terminal to compare commits."}
          </p>
          {settings.data.remote && (
            <section className="grid gap-2 border-t pt-3">
              <label className="grid gap-1 text-sm">
                Compare with remote branch
                <Input
                  value={branch}
                  placeholder="Default branch"
                  onChange={(e) => {
                    setBranch(e.target.value);
                    compare.reset();
                  }}
                />
              </label>
              <Button
                type="button"
                variant="outline"
                disabled={compare.isPending || edit !== undefined}
                onClick={() => compare.mutate()}
              >
                {compare.isPending ? "Checking…" : "Check remote"}
              </Button>
              {compare.error && <ErrorNotice error={compare.error} />}
              {compare.data?.checked_at && (
                <p role="status" className="text-sm">
                  Main checkout is {compare.data.ahead ?? 0} ahead and{" "}
                  {compare.data.behind ?? 0} behind{" "}
                  {compare.data.remote_head?.slice(0, 12)}. Checked{" "}
                  {new Date(compare.data.checked_at).toLocaleString()}.
                </p>
              )}
            </section>
          )}
          {save.error && <ErrorNotice error={save.error} />}
          <Button disabled={save.isPending || edit === undefined}>
            {save.isPending ? "Saving…" : "Save remote"}
          </Button>
        </form>
      )}
    </>
  );
}
