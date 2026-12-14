import { expect, test } from "@playwright/test";

import {
  authenticatePage,
  createAuthenticatedSupabaseClient,
  getE2EUserCredentials,
} from "./support/auth";
import {
  closeOwnOpenCashSession,
  openCashSessionThroughUi,
} from "./support/cash";
import { createStockBalanceScaleFixture } from "./support/store";

test.beforeEach(async () => {
  getE2EUserCredentials();
  await closeOwnOpenCashSession();
});

test.afterEach(async () => {
  await closeOwnOpenCashSession();
});

test("PDV and stock show the complete balance after more than 1,000 movements", async ({
  page,
}) => {
  await authenticatePage(page);
  const client = await createAuthenticatedSupabaseClient();
  const fixture = await createStockBalanceScaleFixture(client);
  await openCashSessionThroughUi(page, "admin", "0,00");

  await page.goto("/stock");
  await page.locator("#stock-balance-search").fill(fixture.productSku);
  const balance = page.getByRole("link").filter({
    hasText: fixture.productName,
  });
  await expect(balance).toHaveAccessibleName(
    `${fixture.productName} (${fixture.productSku}) ${fixture.expectedQuantity}`,
  );

  const { count: movementCount, error: movementCountError } = await client
    .from("stock_movements")
    .select("id", { count: "exact", head: true });
  expect(movementCountError).toBeNull();
  expect(movementCount).not.toBeNull();
  const lastMovementPage = Math.max(1, Math.ceil(movementCount! / 8));
  await page.goto("/stock?movementPage=999");
  await expect(
    page.getByText(`${lastMovementPage}/${lastMovementPage}`),
  ).toBeVisible();

  await page.goto("/pdv");
  await page
    .getByRole("searchbox", { name: "Buscar produto" })
    .fill(fixture.productName);
  const product = page.locator("article").filter({
    hasText: fixture.productName,
  });
  await expect(product).toContainText(
    `Estoque disponível: ${fixture.expectedQuantity}`,
  );
});
