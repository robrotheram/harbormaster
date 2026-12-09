import { useEffect, useRef, useState } from "react";
import { request } from "@/shared/http";
import { endpoint, type BoardNote } from "./room-sync";

type Session = {
  draft: BoardNote;
  saved: BoardNote;
  busy: boolean;
  intent: "edit" | "finish" | "discard" | "delete";
  timer?: ReturnType<typeof setTimeout>;
  failed: boolean;
};

// One writer per open note. Edits made during a request use its acknowledged version.
export function useNoteEditor(
  project: string,
  diagramID: string,
  refresh: () => Promise<unknown>,
) {
  const active = useRef<Session | null>(null);
  const [view, setView] = useState<Pick<Session, "draft" | "saved"> | null>(
    null,
  );
  const [error, setError] = useState<unknown>();

  function close(s: Session) {
    clearTimeout(s.timer);
    if (active.current === s) {
      active.current = null;
      setView(null);
      setError(undefined);
    }
  }
  async function flush(s: Session) {
    clearTimeout(s.timer);
    if (s.busy || active.current !== s || s.failed) return;
    s.busy = true;
    try {
      while (active.current === s) {
        const { draft: current, saved, intent } = s;
        const text = current.text.trim();
        if (intent === "delete" || intent === "discard") {
          if (intent === "delete" && saved.version) {
            await request(endpoint(project) + "/notes", {
              id: saved.id,
              diagram_id: diagramID || undefined,
              version: saved.version,
              remove: true,
            });
            await refresh();
          }
          close(s);
          return;
        }
        const creating = !saved.version;
        const patch = {
          ...(creating || text !== saved.text ? { text } : {}),
          ...(creating || current.color !== saved.color
            ? { color: current.color }
            : {}),
          ...(creating || current.point !== saved.point
            ? { point: current.point }
            : {}),
          ...(current.label_point !== saved.label_point ||
          (creating && current.label_point)
            ? { label_point: current.label_point }
            : {}),
        };
        if (!Object.keys(patch).length) {
          if (intent === "finish") close(s);
          return;
        }
        const { version } = await request<{ version: number }>(
          endpoint(project) + "/notes",
          {
            id: current.id,
            diagram_id: diagramID || undefined,
            version: saved.version,
            ...patch,
          },
        );
        s.saved = { ...current, text, version };
        s.draft = { ...s.draft, version };
        if (active.current === s) setView({ ...s });
        await refresh();
      }
    } catch (e) {
      if (active.current === s) {
        s.failed = true;
        setError(e);
        await refresh();
      }
    } finally {
      s.busy = false;
    }
  }

  function open(note: BoardNote) {
    const s: Session = {
      draft: note,
      saved: note,
      busy: false,
      failed: false,
      intent: "edit",
    };
    active.current = s;
    setView({ ...s });
    setError(undefined);
    if (!note.version) void flush(s);
  }
  function edit(
    changes: Partial<
      Pick<BoardNote, "text" | "color" | "point" | "label_point">
    >,
  ) {
    const s = active.current;
    if (!s || s.intent === "delete" || s.intent === "discard") return;
    s.draft = { ...s.draft, ...changes };
    setView({ ...s });
    clearTimeout(s.timer);
    s.timer = setTimeout(() => void flush(s), 600);
  }
  function finish(intent: "finish" | "discard" | "delete" = "finish") {
    const s = active.current;
    if (!s) return;
    if (s.failed && intent === "discard") {
      close(s);
      return;
    }
    if (s.failed || s.intent === "delete" || s.intent === "discard") return;
    s.intent = intent;
    void flush(s);
  }
  function retry() {
    const s = active.current;
    if (!s) return;
    s.failed = false;
    setError(undefined);
    void flush(s);
  }
  useEffect(
    () => () => {
      const s = active.current;
      if (s && s.intent === "edit" && !s.failed) {
        s.intent = "finish";
        void flush(s);
      }
    },
    [project],
  );

  const draft = view?.draft ?? null;
  const dirty =
    !!view &&
    (!view.saved.version ||
      view.draft.text.trim() !== view.saved.text ||
      view.draft.color !== view.saved.color ||
      view.draft.point !== view.saved.point ||
      view.draft.label_point !== view.saved.label_point);
  return {
    draft,
    dirty,
    error,
    open,
    edit,
    finish,
    retry,
  };
}
