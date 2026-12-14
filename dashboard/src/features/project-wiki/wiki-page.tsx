import { useEffect, useState } from "react";
import { usePersonalWork } from "@/features/work/personal-work";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WikiNavigation } from "./project-wiki";
import { DocumentWorkspace, type PageDraft } from "./document-workspace";
import { FolderPlus, X } from "lucide-react";
import { pageName, pathError } from "./wiki-tree";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DeleteAction } from "@/features/design-room/delete-action";
import { reportTitle, reportMarkdown } from "@/features/analysis/report-model";
import { readFilePreview } from "@/shared/file-content";
import {
  projectFileTreeOptions,
  encodeFile,
  type SavedEntry,
} from "@/features/project-files/api";
import {
  ErrorNotice,
  QueryErrorNotice,
  useRequestKey,
} from "@/shared/components";
import { APIError, request } from "@/shared/http";

export function WikiPage({
  navigation,
  route,
  folder,
  entry,
  removed,
}: {
  navigation: WikiNavigation;
  route: string;
  folder: string;
  entry?: SavedEntry;
  removed: boolean;
}) {
  const {
    project,
    layoutState,
    tree: { folders },
  } = navigation;
  const cache = useQueryClient(),
    navigate = useNavigate(),
    key = useRequestKey();
  const params = { projectId: project, section: "design" };
  const { wikiImport } = usePersonalWork();
  const [draft, setDraft] = useState<(PageDraft & { base: string }) | null>(
    () =>
      entry
        ? null
        : {
            base: "",
            text: "",
            preview: false,
            ...(route === "new-report" ? wikiImport.current : null),
          },
  );
  useEffect(() => {
    if (route === "new-report") wikiImport.current = null;
  }, [route, wikiImport]);
  const [parent, setParent] = useState(folder);
  const [subfolder, setSubfolder] = useState<string | null>(
    route === "new-folder" ? "" : null,
  );
  const destination = subfolder === null ? parent : parent + "/" + subfolder;
  const [linkFolder, setLinkFolder] = useState<string>();
  const savedIcon = entry ? (layoutState.layout.icons?.[entry.path] ?? "") : "";
  const [draftIcon, setDraftIcon] = useState<string>();
  const icon = draftIcon ?? savedIcon;
  const iconChanged = icon !== savedIcon;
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
  const text = draft?.text ?? content.data ?? "";
  const fileName = entry ? pageName(entry.name) : "";
  const indexedTitle = entry
    ? layoutState.layout.titles?.[entry.path]
    : undefined;
  const title = draft?.title ?? reportTitle(text) ?? indexedTitle ?? fileName;
  const name = title.trim();
  const titleIndex = name !== fileName ? name : "";
  const detailsChanged =
    iconChanged || (!!entry && titleIndex !== (indexedTitle ?? ""));
  const dirty =
    !!draft &&
    (iconChanged ||
      (entry
        ? draft.text !== content.data
        : !!(draft.text || title || subfolder || parent !== folder)));
  useBlocker({
    shouldBlockFn: ({ current, next }) =>
      saving ||
      ((current.pathname !== next.pathname ||
        route !== ("page" in next.search ? next.search.page : undefined)) &&
        dirty &&
        !window.confirm("Discard the unpublished changes to this page?")),
    enableBeforeUnload: dirty || saving,
  });
  const path = entry?.path || destination + "/" + name + ".md";
  const problem = entry ? "" : pathError(destination, name);
  const invalidTitle = !name || !!problem;
  const stale = !!entry && !!draft && draft.base !== entry.version;
  const markdown =
    entry || reportTitle(text)
      ? text
      : reportMarkdown(name || "Untitled page", text);
  const canSave =
    !!draft &&
    !saving &&
    !invalidTitle &&
    !stale &&
    !removed &&
    !!text.trim() &&
    !(detailsChanged && layoutState.disabled) &&
    (!entry || text !== content.data || detailsChanged);
  async function save() {
    if (!draft || !canSave) return;
    setSaving(true);
    setError(undefined);
    try {
      if (entry && draft.text === content.data) {
        if (await layoutState.saveDetails(path, icon, titleIndex)) {
          setDraftIcon(undefined);
          setDraft(null);
        }
        return;
      }
      const published = markdown;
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
      if (detailsChanged)
        await layoutState.saveDetails(
          saved.path,
          icon,
          entry ? titleIndex : "",
        );
      void cache.invalidateQueries({ queryKey: ["project", project, "files"] });
      setDraftIcon(undefined);
      setDraft(null);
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
      if (savedIcon || indexedTitle)
        await layoutState.saveDetails(entry.path, "", "");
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
    <DocumentWorkspace
      navigation={navigation}
      path={path}
      title={title}
      markdown={markdown}
      draft={draft}
      update={(changes) => draft && setDraft({ ...draft, ...changes })}
      creating={!entry}
      icon={icon}
      chooseIcon={(value) => {
        if (draft) setDraftIcon(value);
        else if (entry) void layoutState.saveDetails(entry.path, value);
      }}
      locked={saving}
      canSave={canSave}
      save={() => void save()}
      cancel={() => {
        if (!entry)
          void navigate({
            to: "/projects/$projectId/$section",
            params,
            search: (prev) => ({ thread: prev.thread, view: "report" }),
            ignoreBlocker: true,
          });
        else {
          setDraftIcon(undefined);
          setDraft(null);
          setError(undefined);
        }
      }}
      editLabel="Edit page"
      edit={
        !saving && !layoutState.saving && content.isSuccess && entry
          ? () => setDraft({ base: entry.version, text, preview: false })
          : undefined
      }
      remove={
        <DeleteAction
          label="Delete page"
          name={name}
          description="This removes the page from project documentation and the current project files."
          disabled={saving || layoutState.saving}
          remove={deletePage}
        />
      }
      notices={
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
          {layoutState.failedPage === path && (
            <ErrorNotice
              error={layoutState.error}
              message="The page title or icon could not be saved in the index. Edit the page to retry."
              onDismiss={layoutState.clearError}
            />
          )}
          <QueryErrorNotice query={content} />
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
                      setDraft({ ...draft!, base: entry!.version });
                      setError(undefined);
                    }}
                  >
                    Continue from this version
                  </Button>
                </>
              )}
            </div>
          )}
        </>
      }
      empty={
        !content.isSuccess && (
          <div>{content.isPending && <p role="status">Loading page…</p>}</div>
        )
      }
      onInsertLink={() => setLinkFolder((current) => current ?? destination)}
      linkDisabled={!!problem}
      location={
        !entry && (
          <div className="wiki-writing">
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
            {route === "new-report" && (
              <p className="wiki-hint">
                Review this copy before publishing it to everyone in the
                project.
              </p>
            )}
            {subfolder !== null && (
              <p className="wiki-hint">
                Use / for subfolders. New folders appear when you publish this
                page.
              </p>
            )}
            {linkFolder && linkFolder !== destination && (
              <p className="wiki-hint" role="status">
                You changed folders after inserting a link. Check relative links
                before publishing.
              </p>
            )}
            {problem && subfolder !== "" ? (
              <p className="wiki-hint text-destructive" role="alert">
                {problem}
              </p>
            ) : (
              name && !problem && <p className="wiki-hint">{path}</p>
            )}
          </div>
        )
      }
    />
  );
}
