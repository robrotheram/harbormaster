// Run after build.mjs. The prototype must work entirely from a local file.
import { chromium, expect } from "@playwright/test";

const url = new URL("../../artifacts/review-prototype.html", import.meta.url);
const browser = await chromium.launch();
try {
  for (const width of [1360, 728, 375, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(/^https?:/, (route) => {
      errors.push(route.request().url());
      return route.abort();
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const click = async (name) => {
      await button(name).click();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      expect(overflow, `${width}px after ${name}`).toBeLessThanOrEqual(0);
    };
    const status = page.getByRole("status").first();
    const confirm = async (blocked = false) => {
      await click("Run both requests");
      await expect(page.getByText("409 · Sold out")).toBeVisible();
      await click("Confirm result");
      if (blocked) {
        await expect(status).toHaveText("Open blocker");
        await click("Resolve blocker");
        await click("Keep open");
        await page.getByRole("navigation").getByText("CI & targets").click();
        await expect(button("Approve local revision")).toHaveCount(0);
        await expect(button("Continue in GitLab")).toHaveCount(0);
        await click("Review behavior");
        await click("Resolve blocker");
        await click("Record resolution");
      }
    };
    const fix = async () => {
      await click("Run both requests");
      await expect(page.getByText("201 · B48")).toBeVisible();
      await expect(page.getByText("201 · B49")).toBeVisible();
      await expect(button("Confirm result")).toHaveCount(0);
      await click("Request changes");
      await expect(page.getByLabel("Feedback for the author")).toHaveValue(
        /simultaneous requests/,
      );
      await click("Record blocker");
      await click("Load proposed fix");
    };

    await page.goto(url.href);
    await click("GitLab MR !82");
    await expect(page.getByRole("dialog")).toContainText("API team");
    await page.keyboard.press("Escape");
    await click("GitHub PR #317");
    await expect(page.getByRole("dialog")).toContainText("Web team");
    await click("Close");
    await click("Try app");
    await click("Reserve as Maya");
    await click("Retry as Maya");
    await click("Reserve as Sam");
    await expect(page.locator("pre")).toContainText("409 SOLD_OUT");
    await expect(page.getByText("1 booked · 0 left")).toBeVisible();
    await button("Reset station").press("Enter");
    await click("Reserve at the same time");
    await expect(
      page.getByRole("status").filter({ hasText: "2 booked · 0 left" }),
    ).toContainText("too many");
    await page.getByLabel("Starting bikes").selectOption("2");
    await click("Reserve at the same time");
    await expect(
      page.getByRole("status").filter({ hasText: "2 booked · 1 left" }),
    ).toContainText("still shows a bike");
    await click("Back to test");
    await page.getByRole("button", { name: /Retry after a timeout/ }).click();
    await click("Replay request");
    await click("oncePerKey.ts:3–8");
    await click("Back to test");
    await expect(page.getByText(/Both replies returned/)).toBeVisible();
    await page.getByRole("button", { name: /Sold-out message/ }).click();
    await click("Try an empty station");
    await expect(page.getByText(/The app shows/)).toBeVisible();
    await click("Return to required test");
    await fix();
    await click("Try app");
    await click("Reserve at the same time");
    await expect(page.getByText("1 booked · 0 left")).toBeVisible();
    await expect(page.locator("pre")).toContainText("409 SOLD_OUT");
    await page.getByLabel("Starting bikes").selectOption("2");
    await click("Reserve at the same time");
    await expect(page.getByText("2 booked · 0 left")).toBeVisible();
    await click("Back to test");
    await click("See the two files changed since feedback");
    const paths = page.locator(".paths").getByRole("button");
    await expect(paths).toHaveText(["reserve.ts", "reserve.test.ts"]);
    const patch = page.getByLabel("Example code changes");
    await expect(patch).toContainText("AND bikes > 0");
    await click("Next file");
    await expect(patch).toContainText("Promise.all");
    await click("All files · 10");
    await expect(paths).toHaveCount(10);
    await click("Back to test");
    await confirm(true);
    await expect(status).toHaveText("Ready for provider review");

    await click("Change target for availability-api");
    await page.getByLabel("New target branch").selectOption("release/2.5");
    await click("Rebuild candidate");
    await expect(button("Continue in GitLab")).toHaveCount(0);
    await click("Review behavior");
    await expect(button("Confirm result")).toHaveCount(0);
    await confirm();
    await expect(status).toHaveText("Ready for provider review");
    await expect(button("Continue in GitLab")).toBeEnabled();
    await page.getByText("Simulate CI or a branch update").first().click();
    const ci = page.getByLabel("CI result for availability-api");
    await expect(ci).toHaveValue("Running");
    for (const result of ["Unavailable", "Failed"]) {
      await ci.selectOption(result);
      await expect(status).toHaveText("Ready for provider review");
      await expect(button("Continue in GitLab")).toBeEnabled();
      await click("GitLab MR !82");
      await expect(page.getByRole("dialog")).toContainText(result);
      await click("Close");
    }
    await click("Continue in GitLab");
    await click("Simulate provider merge");
    await expect(status).toHaveText("Partially integrated");
    await expect(page.getByText(/Merged into release\/2\.5/)).toBeVisible();
    await expect(button("Continue in GitLab")).toHaveCount(0);
    await click("Continue in GitHub");
    await click("Simulate provider merge");
    await expect(status).toHaveText("Integrated");
    await click("History");
    await expect(page.getByText("Target changed")).toBeVisible();

    await button("Reset demo").press("Enter");
    await expect(status).toHaveText("Needs a human test");
    await page.getByLabel("Demo project").selectOption("true");
    await fix();
    await confirm(true);
    await expect(status).toHaveText("Ready for approval");
    await expect(button("Integrate availability-api")).toHaveCount(0);
    await click("Approve local revision");
    await page.getByText("Simulate CI or a branch update").last().click();
    await click("Advance develop");
    await expect(button("Integrate availability-api")).toHaveCount(0);
    const webCI = page.getByLabel("CI result for rider-web");
    await webCI.selectOption("Failed");
    await click("Review behavior");
    await confirm();
    await expect(status).toHaveText("Ready for approval");
    await click("Approve local revision");
    await page.getByText("Simulate CI or a branch update").last().click();
    for (const result of ["Unavailable", "Running"]) {
      await webCI.selectOption(result);
      await expect(status).toHaveText("Approved locally");
      await expect(button("Integrate availability-api")).toBeEnabled();
    }
    await click("Integrate availability-api");
    await click("Merge into release/2.4");
    await expect(status).toHaveText("Partially integrated");
    await click("Integrate rider-web");
    await click("Merge into develop");
    await expect(status).toHaveText("Integrated");
    expect(errors).toEqual([]);
    await page.close();
    console.log(`Review prototype passed at ${width}px`);
  }
} finally {
  await browser.close();
}
