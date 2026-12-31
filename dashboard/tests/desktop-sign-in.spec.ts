import { expect, test } from "@playwright/test";

for (const decision of ["connect", "deny"]) {
  test(`desktop sign-in requires an explicit choice to ${decision}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: decision === "connect" ? 1280 : 360,
      height: 800,
    });
    const user = {
      id: "user_one",
      name: "Test Operator",
      email: "operator@example.com",
    };
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { status: "authenticated", user } }),
    );
    let attempts = 0;
    await page.route("**/auth/desktop", (route) => {
      const request = route.request();
      expect(request.method()).toBe("POST");
      expect(request.headers()["x-workbench-request"]).toBe("1");
      expect(request.headers()["content-type"]).toBe("application/json");
      expect(request.headers().origin).toBe(new URL(request.url()).origin);
      expect(request.postDataJSON()).toEqual({
        user_code: "ABCD-2345",
        decision,
        user_id: user.id,
        ...(decision === "connect" && { remember: true }),
      });
      return route.fulfill({ status: ++attempts === 1 ? 410 : 204 });
    });
    await page.goto("/app/desktop-sign-in");
    await expect(page.getByText(user.email)).toBeVisible();
    await expect(
      page.getByText(/start workers and send prompts/),
    ).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(1);
    const input = page.getByLabel("Code from Harbor");
    const remember = page.getByRole("checkbox", {
      name: /Keep Harbor signed in/,
    });
    await expect(remember).not.toBeChecked();
    if (decision === "connect") await remember.check();
    await input.fill("ABCD-2345");
    await input.press("Enter");
    expect(attempts).toBe(0);
    expect(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    ).toBe(true);
    const button = page.getByRole("button", {
      name: decision === "connect" ? "Approve access" : "Deny",
    });
    await button.click();
    await expect(page.getByRole("alert")).toContainText("Check the code");
    await button.press("Enter");
    await expect(page.getByRole("status")).toContainText(
      decision === "connect" ? "Access approved" : "Access denied",
    );
    await expect(input).toHaveCount(0);
    expect(page.url()).not.toContain("ABCD");
    expect(attempts).toBe(2);
  });
}
