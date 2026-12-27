// Exercise the standalone demo from disk, including its keyboard and offline paths.
import { chromium, expect } from "@playwright/test";

const url = new URL("../../artifacts/review-priority.html", import.meta.url);
const browser = await chromium.launch();
try {
  for (const width of [1280, 728, 375, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      colorScheme: width === 728 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (e) => {
      if (e.type() === "error") errors.push(e.text());
    });
    await page.route(/^https?:/, (r) => {
      errors.push(r.request().url());
      return r.abort();
    });
    page.setDefaultTimeout(2800);
    await page.goto(url.href);
    const button = (name, root = page) =>
      root.getByRole("button", { name, exact: typeof name === "string" });
    const box = (name) => page.getByRole("checkbox", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const overflow = async (name) => {
      const excess = await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth - innerWidth,
          ...Array.from(
            document.querySelectorAll('[role="dialog"],.patch,.sf-table'),
          )
            .filter((e) => e.clientWidth)
            .map((e) => e.scrollWidth - e.clientWidth),
        ),
      );
      expect(excess, width + "px after " + name).toBeLessThanOrEqual(1);
    };
    const click = async (name, root = page) => {
      await button(name, root).click();
      await overflow(name);
    };
    const choose = async (label, value) =>
      page
        .getByRole("combobox", { name: label, exact: true })
        .selectOption(value);
    const reviewFiles = page.getByRole("navigation", { name: "Review files" });
    await expect(reviewFiles.getByRole("button")).toHaveCount(3);
    await expect(reviewFiles).toContainText("5/5");
    await box("Show priority ratings").press("Space");
    await expect(reviewFiles).not.toContainText("/5");
    await expect(reviewFiles).toContainText("New Critical vulnerability");
    await box("Viewed").click();
    await click("Review next");
    await expect(
      page.getByRole("region", { name: "Diff for src/reserve.ts" }),
    ).toBeVisible();
    await box("Viewed").click();
    await click(/Related · test/);
    await click(/Back to src/);
    await click("All files");
    await expect(reviewFiles.getByRole("button")).toHaveCount(8);
    await click("Project priorities");
    await click("Add rule");
    await click("Save priorities");
    await click("Suggested");
    await expect(reviewFiles.getByRole("button")).toHaveCount(5);
    await click("Finish review");
    await expect(button("Approve", dialog)).toBeEnabled();
    await expect(dialog).toContainText("Approval covers all 8");
    await page.keyboard.press("Escape");
    await click(/Trivy found/);
    const table = page.getByRole("table", { name: "Security findings" });
    await expect(table.getByRole("row")).toHaveCount(2);
    await click("Clear filters");
    await expect(table.getByRole("row")).toHaveCount(7);
    await choose("Change", "Fixed");
    await expect(table).toContainText("example-calendar");
    await click("Clear filters");
    await click("Sort by change");
    await choose("Severity", "High");
    await expect(table.getByRole("row")).toHaveCount(3);
    await click("Open package-lock.json for DEMO-102");
    await expect(
      page
        .getByRole("table", { name: "Findings in this file" })
        .getByRole("row"),
    ).toHaveCount(4);
    await click("Back to Security");
    await expect(table.getByRole("row")).toHaveCount(3);
    await click("Clear filters");
    await page.getByRole("searchbox").fill("no matches");
    await expect(page.getByText(/No matches for these filters/)).toBeVisible();
    await click("Clear filters");
    await box("Select example-parser").press("Space");
    await box("Select route-kit").click();
    await click("Create task");
    await expect(dialog.getByLabel("Description")).toHaveValue(
      /example-parser/,
    );
    await click("Create task", dialog);
    await click("Draft instructions");
    await click("Save draft");
    await click("Activity");
    await expect(dialog).toContainText("Planned");
    await expect(dialog).toContainText("Private draft");
    await page.keyboard.press("Escape");
    await click("Details for example-parser");
    await click("Discuss");
    await choose("Note type", "Possible false positive");
    await dialog
      .getByRole("textbox", { name: "Comment" })
      .fill("Please verify this entry");
    await box("Block integration").click();
    await click("Post comment");
    await click("Finish review");
    await expect(button("Approve", dialog)).toBeDisabled();
    await page.keyboard.press("Escape");
    await click("Request changes");
    await expect(dialog.getByRole("textbox")).toHaveValue(/route-kit/);
    await click("Send change request");
    await click("Load proposed fix");
    await expect(reviewFiles.getByRole("button")).toHaveCount(2);
    await expect(reviewFiles).toContainText("reserve.test.ts");
    await expect(box("Viewed")).not.toBeChecked();
    await click("Suggested");
    await click(/src\/reserve.ts/, reviewFiles);
    await expect(box("Viewed")).toBeChecked();
    await expect(page.getByText(/Trivy found/)).toHaveCount(0);
    await click("Finish review");
    await expect(button("Approve", dialog)).toBeDisabled();
    await click("Review blockers", dialog);
    await click("Resolve blocker");
    await dialog
      .getByLabel("Resolution")
      .fill("Checked the patch in revision two.");
    await click("Confirm resolution");
    await page.keyboard.press("Escape");
    await click("Security");
    await expect(table.getByRole("row")).toHaveCount(5);
    await choose("Change", "Fixed");
    await expect(table.getByRole("row")).toHaveCount(4);
    await click("Rescan");
    await expect(page.getByText(/Sample scan complete/)).toBeVisible();
    await click("Finish review");
    await click("Approve", dialog);
    await click("Integrate");
    await click("Confirm integration");
    await expect(page.getByText(/Local integration simulated/)).toBeVisible();
    await page.reload();
    await expect(box("Show priority ratings")).not.toBeChecked();
    await click("Reset demo");
    await click("Reset demo", dialog);
    await expect(box("Show priority ratings")).toBeChecked();
    await click("Finish review");
    await click("Approve", dialog);
    await expect(button("Integrate")).toBeVisible();
    expect(errors).toEqual([]);
    console.log(
      width + "px review, findings, drafts, blockers and decisions passed",
    );
    await page.close();
  }
} finally {
  await browser.close();
}
