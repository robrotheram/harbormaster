import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { endpoint, type DesignThread } from "@/features/design-room/room-sync";
import { useRequestKey } from "@/shared/components";
import { request } from "@/shared/http";

export type Preferences = { pins: string[] };
export const preferencesPath = (project: string) =>
  "/projects/" + encodeURIComponent(project) + "/conversation-preferences";

export function setConversationPin(
  project: string,
  change: { key: string; pinned: boolean },
) {
  return request<Preferences>(preferencesPath(project), change);
}

export function useNewDesignThread(onCreated?: () => void) {
  const navigate = useNavigate();
  const key = useRequestKey();
  return useMutation({
    gcTime: 0,
    mutationFn: async (project: string) => {
      const payload = { title: "", fork_revision: 0 };
      return {
        origin: location.href,
        thread: await request<DesignThread>(endpoint(project) + "/threads", {
          ...payload,
          id: key({ project, ...payload }),
        }),
      };
    },
    onSuccess: ({ origin, thread }, project) => {
      if (location.href !== origin) return;
      onCreated?.();
      void navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project, section: "conversations" },
        search: { view: "conversation", thread: thread.id },
      });
    },
  });
}
