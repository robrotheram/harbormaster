import { Fragment, useState } from "react";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FileText, FolderPlus, Pencil, X } from "lucide-react";
import { InsertPageLink } from "./insert-page-link";
import { pageName, pathError } from "./wiki-tree";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MarkdownEditor } from "@/features/analysis/markdown-editor";
import { DeleteAction } from "@/features/design-room/delete-action";
import { DesignReport } from "@/features/design-room/design-report";
import { InsertDiagram } from "@/features/design-room/document-diagrams";
import { reportDraft, reportMarkdown } from "@/features/analysis/report-model";
import { readFilePreview } from "@/shared/file-content";
import {
  projectFileTreeOptions,
  encodeFile,
  type SavedEntry,
} from "@/features/project-files/api";
import { ErrorNotice, useRequestKey } from "@/shared/components";
import { APIError, request } from "@/shared/http";

function wikiLink(href: string, path: string) {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|[/?#])/i.test(href)) return href;
  try {
    const url = new URL(
      href,
      "https://wiki.invalid/" +
        path.split("/").map(encodeURIComponent).join("/"),
    );
    if (
      url.origin !== "https://wiki.invalid" ||
      !url.pathname.startsWith("/docs/") ||
      !/\.(md|markdown)$/i.test(url.pathname)
    )
      return href;
    return (
      "?" +
      new URLSearchParams({
        view: "report",
        page: decodeURIComponent(url.pathname.slice(1)),
      }) +
      url.hash
    );
  } catch {
    return href;
  }
}

export function WikiPage({
  project,
  route,
  folder,
  folders,
  pages,
  focusFolder,
  entry,
  removed,
}: {
  project: string;
  route: string;
  folder: string;
  folders: string[];
  pages: SavedEntry[];
  focusFolder: (path: string) => void;
  entry?: SavedEntry;
  removed: boolean;
}) {
  const cache = useQueryClient(),
    navigate = useNavigate(),
    key = useRequestKey();
  const params = { projectId: project, section: "design" };
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(
    entry ? null : { base: "", text: "" },
  );
  const [parent, setParent] = useState(folder);
  const [subfolder, setSubfolder] = useState<string | null>(
    route === "new-folder" ? "" : null,
  );
  const destination = subfolder === null ? parent : parent + "/" + subfolder;
  const [linkFolder, setLinkFolder] = useState<string>();
  const [title, setTitle] = useState("");
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const content = useQuery({
    queryKey: ["wiki-file", project, entry?.version],
    enabled: !!entry,
    gcTime: 0,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const { text } = await readFilePreview(
        "/ui-api/projects/" +
          encodeURIComponent(project) +
          "/file-versions/" +
          encodeURIComponent(entry!.version) +
          "/content",
        signal,
      );
      if (text === null)
        throw Error("This file cannot be read as UTF-8 Markdown.");
      return text;
    },
  });
  const dirty =
    !!draft &&
    (entry
      ? draft.text !== content.data
      : !!(draft.text || title || subfolder || parent !== folder));
  useBlocker({
    shouldBlockFn: ({ current, next }) =>
      saving ||
      ((current.pathname !== next.pathname ||
        route !== ("page" in next.search ? next.search.page : undefined)) &&
        dirty &&
        !window.confirm("Discard the unpublished changes to this page?")),
    enableBeforeUnload: dirty || saving,
  });
  const name = entry ? pageName(entry.name) : title.trim();
  const path = entry?.path || destination + "/" + name + ".md";
  const problem = entry ? "" : pathError(destination, name);
  const invalidTitle = !entry && (!name || !!problem);
  const stale = !!entry && !!draft && draft.base !== entry.version;
  const text = draft?.text ?? content.data ?? "";
  const markdown = /^\s*# +/u.test(text)
    ? text
    : reportMarkdown(name || "Untitled page", text);
  async function save() {
    if (!draft || saving || invalidTitle || stale || removed) return;
    setSaving(true);
    setError(undefined);
    try {
      const published = entry ? draft.text : markdown;
      const file = new File([published], name + ".md");
      const payload = {
        path,
        base_version: draft.base,
        content: await encodeFile(file),
      };
      const saved = await request<SavedEntry>(
        "/projects/" + encodeURIComponent(project) + "/files",
        { ...payload, idempotency_key: key(payload) },
      );
      cache.setQueryData(["wiki-file", project, saved.version], published);
      cache.setQueryData<SavedEntry[]>(
        projectFileTreeOptions(project).queryKey,
        (previous) =>
          [
            ...(previous ?? []).filter((f) => f.path !== saved.path),
            saved,
          ].sort((a, b) => a.path.localeCompare(b.path)),
      );
      void cache.invalidateQueries({ queryKey: ["project", project, "files"] });
      setDraft(null);
      setPreview(false);
      if (!entry)
        await navigate({
          to: "/projects/$projectId/$section",
          params,
          search: (prev) => ({
            thread: prev.thread,
            view: "report",
            page: saved.path,
          }),
          replace: true,
          ignoreBlocker: true,
        });
    } catch (e) {
      setError(e);
      if (e instanceof APIError && e.status === 409)
        void cache.invalidateQueries({
          queryKey: ["project", project, "files"],
        });
    } finally {
      setSaving(false);
    }
  }
  async function deletePage() {
    if (!entry) return;
    setSaving(true);
    try {
      await request(
        "/projects/" + encodeURIComponent(project) + "/files/delete",
        { path: entry.path, base_version: entry.version },
      );
      await navigate({
        to: "/projects/$projectId/$section",
        params,
        search: (prev) => ({ thread: prev.thread, view: "report" }),
        replace: true,
        ignoreBlocker: true,
      });
      cache.setQueryData<SavedEntry[]>(
        projectFileTreeOptions(project).queryKey,
        (entries) =>
          entries?.filter(
            (file) =>
              file.path !== entry.path || file.version !== entry.version,
          ),
      );
    } finally {
      void cache.invalidateQueries({ queryKey: ["project", project, "files"] });
      setSaving(false);
    }
  }
  const editorActions = (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={saving}
        onClick={() => setPreview(!preview)}
      >
        {preview ? "Write" : "Preview"}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={saving}
        onClick={() => {
          if (!entry)
            void navigate({
              to: "/projects/$projectId/$section",
              params,
              search: (prev) => ({ thread: prev.thread, view: "report" }),
              ignoreBlocker: true,
            });
          else {
            setDraft(null);
            setPreview(false);
            setError(undefined);
          }
        }}
      >
        Cancel
      </Button>
      <Button
        size="sm"
        disabled={
          !draft ||
          saving ||
          invalidTitle ||
          stale ||
          removed ||
          !text.trim() ||
          (!!entry && text === content.data)
        }
        onClick={() => void save()}
      >
        {saving ? "Publishing…" : "Publish page"}
      </Button>
    </>
  );
  function toolbar(menu?: React.ReactNode) {
    return (
      <header className="wiki-tools">
        <div className="wiki-crumbs" data-new={!entry}>
          {entry &&
            folder
              .split("/")
              .slice(1)
              .map((part, index, parts) => {
                const path = "docs/" + parts.slice(0, index + 1).join("/");
                return (
                  <Fragment key={path}>
                    <button type="button" onClick={() => focusFolder(path)}>
                      {part}
                    </button>
                    <ChevronRight />
                  </Fragment>
                );
              })}
          <FileText />
          <span>{entry ? name : "New page"}</span>
        </div>
        <div className="wiki-actions">
          {draft ? (
            editorActions
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={!content.isSuccess}
                onClick={() => setDraft({ base: entry!.version, text })}
              >
                <Pencil /> Edit page
              </Button>
              {menu}
              <DeleteAction
                label="Delete page"
                name={name}
                description="This removes the page from project documentation and the current project files."
                disabled={saving}
                remove={deletePage}
              />
            </>
          )}
        </div>
      </header>
    );
  }
  if (removed && !draft)
    return (
      <section className="wiki-empty">
        <h2>Page unavailable</h2>
        <p>
          This page was deleted. Choose another page from the documentation
          index.
        </p>
      </section>
    );
  return (
    <>
      {error != null && (
        <ErrorNotice
          error={error}
          message={
            !entry && error instanceof APIError && error.status === 409
              ? "A page with this filename already exists. Choose a different title."
              : undefined
          }
        />
      )}
      {content.isError && (
        <ErrorNotice
          error={content.error}
          onRetry={() => void content.refetch()}
        />
      )}
      {removed && (
        <p className="wiki-conflict" role="status">
          A teammate deleted this page. You can copy your Markdown before
          closing the draft.
        </p>
      )}
      {!removed && stale && (
        <div className="wiki-conflict" role="alert">
          <p>
            A teammate published a newer version. Compare it with your draft
            before publishing.
          </p>
          {content.isSuccess && (
            <>
              <details>
                <summary>Latest published Markdown</summary>
                <pre>{content.data}</pre>
              </details>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setDraft({ base: entry!.version, text });
                  setError(undefined);
                }}
              >
                Continue from this version
              </Button>
            </>
          )}
        </div>
      )}
      {draft && !preview ? (
        <>
          {toolbar()}
          <div className="wiki-writing">
            {!entry && (
              <>
                <div className="wiki-location">
                  <label>
                    Folder
                    <NativeSelect
                      value={parent}
                      disabled={saving}
                      onChange={(event) => setParent(event.target.value)}
                    >
                      {(folders.includes(parent)
                        ? folders
                        : [...folders, parent]
                      ).map((path) => (
                        <option key={path} value={path}>
                          {path === "docs"
                            ? "Pages (root)"
                            : path.slice(5).split("/").join(" / ")}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  {subfolder === null ? (
                    <Button
                      variant="outline"
                      disabled={saving}
                      onClick={() => setSubfolder("")}
                    >
                      <FolderPlus /> New folder
                    </Button>
                  ) : (
                    <>
                      <label>
                        New folder
                        <Input
                          autoFocus
                          disabled={saving}
                          placeholder="e.g. Operations/Runbooks"
                          value={subfolder}
                          onChange={(e) => setSubfolder(e.target.value)}
                        />
                      </label>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Remove new folder"
                        disabled={saving}
                        onClick={() => setSubfolder(null)}
                      >
                        <X />
                      </Button>
                    </>
                  )}
                </div>
                {subfolder !== null && (
                  <p className="wiki-hint">
                    Use / for subfolders. New folders appear when you publish
                    this page.
                  </p>
                )}
                {linkFolder && linkFolder !== destination && (
                  <p className="wiki-hint" role="status">
                    You changed folders after inserting a link. Check relative
                    links before publishing.
                  </p>
                )}
                <label>
                  Page title
                  <Input
                    autoFocus={subfolder === null}
                    value={title}
                    maxLength={512}
                    placeholder="e.g. Release runbook"
                    disabled={saving}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                {problem && subfolder !== "" ? (
                  <p className="wiki-hint text-destructive" role="alert">
                    {problem}
                  </p>
                ) : (
                  name && !problem && <p className="wiki-hint">{path}</p>
                )}
              </>
            )}
            <MarkdownEditor
              label="Page Markdown"
              renderInsert={(insert) => (
                <>
                  <InsertPageLink
                    insert={(link) => {
                      setLinkFolder((current) => current ?? destination);
                      insert(link, true);
                    }}
                    folder={destination}
                    pages={pages}
                    disabled={saving || !!problem}
                  />
                  <InsertDiagram insert={insert} disabled={saving} />
                </>
              )}
              value={text}
              disabled={saving}
              onChange={(value) => setDraft({ ...draft, text: value })}
            />
          </div>
        </>
      ) : draft || content.isSuccess ? (
        <DesignReport
          report={{
            title: reportDraft(markdown, path).title,
            markdown,
            parts: [],
          }}
          source={{ path, worker: "" }}
          renderToolbar={toolbar}
          resolveLink={(href) => wikiLink(href, path)}
        />
      ) : (
        <>
          {toolbar()}
          {content.isPending && <p role="status">Loading page…</p>}
        </>
      )}
    </>
  );
}
