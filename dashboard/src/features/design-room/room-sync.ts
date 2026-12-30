import type { DesignView } from "@rendering/report-diagrams";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { APIError, request, requireProject } from "@/shared/http";

export type { DesignView } from "@rendering/report-diagrams";

export type Exchange = {
  new_diagrams?: string[];
  suggested_tasks?: string[];
  reply_to_task?: { id: string; title: string };
  diagram_id?: string;
  board?: {
    status: "discussion" | "unchanged" | "pending" | "applied";
    elements?: string[];
    removed?: number;
  };
  revision: number;
  author: string;
  question: string;
  reply: string;
  follow_up?: string;
};
export type BoardPoint = {
  paper?: boolean;
  instance?: number;
  x: number;
  y: number;
  anchor?: string;
  u?: number;
  v?: number;
};
export const defaultNoteColor = "#f3c969";
export const defaultLaserColor = "#ff4159";
export type BoardNote = {
  diagram_id?: string;
  id: string;
  version: number;
  author: string;
  color?: string;
  text: string;
  point: BoardPoint;
  label_point?: BoardPoint & { from_corner?: boolean };
};
export type LaserEvent = {
  diagram_id?: string;
  id: string;
  author: string;
  color?: string;
  point: BoardPoint | null;
};

// Pointer traffic stays local to the overlay and never invalidates a room snapshot.
export class BoardPresence {
  socket?: WebSocket;
  private listeners = new Set<(event: LaserEvent | null) => void>();
  subscribe(listener: (event: LaserEvent | null) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  receive(event: LaserEvent | null) {
    for (const listener of this.listeners) listener(event);
  }
  point(point: BoardPoint | null, color?: string, diagram_id?: string) {
    if (
      this.socket?.readyState === WebSocket.OPEN &&
      this.socket.bufferedAmount < 8192
    )
      this.socket.send(
        JSON.stringify({ type: "laser", point, color, diagram_id }),
      );
  }
}
export type DesignTicket = {
  author?: string;
  section?: string;
  version?: number;
  comments?: { id: string; author: string; text: string }[];
  id: string;
  title: string;
  description: string;
  work_id?: string;
};
export type DesignThread = {
  owner_id?: string;
  feature_id?: string;
  archived?: boolean;
  id: string;
  title: string;
  parent_id?: string;
  fork_revision?: number;
};
export type Room = {
  main_generation?: number;
  main_has_content?: boolean;
  threads?: DesignThread[];
  overview_title?: string;
  diagrams?: DesignView[];
  tickets?: DesignTicket[];
  notes?: BoardNote[];
  diagram_notes?: BoardNote[];
  turns?: Exchange[];
  architecture?: unknown;
  brief?: string;
  project_id: string;
  revision: number;
  source: string;
  elements: {
    id: string;
    isDeleted?: boolean;
    type: string;
    containerId?: string;
  }[];
  report?: string;
  report_revision?: number;
  work_id?: string;
  approved_revision?: number;
};
export const endpoint = (project: string) =>
  "/projects/" + encodeURIComponent(project) + "/design-room";

export async function readRoom(
  project: string,
  signal?: AbortSignal,
  knownRevision?: number,
  thread = "",
) {
  const params = new URLSearchParams();
  if (thread) params.set("thread", thread);
  if (knownRevision !== undefined) params.set("after", String(knownRevision));
  const room = await request<Room>(
    endpoint(project) + (params.size ? "?" + params : ""),
    undefined,
    signal,
  );
  requireProject([room], project);
  return room;
}

export function useSharedRoom(project: string, thread: string) {
  const client = useQueryClient();
  const [connections, setConnections] = useState(0);
  const presence = useMemo(() => new BoardPresence(), [project]);
  const key = ["design-room", project, thread];
  const query = useQuery<Room>({
    queryKey: key,
    placeholderData: (previous) =>
      previous?.project_id === project ? previous : undefined,
    queryFn: async ({ signal }) => {
      const previous = client.getQueryData<Room>(key);
      const room = await readRoom(project, signal, previous?.revision, thread);
      if (room.architecture) {
        // Complete a pending edit left by a pre-Mermaid worker.
        try {
          await request(
            endpoint(project),
            { revision: room.revision, apply_diagram: true },
            signal,
          );
        } catch (e) {
          if (!(e instanceof APIError && e.status === 409)) throw e;
        }
        return readRoom(project, signal, undefined, thread);
      }
      if (previous?.revision === room.revision)
        return {
          ...room,
          diagrams: previous.diagrams,
          elements: previous.elements,
          source: previous.source,
          turns: previous.turns,
        };
      return room;
    },
    gcTime: 0,
    refetchInterval: connections ? 30000 : 3000,
  });
  useEffect(() => {
    setConnections(0);
    let stopped = false;
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout>;
    function open() {
      const url = new URL(
        "/ui-api" + endpoint(project) + "/live",
        location.href,
      );
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("presence", "1");
      socket = new WebSocket(url);
      presence.socket = socket;
      socket.onmessage = ({ data }) => {
        if (stopped) return;
        const event = JSON.parse(data);
        if (event.laser) {
          presence.receive(event.laser);
          return;
        }
        setConnections(event.connections);
        void client.invalidateQueries({ queryKey: ["design-room", project] });
      };
      socket.onclose = () => {
        if (stopped) return;
        presence.receive(null);
        setConnections(0);
        retry = setTimeout(open, 2000);
      };
    }
    open();
    return () => {
      stopped = true;
      clearTimeout(retry);
      presence.socket = undefined;
      presence.receive(null);
      socket.close();
    };
  }, [client, project, presence]);
  return { query, connections, presence };
}
