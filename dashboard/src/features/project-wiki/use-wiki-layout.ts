import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  encodeFile,
  projectFileTreeOptions,
  type SavedEntry,
} from "@/features/project-files/api";
import { useRequestKey } from "@/shared/components";
import { readFilePreview } from "@/shared/file-content";
import { APIError, request } from "@/shared/http";
import { emptyLayout, parseLayout, type WikiLayout } from "./wiki-tree";

const path = "docs/.harbormaster-wiki.json";

export function useWikiLayout(
  project: string,
  files: SavedEntry[] | undefined,
  visible: boolean,
) {
  const cache = useQueryClient();
  const key = useRequestKey();
  const version = files?.find((f) => f.path === path)?.version;
  const [saving, setSaving] = useState(false);
  const [failedPage, setFailedPage] = useState<string>();
  const [error, setError] = useState<unknown>();
  const query = useQuery({
    queryKey: ["wiki-layout", project, version],
    enabled: visible && !!version,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const { text } = await readFilePreview(
        `/ui-api/projects/${encodeURIComponent(project)}/file-versions/${encodeURIComponent(version!)}/content`,
        signal,
      );
      return parseLayout(text);
    },
  });
  const layout = query.data ?? emptyLayout;
  async function saveDetails(
    page: string,
    value: string,
    title = layout.titles?.[page],
  ) {
    const icons = { ...layout.icons };
    if (value) icons[page] = value;
    else delete icons[page];
    const titles = { ...layout.titles };
    if (title) titles[page] = title;
    else delete titles[page];
    const saved = await save({ ...layout, icons, titles });
    setFailedPage(saved ? undefined : page);
    return saved;
  }
  const disabled = saving || !files || (!!version && !query.isSuccess);
  async function save(next: WikiLayout) {
    if (disabled) return false;
    if (next === layout) return true;
    setSaving(true);
    setFailedPage(undefined);
    setError(undefined);
    try {
      const payload = {
        path,
        base_version: version ?? "",
        content: await encodeFile(new File([JSON.stringify(next)], path)),
      };
      const saved = await request<SavedEntry>(
        "/projects/" + encodeURIComponent(project) + "/files",
        { ...payload, idempotency_key: key(payload) },
      );
      const { queryKey } = projectFileTreeOptions(project);
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(["wiki-layout", project, saved.version], next);
      cache.setQueryData<SavedEntry[]>(
        queryKey,
        (previous) =>
          previous && [...previous.filter((f) => f.path !== path), saved],
      );
      return true;
    } catch (err) {
      setError(
        err instanceof APIError && err.status === 409
          ? new Error(
              "A teammate changed the wiki layout. Review the latest order and try again.",
            )
          : err,
      );
      return false;
    } finally {
      void cache.invalidateQueries({ queryKey: ["project", project, "files"] });
      setSaving(false);
    }
  }
  return {
    layout,
    save,
    saveDetails,
    failedPage,
    disabled,
    saving,
    query,
    error,
    clearError: () => {
      setError(undefined);
      setFailedPage(undefined);
    },
  };
}
