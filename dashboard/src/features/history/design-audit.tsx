import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  endpoint,
  type DesignThread,
  type Exchange,
} from "@/features/design-room/room-sync";
import { memberOptions } from "@/features/work/responsibility";
import { QueryErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";

export function DesignAudit({ project }: { project: string }) {
  const roster = useQuery(memberOptions(project));
  const [selected, setSelected] = useState<string>();
  const [before, setBefore] = useState<number>();
  const threads = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "design-audit-index"],
    queryFn: ({ signal }) =>
      request<{ items: DesignThread[] }>(
        endpoint(project) + "/threads?audit=1",
        undefined,
        signal,
      ),
  });
  const items = threads.isSuccess ? threads.data.items : [];
  const thread = items.find((t) => t.id === selected);
  const exchanges = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "design-audit-discussion", selected, before],
    enabled: !!thread,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        audit: "1",
        before: String(before ?? Number.MAX_SAFE_INTEGER),
      });
      if (selected) params.set("thread", selected);
      return request<Exchange[]>(
        endpoint(project) + "/discussion?" + params,
        undefined,
        signal,
      );
    },
  });
  function person(id?: string) {
    return (
      roster.data?.items?.find((m) => m.user_id === id)?.email || id || "Legacy"
    );
  }
  const messages = exchanges.isSuccess ? exchanges.data : [];
  return (
    <section className="settings-panel" aria-labelledby="design-audit-heading">
      <h2 className="settings-panel-title" id="design-audit-heading">
        Design conversations
      </h2>
      <p className="text-sm text-muted-foreground">
        Read-only access to private Design messages, including archived threads.
      </p>
      <QueryErrorNotice query={threads} />
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Conversation to audit"
          className="max-w-full"
          value={thread ? "thread:" + thread.id : ""}
          onChange={(event) => {
            setSelected(
              event.target.value ? event.target.value.slice(7) : undefined,
            );
            setBefore(undefined);
          }}
        >
          <option value="">Choose a conversation</option>
          {items.map((t) => (
            <option key={t.id} value={"thread:" + t.id}>
              {person(t.owner_id)} · {t.title}
              {t.archived ? " (archived)" : ""}
            </option>
          ))}
        </NativeSelect>
        <Button
          variant="outline"
          disabled={!thread}
          onClick={() =>
            before ? setBefore(undefined) : void exchanges.refetch()
          }
        >
          Newest
        </Button>
        <Button
          variant="outline"
          disabled={messages.length < 12}
          onClick={() => setBefore(messages[0].revision)}
        >
          Older
        </Button>
      </div>
      {thread && (
        <>
          <QueryErrorNotice query={exchanges} />
          {exchanges.isPending && <p role="status">Loading messages…</p>}
          {exchanges.isSuccess && !messages.length && (
            <p role="status">No messages in this page.</p>
          )}
          <ol aria-label="Design audit messages" className="divide-y text-sm">
            {messages.map((turn) => (
              <li
                key={turn.revision}
                className="space-y-2 whitespace-pre-wrap py-3 [overflow-wrap:anywhere]"
              >
                <p className="font-medium">{person(turn.author)}</p>
                <p>{turn.question}</p>
                {turn.reply && (
                  <>
                    <p className="font-medium">Agent reply</p>
                    <p>{turn.reply}</p>
                  </>
                )}
                {turn.follow_up && <p>{turn.follow_up}</p>}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
