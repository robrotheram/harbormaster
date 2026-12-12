import {
  useEffect,
  useRef,
  type ComponentProps,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  type LucideIcon,
  MessagesSquare,
  Plus,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useMediaQuery } from "@/shared/use-media-query";
import { useLayoutPreference } from "./personal-work";

export function alignThreadRail(header: HTMLElement | null) {
  const workbench = header?.closest<HTMLElement>(".conversation-workbench");
  if (!header || !workbench) return;
  const alignRail = () =>
    workbench.style.setProperty(
      "--thread-header-height",
      `${header.getBoundingClientRect().height}px`,
    );
  alignRail();
  const observer = new ResizeObserver(alignRail);
  observer.observe(header);
  return () => {
    observer.disconnect();
    workbench.style.removeProperty("--thread-header-height");
  };
}

export function ThreadRowTooltip({
  children,
  details,
  description,
}: {
  children: ReactElement;
  details: ReactNode;
  description?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className="thread-tooltip w-64 max-w-xs border border-border bg-popover p-0 text-popover-foreground"
        aria-label={description}
      >
        <div className="thread-row">{details}</div>
      </TooltipContent>
    </Tooltip>
  );
}

export function ThreadListControls({
  onNew,
  disabled,
  hideButton,
  searchProps,
}: {
  onNew: () => void;
  disabled?: boolean;
  hideButton?: ReactNode;
  searchProps: Pick<
    ComponentProps<"input">,
    "value" | "onChange" | "onKeyDown" | "type"
  >;
}) {
  return (
    <>
      <div className="thread-list-actions">
        <Button className="h-9 flex-1" onClick={onNew} disabled={disabled}>
          <Plus size={14} /> New thread
        </Button>
        {hideButton}
      </div>
      <div className="conversation-search">
        <Search size={14} />
        <Input
          className="h-9 pl-8 text-xs"
          aria-label="Search threads"
          placeholder="Find a thread…"
          {...searchProps}
        />
      </div>
    </>
  );
}

const filterIconClass = "size-3.5 text-muted-foreground";

