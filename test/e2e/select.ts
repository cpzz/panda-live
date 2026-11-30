import type { Locator } from "@playwright/test";

export async function selectThemedOption(trigger: Locator, value: string): Promise<void> {
  await trigger.click();
  const page = trigger.page();
  await page.locator(`.themed-select-option[data-value=${JSON.stringify(value)}]`).click();
}
