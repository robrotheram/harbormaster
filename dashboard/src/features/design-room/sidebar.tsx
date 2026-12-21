import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { FileText, MessageSquare, PanelsTopLeft } from "lucide-react";
import { SidebarTooltip } from "@/components/ui/tooltip";

const views = [
  { id: "conversation", label: "Conversation", icon: MessageSquare },
  { id: "board", label: "Whiteboard", icon: PanelsTopLeft },
  { id: "report", label: "Documentation", icon: FileText },
] as const;

type RoomView = (typeof views)[number]["id"];
export type DesignSidebarHost = {
  element: HTMLElement | null;
  tooltips: boolean;
  close: () => void;
};

export function DesignRoomLinks({
  host,
  project,
  current,
  thread,
  page,
  unread,
}: {
  host: DesignSidebarHost;
  project: string;
  current: RoomView;
  thread?: string;
  page?: string;
  unread: boolean;
}) {
  if (!host.element) return null;
  return createPortal(
    <ul className="design-view-links" aria-label="Design room views">
      {views
        .filter(({ id }) => id !== "conversation" || current !== "conversation")
        .map(({ id, label, icon: Icon }) => (
          <li key={id}>
            <SidebarTooltip label={label} enabled={host.tooltips}>
              <Link
                to="/projects/$projectId/$section"
                params={{ projectId: project, section: "design" }}
                search={{
                  view: id === "board" ? undefined : id,
                  page,
                  thread,
                }}
                resetScroll={false}
                activeOptions={{ exact: true, explicitUndefined: true }}
                aria-label={label}
                aria-current={id === current ? "page" : undefined}
                className={
                  id === current
                    ? "factory-nav design-view-link is-active"
                    : "factory-nav design-view-link"
                }
                onClick={(event) => {
                  if (!(
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ))
                    host.close();
                }}
              >
                <span className="relative inline-flex">
                  <Icon size={15} aria-hidden="true" />
                  {unread && id === "conversation" && (
                    <span className="thread-unread-dot" aria-hidden="true" />
                  )}
                </span>
                <span className="rail-label">{label}</span>
              </Link>
            </SidebarTooltip>
          </li>
        ))}
    </ul>,
    host.element,
  );
}
