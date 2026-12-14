import { randomInt } from "node:crypto";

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
let pendingCleanup:
  | Parameters<typeof cleanupRemoteStagingFixture>[0]
  | undefined;

test.afterEach(async ({}, testInfo) => {
  if (!pendingCleanup) return;
  testInfo.setTimeout(90_000);
  const failures: unknown[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const cleanup = pendingCleanup;
      if (!cleanup) return;
      await cleanupRemoteStagingFixture(cleanup);
      pendingCleanup = undefined;
      return;
    } catch (error) {
      failures.push(error);
    }
  }
  throw new AggregateError(failures, "Remote staging teardown failed.");
});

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
  test.setTimeout(180_000);
  const fixture = buildStockBalanceScaleFixture();
  const cashOpeningAmountInCents = randomInt(1_000_000_000, 2_000_000_000);
  const adminClient = createRemoteClient(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
  const serviceClient = createRemoteClient(process.env.SUPABASE_SECRET_KEY!);
  const { data: signInData, error: signInError } =
    await adminClient.auth.signInWithPassword({
      email: process.env.STAGING_ADMIN_EMAIL!,
      password: process.env.STAGING_ADMIN_PASSWORD!,
    });
  expect(signInError).toBeNull();
  expect(signInData.user).not.toBeNull();
  const operatorId = signInData.user!.id;

  const { data: openSessions, error: openSessionsError } = await adminClient
    .from("cash_sessions")
    .select("id")
    .eq("operator_id", operatorId)
    .eq("status", "open");
  expect(openSessionsError).toBeNull();
  expect(openSessions).toEqual([]);

  pendingCleanup = {
    adminClient,
    cashOpeningAmountInCents,
    fixture,
    serviceClient,
  };
  await insertStockBalanceScaleFixture(serviceClient, fixture);

  const openedAfterUtc = new Date(Date.now() - 60_000).toISOString();
  let cashSessionResponse;
  try {
    cashSessionResponse = await adminClient.rpc("open_cash_session_v3", {
      p_opening_amount_in_cents: cashOpeningAmountInCents,
    });
  } catch (error) {
    pendingCleanup.cashSessionRecovery = { openedAfterUtc, operatorId };
    throw error;
  }
  expect(cashSessionResponse.error).toBeNull();
  expect(cashSessionResponse.data).not.toBeNull();
  const cashSessionId = cashSessionResponse.data!.id;
  pendingCleanup.cashSessionId = cashSessionId;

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
});

function createRemoteClient(key: string) {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(15_000) }),
    },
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
