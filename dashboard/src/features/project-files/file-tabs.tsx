import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Columns2, FileText, X } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { NativeSelect } from "@/components/ui/native-select";

export type OpenFile = {
  id: string;
  path: string;
  detail?: string;
  revision?: string;
};
type EditorState = {
  files: OpenFile[];
  active: string;
  beside: string;
  previous: string;
};
const empty: EditorState = { files: [], active: "", beside: "", previous: "" };
type Editors = Record<string, EditorState>;
const EditorsContext = createContext<
  [Editors, Dispatch<SetStateAction<Editors>>] | null
>(null);

export function OpenFilesProvider({ children }: { children: ReactNode }) {
  return (
    <EditorsContext.Provider value={useState<Editors>({})}>
      {children}
    </EditorsContext.Provider>
  );
}

export function useFileTabs(scope: string) {
  const [editors, setEditors] = useContext(EditorsContext)!;
  const state = editors[scope] ?? empty;
  function update(change: (previous: EditorState) => EditorState) {
    setEditors((all) => ({ ...all, [scope]: change(all[scope] ?? empty) }));
  }
  function open(file: OpenFile, inSecondPane = false) {
    update((prev) => {
      const files = prev.files.some((f) => f.id === file.id)
        ? prev.files
        : [...prev.files, file];
      if (inSecondPane)
        return {
          ...prev,
          files,
          active: prev.active === file.id ? prev.beside : prev.active,
          beside: file.id,
        };
      return {
        files,
        active: file.id,
        previous:
          prev.active && prev.active !== file.id ? prev.active : prev.previous,
        beside: prev.beside === file.id ? prev.active : prev.beside,
      };
    });
  }
  function close(id: string) {
    update((prev) => {
      const files = prev.files.filter((f) => f.id !== id);
      const index = prev.files.findIndex((f) => f.id === id);
      const active =
        prev.active === id
          ? (files[Math.min(index, files.length - 1)]?.id ?? "")
          : prev.active;
      return {
        files,
        active,
        previous: prev.previous === id ? "" : prev.previous,
        beside: [active, id].includes(prev.beside) ? "" : prev.beside,
      };
    });
  }
  return {
    ...state,
    open,
    close,
    deactivate: () => update((prev) => ({ ...prev, active: "", beside: "" })),
    compare: (beside: string) => update((prev) => ({ ...prev, beside })),
  };
}
type Tabs = ReturnType<typeof useFileTabs>;

