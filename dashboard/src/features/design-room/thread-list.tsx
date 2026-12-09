import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  CornerDownRight,
  MessageSquare,
  Pencil,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ThreadListControls,
  ThreadRowTooltip,
} from "@/features/work/thread-panel";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorNotice } from "@/shared/components";
import { Input } from "@/components/ui/input";
import type { DesignThread } from "./room-sync";

export const mainThread: DesignThread = { id: "", title: "Main conversation" };

const threadFilters = {
  active: { label: "Active threads", Icon: MessageSquare },
  archived: { label: "Archived threads", Icon: Archive },
};

function threadRows(threads: DesignThread[], archived: boolean) {
  const all = [mainThread, ...threads];
  const titles = new Map(all.map((t) => [t.id, t.title]));
  const visible = all.filter((t) => !!t.archived === archived);
  const visibleIDs = new Set(visible.map((t) => t.id));
  const children = new Map<string, DesignThread[]>();
  const stack: { thread: DesignThread; depth: number; parent: string }[] = [];
  for (const thread of visible) {
    const parent = thread.parent_id ?? "";
    if (!thread.fork_revision || !visibleIDs.has(parent)) {
      stack.push({
        thread,
        depth: 0,
        parent: thread.fork_revision
          ? (titles.get(parent) ?? "a deleted thread")
          : "",
      });
    } else {
      const forks = children.get(parent) ?? [];
      forks.push(thread);
      children.set(parent, forks);
    }
  }
  const rows = [];
  while (stack.length) {
    const row = stack.pop()!;
    rows.push(row);
    for (const fork of children.get(row.thread.id) ?? []) {
      stack.push({
        thread: fork,
        depth: row.depth + 1,
        parent: row.thread.title,
      });
    }
  }
  return rows;
}

