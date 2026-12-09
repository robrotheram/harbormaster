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

type View = { label: string; icon: LucideIcon; select: () => void };

export function ThreadViewSwitch({
  current,
  viewOptions,
  compact,
  label = "Thread view",
  unreadReply = false,
  onFocusUnread,
}: {
  current: View;
  viewOptions: View[];
  compact: boolean;
  label?: string;
  unreadReply?: boolean;
  onFocusUnread?: () => void;
}) {
  const { label: currentView, icon: CurrentViewIcon } = current;
  const focusUnreadOnMenuClose = useRef(false);
  return (
    <div
      className={compact ? "thread-view-picker" : "thread-view-switch"}
      role="group"
      aria-label={label}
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
                aria-label={`${label}: ${currentView}`}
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
                  onFocusUnread?.();
                }
              }}
            >
              <DropdownMenuRadioGroup
                value={currentView}
                onValueChange={(label) => {
                  if (label === currentView) return;
                  focusUnreadOnMenuClose.current =
                    label === "Conversation" && unreadReply;
                  viewOptions.find((view) => view.label === label)?.select();
                }}
              >
                {viewOptions.map(({ label, icon: Icon }) => (
                  <DropdownMenuRadioItem
                    key={label}
                    value={label}
                    indicator="trailing-check"
                    className="min-h-11 rounded-[5px] data-[state=checked]:bg-muted data-[state=checked]:font-medium focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <span className="relative inline-flex">
                      <Icon />
                      {label === "Conversation" && unreadReply && (
                        <span
                          className="thread-unread-dot"
                          aria-hidden="true"
                        />
                      )}
                    </span>
                    {label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {unreadReply && (
            <span className="thread-unread-dot" aria-hidden="true" />
          )}
        </>
      ) : (
        viewOptions.map(({ label, icon: Icon, select }) => (
          <Button
            key={label}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={currentView === label}
            onClick={select}
          >
            <span className="relative inline-flex">
              <Icon size={15} />
              {label === "Conversation" && unreadReply && (
                <span className="thread-unread-dot" aria-hidden="true" />
              )}
            </span>
            <span>{label}</span>
          </Button>
        ))
      )}
      <span className="sr-only" role="status">
        {unreadReply ? "New agent message" : ""}
      </span>
    </div>
  );
}
