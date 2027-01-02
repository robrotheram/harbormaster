import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { readFilePreview } from "@/shared/file-content";
import { imagePath } from "@/features/analysis/report-image";
import type { SavedEntry } from "@/features/project-files/api";
import { describeNote, noteIndex, type NoteInfo } from "./note-index";
import { planPath, type wikiTree } from "./wiki-tree";

export async function readNote(
  project: string,
  version: string,
  signal: AbortSignal,
) {
  const { text } = await readFilePreview(imagePath(project, version), signal);
  if (text === null) throw Error("This file cannot be read as UTF-8 Markdown.");
  return text;
}

// Keep one parsed entry per current version in the mounted project. Limit
// parallel reads and reuse unchanged entries across file-tree refreshes.
export function useNoteIndex(
  project: string,
  tree: ReturnType<typeof wikiTree>,
  files: SavedEntry[] | undefined,
  plan: string | undefined,
  visible: boolean,
) {
  const cache = useQueryClient();
  const [loaded, setLoaded] = useState(new Map<string, NoteInfo>());
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    const queue = tree.pages.values();
    const next = new Map<string, NoteInfo>();
    async function load() {
      for (const page of queue) {
        if (signal.aborted) return;
        const key = project + "/" + page.version;
        try {
          const data =
            loaded.get(key) ??
            describeNote(
              cache.getQueryData<string>([
                "wiki-file",
                project,
                page.version,
              ]) ?? (await readNote(project, page.version, signal)),
            );
          next.set(key, data);
        } catch {
          /* An unreadable page cannot contribute links. */
        }
      }
    }
    void Promise.all(Array.from({ length: 4 }, load)).then(() => {
      if (!signal.aborted) setLoaded(next);
    });
    return () => controller.abort();
  }, [project, tree.pages, visible, cache]);
  return useMemo(() => {
    const notes = new Map<string, NoteInfo>();
    for (const page of tree.pages) {
      const info = loaded.get(project + "/" + page.version);
      if (info) notes.set(page.path, info);
    }
    if (plan) notes.set(planPath, describeNote(plan));
    return noteIndex(tree, notes, files ?? []);
  }, [tree, project, loaded, files, plan]);
}