export function DesignThreadList({
  project,
  threads,
  active,
  busy,
  deleteAction,
  archiveDisabled,
  onArchive,
  error,
  onNew,
  onSelect,
  compact,
  hideButton,
  search,
  setSearch,
  archived,
  setArchived,
}: {
  project: string;
  threads: DesignThread[];
  active: string;
  busy: boolean;
  deleteAction: ReactNode;
  archiveDisabled: (id: string) => boolean;
  onArchive: (thread: DesignThread) => Promise<void>;
  error?: unknown;
  onNew: () => void;
  onSelect: () => void;
  archived: boolean;
  setArchived: (archived: boolean) => void;
  compact: boolean;
  hideButton?: ReactNode;
  search: string;
  setSearch: (search: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLAnchorElement>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const query = search.trim().toLocaleLowerCase();
  const rows = threadRows(threads, archived).filter(({ thread }) =>
    thread.title.toLocaleLowerCase().includes(query),
  );
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active, compact]);
  const items = rows.map(({ thread, depth, parent }) => {
    const Icon = thread.fork_revision ? CornerDownRight : MessageSquare;
    const icon = (
      <span className="thread-type-icon" aria-hidden="true">
        <Icon size={15} />
      </span>
    );
    const description = parent ? "Fork of " + parent : undefined;
    const name = <span className="conversation-work-name">{thread.title}</span>;
    const current = thread.id === active;
    const link = (
      <Link
        key={thread.id}
        ref={current ? selected : undefined}
        to="/projects/$projectId/$section"
        params={{ projectId: project, section: "design" }}
        search={{ view: "conversation", thread: thread.id || undefined }}
        resetScroll={false}
        activeOptions={{ exact: true, explicitUndefined: true }}
        className={`conversation-work-item ${compact ? "" : "thread-row"} ${current ? "is-selected" : ""}`}
        aria-current={current ? "page" : undefined}
        aria-label={compact ? thread.title : undefined}
        aria-description={description}
        title={
          compact
            ? undefined
            : [thread.title, description].filter(Boolean).join(" · ")
        }
        style={
          !compact && depth && !query
            ? { paddingInlineStart: 8 + Math.min(depth, 3) * 12 }
            : undefined
        }
        onClick={(e) => {
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) onSelect();
        }}
      >
        {icon}
        {!compact && <span className="thread-list-content">{name}</span>}
      </Link>
    );
    if (compact) {
      return (
        <ThreadRowTooltip
          key={thread.id}
          details={
            <>
              {icon}
              <span className="thread-list-content">
                {name}
                {description && (
                  <span className="conversation-work-meta">{description}</span>
                )}
              </span>
            </>
          }
        >
          {link}
        </ThreadRowTooltip>
      );
    }
    const action = thread.archived ? "Restore" : "Archive";
    const ActionIcon = thread.archived ? ArchiveRestore : Archive;
    return (
      <div key={thread.id} className="design-thread-row">
        {link}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="design-thread-archive"
          aria-label={action + " " + thread.title}
          title={action + " thread"}
          disabled={archiveDisabled(thread.id)}
          onClick={async (event) => {
            const row = event.currentTarget.parentElement;
            const fallback =
              row?.nextElementSibling?.querySelector("a") ??
              row?.previousElementSibling?.querySelector("a") ??
              filterTrigger.current;
            await onArchive(thread);
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) {
                (row?.isConnected ? row.querySelector("a") : fallback)?.focus();
              }
            });
          }}
        >
          <ActionIcon aria-hidden="true" />
        </Button>
      </div>
    );
  });
  if (compact) return <>{items}</>;
  const filter = archived ? "archived" : "active";
  const { label, Icon: FilterIcon } = threadFilters[filter];
  return (
    <nav className="conversation-worklist" aria-label="Conversation threads">
      <ThreadListControls
        onNew={onNew}
        disabled={busy}
        hideButton={hideButton}
        searchProps={{
          type: "search",
          value: search,
          onChange: (e) => setSearch(e.target.value),
          onKeyDown: (e) => {
            if (e.key === "Enter") list.current?.querySelector("a")?.focus();
          },
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={filterTrigger}
            type="button"
            variant="outline"
            className="conversation-status-filter h-9 w-full justify-start font-normal"
            aria-label={`Filter threads by status: ${label}`}
          >
            <FilterIcon
              className="size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            {label}
            <ChevronDown
              className="ml-auto size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="thread-filter-options w-(--radix-dropdown-menu-trigger-width)"
        >
          <DropdownMenuRadioGroup
            value={filter}
            onValueChange={(value) => setArchived(value === "archived")}
          >
            {Object.entries(threadFilters).map(([value, { label, Icon }]) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                indicator="none"
                className="data-[state=checked]:font-medium"
              >
                <Icon
                  className="size-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {!!error && <ErrorNotice error={error} />}
      <div ref={list} className="conversation-work-items">
        {items}
        {!rows.length && (
          <p className="conversation-muted" role="status">
            {archived && !query ? "No archived threads" : "No matching threads"}
          </p>
        )}
      </div>
      {rows.some(({ thread }) => thread.id === active) && deleteAction}
    </nav>
  );
}

export function DesignThreadTitle({
  thread,
  busy,
  rename,
}: {
  thread: DesignThread;
  busy: boolean;
  rename: (previous: string, name: string) => Promise<boolean>;
}) {
  const [edit, setEdit] = useState<{ original: string; value: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    setEdit(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  if (edit) {
    const name = edit.value.trim();
    const valid = name && new TextEncoder().encode(name).length <= 160;
    return (
      <form
        className="design-thread-title-edit"
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            valid &&
            !busy &&
            (name === edit.original || (await rename(edit.original, name)))
          )
            close();
        }}
      >
        <h1 id="design-room-title" className="sr-only">
          {thread.title}
        </h1>
        <Input
          aria-label="Thread name"
          maxLength={160}
          autoFocus
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !busy) {
              e.preventDefault();
              close();
            }
          }}
          value={edit.value}
          onChange={(e) => setEdit({ ...edit, value: e.target.value })}
        />
        <Button
          type="submit"
          size="icon-sm"
          variant="ghost"
          aria-label="Save thread name"
          disabled={!valid || busy}
        >
          <Check />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Cancel rename"
          disabled={busy}
          onClick={close}
        >
          <X />
        </Button>
      </form>
    );
  }
  return (
    <div className="design-thread-title">
      <h1 id="design-room-title" title={thread.title}>
        {thread.title}
      </h1>
      {!!thread.id && (
        <Button
          ref={trigger}
          variant="ghost"
          size="icon-xs"
          aria-label="Rename thread"
          title="Rename thread"
          disabled={busy}
          onClick={() =>
            setEdit({ original: thread.title, value: thread.title })
          }
        >
          <Pencil />
        </Button>
      )}
    </div>
  );
}
