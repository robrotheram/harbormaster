import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { endpoint, type DesignThread } from "@/features/design-room/room-sync";
import { usePersonalWork } from "@/features/work/personal-work";
import { ErrorNotice, useRequestKey } from "@/shared/components";
import { request } from "@/shared/http";
import type { Feature } from "./feature-api";

export function FeatureConversationButton({
  project,
  feature,
  disabled,
}: {
  project: string;
  feature: Feature;
  disabled?: boolean;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { setThreadFilters } = usePersonalWork();
  const key = useRequestKey();
  const open = useMutation({
    mutationFn: async () => {
      const payload = { feature_id: feature.id };
      return {
        origin: location.href,
        thread: await request<DesignThread>(endpoint(project) + "/threads", {
          ...payload,
          id: key(payload),
        }),
      };
    },
    onSuccess: ({ thread, origin }) => {
      void client.invalidateQueries({
        queryKey: ["project", project, "my-design-threads"],
      });
      void client.invalidateQueries({
        queryKey: ["design-room", project, thread.id],
      });
      if (location.href !== origin) return;
      setThreadFilters((old) => ({
        ...old,
        stage: thread.archived ? "archived" : "all",
        term: "",
        workspace: "",
        limit: 20,
      }));
      void navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project, section: "conversations" },
        search: { view: "conversation", thread: thread.id },
      });
    },
  });
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Private chat for ${feature.title}`}
        disabled={disabled || open.isPending}
        onClick={() => open.mutate()}
      >
        <LockKeyhole aria-hidden />
        {open.isPending ? "Opening…" : "Private chat"}
      </Button>
      {open.error && <ErrorNotice error={open.error} onDismiss={open.reset} />}
    </>
  );
}
