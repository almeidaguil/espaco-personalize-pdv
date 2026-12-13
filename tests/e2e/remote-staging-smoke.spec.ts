import { expect, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  buildStockBalanceScaleFixture,
  insertStockBalanceScaleFixture,
  type StockBalanceScaleFixture,
} from "./support/store";

const routes = [
  { heading: /Caixa aberto|Caixa fechado/, path: "/" },
  { heading: "Produtos", path: "/products" },
  { heading: "PDV", path: "/pdv" },
  { heading: "Abrir caixa", path: "/cash/open" },
  { heading: "Vendas", path: "/sales" },
  { heading: "Estoque", path: "/stock" },
  { heading: "Relatórios", path: "/reports" },
];

test("remote staging protects routes and supports an authenticated read-only traversal", async ({
  page,
}) => {
  await page.goto("/pdv");
  await expect(page).toHaveURL(/\/login\?next=%2Fpdv$/);

  await page
    .getByRole("textbox", { name: "E-mail" })
    .fill(process.env.STAGING_ADMIN_EMAIL!);
  await page.getByLabel("Senha").fill(process.env.STAGING_ADMIN_PASSWORD!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/$/);

  for (const route of routes) {
    const response = await page.goto(route.path, {
      waitUntil: "domcontentloaded",
    });
    expect(response?.status()).toBeLessThan(400);
    await expect(
      page.getByRole("heading", { level: 1, name: route.heading }).first(),
    ).toBeVisible();
  }
});

test("remote staging shows a complete balance beyond the API row limit and removes its fixture", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const fixture = buildStockBalanceScaleFixture();
  const adminClient = createRemoteClient(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
  const serviceClient = createRemoteClient(process.env.SUPABASE_SECRET_KEY!);
  let cashSessionId: string | undefined;

  try {
    const { data: signInData, error: signInError } =
      await adminClient.auth.signInWithPassword({
        email: process.env.STAGING_ADMIN_EMAIL!,
        password: process.env.STAGING_ADMIN_PASSWORD!,
      });
    expect(signInError).toBeNull();
    expect(signInData.user).not.toBeNull();

    const { data: openSessions, error: openSessionsError } = await adminClient
      .from("cash_sessions")
      .select("id")
      .eq("operator_id", signInData.user!.id)
      .eq("status", "open");
    expect(openSessionsError).toBeNull();
    expect(openSessions).toEqual([]);

    await insertStockBalanceScaleFixture(serviceClient, fixture);

    const { data: cashSession, error: cashSessionError } =
      await adminClient.rpc("open_cash_session_v3", {
        p_opening_amount_in_cents: 0,
      });
    expect(cashSessionError).toBeNull();
    expect(cashSession).not.toBeNull();
    cashSessionId = cashSession!.id;

    await loginThroughUi(page);
    await page.goto("/stock");
    await page.locator("#stock-balance-search").fill(fixture.productSku);
    await expect(
      page.getByRole("link").filter({ hasText: fixture.productName }),
    ).toHaveAccessibleName(
      `${fixture.productName} (${fixture.productSku}) ${fixture.expectedQuantity}`,
    );

    await page.goto("/pdv");
    await page
      .getByRole("searchbox", { name: "Buscar produto" })
      .fill(fixture.productName);
    await expect(
      page.locator("article").filter({ hasText: fixture.productName }),
    ).toContainText(`Estoque disponível: ${fixture.expectedQuantity}`);
  } finally {
    await cleanupStagingFixture({
      adminClient,
      cashSessionId,
      fixture,
      serviceClient,
    });
  }
});

function createRemoteClient(key: string) {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function loginThroughUi(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page
    .getByRole("textbox", { name: "E-mail" })
    .fill(process.env.STAGING_ADMIN_EMAIL!);
  await page.getByLabel("Senha").fill(process.env.STAGING_ADMIN_PASSWORD!);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function cleanupStagingFixture({
  adminClient,
  cashSessionId,
  fixture,
  serviceClient,
}: {
  adminClient: SupabaseClient;
  cashSessionId?: string;
  fixture: StockBalanceScaleFixture;
  serviceClient: SupabaseClient;
}) {
  const cleanupErrors: unknown[] = [];

  if (cashSessionId) {
    const { error: closeError } = await adminClient.rpc(
      "close_cash_session_v2",
      {
        p_admin_password: null,
        p_cash_session_id: cashSessionId,
        p_reconciliations: ["cash", "credit_card", "debit_card", "pix"].map(
          (method) => ({ counted_amount_in_cents: 0, method }),
        ),
      },
    );
    if (closeError) cleanupErrors.push(closeError);

    const { error: reconciliationError } = await serviceClient
      .from("cash_session_reconciliations")
      .delete()
      .eq("cash_session_id", cashSessionId);
    if (reconciliationError) cleanupErrors.push(reconciliationError);

    const { error: cashSessionError } = await serviceClient
      .from("cash_sessions")
      .delete()
      .eq("id", cashSessionId);
    if (cashSessionError) cleanupErrors.push(cashSessionError);
  }

  for (let start = 0; start < fixture.movementIds.length; start += 250) {
    const { error } = await serviceClient
      .from("stock_movements")
      .delete()
      .in("id", fixture.movementIds.slice(start, start + 250));
    if (error) cleanupErrors.push(error);
  }

  const { error: productError } = await serviceClient
    .from("products")
    .delete()
    .eq("id", fixture.productId);
  if (productError) cleanupErrors.push(productError);

  const cleanupChecks = await Promise.all([
    serviceClient
      .from("stock_movements")
      .select("id", { count: "exact", head: true })
      .eq("product_id", fixture.productId),
    serviceClient
      .from("products")
      .select("id", { count: "exact", head: true })
      .eq("id", fixture.productId),
    ...(cashSessionId
      ? [
          serviceClient
            .from("cash_session_reconciliations")
            .select("cash_session_id", { count: "exact", head: true })
            .eq("cash_session_id", cashSessionId),
          serviceClient
            .from("cash_sessions")
            .select("id", { count: "exact", head: true })
            .eq("id", cashSessionId),
        ]
      : []),
  ]);
  for (const check of cleanupChecks) {
    if (check.error || check.count !== 0) {
      cleanupErrors.push(check.error ?? new Error("Fixture rows remain."));
    }
  }

  if (cleanupErrors.length > 0) {
    throw new Error("Remote staging fixture cleanup failed.");
  }
}