export function ThreadStatusFilter<T extends string>({
  options,
  value,
  onChange,
  ref,
}: {
  options: readonly { id: T; label: string; Icon?: LucideIcon }[];
  value: T;
  onChange: (value: T) => void;
  ref?: ComponentProps<"button">["ref"];
}) {
  const { label, Icon } = options.find((option) => option.id === value)!;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="outline"
          aria-label={`Filter threads by status: ${label}`}
          className="conversation-status-filter h-9 w-full justify-start font-normal"
        >
          {Icon && <Icon className={filterIconClass} aria-hidden="true" />}
          <span>{label}</span>
          <ChevronDown
            className={Icon ? `ml-auto ${filterIconClass}` : "ml-auto"}
            aria-hidden="true"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className={
          Icon
            ? "thread-filter-options w-(--radix-dropdown-menu-trigger-width)"
            : "thread-filter-options min-w-(--radix-dropdown-menu-trigger-width)"
        }
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(id) => onChange(id as T)}
        >
          {options.map(({ id, label, Icon }) => (
            <DropdownMenuRadioItem
              key={id}
              value={id}
              indicator={Icon ? "none" : "leading-dot"}
              className={Icon && "data-[state=checked]:font-medium"}
            >
              {Icon && <Icon className={filterIconClass} aria-hidden="true" />}
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const minRailWidth = 200;
const maxRailWidth = 280;
const clampRailWidth = (width: number) =>
  Math.max(minRailWidth, Math.min(maxRailWidth, width));

export function ThreadPanelLayout({
  hasConversation,
  active = true,
  preference,
  drawerKey,
  worklist,
  setWorklist,
  renderList,
  renderCompact,
  children,
}: {
  hasConversation: boolean;
  active?: boolean;
  preference: string;
  drawerKey?: string;
  worklist: boolean;
  setWorklist: (open: boolean) => void;
  renderList: (hideButton?: ReactNode) => ReactNode;
  renderCompact: (usesDrawer: boolean) => ReactNode;
  children: (mobileSwitch: ReactNode) => ReactNode;
}) {
  const [railWidth, setRailWidth] = useLayoutPreference<number>(
    preference + "-width",
    252,
  );
  const [panel, setPanel] = useLayoutPreference<"shown" | "hidden">(
    preference + "-panel",
    "shown",
  );
  const phone = useMediaQuery("(width < 40rem)");
  const usesDrawer = useMediaQuery(
    hasConversation
      ? "(width < 1600px), (width <= 1920px) and (height <= 920px)"
      : "(width < 1200px)",
  );
  const compactRail = usesDrawer || panel === "hidden";
  const hidePanelButton = useRef<HTMLButtonElement>(null);
  const showPanelButton = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (worklist && (!active || !usesDrawer)) setWorklist(false);
  }, [active, usesDrawer, worklist, setWorklist]);
  const togglePanel = () => {
    const nextFocus = compactRail ? hidePanelButton : showPanelButton;
    setPanel(compactRail ? "shown" : "hidden");
    requestAnimationFrame(() => nextFocus.current?.focus());
  };
  const showThreadsLabel = usesDrawer ? "Switch thread" : "Show thread panel";
  const switchButton = (
    <Button
      ref={showPanelButton}
      className="thread-switch-button"
      variant="outline"
      size="icon-lg"
      aria-label={showThreadsLabel}
      title={usesDrawer ? "Threads" : showThreadsLabel}
      aria-haspopup={usesDrawer ? "dialog" : undefined}
      aria-expanded={usesDrawer && worklist}
      onClick={usesDrawer ? () => setWorklist(true) : togglePanel}
    >
      <MessagesSquare size={16} />
    </Button>
  );
  return (
    <div
      className={
        active
          ? `conversation-workbench ${hasConversation ? "has-conversation" : ""}`
          : "contents"
      }
      style={
        active && !compactRail
          ? ({
              "--thread-rail-width": `${clampRailWidth(railWidth)}px`,
            } as CSSProperties)
          : undefined
      }
      data-thread-rail-compact={active ? compactRail : undefined}
      data-thread-drawer={active ? usesDrawer : undefined}
    >
      {!active || (phone && hasConversation) ? null : compactRail ? (
        <aside
          className="conversation-thread-rail thread-rail-collapsed"
          aria-label="Thread panel"
        >
          <div className="thread-rail-heading">{switchButton}</div>

          {!phone && (
            <div className="conversation-work-items">
              {renderCompact(usesDrawer)}
            </div>
          )}
        </aside>
      ) : (
        <div className="conversation-thread-rail" ref={rail}>
          <div id="thread-sidebar" className="conversation-rail-expanded">
            {renderList(
              <Button
                ref={hidePanelButton}
                className="size-9"
                variant="outline"
                size="icon"
                aria-label="Hide thread panel"
                title="Hide thread panel"
                aria-expanded="true"
                onClick={togglePanel}
              >
                <MessagesSquare size={16} />
              </Button>,
            )}
          </div>
          <div
            className="thread-resizer"
            role="separator"
            aria-label="Resize thread list"
            aria-orientation="vertical"
            aria-valuemin={minRailWidth}
            aria-valuemax={maxRailWidth}
            aria-valuenow={clampRailWidth(railWidth)}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Home" || e.key === "End") {
                e.preventDefault();
                setRailWidth(e.key === "Home" ? minRailWidth : maxRailWidth);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                setRailWidth((w) =>
                  clampRailWidth(w + (e.key === "ArrowRight" ? 4 : -4)),
                );
              }
            }}
            onPointerDown={(e) => {
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (
                e.currentTarget.hasPointerCapture(e.pointerId) &&
                rail.current
              )
                setRailWidth(
                  clampRailWidth(
                    e.clientX - rail.current.getBoundingClientRect().left,
                  ),
                );
            }}
            onPointerUp={(e) =>
              e.currentTarget.releasePointerCapture(e.pointerId)
            }
          />
        </div>
      )}
      <Sheet
        key={drawerKey}
        open={active && usesDrawer && worklist}
        onOpenChange={setWorklist}
      >
        <SheetContent
          side="left"
          className="conversation-thread-drawer w-[320px] max-w-[calc(100vw-24px)] p-4"
          onOpenAutoFocus={(event) => {
            const current =
              event.currentTarget instanceof HTMLElement &&
              event.currentTarget.querySelector<HTMLElement>(
                '[aria-current="page"]',
              );
            if (current) {
              event.preventDefault();
              current.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (showPanelButton.current ?? hidePanelButton.current)?.focus();
          }}
          aria-describedby={undefined}
        >
          <SheetTitle>Threads</SheetTitle>
          <DrawerList renderList={renderList} />
        </SheetContent>
      </Sheet>

      {children(active && phone && hasConversation ? switchButton : undefined)}
    </div>
  );
}

// Let Sheet mount the list only while the drawer is present.
function DrawerList({ renderList }: { renderList: () => ReactNode }) {
  return renderList();
}
