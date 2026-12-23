import { useRef, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, PanelRightOpen, Ticket } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { label } from "@/shared/format";
import type { BoardCard } from "../delivery/board-api";
import { teamActivity, dependencyMode } from "../delivery/team-state";
import { PriorityPill, taskReference } from "../delivery/task-controls";
import { TicketMarkdown } from "../delivery/ticket-description";
import { ProviderLink } from "../delivery/linked-reviews";
import type { WorkItem } from "./api";
import type { Roster } from "./responsibility";
import { workStage, workStatus } from "./stages";

type TicketProps = {
  card: BoardCard;
  cards: ReadonlyMap<string, BoardCard>;
  roster?: Roster;
};

function TicketContent({ card, cards, roster }: TicketProps) {
  const { source, description, owner, owner_id, priority, work } = card;
  const member = (id: string) =>
    id === roster?.user_id
      ? "You"
      : roster?.items.find((m) => m.user_id === id)?.email || "Project member";
  return (
    <section
      aria-label="Ticket details"
      className="grid min-w-0 gap-4 px-5 pb-5"
    >
      {description?.trim() && (
        <section
          className="min-w-0 text-sm leading-relaxed"
          aria-label="Description"
        >
          <TicketMarkdown content={description} />
        </section>
      )}
      <dl className="ticket-properties">
        <div>
          <dt>Assignee</dt>
          <dd>{owner || (owner_id ? member(owner_id) : "Unassigned")}</dd>
        </div>
        <div>
          <dt>Priority</dt>
          <dd>
            <PriorityPill priority={priority} />
          </dd>
        </div>
        {work.reviewer_id && (
          <div>
            <dt>Reviewer</dt>
            <dd>{member(work.reviewer_id)}</dd>
          </div>
        )}
      </dl>
      {source && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
          <ProviderLink
            url={source.url}
            name={source.repository + " #" + source.number}
          />
          <span className="text-muted-foreground">{label(source.state)}</span>
          {(source.error || card.dirty) && (
            <span className="text-muted-foreground">
              {source.error ? "Sync failed" : "Local changes"}
            </span>
          )}
        </div>
      )}
      {!!card.dependencies?.length && (
        <details className="text-[13px]">
          <summary className="cursor-pointer text-muted-foreground">
            Related tickets ({card.dependencies.length})
          </summary>
          <ul className="mt-2 grid gap-2">
            {card.dependencies.map((id) => {
              const related = cards.get(id);
              if (!related) return <li key={id}>Ticket unavailable</li>;
              const mode = dependencyMode(card, id);
              return (
                <li key={id}>
                  <Link
                    to="/projects/$projectId/$section"
                    params={{ projectId: card.project_id, section: "team" }}
                    search={{ work: id }}
                    className="font-medium hover:underline"
                  >
                    {taskReference(related)} {related.title || "Task"}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {teamActivity(related)}
                    {mode === "integrated"
                      ? " · Requires integration"
                      : mode === "decision"
                        ? " · Requires approval"
                        : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </section>
  );
}

export function ThreadDetails({
  item,
  title,
  card,
  cards,
  roster,
  open,
  onOpenChange,
  children,
}: Omit<TicketProps, "card"> & {
  item: WorkItem;
  title?: string;
  card?: BoardCard;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const number = card?.number;
  const Icon = number ? Ticket : PanelRightOpen;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <TooltipButton
          variant="outline"
          className="thread-context-task"
          aria-label={
            number ? "Task details for ticket #" + number : "Task details"
          }
        >
          <Icon aria-hidden />
          {number ? (
            <span>
              <span className="thread-ticket-label">Ticket </span>#{number}
            </span>
          ) : (
            "Details"
          )}
        </TooltipButton>
      </SheetTrigger>
      <SheetContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          heading.current?.focus();
        }}
        className="thread-details-sheet flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg"
      >
        <SheetHeader className="gap-3 p-5 pr-12">
          <SheetDescription className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
            {card && (
              <Link
                className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                to="/projects/$projectId/$section"
                params={{ projectId: item.project_id, section: "team" }}
                search={{ work: item.id }}
                aria-label={
                  number ? "Open ticket #" + number : "Open ticket on board"
                }
              >
                <Ticket className="size-4" aria-hidden />
                Ticket {number ? "#" + number : "on board"}
                <ArrowUpRight className="size-3.5" aria-hidden />
              </Link>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="thread-state"
                data-stage={workStage(item.state)}
                data-state={item.state}
              />
              {card
                ? teamActivity({ ...card, work: item })
                : label(workStatus(item.state))}
            </span>
            {(item.archived || card?.stage === "archived") && (
              <span>Archived</span>
            )}
          </SheetDescription>
          <SheetTitle
            ref={heading}
            tabIndex={-1}
            className="text-xl leading-snug font-semibold tracking-tight wrap-anywhere outline-none"
          >
            {card?.title || title || "Task details"}
          </SheetTitle>
        </SheetHeader>
        <div className="grid min-w-0 grid-cols-1 divide-y text-sm wrap-anywhere">
          {card && <TicketContent card={card} cards={cards} roster={roster} />}
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}
