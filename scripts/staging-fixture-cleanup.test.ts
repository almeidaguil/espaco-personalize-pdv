import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test, vi } from "vitest";

import { cleanupRemoteStagingFixture } from "../tests/e2e/support/staging-fixture-cleanup";

type QueryEvent = {
  filters: [string, unknown][];
  head: boolean;
  operation: "delete" | "select";
  table: string;
};

describe("cleanupRemoteStagingFixture", () => {
  test("rediscovers a cash session when the open RPC response was lost", async () => {
    const events: QueryEvent[] = [];
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });

    await cleanupRemoteStagingFixture({
      adminClient: { rpc } as unknown as SupabaseClient,
      cashOpeningAmountInCents: 1_234_567_890,
      cashSessionRecovery: {
        openedAfterUtc: "2026-12-14T00:00:00.000Z",
        operatorId: "operator-1",
      },
      fixture: fixture(),
      serviceClient: createServiceClient(events),
    });

    expect(rpc).toHaveBeenCalledWith(
      "close_cash_session_v2",
      expect.objectContaining({ p_cash_session_id: "cash-session-lost" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        filters: expect.arrayContaining([
          ["opening_amount_in_cents", 1_234_567_890],
        ]),
        operation: "select",
        table: "cash_sessions",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        filters: [["id", "cash-session-lost"]],
        operation: "delete",
        table: "cash_sessions",
      }),
    );
  });

  test("does not discover or delete a preexisting cash session without recovery evidence", async () => {
    const events: QueryEvent[] = [];
    const rpc = vi.fn();

    await cleanupRemoteStagingFixture({
      adminClient: { rpc } as unknown as SupabaseClient,
      cashOpeningAmountInCents: 1_234_567_890,
      fixture: fixture(),
      serviceClient: createServiceClient(events),
    });

    expect(rpc).not.toHaveBeenCalled();
    expect(events).not.toContainEqual(
      expect.objectContaining({
        operation: "delete",
        table: "cash_sessions",
      }),
    );
  });

  test("continues exact-id cleanup after a lost close response", async () => {
    const events: QueryEvent[] = [];

    await expect(
      cleanupRemoteStagingFixture({
        adminClient: {
          rpc: vi.fn().mockRejectedValue(new Error("response lost")),
        } as unknown as SupabaseClient,
        cashOpeningAmountInCents: 1_234_567_890,
        cashSessionId: "cash-session-known",
        fixture: fixture(),
        serviceClient: createServiceClient(events),
      }),
    ).resolves.toBeUndefined();

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: "delete",
          table: "cash_sessions",
        }),
        expect.objectContaining({ operation: "delete", table: "products" }),
      ]),
    );
  });
});

function createServiceClient(events: QueryEvent[]) {
  return {
    from(table: string) {
      return new FakeQueryBuilder(table, events);
    },
  } as unknown as SupabaseClient;
}

class FakeQueryBuilder implements PromiseLike<unknown> {
  private readonly filters: [string, unknown][] = [];
  private head = false;
  private operation: "delete" | "select" = "select";

  constructor(
    private readonly table: string,
    private readonly events: QueryEvent[],
  ) {}

  delete() {
    this.operation = "delete";
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }

  in(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }

  gte(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }

  limit() {
    return this;
  }

  select(_columns: string, options?: { head?: boolean }) {
    this.operation = "select";
    this.head = options?.head ?? false;
    return this;
  }

  then<TResult1 = unknown, TResult2 = never>(
    onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    const event = {
      filters: [...this.filters],
      head: this.head,
      operation: this.operation,
      table: this.table,
    } satisfies QueryEvent;
    this.events.push(event);
    const isDiscovery =
      this.table === "cash_sessions" &&
      this.operation === "select" &&
      !this.head &&
      this.filters.some(([column]) => column === "operator_id");
    return Promise.resolve(
      isDiscovery
        ? { data: [{ id: "cash-session-lost" }], error: null }
        : { count: this.head ? 0 : null, data: null, error: null },
    ).then(onfulfilled, onrejected);
  }
}

function fixture() {
  return {
    expectedQuantity: 1,
    movementIds: ["movement-1"],
    productId: "product-1",
    productName: "Produto",
    productSku: "PRODUTO-1",
  };
}
