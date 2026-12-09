import type { Page } from "@playwright/test";

export async function changeRoomView(
  page: Page,
  name: "Conversation" | "Whiteboard" | "Documentation",
) {
  if (await page.evaluate(() => matchMedia("(width < 64rem)").matches)) {
    await page.getByRole("button", { name: "Open navigation" }).click();
  }
  await page
    .getByRole("list", { name: "Design room views" })
    .getByRole("link", { name, exact: true })
    .click();
}
