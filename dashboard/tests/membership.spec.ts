import { test, expect } from "@playwright/test";

test("project administrators invite and revoke with exact revision payloads", async ({
  page,
}) => {
  const writes: Record<string, unknown>[] = [];
  const members = [
    {
      project_id: "A",
      email: "alice@example.com",
      user_id: "user_alice",
      role: "admin",
      status: "active",
      revision: 1,
    },
  ];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        status: "authenticated",
        user: { id: "alice", email: "alice@example.com", name: "Alice" },
      },
    }),
  );
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: [
            { id: "A", name: "Product", created_at: "2026-11-17T10:00:00Z" },
          ],
        },
      });
    if (path.endsWith("/members")) {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        writes.push(body);
        if (body.action === "invite")
          members.push({
            project_id: "A",
            email: body.email,
            user_id: "",
            role: body.role,
            status: "invited",
            revision: 1,
          });
        else members.find((m) => m.email === body.email)!.status = "revoked";
        return route.fulfill({ json: {} });
      }
      return route.fulfill({
        json: { items: members, can_manage: true, user_id: "user_alice" },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          if (sessionStorage.getItem("copied-link")) throw new Error("Denied");
          sessionStorage.setItem("copied-link", text);
        },
      },
    });
  });
  await page.goto("/app/projects/A/settings");
  const roster = page.getByRole("region", { name: "Project members" });
  await expect(page.getByRole("tabpanel", { name: "General" })).toBeVisible();
  await expect(roster).toHaveCount(0);
  await page.getByRole("tab", { name: "Members" }).press("Enter");
  await expect(page).toHaveURL(/settings\?tab=members$/);
  await expect(roster).toContainText("alice@example.com");
  await expect(page.getByLabel("Project name", { exact: true })).toHaveCount(0);
  await page.goto(
    "/app/projects/A/settings?tab=members&work=private&attempt=one#private",
  );
  await expect(page.getByRole("tab", { name: "Members" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const copy = page.getByRole("button", { name: "Copy project link" });
  await copy.press("Enter");
  await expect(page.getByText(/Link copied/)).toBeVisible();
  const projectLink = new URL("/app/projects/A/team", page.url()).href;
  expect(await page.evaluate(() => sessionStorage.getItem("copied-link"))).toBe(
    projectLink,
  );
  await copy.click();
  await expect(page.getByLabel("Copy the project link manually")).toHaveValue(
    projectLink,
  );
  await page
    .getByRole("button", { name: "Invite member", exact: true })
    .click();
  await page
    .getByLabel("Email address", { exact: true })
    .fill("bob@example.com");
  await page
    .getByRole("button", { name: "Invite member", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Revoke access for bob@example.com" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Revoke access for bob@example.com" })
    .click();
  await expect(
    page.getByRole("button", { name: "Revoke access for bob@example.com" }),
  ).toHaveCount(0);
  expect(writes).toEqual([
    { email: "bob@example.com", role: "member", revision: 0, action: "invite" },
    { email: "bob@example.com", role: "member", revision: 1, action: "revoke" },
  ]);
});

test("an invited user explicitly accepts before the project appears", async ({
  page,
}) => {
  let accepted = false;
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        status: "authenticated",
        user: { id: "bob", email: "bob@example.com", name: "Bob" },
      },
    }),
  );
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: accepted
            ? [{ id: "A", name: "Product", created_at: "2026-11-17T10:00:00Z" }]
            : [],
        },
      });
    if (path === "/ui-api/project-invitations")
      return route.fulfill({
        json: {
          items: accepted
            ? []
            : [
                {
                  project_id: "A",
                  email: "bob@example.com",
                  role: "member",
                  status: "invited",
                  revision: 3,
                },
              ],
        },
      });
    if (path.endsWith("/accept-invitation")) {
      expect(route.request().postDataJSON()).toEqual({ revision: 3 });
      accepted = true;
      return route.fulfill({ json: { accepted: true } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/");
  await expect(
    page.getByRole("button", { name: "Accept invitation", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Accept invitation", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Product", exact: true }),
  ).toBeVisible();
});

test("a project link offers only the matching invitation before opening Overview", async ({
  page,
}) => {
  let accepted = false;
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        status: "authenticated",
        user: { id: "bob", email: "bob@example.com", name: "Bob" },
      },
    }),
  );
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: accepted ? [{ id: "A", name: "Product" }] : [] },
      });
    if (path === "/ui-api/project-invitations")
      return route.fulfill({
        json: {
          items: (accepted ? ["B"] : ["B", "A"]).map((project_id) => ({
            project_id,
            role: "member",
            status: "invited",
            revision: 2,
          })),
        },
      });
    if (path.endsWith("/accept-invitation")) {
      expect(path).toBe("/ui-api/projects/A/accept-invitation");
      expect(route.request().postDataJSON()).toEqual({ revision: 2 });
      accepted = true;
      return route.fulfill({ json: { accepted: true } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/A/team");
  await expect(page.getByText("A · Invited as member")).toBeVisible();
  await expect(page.getByText("B · Invited as member")).toHaveCount(0);
  expect(accepted).toBe(false);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(
    page.getByRole("heading", { name: "Overview", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/A\/team$/);
});

test("an assigned reviewer requests revision without dispatching the controller's agent", async ({
  page,
}) => {
  const work = {
    id: "work_one",
    project_id: "A",
    workspace_id: "ws_one",
    specification_path: "request.md",
    kind: "research",
    state: "awaiting_review",
    latest_attempt_id: "attempt_one",
    controller_id: "user_controller",
    reviewer_id: "user_reviewer",
    created_at: "2026-11-17T10:00:00Z",
    updated_at: "2026-11-17T10:00:00Z",
  };
  const attempt = {
    id: "attempt_one",
    work_item_id: work.id,
    workspace_id: work.workspace_id,
    state: "awaiting_review",
    review_state: "",
    created_at: work.created_at,
    updated_at: work.updated_at,
    artifacts: [],
  };
  const writes: { path: string; body: unknown }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        status: "authenticated",
        user: {
          id: "reviewer",
          email: "reviewer@example.com",
          name: "Reviewer",
        },
      },
    }),
  );
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      writes.push({ path, body: route.request().postDataJSON() });
      if (path.endsWith("/review")) {
        work.state = "changes_requested";
        attempt.review_state = "changes_requested";
        return route.fulfill({ json: work });
      }
      return route.fulfill({ json: {} });
    }
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: [{ id: "A", name: "Product", created_at: work.created_at }],
        },
      });
    if (path === "/ui-api/work-items")
      return route.fulfill({ json: { items: [work] } });
    if (path === "/ui-api/work-items/" + work.id)
      return route.fulfill({ json: work });
    if (path.endsWith("/attempts"))
      return route.fulfill({ json: { items: [attempt] } });
    if (path.endsWith("/members"))
      return route.fulfill({
        json: {
          items: [
            {
              user_id: "user_reviewer",
              email: "reviewer@example.com",
              role: "member",
              status: "active",
            },
          ],
          user_id: "user_reviewer",
          can_manage: false,
        },
      });
    if (path === "/ui-api/board")
      return route.fulfill({
        json: {
          items: [
            {
              id: work.id,
              project_id: "A",
              title: "Review this report",
              work,
              stage: "review",
            },
          ],
        },
      });
    if (path.endsWith("/instruction"))
      return route.fulfill({
        status: 409,
        json: { code: "HISTORY_WORKSPACE_STOPPED" },
      });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/A/reviews?work=work_one&attempt=attempt_one");
  await page.getByRole("button", { name: "Task settings" }).click();
  const settings = page.getByRole("dialog", { name: "Task settings" });
  await expect(
    settings.getByRole("button", { name: "Approve this revision" }),
  ).toBeEnabled();
  await settings
    .getByRole("button", { name: "Request changes", exact: true })
    .click();
  const submit = page.getByRole("button", { name: "Send change request" });
  await expect(submit).toBeDisabled();
  await page
    .getByRole("textbox", { name: "What needs to change?" })
    .fill("Verify archive checksums.");
  await submit.click();
  await expect(
    page.getByRole("dialog", { name: "Request changes" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(
    page.getByText("The controller can prepare the next revision.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(writes).toEqual([
    {
      path: "/ui-api/work-items/work_one/review",
      body: {
        project_id: "A",
        accepted: false,
        feedback: "Verify archive checksums.",
        expected_attempt_id: "attempt_one",
      },
    },
  ]);
});
