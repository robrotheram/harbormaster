import {
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  BookMarked,
  Cloud,
  Settings2,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { DialogTrigger } from "@/components/ui/dialog";

type Source = {
  id: string;
  label: string;
  kind: "repository" | "remote";
  uploadFolder?: string;
};
export const CompactExplorerAction = createContext<ReactNode>(null);
export const ExplorerSources = createContext<{
  items: Source[];
  active: string;
  uploadAction: ReactNode;
  navOpen: boolean;
  setNavOpen: (open: boolean) => void;
  select: (id: string) => void;
} | null>(null);

export function ExplorerFrame({
  directory,
  preview,
  selected,
  previewOpen = !!selected,
  previewUploadFolder,
  onBack,
  backLabel = "Back to files",
  navigation,
}: {
  directory: (open: (action: () => void) => void) => ReactNode;
  preview: ReactNode;
  selected?: string;
  previewOpen?: boolean;
  previewUploadFolder?: string;
  onBack: () => void;
  backLabel?: string;
  navigation?: ReactNode;
}) {
  const sources = useContext(ExplorerSources)!;
  const compactAction = useContext(CompactExplorerAction);
  const navId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  function open(action: () => void) {
    trigger.current = document.activeElement as HTMLElement;
    action();
    if (window.matchMedia("(max-width: 47.999rem)").matches)
      requestAnimationFrame(() => back.current?.focus());
  }
  return (
    <div
      className="file-browser"
      data-preview={previewOpen}
      data-nav-open={sources.navOpen}
    >
      <aside aria-label="Explorer" className="explorer-sidebar">
        <header className="explorer-heading">
          {previewOpen && (
            <Button
              ref={back}
              className="md:hidden"
              size="sm"
              variant="ghost"
              onClick={() => {
                sources.setNavOpen(true);
                onBack();
                requestAnimationFrame(() => trigger.current?.focus());
              }}
            >
              <ChevronLeft />
              {backLabel}
            </Button>
          )}
          <div
            className={`explorer-heading-controls ${previewOpen ? "max-md:hidden" : ""}`}
          >
            <TooltipButton
              size="icon-sm"
              variant="ghost"
              aria-label={
                sources.navOpen ? "Collapse Explorer" : "Expand Explorer"
              }
              aria-expanded={sources.navOpen}
              aria-controls={navId}
              onClick={() => sources.setNavOpen(!sources.navOpen)}
            >
              {sources.navOpen ? (
                <PanelLeftClose aria-hidden="true" />
              ) : (
                <PanelLeftOpen aria-hidden="true" />
              )}
            </TooltipButton>
            {sources.navOpen && <h2>Explorer</h2>}
          </div>
          {sources.uploadAction}
          {!sources.navOpen && (
            <div className={previewOpen ? "max-md:hidden" : undefined}>
              {compactAction}
            </div>
          )}
          <DialogTrigger asChild>
            <TooltipButton
              size="icon-sm"
              variant="ghost"
              className={previewOpen ? "max-md:hidden" : undefined}
              aria-label="Repository settings"
            >
              <Settings2 aria-hidden="true" />
            </TooltipButton>
          </DialogTrigger>
        </header>
        <div
          id={navId}
          className={`explorer-scroll ${previewOpen ? "max-md:hidden" : ""}`}
          hidden={!sources.navOpen}
        >
          <div className="explorer-roots">
            {sources.items.map((item) => {
              const active = sources.active === item.id;
              const expanded = active && !collapsed;
              const Chevron = expanded ? ChevronDown : ChevronRight;
              const Icon = item.kind === "repository" ? BookMarked : Cloud;
              return (
                <div
                  key={item.id}
                  data-upload-blocked={item.kind === "remote" ? "" : undefined}
                >
                  <button
                    data-upload-folder={item.uploadFolder}
                    title={item.label}
                    className="explorer-source"
                    type="button"
                    aria-current={active ? "location" : undefined}
                    aria-expanded={expanded}
                    onClick={() => {
                      if (active) {
                        setCollapsed(!collapsed);
                      } else {
                        setCollapsed(false);
                        sources.select(item.id);
                      }
                    }}
                  >
                    <Chevron aria-hidden="true" className="source-disclosure" />
                    <span className="source-glyph" data-kind={item.kind}>
                      <Icon aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {item.label}
                    </span>
                  </button>
                  {expanded && directory(open)}
                </div>
              );
            })}
          </div>
          {navigation}
        </div>
      </aside>
      <div
        data-upload-folder={previewUploadFolder}
        className={`file-preview-pane bg-background ${previewOpen || !sources.navOpen ? "" : "max-md:hidden"}`}
      >
        {preview}
      </div>
    </div>
  );
}
