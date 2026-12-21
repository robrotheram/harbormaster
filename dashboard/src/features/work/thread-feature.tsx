import { Textarea } from "@/components/ui/textarea";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Copy, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FeatureConversationButton } from "@/features/delivery/feature-conversation";
import { useFeatures, type Feature } from "@/features/delivery/feature-api";
import { privateContentOptions } from "@/shared/private-content";
import { workApi, type WorkItem } from "./api";
import type { Roster } from "./responsibility";

// Only the first request has a known relationship to the dispatched brief.
// Follow-up messages can include pasted excerpts from any revision.
export function firstBrief(feature: Feature, request?: string) {
  if (!request) return;
  const versions = [...(feature.briefs || []), feature];
  for (const match of request.matchAll(/^## Feature brief (\d+) · (.+)$/gm)) {
    const number = Number(match[1]);
    const brief = versions[number - 1];
    if (
      brief?.title === match[2] &&
      request.startsWith(
        match[0] +
          "\n\nExpected behavior\n" +
          brief.example +
          "\n\nOut of scope\n",
        match.index,
      )
    )
      return number;
  }
}

function fields(f: Feature) {
  return [
    ["Expected behavior", f.example],
    ["Out of scope", f.exclusions || "None specified"],
    ["Services to edit", f.services.join(", ") || "None specified"],
    ["Test only", f.test_services.join(", ")],
    ["Contracts", f.contracts.join(", ")],
    ["Risk", f.risk],
    ["Design", f.design],
    ...f.history
      .filter((e) => e.action === "decision")
      .map((e) => ["Design decision", e.note]),
  ].filter(([, text]) => !!text);
}

export function briefText(f: Feature) {
  return [
    `## Feature brief ${f.brief} · ${f.title}`,
    ...fields(f).map(([name, text]) => name + "\n" + text),
  ].join("\n\n");
}

export function ThreadFeature({
  item,
  roster,
  local,
  canReadFirst,
}: {
  item: WorkItem;
  roster?: Roster;
  local: boolean;
  canReadFirst: boolean;
}) {
  const { project_id: project, controller_id: controller } = item;
  const features = useFeatures(project);
  const feature = features.data?.items.find((f) =>
    f.work_ids.includes(item.id),
  );
  const original = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "thread-title", item.id, "first"],
    queryFn: ({ signal }) =>
      workApi.instruction(project, item.id, signal, "first"),
    enabled:
      canReadFirst &&
      !!item.latest_attempt_id &&
      !!feature &&
      feature.brief > 1,
    staleTime: "static",
    retry: false,
  });
  if (!feature) return null;
  const name = !controller
    ? local
      ? "Local operator"
      : "Unassigned"
    : controller === roster?.user_id
      ? "You"
      : roster?.items.find((m) => m.user_id === controller)?.email ||
        "Project member";
  const first = canReadFirst ? firstBrief(feature, original.data) : undefined;
  const changed = first && first !== feature.brief;
  return (
    <section
      aria-label="Linked feature"
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/30 px-[var(--thread-gutter)] py-1 text-xs"
    >
      <Link
        className="flex min-w-0 flex-[1_1_10rem] items-center gap-1 font-medium hover:underline"
        title={feature.title}
        to="/projects/$projectId/$section"
        params={{ projectId: project, section: "team" }}
        search={{ feature: feature.id }}
      >
        <span className="sr-only">Open feature</span>
        <span className="truncate">{feature.title}</span>
        <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
      </Link>
      <span className="max-w-full truncate text-muted-foreground" title={name}>
        Controller · {name}
      </span>
      <Dialog>
        <DialogTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-auto whitespace-normal py-1"
          >
            <FileText aria-hidden />
            {changed ? `First request · brief ${first} → ` : ""}Brief{" "}
            {feature.brief}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[85dvh] overflow-y-auto [overflow-wrap:anywhere]">
          <BriefDialog key={feature.revision} feature={feature} first={first} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

function BriefDialog({ feature, first }: { feature: Feature; first?: number }) {
  const [status, setStatus] = useState<"copied" | "manual">();
  return (
    <>
      <DialogHeader className="pr-5">
        <DialogTitle>
          Brief {feature.brief} · {feature.title}
        </DialogTitle>
        <DialogDescription>
          {first &&
            first !== feature.brief &&
            `The first request used brief ${first}. `}
          Copy the changes you want to include in your next message. Editing the
          brief leaves a running task unchanged.
        </DialogDescription>
      </DialogHeader>
      <dl className="grid gap-3 text-sm">
        {fields(feature).map(([name, value], i) => (
          <div key={i}>
            <dt className="mb-1 font-medium">{name}</dt>
            <dd className="whitespace-pre-wrap text-muted-foreground">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(briefText(feature));
              setStatus("copied");
            } catch {
              setStatus("manual");
            }
          }}
        >
          <Copy aria-hidden /> Copy brief
        </Button>
        <FeatureConversationButton
          project={feature.project_id}
          feature={feature}
        />
        <span role="status" className="text-xs">
          {status === "copied"
            ? "Brief copied"
            : status === "manual" &&
              "Select the text below to copy it manually."}
        </span>
      </div>
      {status === "manual" && (
        <Textarea
          className="min-h-28"
          aria-label="Brief text"
          readOnly
          value={briefText(feature)}
          onFocus={(e) => e.target.select()}
        />
      )}
    </>
  );
}
