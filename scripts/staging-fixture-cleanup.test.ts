import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test } from "vitest";

import { cleanupRemoteStagingFixture } from "../tests/e2e/support/staging-fixture-cleanup";

type QueryEvent = {
  filters: [string, unknown][];
  head: boolean;
  operation: "delete" | "select";
  table: string;
};

describe("cleanupRemoteStagingFixture", () => {
  test("only deletes the pre-generated cash session id", async () => {
    const events: QueryEvent[] = [];

    await cleanupRemoteStagingFixture({
      cashSessionId: "cash-session-owned",
      fixture: fixture(),
      serviceClient: createServiceClient(events),
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        filters: [["id", "cash-session-owned"]],
        operation: "delete",
        table: "cash_sessions",
      }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({
        filters: expect.arrayContaining([["operator_id", expect.anything()]]),
        table: "cash_sessions",
      }),
    );
  });

  test("accepts a lost delete response when exact-id verification proves cleanup", async () => {
    const events: QueryEvent[] = [];
    const serviceClient = createServiceClient(events, {
      rejectCashSessionDelete: true,
    });

    await expect(
      cleanupRemoteStagingFixture({
        cashSessionId: "cash-session-known",
        fixture: fixture(),
        serviceClient,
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

function createServiceClient(
  events: QueryEvent[],
  options: { rejectCashSessionDelete?: boolean } = {},
) {
  return {
    from(table: string) {
      return new FakeQueryBuilder(table, events, options);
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
    private readonly options: { rejectCashSessionDelete?: boolean },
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
    if (
      this.options.rejectCashSessionDelete &&
      this.table === "cash_sessions" &&
      this.operation === "delete"
    ) {
      return Promise.reject(new Error("response lost")).then(
        onfulfilled,
        onrejected,
      );
    }
    return Promise.resolve({
      count: this.head ? 0 : null,
      data: null,
      error: null,
    }).then(onfulfilled, onrejected);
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
