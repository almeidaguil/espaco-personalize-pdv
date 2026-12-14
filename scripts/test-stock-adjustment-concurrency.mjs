import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";

const supabaseUrl = requireEnvironmentVariable("DATABASE_TEST_SUPABASE_URL");
const publishableKey = requireEnvironmentVariable(
  "DATABASE_TEST_SUPABASE_PUBLISHABLE_KEY",
);
const secretKey = requireEnvironmentVariable(
  "DATABASE_TEST_SUPABASE_SECRET_KEY",
);

if (!isLocalHostname(new URL(supabaseUrl).hostname)) {
  throw new Error(
    "Refusing to run stock adjustment concurrency tests against a remote Supabase.",
  );
}

const serviceClient = createClient(supabaseUrl, secretKey, clientOptions());
const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const password = `Local-stock-${randomUUID()}!Aa1`;
const createdUserIds = [];
let productId;

try {
  const admin = await createIdentity("admin");
  const operator = await createIdentity("operator");

  const { error: promoteError } = await serviceClient
    .from("profiles")
    .update({ role: "admin" })
    .eq("id", admin.userId);
  assert.equal(promoteError, null, "could not promote stock test admin");

  const adminClients = await Promise.all([
    createAuthenticatedClient(admin),
    createAuthenticatedClient(admin),
  ]);
  const operatorClient = await createAuthenticatedClient(operator);

  const { data: product, error: productError } = await serviceClient
    .from("products")
    .insert({
      name: `Concurrent stock ${runId}`,
      price_in_cents: 1000,
      sku: `CONCURRENT-${runId}`.toUpperCase(),
    })
    .select("id")
    .single();
  assert.equal(productError, null, "could not create concurrency product");
  productId = product.id;

  const { error: seedError } = await serviceClient
    .from("stock_movements")
    .insert({
      product_id: productId,
      quantity_change: 5,
      type: "initial_adjustment",
    });
  assert.equal(seedError, null, "could not seed concurrency stock");

  const unauthorized = await operatorClient.rpc("record_stock_adjustment_v1", {
    p_movement_id: randomUUID(),
    p_product_id: productId,
    p_quantity_change: 1,
    p_type: "manual_adjustment",
  });
  assert.ok(unauthorized.error, "an operator must not adjust stock");

  const attempts = await Promise.all(
    adminClients.map((client) =>
      client.rpc("record_stock_adjustment_v1", {
        p_movement_id: randomUUID(),
        p_product_id: productId,
        p_quantity_change: -4,
        p_type: "manual_adjustment",
      }),
    ),
  );
  assert.equal(
    attempts.filter((attempt) => !attempt.error).length,
    1,
    "exactly one concurrent stock removal must succeed",
  );
  assert.equal(
    attempts.filter((attempt) => attempt.error).length,
    1,
    "exactly one concurrent stock removal must fail",
  );

  const { data: balance, error: balanceError } = await serviceClient
    .from("stock_balances")
    .select("quantity_on_hand")
    .eq("product_id", productId)
    .single();
  assert.equal(balanceError, null, "could not read concurrent stock balance");
  assert.equal(
    Number(balance.quantity_on_hand),
    1,
    "concurrent removals must preserve a nonnegative balance",
  );

  console.log("Stock adjustment concurrency integration passed.");
} finally {
  if (productId) {
    await serviceClient
      .from("stock_movements")
      .delete()
      .eq("product_id", productId);
    await serviceClient.from("products").delete().eq("id", productId);
  }
  for (const userId of createdUserIds.reverse()) {
    await serviceClient.auth.admin.deleteUser(userId);
  }
}

async function createIdentity(label) {
  const email = `stock-${label}-${runId}@local.invalid`;
  const { data, error } = await serviceClient.auth.admin.createUser({
    email,
    email_confirm: true,
    password,
    user_metadata: { full_name: `Stock ${label}` },
  });
  assert.equal(error, null, `could not create stock ${label}`);
  assert.ok(data.user, `stock ${label} was not returned`);
  createdUserIds.push(data.user.id);
  return { email, userId: data.user.id };
}

async function createAuthenticatedClient(identity) {
  const client = createClient(supabaseUrl, publishableKey, clientOptions());
  const { error } = await client.auth.signInWithPassword({
    email: identity.email,
    password,
  });
  assert.equal(error, null, `could not sign in ${identity.email}`);
  return client;
}

function clientOptions() {
  return { auth: { autoRefreshToken: false, persistSession: false } };
}

function requireEnvironmentVariable(name) {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`${name} is required.`);
  return value;
}

function isLocalHostname(hostname) {
  return ["127.0.0.1", "::1", "[::1]", "localhost"].includes(hostname);
}
