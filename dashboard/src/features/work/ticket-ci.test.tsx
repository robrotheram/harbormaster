import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Feature } from "../delivery/feature-api";
import type { LinkedReviewItem } from "../delivery/linked-reviews";
import { TicketCI } from "./ticket-ci";

vi.mock("@/shared/fullscreen", () => ({
  useFullscreenPortal: () => undefined,
}));

const link = { connection_id: "office", number: 43 };
const feature: Feature = {
  id: "login",
  project_id: "shop",
  title: "Sign in",
  revision: 2,
  reviews: { web: link },
  example: "Accept valid credentials.",
  risk: "local",
  services: ["web"],
  test_services: [],
  contracts: [],
  brief: 1,
  owner: "maya",
  updated_at: "2026-12-01",
  work_ids: ["sign-in"],
  stage: "testing",
  history: [],
};
const review: NonNullable<LinkedReviewItem["review"]> = {
  provider: "gitlab",
  number: 43,
  url: "https://gitlab.example/team/web/-/merge_requests/43",
  title: feature.title,
  state: "open",
  draft: false,
  source: { name: "login", commit: "a" },
  target: { name: "release", commit: "b" },
  ci: "passed",
  checks: [{ name: "Unit tests", commit: "a", state: "passed" }],
};
const row: LinkedReviewItem = { name: "web", link, match: "matched", review };

function render(
  item: LinkedReviewItem,
  revision = feature.revision,
  overrides: Partial<Feature> = {},
) {
  const client = new QueryClient();
  client.setQueryData(["project", "shop", "reviews", "login", 2], {
    revision,
    items: [item],
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TicketCI feature={{ ...feature, ...overrides }} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  client.clear();
  return html;
}

it("hides unlinked requests and results from a different feature revision", () => {
  expect(render(row, 2, { reviews: {} })).toBe("");
  const changed = render(row, 3);
  expect(changed).toContain("feature changed");
  expect(changed).not.toContain(review.url);
  expect(changed).not.toContain("Passed");
});

it("distinguishes source CI from an outdated candidate", () => {
  expect(render(row)).toContain("Passed");
  const stale = render(row, 2, { freshness: "stale" });
  expect(stale).toContain("Source passed");
  expect(stale).toContain("out of date");
  expect(render({ ...row, match: "target_changed" })).toContain(
    "Target changed",
  );
});

it("only links failing checks from the request host on the current source", () => {
  const html = render({
    ...row,
    review: {
      ...review,
      ci: "failed",
      checks: [
        {
          name: "Old run",
          state: "failed",
          commit: "z",
          url: "https://gitlab.example/old",
        },
        {
          name: "Build",
          state: "failed",
          commit: "a",
          url: "https://gitlab.example/run",
        },
        {
          name: "Tests",
          state: "failed",
          commit: "a",
          url: "https://other.example/run",
        },
      ],
    },
  });
  expect(html).toContain("GitLab MR !43");
  expect(html).toContain("https://gitlab.example/run");
  expect(html).toContain("Tests");
  expect(html).not.toContain("other.example");
  expect(html).not.toContain("Old run");
});
