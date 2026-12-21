import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { repositoryEndpoint } from "./api";
import { ServiceCheckouts, ComparisonResult } from "./service-checkouts";

const check = {
  checked_at: "2026-12-19T10:30:00Z",
  remote_head: "b".repeat(40),
  behind: 4,
};

it("keeps the last known remote result with a stale or failed warning", () => {
  const html = renderToStaticMarkup(
    <ComparisonResult check={check} stale failed />,
  );
  expect(html).toContain("Unable to refresh");
  expect(html).toContain("Main has changed");
  expect(html).toContain('dateTime="2026-12-19T10:30:00Z"');
  expect(html).toContain("0 ahead and 4 behind");
  expect(html).toContain(check.remote_head.slice(0, 12));
});

it("keeps default-branch checks scoped to their project, repository and origin", () => {
  const cache = new QueryClient();
  const url = repositoryEndpoint("factory", "main");
  const origin = "https://example.org/orders.git";
  const head = "a".repeat(40);
  const names = ["orders", "payments", "shipping", "mail"];
  for (const name of names) {
    cache.setQueryData([url, name, "checkout"], {
      commits: [{ id: head }],
      remote: name === "mail" ? "" : origin,
    });
  }
  cache.setQueryData([url, "orders", "compare", origin, ""], { head, check });
  cache.setQueryData([url, "payments", "compare", origin, "release"], {
    head,
    check,
  });
  cache.setQueryData([url, "shipping", "compare", "old-origin", ""], {
    head,
    check,
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <ServiceCheckouts project="factory" names={names} />
    </QueryClientProvider>,
  );
  expect(html.match(/No recent remote check/g)).toHaveLength(2);
  expect(html.match(/0 ahead and 4 behind/g)).toHaveLength(1);
  expect(html).toContain("No origin available");
  expect(html).not.toContain("Main has changed");
  cache.clear();
});
