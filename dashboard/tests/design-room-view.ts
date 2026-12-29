import { expect, type Page } from "@playwright/test";

export async function openDiagram(page: Page, name?: string) {
  if (await page.evaluate(() => matchMedia("(width < 64rem)").matches)) {
    if (new URL(page.url()).pathname.endsWith("/conversations"))
      await page.getByRole("button", { name: "Open navigation" }).click();
  }
  if (new URL(page.url()).pathname.endsWith("/conversations"))
    await page
      .getByRole("link", { name: "Documentation", exact: true })
      .click();
  if (await page.evaluate(() => matchMedia("(max-width: 48rem)").matches))
    await page.getByRole("button", { name: "Pages", exact: true }).click();
  const pages = page.getByRole("navigation", { name: "Documentation pages" });
  const diagrams = pages.locator('a[href*="diagram="]');
  await (
    name
      ? diagrams.and(pages.getByRole("link", { name, exact: true }))
      : diagrams.first()
  ).click();
  await expect(
    page.getByRole("region", { name: "Shared whiteboard" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to document" }),
  ).toHaveCount(0);
}

export async function backToDocument(page: Page) {
  await page.getByRole("link", { name: "Back to document" }).click();
  await expect(
    page.getByRole("region", { name: "Document pages" }),
  ).toBeVisible();
}

export async function newWikiItem(
  page: Page,
  name: "New page" | "New diagram" | "New folder",
) {
  await page
    .locator(".wiki-heading")
    .getByRole("button", { name: "New", exact: true })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