export function FileEditor({
  tabs,
  render,
  fallback,
  onSelect = tabs.open,
  compactSingleFile = false,
}: {
  tabs: Tabs;
  render: (file: OpenFile, toolbarHost: HTMLDivElement | null) => ReactNode;
  compactSingleFile?: boolean;
  fallback?: ReactNode;
  onSelect?: (file: OpenFile) => void;
}) {
  const tabGroup = useId();
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const compact = compactSingleFile && tabs.files.length === 1;
  const strip = useRef<HTMLDivElement>(null);
  const active = tabs.files.find((f) => f.id === tabs.active);
  const beside = tabs.files.find((f) => f.id === tabs.beside);
  // Keep the last two readers mounted so switching back restores reading position.
  const previous = tabs.files.find(
    (f) => f.id === tabs.previous && f.id !== tabs.active,
  );
  const second = beside ?? previous;
  useEffect(() => {
    const row = strip.current;
    const tab = row?.querySelector<HTMLElement>(
      '.open-file-tab[data-active="true"]',
    );
    if (!row || !tab) return;
    function reveal() {
      const bounds = row!.getBoundingClientRect(),
        box = tab!.getBoundingClientRect();
      if (box.left < bounds.left || box.width > bounds.width)
        row!.scrollLeft += box.left - bounds.left;
      else if (box.right > bounds.right)
        row!.scrollLeft += box.right - bounds.right;
    }
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    observer.observe(tab);
    reveal();
    return () => observer.disconnect();
  }, [tabs.active]);
  function label(file: OpenFile) {
    const name = file.path.split("/").at(-1)!;
    const duplicates = tabs.files.filter(
      (f) => f.path.split("/").at(-1) === name,
    );
    if (duplicates.length < 2) return name;
    return (
      file.path +
      (duplicates.some((f) => f.id !== file.id && f.path === file.path) &&
      file.detail
        ? " · " + file.detail
        : "")
    );
  }
  function focusTab(index: number) {
    strip.current
      ?.querySelectorAll<HTMLButtonElement>("[role=tab]")
      [index]?.focus();
  }
  function closeTab(file: OpenFile) {
    const index = tabs.files.indexOf(file);
    if (tabs.files.length > 1) {
      focusTab(index === tabs.files.length - 1 ? index - 1 : index + 1);
    } else {
      const browser = strip.current?.closest(".file-browser");
      requestAnimationFrame(() =>
        browser
          ?.querySelector<HTMLButtonElement>(
            ".explorer-heading-controls button",
          )
          ?.focus(),
      );
    }
    tabs.close(file.id);
  }
  return (
    <>
      {tabs.files.length > 0 && (
        <nav
          aria-label="Open files"
          className="file-tab-bar"
          data-compact={compact}
        >
          <div
            ref={strip}
            className="file-tab-strip"
            role="tablist"
            aria-label="File tabs"
          >
            {tabs.files.map((file, index) => (
              <div
                key={file.id}
                className="open-file-tab"
                data-active={tabs.active === file.id}
              >
                <button
                  type="button"
                  role="tab"
                  id={tabGroup + "-tab-" + index}
                  aria-selected={tabs.active === file.id}
                  aria-controls={
                    file.id === tabs.active || file.id === tabs.beside
                      ? tabGroup + "-panel-" + index
                      : undefined
                  }
                  tabIndex={
                    tabs.active === file.id || (!active && !index) ? 0 : -1
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Delete") {
                      event.preventDefault();
                      closeTab(file);
                      return;
                    }
                    let next: number;
                    switch (event.key) {
                      case "ArrowRight":
                        next = (index + 1) % tabs.files.length;
                        break;
                      case "ArrowLeft":
                        next =
                          (index + tabs.files.length - 1) % tabs.files.length;
                        break;
                      case "Home":
                        next = 0;
                        break;
                      case "End":
                        next = tabs.files.length - 1;
                        break;
                      default:
                        return;
                    }
                    event.preventDefault();
                    focusTab(next);
                    onSelect(tabs.files[next]);
                  }}
                  title={[file.path, file.detail].filter(Boolean).join(" · ")}
                  aria-current={tabs.active === file.id ? "page" : undefined}
                  onClick={() => onSelect(file)}
                >
                  <FileText aria-hidden="true" />
                  <span>{compact ? <bdi>{file.path}</bdi> : label(file)}</span>
                </button>
                <TooltipButton
                  size="icon-sm"
                  variant="ghost"
                  className="tab-close"
                  aria-label={"Close " + label(file)}
                  onClick={() => closeTab(file)}
                >
                  <X aria-hidden="true" />
                </TooltipButton>
              </div>
            ))}
          </div>
          {compact && <div className="file-tab-tools" ref={setToolbarHost} />}
          {active && beside && tabs.files.length > 2 && (
            <label className="compare-file-picker">
              <span className="hidden lg:inline">Compare with</span>
              <NativeSelect
                size="sm"
                wrapperClassName="max-w-28"
                className="truncate pl-2 text-xs"
                aria-label="Compare with file"
                value={beside.id}
                onChange={(event) => tabs.compare(event.target.value)}
              >
                {tabs.files
                  .filter((f) => f.id !== active.id)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {label(f)}
                    </option>
                  ))}
              </NativeSelect>
            </label>
          )}
          {active && tabs.files.length > 1 && (
            <TooltipButton
              size="icon-sm"
              variant="ghost"
              aria-label="Compare files"
              aria-pressed={!!beside}
              onClick={() =>
                tabs.compare(
                  beside
                    ? ""
                    : (
                        previous ??
                        tabs.files[tabs.files.indexOf(active) - 1] ??
                        tabs.files[1]
                      ).id,
                )
              }
            >
              <Columns2 aria-hidden="true" />
            </TooltipButton>
          )}
        </nav>
      )}
      {active ? (
        <div className="file-editor-panes" data-split={!!beside}>
          {[active, ...(second ? [second] : [])].map((file) => (
            <div
              hidden={file !== active && file !== beside}
              role="tabpanel"
              aria-labelledby={tabGroup + "-tab-" + tabs.files.indexOf(file)}
              id={tabGroup + "-panel-" + tabs.files.indexOf(file)}
              className="file-editor-pane"
              key={file.id}
            >
              {render(file, compact ? toolbarHost : null)}
            </div>
          ))}
        </div>
      ) : (
        fallback
      )}
    </>
  );
}
