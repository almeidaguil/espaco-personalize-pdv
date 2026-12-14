import type { SupabaseClient } from "@supabase/supabase-js";

import type { StockBalanceScaleFixture } from "./store";

export async function cleanupRemoteStagingFixture({
  cashSessionId,
  fixture,
  serviceClient,
}: {
  cashSessionId: string;
  fixture: StockBalanceScaleFixture;
  serviceClient: SupabaseClient;
}) {
  const operationErrors: unknown[] = [];
  await captureCleanupError(
    operationErrors,
    `delete cash reconciliation ${cashSessionId}`,
    async () => {
      const { error } = await serviceClient
        .from("cash_session_reconciliations")
        .delete()
        .eq("cash_session_id", cashSessionId);
      if (error) throw error;
    },
  );
  await captureCleanupError(
    operationErrors,
    `delete cash session ${cashSessionId}`,
    async () => {
      const { error } = await serviceClient
        .from("cash_sessions")
        .delete()
        .eq("id", cashSessionId);
      if (error) throw error;
    },
  );

  const movementCleanup = [];
  for (let start = 0; start < fixture.movementIds.length; start += 250) {
    movementCleanup.push(
      captureCleanupError(
        operationErrors,
        `delete stock movements at offset ${start}`,
        async () => {
          const { error } = await serviceClient
            .from("stock_movements")
            .delete()
            .eq("product_id", fixture.productId)
            .in("id", fixture.movementIds.slice(start, start + 250));
          if (error) throw error;
        },
      ),
    );
  }
  await Promise.all(movementCleanup);

  await captureCleanupError(operationErrors, "delete product", async () => {
    const { error } = await serviceClient
      .from("products")
      .delete()
      .eq("id", fixture.productId);
    if (error) throw error;
  });

  const cleanupChecks = await Promise.allSettled([
    serviceClient
      .from("stock_movements")
      .select("id", { count: "exact", head: true })
      .eq("product_id", fixture.productId),
    serviceClient
      .from("products")
      .select("id", { count: "exact", head: true })
      .eq("id", fixture.productId),
    serviceClient
      .from("cash_session_reconciliations")
      .select("cash_session_id", { count: "exact", head: true })
      .eq("cash_session_id", cashSessionId),
    serviceClient
      .from("cash_sessions")
      .select("id", { count: "exact", head: true })
      .eq("id", cashSessionId),
  ]);
  const verificationErrors: unknown[] = [];
  for (const check of cleanupChecks) {
    if (check.status === "rejected") {
      verificationErrors.push(check.reason);
    } else if (check.value.error || check.value.count !== 0) {
      verificationErrors.push(
        check.value.error ?? new Error("Fixture rows remain."),
      );
    }
  }

  if (verificationErrors.length > 0) {
    throw new AggregateError(
      [...operationErrors, ...verificationErrors],
      "Remote staging fixture cleanup failed.",
    );
  }
}

async function captureCleanupError(
  errors: unknown[],
  step: string,
  action: () => Promise<void>,
) {
  try {
    await action();
  } catch (error) {
    errors.push(new Error(`Cleanup step failed: ${step}`, { cause: error }));
  }
}
