import { useRef } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type View = {
  label: string;
  icon: LucideIcon;
  select: () => void;
  chat?: boolean;
};

export function ThreadViewSwitch({
  groupLabel,
  current,
  viewOptions,
  compact,
  unreadReply,
  onFocusUnread,
}: {
  groupLabel: string;
  current: View;
  viewOptions: View[];
  compact: boolean;
  unreadReply: boolean;
  onFocusUnread: () => void;
}) {
  const { label: currentView, icon: CurrentViewIcon } = current;
  const focusUnreadOnMenuClose = useRef(false);
  const unreadDot = unreadReply && (
    <span className="thread-unread-dot" aria-hidden="true" />
  );
  function viewIcon({ chat, icon: Icon }: View) {
    return (
      <span className="relative inline-flex">
        <Icon size={compact ? undefined : 15} />
        {chat && unreadDot}
      </span>
    );
  }
  return (
    <div
      className={compact ? "thread-view-picker" : "thread-view-switch"}
      role="group"
      aria-label={groupLabel}
    >
      {compact ? (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-[34px] w-[7.5rem] justify-start gap-0.5 rounded-[6px] px-1.5 text-xs"
                aria-label={`${groupLabel}: ${currentView}`}
              >
                <CurrentViewIcon className="size-3.5" aria-hidden="true" />
                {currentView}
                <ChevronDown className="ml-auto size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={6}
              collisionPadding={8}
              className="min-w-44 rounded-[8px]"
              onCloseAutoFocus={(event) => {
                if (focusUnreadOnMenuClose.current) {
                  focusUnreadOnMenuClose.current = false;
                  event.preventDefault();
                  onFocusUnread();
                }
              }}
            >
              <DropdownMenuRadioGroup
                value={currentView}
                onValueChange={(label) => {
                  if (label === currentView) return;
                  const view = viewOptions.find((view) => view.label === label);
                  focusUnreadOnMenuClose.current = !!view?.chat && unreadReply;
                  view?.select();
                }}
              >
                {viewOptions.map((view) => (
                  <DropdownMenuRadioItem
                    key={view.label}
                    value={view.label}
                    indicator="trailing-check"
                    className="min-h-11 rounded-[5px] data-[state=checked]:bg-muted data-[state=checked]:font-medium focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {viewIcon(view)}
                    {view.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {unreadDot}
        </>
      ) : (
        viewOptions.map((view) => (
          <Button
            key={view.label}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={currentView === view.label}
            onClick={view.select}
          >
            {viewIcon(view)}
            <span>{view.label}</span>
          </Button>
        ))
      )}
      <span className="sr-only" role="status">
        {unreadReply ? "New agent message" : ""}
      </span>
    </div>
  );
}
