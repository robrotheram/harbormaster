import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RepositoryResults } from "./repository-results";
import type { RepositoryResult } from "../project-files/api";

const orders: RepositoryResult = {
  name: "Orders",
  head: "order-head",
  target: "order-new",
  tree: "order-tree",
  expected_head: "order-old",
  integrated_head: "order-new",
  pending: false,
};
function render(...repositories: RepositoryResult[]) {
  return renderToStaticMarkup(
    <RepositoryResults data={{ version: "test", repositories }} />,
  );
}

it("opens a recovery summary when one service has merged and another failed", () => {
  const html = render(orders, {
    ...orders,
    name: "Billing",
    integrated_head: undefined,
    pending: true,
  });
  expect(html).toContain('open=""');
  expect(html).toContain("Partially integrated");
  expect(html).toContain("1 integrated locally");
  expect(html).toContain("1 pending");
  expect(html).toContain("skips commits already in Main");
  expect(html).toContain("order-old");
  expect(html).toContain("order-new");
});
it("identifies local results without claiming a release or counting an untouched virtual root", () => {
  const html = render(orders, {
    ...orders,
    name: "",
    expected_head: undefined,
    integrated_head: undefined,
  });
  expect(html).toContain("1 repository");
  expect(html).toContain("Integrated locally");
  expect(html).not.toContain("Project root");
  expect(html).not.toContain("released");
  expect(render()).toBe("");
});
