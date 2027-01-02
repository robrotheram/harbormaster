import { skipToken, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, RefreshCw, TriangleAlert } from "lucide-react";
import { ErrorNotice, State } from "@/shared/components";
import { date, label } from "@/shared/format";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { TooltipButton } from "@/shared/tooltip-button";
import { featureURL, type Feature, type ReviewLink } from "./feature-api";
import "./linked-reviews.css";

type Branch = { name: string; commit: string };
type CI = "passed" | "failed" | "pending" | "unavailable";
type Review = {
  provider: "github" | "gitlab";
  number: number;
  url: string;
  title: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  source: Branch;
  target: Branch;
  merge_commit?: string;
  ci: CI;
  checks: {
    name: string;
    state: CI | "skipped";
    commit: string;
    url?: string;
  }[];
};
export type LinkedReviewItem = {
  name: string;
  link: ReviewLink;
  url?: string;
  review?: Review;
  match:
    | "unavailable"
    | "no_candidate"
    | "target_changed"
    | "source_changed"
    | "matched"
    | "unpublished"
    | "merged";
};
type Response = { revision: number; items: LinkedReviewItem[] };

export function ProviderLink({
  url,
  name,
  requestURL,
}: {
  url?: string;
  name: string;
  requestURL?: string;
}) {
  const link = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !link ||
    link.protocol !== "https:" ||
    link.username ||
    link.password ||
    (requestURL !== undefined &&
      (!URL.canParse(requestURL) || link.origin !== new URL(requestURL).origin))
  )
    return <span>{name}</span>;
  return (
    <a href={link.href} target="_blank" rel="noopener noreferrer">
      <span>{name}</span> <ArrowUpRight aria-hidden="true" />
    </a>
  );
}

function Commit({ value }: { value: string }) {
  return value ? (
    <code title={value}>
      {value.slice(0, 8)}
      <span className="sr-only">{value.slice(8)}</span>
    </code>
  ) : (
    <small>Unknown commit</small>
  );
}

function Checks({ review }: { review: Review }) {
  const { checks, ci } = review;
  const summary = (
    <span className={ci === "failed" ? "text-destructive" : undefined}>
      Source CI {ci}
    </span>
  );
  if (!checks.length) return <div className="feature-hint">{summary}</div>;
  return (
    <details className="linked-checks">
      <summary>
        {summary} · {checks.length} {checks.length === 1 ? "check" : "checks"}
      </summary>
      <ul>
        {checks.map((check, i) => (
          <li key={i}>
            <ProviderLink
              url={check.url}
              name={check.name}
              requestURL={review.url}
            />
            <div className="feature-actions">
              <Commit value={check.commit} />
              <span
                className={
                  check.state === "failed" ? "text-destructive" : undefined
                }
              >
                {label(check.state)}
              </span>
            </div>
            {check.commit !== review.source.commit && (
              <small>CI ran on a different commit.</small>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function comparison(item: LinkedReviewItem, feature: Feature) {
  const version = feature.snapshot?.number;
  const candidate = version ? "candidate " + version : "the candidate";
  const repo = feature.snapshot?.repositories.find((r) => r.name === item.name);
  switch (item.match) {
    case "merged":
      return version
        ? `Verify the merged files against ${candidate}.`
        : "Verify the merged files before release.";
    case "matched":
      return `Source and target match ${candidate}.`;
    case "source_changed":
      return `Source changed since ${candidate}.`;
    case "target_changed": {
      const previous = repo?.branch
        ? ` (${repo.branch} at ${repo.target.slice(0, 8)})`
        : "";
      return `Target differs from ${candidate}${previous}.`;
    }
    case "unpublished":
      return "The candidate has no single published commit to compare with CI.";
    case "no_candidate":
      return "Checks apply to the remote source commit.";
    case "unavailable":
      return item.review
        ? "Could not verify the candidate against this request."
        : "Could not read this request. Check the number and repository access.";
  }
}

function LinkedReview({
  item,
  feature,
}: {
  item: LinkedReviewItem;
  feature: Feature;
}) {
  const { review } = item;
  const provider = review?.provider === "github" ? "GitHub #" : "GitLab !";
  const name = review
    ? provider + review.number + " · " + review.title
    : "Request " + item.link.number;
  const warning = [
    "source_changed",
    "target_changed",
    "unavailable",
    "unpublished",
  ].includes(item.match);
  return (
    <article className="linked-review">
      <div className="feature-actions">
        <h4>{item.name || "Project root"}</h4>
        <State
          value={
            review
              ? review.state === "open" && review.draft
                ? "draft"
                : review.state
              : "unavailable"
          }
        />
      </div>
      <ProviderLink url={review?.url || item.url} name={name} />
      {review && (
        <dl>
          <dt>From</dt>
          <dd>
            <bdi>{review.source.name}</bdi>
            <Commit value={review.source.commit} />
          </dd>
          <dt>Into</dt>
          <dd>
            <bdi>{review.target.name}</bdi>
            <Commit value={review.target.commit} />
          </dd>
          {review.merge_commit && (
            <>
              <dt>Merge</dt>
              <dd>
                <Commit value={review.merge_commit} />
              </dd>
            </>
          )}
        </dl>
      )}
      <div className={warning ? "linked-warning" : "feature-hint"}>
        {warning && <TriangleAlert aria-hidden="true" size={15} />}
        {comparison(item, feature)}
      </div>
      {review && <Checks review={review} />}
    </article>
  );
}

export function useLinkedReviews(feature?: Feature, poll = false) {
  const { project_id, id, revision, reviews } = feature ?? {};
  const linked = Object.keys(reviews || {}).length > 0;
  const query = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project_id, "reviews", id, revision],
    queryFn: feature
      ? ({ signal }) =>
          request<Response>(
            featureURL(feature.project_id) +
              "/" +
              encodeURIComponent(feature.id) +
              "/reviews",
            undefined,
            signal,
            20_000,
          )
      : skipToken,
    enabled: linked,
    refetchInterval: poll && linked ? 15_000 : false,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const items =
    query.data && query.data.revision === revision && !query.isError
      ? query.data.items
      : undefined;
  return { linked, query, items };
}

export function LinkedReviews({ feature }: { feature: Feature }) {
  const { linked, query, items } = useLinkedReviews(feature);
  if (!linked) return null;
  const merged =
    items?.filter((item) => item.review?.state === "merged").length ?? 0;
  return (
    <section className="feature-section" aria-label="Linked reviews">
      <div className="feature-actions">
        <h3>Linked reviews</h3>
        <small role="status">
          {query.isFetching
            ? "Checking…"
            : items &&
              "Checked " + date(new Date(query.dataUpdatedAt).toISOString())}
        </small>
        <TooltipButton
          variant="ghost"
          size="icon"
          aria-label="Refresh linked reviews"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden="true" />
        </TooltipButton>
      </div>
      {query.isError ? (
        <ErrorNotice
          error={query.error}
          message="Could not load the linked reviews. Refresh to try again."
        />
      ) : query.data && !items ? (
        <p role="status">
          The feature changed. Refresh to check its latest reviews.
        </p>
      ) : (
        <>
          {items && merged > 0 && merged < items.length && (
            <p className="feature-alert" role="status">
              {merged} of {items.length} requests marked merged. Retest the
              combined change before release.
            </p>
          )}
          {items?.map((item) => (
            <LinkedReview key={item.name} feature={feature} item={item} />
          ))}
        </>
      )}
    </section>
  );
}
