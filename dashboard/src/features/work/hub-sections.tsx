import { Button } from "@/components/ui/button";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  Clock3,
  FolderKanban,
  History,
  LoaderCircle,
  MessagesSquare,
  PencilRuler,
  Pin,
  Archive,
  Files,
} from "lucide-react";
import { FeatureConversationButton } from "@/features/delivery/feature-conversation";
import {
  featureStatus,
  reviewActivity,
} from "@/features/delivery/feature-queue";
import { linkedTaskTarget } from "./thread-context";
import { type HubRow, type SectionStats, sections } from "./hub-model";
import { usePersonalWork } from "./personal-work";

const icons = {
  attention: CircleAlert,
  pinned: Pin,
  running: LoaderCircle,
  pending: Clock3,
  design: PencilRuler,
  recent: History,
  archived: Archive,
};

export function GroupPicker() {
  const { byFeature, setByFeature } = usePersonalWork();
  return (
    <div role="group" aria-label="Group conversations" className="hub-picker">
      <Button
        variant="ghost"
        className="h-auto rounded-none border-0"
        type="button"
        aria-pressed={!byFeature}
        onClick={() => setByFeature(false)}
      >
        <MessagesSquare size={15} /> Activity
      </Button>
      <Button
        variant="ghost"
        className="h-auto rounded-none border-0"
        type="button"
        aria-pressed={byFeature}
        onClick={() => setByFeature(true)}
      >
        <FolderKanban size={15} /> By feature
      </Button>
    </div>
  );
}

export function HubHeading({
  id,
  project,
  group,
  stats,
  closed,
  toggle,
  searching,
  full,
}: {
  id: string;
  project: string;
  group: HubRow[];
  stats: SectionStats;
  closed: boolean;
  toggle: () => void;
  searching: boolean;
  full: boolean;
}) {
  const { count: total, running, personal, decisions } = stats;
  const feature = id.startsWith("feature:") ? group[0].feature : undefined;
  const name = id as keyof typeof sections;
  const Icon = feature ? FolderKanban : icons[name];
  const title = feature?.title || sections[name];
  return (
    <div className="hub-heading">
      <Button
        variant="ghost"
        type="button"
        className="thread-group-toggle h-auto min-h-8 shrink justify-start aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
        aria-expanded={!closed}
        disabled={searching}
        onClick={toggle}
      >
        <ChevronDown size={14} />
        <Icon size={15} />
        <span className="truncate" title={title}>
          {title}
        </span>
        <span className="group-count">
          {group.length}
          {total > group.length && " of " + total}
        </span>
        {feature && decisions > 0 && full && (
          <span className="group-decisions">{decisions} for you</span>
        )}
        {id !== "running" && running > 0 && (
          <span className="group-live">
            {running} running{personal < running && " · " + personal + " yours"}
          </span>
        )}
      </Button>
      {feature && full && (
        <div className="hub-feature-links">
          <Link
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "team" }}
            search={{ feature: feature.id }}
            aria-label={"Open feature " + feature.title}
          >
            Open feature <ArrowUpRight size={13} />
          </Link>
          {!group.some((r) => r.thread?.feature_id) && (
            <FeatureConversationButton project={project} feature={feature} />
          )}
        </div>
      )}
    </div>
  );
}

// A member assigned a decision can inspect the shared evidence directly.
// This entry is deliberately separate from all private conversation controls.
export function SharedEntry({
  row,
  project,
  byFeature,
}: {
  row: HubRow;
  project: string;
  byFeature: boolean;
}) {
  const card = row.sharedTask;
  const feature = row.sharedFeature;
  const Icon = card ? Files : FolderKanban;
  const target = card ? linkedTaskTarget(card) : undefined;
  const status = card
    ? card.work.state === "blocked"
      ? "Waiting for capacity"
      : reviewActivity(card, row.feature)
    : featureStatus(feature!);
  const name = byFeature && feature ? "Feature brief" : row.title;
  const facts = [
    card && row.task,
    target?.label || "Shared feature",
    card && !byFeature && row.feature?.title,
    feature?.services?.join(" · "),
    row.owner,
    status,
  ].filter(Boolean);
  return (
    <div className="project-thread-row hub-shared" data-action={!!row.action}>
      <Link
        className="conversation-work-item thread-row"
        to="/projects/$projectId/$section"
        params={{ projectId: project, section: target?.section ?? "team" }}
        search={target?.search ?? { feature: feature!.id }}
      >
        <span className="thread-type-icon">
          <Icon size={15} />
        </span>
        <span className="thread-list-content">
          <span className="conversation-work-name">{name}</span>
          <span className="thread-facts">
            {facts.map((fact, i) => (
              <span className="truncate" key={i}>
                {fact}
              </span>
            ))}
          </span>
        </span>
        <span className="hub-action">
          {row.action ||
            (target?.label === "Shared outputs"
              ? "View outputs"
              : card
                ? "Open task"
                : "View brief")}{" "}
          <ArrowUpRight size={14} />
        </span>
      </Link>
      {feature && !byFeature && (
        <FeatureConversationButton project={project} feature={feature} />
      )}
    </div>
  );
}
