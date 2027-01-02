import {
  CircleCheck,
  CircleX,
  Clock3,
  HelpCircle,
  RefreshCw,
} from "lucide-react";
import { date, label } from "@/shared/format";
import { TooltipButton } from "@/shared/tooltip-button";
import type { WorktreeReview } from "../project-files/api";
import type { Feature } from "../delivery/feature-api";
import {
  ProviderLink,
  useLinkedReviews,
  type LinkedReviewItem,
} from "../delivery/linked-reviews";

// Poll only while a local decision is open. The API rechecks the exact
// revision and the provider results on both approval and integration.
export function useCIHold(feature?: Feature, data?: WorktreeReview) {
  const required =
    feature?.review_policy === "require_ci"
      ? Object.keys(feature.reviews ?? {}).filter((name) =>
          feature.stage === "accepted"
            ? feature.snapshot?.repositories.some(
                (r) => r.name === name && r.changed,
              )
            : !data?.repositories ||
              data.repositories.some((r) => r.name === name && r.pending),
        )
      : [];
  const { items, query } = useLinkedReviews(
    required.length && feature?.review_links_confirmed ? feature : undefined,
    true,
  );
  if (!required.length) return;
  if (!feature?.review_links_confirmed)
    return "A project administrator must confirm the review links in CI & targets.";
  if (query.isPending) return "Checking CI builds…";
  for (const name of required) {
    const row = items?.find((item) => item.name === name);
    if (!row?.review || row.review.ci === "unavailable")
      return "CI results are unavailable. Check the linked request and repository access.";
    if (row.review.ci === "failed")
      return "A CI build failed. Check the linked feature for results.";
    if (row.review.ci !== "passed")
      return "Waiting for linked CI builds to pass.";
    const repo = data?.repositories?.find((r) => r.name === name);
    if (
      row.review.state !== "open" ||
      (feature.stage === "accepted" && row.match !== "matched") ||
      (feature.stage === "building" &&
        repo &&
        (repo.head !== row.review.source.commit ||
          repo.branch !== row.review.target.name ||
          repo.target !== row.review.target.commit))
    )
      return "Check that the linked request is open and matches the current revision.";
  }
}

// A provider result describes the request's source, not an approval of this task.
function comparison(item: LinkedReviewItem, feature: Feature) {
  const { review } = item;
  if (!review) return "Check the request number and repository access.";
  switch (item.match) {
    case "target_changed":
      return "Target changed since the feature test.";
    case "source_changed":
      return "Source changed since the feature test.";
    case "unpublished":
      return "No published commit matches this candidate.";
    case "unavailable":
      return "Could not compare this request with the candidate.";
    case "no_candidate":
      return "Checks apply to the remote source commit.";
    case "matched":
      if (feature.freshness === "unavailable")
        return "Could not verify the current task files.";
      if (feature.freshness) return "The tested revision is out of date.";
  }
  if (review.checks.some((check) => check.commit !== review.source.commit))
    return "Some checks ran on a different commit.";
}

const statusIcon = {
  passed: CircleCheck,
  failed: CircleX,
  pending: Clock3,
  unavailable: HelpCircle,
};

function RequestChecks({
  item,
  feature,
}: {
  item: LinkedReviewItem;
  feature: Feature;
}) {
  const { review } = item;
  const name = review
    ? (review.provider === "github" ? "GitHub PR #" : "GitLab MR !") +
      review.number
    : "Request " + item.link.number;
  const state = review?.ci ?? "unavailable";
  const Icon = statusIcon[state];
  const note = comparison(item, feature);
  const failed =
    review?.checks.filter(
      (check) =>
        check.state === "failed" && check.commit === review.source.commit,
    ) ?? [];
  return (
    <li className="grid min-w-0 gap-1 py-2 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {item.name && <span className="font-medium">{item.name}</span>}
        <ProviderLink url={review?.url || item.url} name={name} />
        <span
          className={
            "ml-auto inline-flex items-center gap-1 text-xs font-medium " +
            (state === "failed"
              ? "text-destructive"
              : state === "passed" && !note
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-muted-foreground")
          }
        >
          <Icon aria-hidden className="size-3.5" />
          {state === "passed" && note ? "Source passed" : label(state)}
        </span>
      </div>
      {review && (
        <p className="text-xs text-muted-foreground">
          {review.state !== "open"
            ? label(review.state) + " · "
            : review.draft && "Draft · "}
          <bdi className="font-mono">{review.source.name}</bdi> →{" "}
          <bdi className="font-mono">{review.target.name}</bdi>
        </p>
      )}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {failed.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-destructive">
          {failed.slice(0, 2).map((check, i) => (
            <ProviderLink
              key={i}
              url={check.url}
              requestURL={review?.url}
              name={check.name}
            />
          ))}
          {failed.length > 2 && <span>+{failed.length - 2} more failed</span>}
        </div>
      )}
    </li>
  );
}

export function TicketCI({ feature }: { feature: Feature }) {
  const { linked, query, items } = useLinkedReviews(feature);
  if (!linked) return null;
  return (
    <section aria-label="CI checks" className="grid min-w-0 gap-2 px-5 py-4">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <h3 className="mr-auto text-[13px] font-medium text-foreground">
          CI checks
        </h3>
        <span role="status">
          {query.isFetching
            ? "Checking…"
            : items &&
              "Checked " + date(new Date(query.dataUpdatedAt).toISOString())}
        </span>
        <TooltipButton
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh CI checks"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden />
        </TooltipButton>
      </div>
      {query.isError ? (
        <p role="alert" className="text-xs text-destructive">
          Could not load CI checks. Refresh to try again.
        </p>
      ) : query.data && !items ? (
        <p role="status" className="text-xs">
          The feature changed. Refresh to check its latest reviews.
        </p>
      ) : (
        items && (
          <ul className="min-w-0 divide-y text-[13px] wrap-anywhere [&_a]:inline-flex [&_a]:max-w-full [&_a]:items-center [&_a]:gap-1 [&_a]:underline-offset-4 [&_a:hover]:underline [&_svg]:size-3.5 [&_svg]:shrink-0">
            {items.map((item) => (
              <RequestChecks key={item.name} item={item} feature={feature} />
            ))}
          </ul>
        )
      )}
    </section>
  );
}
