import { randomUUID } from "node:crypto";

import { expect, type Page } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";

const stockBalanceScaleMovementCount = 1_001;

export type StockBalanceScaleFixture = {
  expectedQuantity: number;
  movementIds: string[];
  productId: string;
  productName: string;
  productSku: string;
};

export function buildStockBalanceScaleFixture(): StockBalanceScaleFixture {
  const identifier = randomUUID();

  return {
    expectedQuantity: 1_000,
    movementIds: Array.from({ length: stockBalanceScaleMovementCount }, () =>
      randomUUID(),
    ),
    productId: randomUUID(),
    productName: `Produto escala E2E ${identifier}`,
    productSku: `SCALE-${identifier}`.toUpperCase(),
  };
}

export async function insertStockBalanceScaleFixture(
  client: SupabaseClient,
  fixture: StockBalanceScaleFixture,
) {
  const { error: productError } = await client.from("products").insert({
    id: fixture.productId,
    is_active: true,
    name: fixture.productName,
    price_in_cents: 1_500,
    sku: fixture.productSku,
  });
  if (productError) {
    throw new Error("Failed to create the stock balance scale product.");
  }

  const movements = fixture.movementIds.map((id, index) => ({
    created_at:
      index === 0 ? "2000-01-01T00:00:00.000Z" : "2099-01-01T00:00:00.000Z",
    id,
    product_id: fixture.productId,
    quantity_change: index === 0 ? 2_000 : -1,
    type: index === 0 ? "initial_adjustment" : "manual_adjustment",
  }));

  for (let start = 0; start < movements.length; start += 250) {
    const { error: movementError } = await client
      .from("stock_movements")
      .insert(movements.slice(start, start + 250));
    if (movementError) {
      throw new Error("Failed to create the stock balance scale movements.");
    }
  }
}

export async function createStockBalanceScaleFixture(client: SupabaseClient) {
  const fixture = buildStockBalanceScaleFixture();
  await insertStockBalanceScaleFixture(client, fixture);
  return fixture;
}

export async function createTestProductWithStock(
  adminPage: Page,
  quantity: number,
) {
  const identifier = randomUUID();
  const productName = `Produto E2E ${identifier}`;
  await adminPage.goto("/products/new");
  await adminPage.getByLabel("Nome do produto").fill(productName);
  await adminPage.locator("#priceInReais").fill("15,00");
  await adminPage.getByLabel("SKU").fill(`E2E-${identifier}`);
  await adminPage.getByRole("button", { name: "Salvar produto" }).click();
  await expect(
    adminPage.getByText("Produto cadastrado com sucesso."),
  ).toBeVisible();
  await adminPage.goto("/stock");
  const productSearch = adminPage.getByRole("combobox", {
    name: "Buscar produto",
  });

  await productSearch.fill(productName);
  await adminPage.getByRole("option").filter({ hasText: productName }).click();

  const productId = await adminPage
    .locator('input[name="productId"]')
    .inputValue();

  if (!productId)
    throw new Error(
      "The newly created E2E product must be available for stock adjustment.",
    );
  await adminPage.getByLabel("Quantidade").fill(String(quantity));
  await adminPage.getByRole("button", { name: "Adicionar ao estoque" }).click();
  await expect(
    adminPage.getByText("Estoque ajustado com sucesso."),
  ).toBeVisible();
  return { productId, productName };
}

// Return the thenable without awaiting: callers start both real HTTP transactions at the Promise.all barrier.
export function finalizeSale(
  client: SupabaseClient,
  cashSessionId: string,
  productId: string,
  saleId: string,
  options: {
    discountInCents?: number;
    payments?: Array<{
      amount_in_cents: number;
      installment_count?: 1 | 2 | 3;
      method: "cash" | "credit_card" | "debit_card" | "pix";
    }>;
  } = {},
) {
  const payments = options.payments ?? [
    {
      amount_in_cents: 1500,
      method: "cash" as const,
    },
  ];

  return client.rpc("finalize_sale_v5", {
    p_sale_id: saleId,
    p_cash_session_id: cashSessionId,
    p_discount_in_cents: options.discountInCents ?? 0,
    p_items: [{ product_id: productId, quantity: 1 }],
    p_payments: payments,
  });
}
