import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

import { cleanupRemoteStagingFixture } from "./support/staging-fixture-cleanup";
import {
  buildStockBalanceScaleFixture,
  insertStockBalanceScaleFixture,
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
  let operatorId: string | undefined;

  try {
    const { data: signInData, error: signInError } =
      await adminClient.auth.signInWithPassword({
        email: process.env.STAGING_ADMIN_EMAIL!,
        password: process.env.STAGING_ADMIN_PASSWORD!,
      });
    expect(signInError).toBeNull();
    expect(signInData.user).not.toBeNull();
    operatorId = signInData.user!.id;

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
    await cleanupRemoteStagingFixture({
      adminClient,
      cashSessionId,
      fixture,
      operatorId,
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
