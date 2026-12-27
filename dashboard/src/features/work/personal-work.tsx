import type { FeatureFilters } from "@/features/delivery/feature-board";
import type { ReviewArea } from "@/features/delivery/review-preview-markup";
import type { ReviewScreenshot } from "@/features/delivery/review-screenshot-editor";
import { useUserSession } from "@/features/auth/session";
import type { VisualizationRevision } from "@/features/analysis/api";
import type { ReportDraft } from "@/features/analysis/report-model";
import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";

function useDrafts<T>() {
  const [drafts, setDrafts] = useState<Record<string, T | undefined>>({});
  function setDraft(id: string, value: T | undefined) {
    setDrafts((old) => {
      if (old[id] === value) return old;
      const next = { ...old };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
  }
  return [drafts, setDraft] as const;
}

// The list subscribes to badge changes, the composer to its own text.
// Both read the same draft even when a send finishes after switching threads.
function createDrafts() {
  const text = new Map<string, string>();
  const sources = new Map<string, { attempt: string; version: string }>();
  let badges = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    badges: () => badges,
    get: (id: string) => text.get(id) ?? "",
    source: (id: string) => sources.get(id),
    set(
      id: string,
      value: string,
      source?: { attempt: string; version: string },
    ) {
      if (source) sources.set(id, source);
      if (!value.trim()) sources.delete(id);
      if (value) text.set(id, value);
      else text.delete(id);
      const present = !!value.trim();
      if (present !== badges.has(id)) {
        badges = new Set(badges);
        if (present) badges.add(id);
        else badges.delete(id);
      }
      listeners.forEach((notify) => notify());
    },
  };
}

// Private text lives only for this mounted project/session, including route changes.
function usePersonalState() {
  const [drafts] = useState(createDrafts);
  const [threadFilters, setThreadFilters] = useState({
    term: "",
    stage: "all",
    workspace: "",
    limit: 20,
  });
  const [byFeature, setByFeature] = useState(false);
  const threadOrder = useRef(new Map<string, number>());
  const [folded, setFolded] = useState(new Set<string>());
  const [reportDrafts, setReportDraft] = useDrafts<ReportDraft>();
  const [editRevisions, setEditRevision] = useDrafts<VisualizationRevision>();
  const reviewComments = useRef(new Map<string, Record<string, string>>());
  const [fileReviews, setFileReview] = useDrafts<Record<string, string>>();
  const [reviewScreenshots, setReviewScreenshots] = useDrafts<{
    shots: ReviewScreenshot[];
    key: string;
  }>();
  const [reviewAreas, setReviewAreas] = useDrafts<{
    areas: ReviewArea[];
    key: string;
  }>();
  const featureFilters = useRef<FeatureFilters | null>(null);
  const overview = useRef<{
    owner: string;
    search: string;
    scope: string;
    sort: string;
    flagged: boolean;
    archived: boolean;
  } | null>(null);
  const wikiImport = useRef<{ title: string; text: string } | null>(null);
  const focusComposer = useRef("");
  const titles = useRef(new Map<string, string>());
  const positions = useRef(new Map<string, number>());
  const [lastThread, setLastThread] = useState("");
  return {
    reviewComments,
    fileReviews,
    setFileReview,
    reviewAreas,
    setReviewAreas,
    reviewScreenshots,
    setReviewScreenshots,
    drafts,
    threadFilters,
    setThreadFilters,
    byFeature,
    setByFeature,
    threadOrder,
    folded,
    setFolded,
    reportDrafts,
    setReportDraft,
    editRevisions,
    setEditRevision,
    overview,
    featureFilters,
    wikiImport,
    focusComposer,
    titles,
    positions,
    lastThread,
    setLastThread,
  };
}
const PersonalWork = createContext<ReturnType<typeof usePersonalState> | null>(
  null,
);
export function PersonalWorkProvider({ children }: { children: ReactNode }) {
  const session = useUserSession();
  const identity =
    session.status === "authenticated" ? session.user.id : session.status;
  return <PersonalSession key={identity}>{children}</PersonalSession>;
}
function PersonalSession({ children }: { children: ReactNode }) {
  const value = usePersonalState();
  return (
    <PersonalWork.Provider value={value}>{children}</PersonalWork.Provider>
  );
}
export function usePersonalWork() {
  const state = useContext(PersonalWork);
  if (!state) throw new Error("Personal work requires a project session");
  return state;
}
export function useLayoutPreference<T extends string | number>(
  key: string,
  initial: T,
) {
  const [value, update] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`workbench.layout.${key}`);
      const saved = raw === null ? initial : JSON.parse(raw);
      return typeof saved === typeof initial ? saved : initial;
    } catch {
      return initial;
    }
  });
  const set = (next: T | ((old: T) => T)) =>
    update((old) => {
      const value = typeof next === "function" ? next(old) : next;
      try {
        localStorage.setItem(`workbench.layout.${key}`, JSON.stringify(value));
      } catch {}
      return value;
    });
  return [value, set] as const;
}
