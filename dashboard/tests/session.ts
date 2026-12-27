import type { Page } from "@playwright/test";

export async function mockSession(
  page: Page,
  user: { id: string; name: string; email: string },
) {
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { status: "authenticated", user } }),
  );
  await page.route("**/dashboard-api/**", (route) =>
    route.fulfill({ json: {} }),
  );
}
