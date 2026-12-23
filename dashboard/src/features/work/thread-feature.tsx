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
import { featureStatus } from "@/features/delivery/feature-queue";
import { FeatureConversationButton } from "@/features/delivery/feature-conversation";
import { useFeatures, type Feature } from "@/features/delivery/feature-api";
import { privateContentOptions } from "@/shared/private-content";
import { workApi, type WorkItem } from "./api";
import { TicketCI } from "./ticket-ci";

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
  ticketTitle,
  description,
  canReadFirst,
}: {
  item: WorkItem;
  ticketTitle?: string;
  description?: string;
  canReadFirst: boolean;
}) {
  const project = item.project_id;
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
  const first = canReadFirst ? firstBrief(feature, original.data) : undefined;
  const changed = first && first !== feature.brief;
  const sameTitle = feature.title.trim() === ticketTitle?.trim();
  return (
    <>
      <section
        aria-label="Linked feature"
        className="grid min-w-0 gap-2 px-5 py-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <Link
            className="inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline"
            aria-label={"Open feature " + feature.title}
            title={feature.title}
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "team" }}
            search={{ feature: feature.id }}
          >
            <span>{sameTitle ? "Linked feature" : feature.title}</span>
            <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
          </Link>
          <span className="mr-auto text-xs text-muted-foreground">
            {featureStatus(feature)}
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
              <BriefDialog
                key={feature.revision}
                feature={feature}
                first={first}
              />
            </DialogContent>
          </Dialog>
        </div>
        {feature.example?.trim() &&
          feature.example.trim() !== description?.trim() && (
            <div className="grid gap-1">
              <h3 className="text-xs text-muted-foreground">
                Expected behavior
              </h3>
              <p className="whitespace-pre-wrap leading-relaxed">
                {feature.example}
              </p>
            </div>
          )}
      </section>
      <TicketCI feature={feature} />
    </>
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
