import type { SupabaseClient } from "@supabase/supabase-js";

import type { StockBalanceScaleFixture } from "./store";

export async function cleanupRemoteStagingFixture({
  adminClient,
  cashOpeningAmountInCents,
  cashSessionId,
  cashSessionRecovery,
  fixture,
  serviceClient,
}: {
  adminClient: SupabaseClient;
  cashOpeningAmountInCents: number;
  cashSessionId?: string;
  cashSessionRecovery?: {
    openedAfterUtc: string;
    operatorId: string;
  };
  fixture: StockBalanceScaleFixture;
  serviceClient: SupabaseClient;
}) {
  const operationErrors: unknown[] = [];
  const cashSessionIds = new Set<string>();
  if (cashSessionId) cashSessionIds.add(cashSessionId);

  if (!cashSessionId && cashSessionRecovery) {
    await captureCleanupError(
      operationErrors,
      "discover cash sessions",
      async () => {
        const { data, error } = await serviceClient
          .from("cash_sessions")
          .select("id")
          .eq("operator_id", cashSessionRecovery.operatorId)
          .eq("status", "open")
          .eq("opening_amount_in_cents", cashOpeningAmountInCents)
          .gte("opened_at", cashSessionRecovery.openedAfterUtc)
          .limit(2);
        if (error) throw error;
        if ((data?.length ?? 0) > 1) {
          throw new Error("Ambiguous cash session recovery.");
        }
        if (data?.[0]) cashSessionIds.add(data[0].id);
      },
    );
  }

  for (const id of cashSessionIds) {
    await captureCleanupError(
      operationErrors,
      `close cash session ${id}`,
      async () => {
        const { error } = await adminClient.rpc("close_cash_session_v2", {
          p_admin_password: null,
          p_cash_session_id: id,
          p_reconciliations: ["cash", "credit_card", "debit_card", "pix"].map(
            (method) => ({
              counted_amount_in_cents:
                method === "cash" ? cashOpeningAmountInCents : 0,
              method,
            }),
          ),
        });
        if (error) throw error;
      },
    );
    await captureCleanupError(
      operationErrors,
      `delete cash reconciliation ${id}`,
      async () => {
        const { error } = await serviceClient
          .from("cash_session_reconciliations")
          .delete()
          .eq("cash_session_id", id);
        if (error) throw error;
      },
    );
    await captureCleanupError(
      operationErrors,
      `delete cash session ${id}`,
      async () => {
        const { error } = await serviceClient
          .from("cash_sessions")
          .delete()
          .eq("id", id);
        if (error) throw error;
      },
    );
  }

  for (let start = 0; start < fixture.movementIds.length; start += 250) {
    await captureCleanupError(
      operationErrors,
      `delete stock movements at offset ${start}`,
      async () => {
        const { error } = await serviceClient
          .from("stock_movements")
          .delete()
          .in("id", fixture.movementIds.slice(start, start + 250));
        if (error) throw error;
      },
    );
  }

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
    ...[...cashSessionIds].flatMap((id) => [
      serviceClient
        .from("cash_session_reconciliations")
        .select("cash_session_id", { count: "exact", head: true })
        .eq("cash_session_id", id),
      serviceClient
        .from("cash_sessions")
        .select("id", { count: "exact", head: true })
        .eq("id", id),
    ]),
    ...(cashSessionRecovery
      ? [
          serviceClient
            .from("cash_sessions")
            .select("id", { count: "exact", head: true })
            .eq("operator_id", cashSessionRecovery.operatorId)
            .eq("status", "open")
            .eq("opening_amount_in_cents", cashOpeningAmountInCents)
            .gte("opened_at", cashSessionRecovery.openedAfterUtc),
        ]
      : []),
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
