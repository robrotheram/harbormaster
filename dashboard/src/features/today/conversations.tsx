import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import {
  Bot,
  MessagesSquare,
  PencilRuler,
  Pin,
  Plus,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { updatedAgo } from "@/features/delivery/feature-queue";
import {
  setConversationPin,
  useNewDesignThread,
} from "@/features/work/thread-actions";
import { useFirstMessageTitles } from "@/features/work/thread-titles";
import { ErrorNotice, Modal } from "@/shared/components";
import { date } from "@/shared/format";
import { TooltipButton } from "@/shared/tooltip-button";
import type { Project } from "@/shared/types";
import type { DesignConversation, PersonalItem } from "./api";
import { profileLabel, workReference } from "./work-labels";
import { TodayCard } from "./today-card";

function NewChat({ projects }: { projects: Project[] }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState("");
  const project =
    projects.length === 1 ? projects[0] : projects.find((p) => p.id === choice);
  const design = useNewDesignThread(() => setOpen(false));
  if (!projects.length) return null;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          design.reset();
          setChoice("");
          setOpen(true);
        }}
      >
        <Plus aria-hidden /> New chat
      </Button>
      {open && (
        <Modal
          title="New chat"
          onClose={() => setOpen(false)}
          closeDisabled={design.isPending}
        >
          {projects.length > 1 ? (
            <label className="grid min-w-0 gap-1.5">
              Project
              <NativeSelect
                autoFocus
                value={project?.id ?? ""}
                disabled={design.isPending}
                onChange={(event) => {
                  design.reset();
                  setChoice(event.target.value);
                }}
              >
                <option value="" disabled>
                  Choose a project
                </option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            </label>
          ) : (
            <p className="wrap-anywhere text-muted-foreground">
              {project?.name}
            </p>
          )}
          {design.error && <ErrorNotice error={design.error} />}
          <div className="flex flex-wrap gap-2">
            {project && !design.isPending ? (
              <Button asChild>
                <Link
                  to="/projects/$projectId/$section"
                  params={{ projectId: project.id, section: "work" }}
                  search={{ work: "" }}
                >
                  <Bot aria-hidden /> New agent chat
                </Link>
              </Button>
            ) : (
              <Button disabled>
                <Bot aria-hidden /> New agent chat
              </Button>
            )}
            <Button
              variant="outline"
              disabled={!project || design.isPending}
              onClick={() => project && design.mutate(project.id)}
            >
              <PencilRuler aria-hidden /> New design
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

type Thread = {
  key: string;
  project: string;
  title: string;
  context: string;
  pinned: boolean;
} & (
  | { item: PersonalItem; design?: never }
  | { design: DesignConversation; item?: never }
);

const previewSize = 4;
const pageSize = 20;

export function ConversationsCard({
  projects,
  items,
  design,
  onPin,
}: {
  projects: Project[];
  items: PersonalItem[];
  design: DesignConversation[];
  onPin: () => Promise<unknown>;
}) {
  const [searching, setSearching] = useState(false);
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const trigger = useRef<HTMLButtonElement>(null);
  const pin = useMutation({
    gcTime: 0,
    mutationFn: ({
      project,
      key,
      pinned,
    }: Pick<Thread, "project" | "key" | "pinned">) =>
      setConversationPin(project, { key, pinned: !pinned }),
    onSuccess: onPin,
  });
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const rows: Thread[] = [];
  for (const item of items) {
    if (!item.chat) continue;
    const project = item.project_id;
    const workspace =
      item.space_name === "New workspace" ? undefined : item.space_name;
    rows.push({
      key: "work:" + item.id,
      project,
      item,
      title: item.title || workspace || profileLabel(item.profile) + " agent",
      context: workReference(item, names.get(project) ?? project),
      pinned: !!item.chat.pinned,
    });
  }
  for (const thread of design) {
    const project = thread.project_id;
    rows.push({
      key: "design:" + thread.id,
      project,
      design: thread,
      title: thread.title,
      context: (names.get(project) ?? project) + " / Design",
      pinned: !!thread.pinned,
    });
  }
  rows.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const eligible = rows.filter(
    (row) =>
      !filter ||
      (filter === "pinned"
        ? row.pinned
        : filter === "design"
          ? row.design
          : row.item),
  );
  const needle = term.trim().toLocaleLowerCase();
  // Opening Today reads metadata only. Expand the index to resolve private
  // titles for visible chats, or all eligible chats during a search.
  const candidates = searching
    ? needle
      ? eligible
      : eligible.slice(0, limit)
    : [];
  const titles = useFirstMessageTitles(
    candidates.flatMap(({ item }) =>
      item?.chat?.has_request && !item.title
        ? [{ project: item.project_id, id: item.id, version: item.updated_at }]
        : [],
    ),
  );
  const matches = eligible
    .map((row) => {
      const title = row.item && titles.get(row.project, row.item.id);
      return title ? { ...row, title } : row;
    })
    .filter(
      ({ item, title, context }) =>
        !needle ||
        [
          title,
          context,
          item?.space_name,
          item && profileLabel(item.profile),
        ].some((value) => value?.toLocaleLowerCase().includes(needle)),
    );
  const visible = matches.slice(0, searching ? limit : previewSize);
  function toggleSearch() {
    setSearching(!searching);
    setTerm("");
    setFilter("");
    setLimit(pageSize);
    if (searching) trigger.current?.focus();
  }
  return (
    <TodayCard
      title="Conversations"
      count={rows.length}
      controls={
        <div className="flex items-center gap-1">
          {(!!rows.length || searching) && (
            <TooltipButton
              ref={trigger}
              variant="ghost"
              size="icon"
              aria-label={
                searching ? "Close conversation search" : "Search conversations"
              }
              aria-expanded={searching}
              onClick={toggleSearch}
            >
              {searching ? <X aria-hidden /> : <Search aria-hidden />}
            </TooltipButton>
          )}
          <NewChat projects={projects} />
        </div>
      }
    >
      {searching && (
        <div
          className="flex flex-wrap gap-2 border-b py-3"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              toggleSearch();
            }
          }}
        >
          <Input
            autoFocus
            type="search"
            aria-label="Search conversations"
            placeholder="Search conversations…"
            className="h-8 min-w-0 flex-[1_1_13rem]"
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              setLimit(pageSize);
            }}
          />
          <NativeSelect
            aria-label="Filter conversations"
            size="sm"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setLimit(pageSize);
            }}
          >
            <option value="">All chats</option>
            <option value="agent">Agent chats</option>
            <option value="design">Design</option>
            <option value="pinned">Pinned</option>
          </NativeSelect>
        </div>
      )}
      {pin.error && <ErrorNotice error={pin.error} />}
      {!!titles.failed && (
        <div className="flex flex-wrap items-center gap-2 py-2 text-muted-foreground">
          Some conversation titles are unavailable.
          <Button
            variant="outline"
            size="sm"
            onClick={() => void titles.retry()}
            disabled={titles.retrying}
          >
            Retry titles
          </Button>
        </div>
      )}
      {!rows.length ? (
        <p className="py-5 text-muted-foreground">
          Start an agent chat or discuss a design.
        </p>
      ) : !visible.length ? (
        <p className="py-5 text-muted-foreground" role="status">
          {titles.pending
            ? "Searching conversations…"
            : "No matching conversations."}
        </p>
      ) : (
        <ul className="divide-y">
          {visible.map(
            ({
              key,
              project,
              item,
              design: thread,
              title,
              context,
              pinned,
            }) => {
              const Icon = thread ? PencilRuler : MessagesSquare;
              return (
                <li
                  key={project + "/" + key}
                  className="flex min-w-0 items-center gap-2"
                >
                  <Link
                    className="group -ml-3 flex min-h-16 min-w-0 flex-1 items-center gap-3 px-3 py-3 hover:bg-muted/60 focus-visible:bg-muted/60"
                    to="/projects/$projectId/$section"
                    params={{
                      projectId: project,
                      section: thread ? "conversations" : "work",
                    }}
                    search={
                      thread
                        ? {
                            view: "conversation",
                            thread: thread.id || undefined,
                          }
                        : { work: item.id, view: "conversation" }
                    }
                  >
                    <span
                      className={
                        "hidden size-9 shrink-0 items-center justify-center rounded-md sm:flex " +
                        (thread
                          ? "bg-violet-500/10 text-violet-700 dark:text-violet-300"
                          : "bg-cyan-500/10 text-cyan-700 dark:text-cyan-300")
                      }
                    >
                      <Icon aria-hidden size={18} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate font-medium group-hover:underline"
                        title={title}
                      >
                        {title}
                      </span>
                      <span className="mt-1 block truncate text-[13px] text-muted-foreground">
                        {context}
                      </span>
                    </span>
                    {item && (
                      <time
                        className="shrink-0 text-xs text-muted-foreground"
                        dateTime={item.updated_at}
                        title={date(item.updated_at)}
                      >
                        {updatedAgo(item.updated_at)}
                      </time>
                    )}
                  </Link>
                  <TooltipButton
                    variant="ghost"
                    size="icon-lg"
                    className={
                      pinned
                        ? "text-cyan-700 dark:text-cyan-300"
                        : "text-muted-foreground"
                    }
                    aria-label={`${pinned ? "Unpin" : "Pin"} thread ${title} in ${context}`}
                    aria-pressed={pinned}
                    aria-disabled={pin.isPending}
                    onClick={() => {
                      if (!pin.isPending) pin.mutate({ project, key, pinned });
                    }}
                  >
                    <Pin
                      aria-hidden
                      className={pinned ? "fill-current" : undefined}
                    />
                  </TooltipButton>
                </li>
              );
            },
          )}
        </ul>
      )}
      {matches.length > visible.length && (
        <Button
          className="my-2"
          size="sm"
          variant="ghost"
          onClick={() =>
            searching ? setLimit(limit + pageSize) : toggleSearch()
          }
        >
          {searching
            ? "Show more conversations"
            : `Browse all ${matches.length} conversations`}
        </Button>
      )}
    </TodayCard>
  );
}
