import { describe, expect, it } from "vitest";

import type { StockMovement } from "../domain/stock-movement";
import { SupabaseStockMovementRepository } from "./supabase-stock-movement-repository";

type FakeStockMovementRow = {
  created_at: string;
  id: string;
  product_id: string;
  quantity_change: number;
  sale_id: string | null;
  type:
    | "initial_adjustment"
    | "manual_adjustment"
    | "sale"
    | "sale_cancellation";
};

type FakeSupabaseResponse<TData> = {
  data: TData;
  error: {
    code?: string;
    message?: string;
  } | null;
};

class FakeSupabaseStockMovementClient {
  public eqColumn?: string;
  public eqValue?: string;
  public insertedPayload?: unknown;
  public orderedColumn?: string;
  public orderOptions?: unknown;
  public selectedColumns?: string;

  constructor(
    private readonly saveResponse: FakeSupabaseResponse<FakeStockMovementRow | null>,
    private readonly listResponse: FakeSupabaseResponse<
      FakeStockMovementRow[] | null
    > = {
      data: [],
      error: null,
    },
  ) {}

  from(table: "stock_movements") {
    expect(table).toBe("stock_movements");

    return {
      insert: (payload: unknown) => {
        this.insertedPayload = payload;

        return {
          select: (columns: string) => {
            this.selectedColumns = columns;

            return {
              single: async () => this.saveResponse,
            };
          },
        };
      },
      select: (columns: string) => {
        this.selectedColumns = columns;

        return {
          order: (
            columnToOrder: "created_at",
            options: { ascending: boolean },
          ) => {
            this.orderedColumn = columnToOrder;
            this.orderOptions = options;

            return Promise.resolve(this.listResponse);
          },
          eq: (column: "product_id", value: string) => {
            this.eqColumn = column;
            this.eqValue = value;

            return {
              order: (
                columnToOrder: "created_at",
                options: { ascending: true },
              ) => {
                this.orderedColumn = columnToOrder;
                this.orderOptions = options;

                return Promise.resolve(this.listResponse);
              },
            };
          },
        };
      },
    };
  }
}

describe("SupabaseStockMovementRepository", () => {
  it("saves stock movements mapping domain fields to persisted columns", async () => {
    const supabaseClient = new FakeSupabaseStockMovementClient({
      data: {
        created_at: "2026-06-10T12:00:00.000Z",
        id: "movement-1",
        product_id: "product-1",
        quantity_change: 10,
        sale_id: null,
        type: "initial_adjustment",
      },
      error: null,
    });
    const repository = new SupabaseStockMovementRepository(supabaseClient);

    const result = await repository.save(createMovement());

    expect(supabaseClient.insertedPayload).toEqual({
      created_at: "2026-06-10T12:00:00.000Z",
      id: "movement-1",
      product_id: "product-1",
      quantity_change: 10,
      sale_id: null,
      type: "initial_adjustment",
    });
    expect(supabaseClient.selectedColumns).toBe(
      "id,product_id,type,quantity_change,sale_id,created_at",
    );
    expect(result).toEqual({
      movement: createMovement(),
      success: true,
    });
  });

  it("saves sale stock movements with sale references", async () => {
    const movement = createMovement({
      quantityChange: -2,
      saleId: "sale-1",
      type: "sale",
    });
    const supabaseClient = new FakeSupabaseStockMovementClient({
      data: {
        created_at: "2026-06-10T12:00:00.000Z",
        id: "movement-1",
        product_id: "product-1",
        quantity_change: -2,
        sale_id: "sale-1",
        type: "sale",
      },
      error: null,
    });
    const repository = new SupabaseStockMovementRepository(supabaseClient);

    const result = await repository.save(movement);

    expect(supabaseClient.insertedPayload).toEqual({
      created_at: "2026-06-10T12:00:00.000Z",
      id: "movement-1",
      product_id: "product-1",
      quantity_change: -2,
      sale_id: "sale-1",
      type: "sale",
    });
    expect(result).toEqual({
      movement,
      success: true,
    });
  });

  it("saves sale cancellation stock movements with sale references", async () => {
    const movement = createMovement({
      quantityChange: 2,
      saleId: "sale-1",
      type: "sale_cancellation",
    });
    const supabaseClient = new FakeSupabaseStockMovementClient({
      data: {
        created_at: "2026-06-10T12:00:00.000Z",
        id: "movement-1",
        product_id: "product-1",
        quantity_change: 2,
        sale_id: "sale-1",
        type: "sale_cancellation",
      },
      error: null,
    });
    const repository = new SupabaseStockMovementRepository(supabaseClient);

    const result = await repository.save(movement);

    expect(supabaseClient.insertedPayload).toEqual({
      created_at: "2026-06-10T12:00:00.000Z",
      id: "movement-1",
      product_id: "product-1",
      quantity_change: 2,
      sale_id: "sale-1",
      type: "sale_cancellation",
    });
    expect(result).toEqual({
      movement,
      success: true,
    });
  });

  it("maps save errors to repository errors", async () => {
    const supabaseClient = new FakeSupabaseStockMovementClient({
      data: null,
      error: {
        code: "PGRST000",
        message: "Unexpected error",
      },
    });
    const repository = new SupabaseStockMovementRepository(supabaseClient);

    await expect(repository.save(createMovement())).resolves.toEqual({
      error: "unknown",
      success: false,
    });
  });

  it("lists stock movements by product ordered by creation date", async () => {
    const supabaseClient = new FakeSupabaseStockMovementClient(
      { data: null, error: null },
      {
        data: [
          {
            created_at: "2026-06-10T12:00:00.000Z",
            id: "movement-1",
            product_id: "product-1",
            quantity_change: 10,
            sale_id: null,
            type: "initial_adjustment",
          },
        ],
        error: null,
      },
    );
    const repository = new SupabaseStockMovementRepository(supabaseClient);

    await expect(repository.listByProductId("product-1")).resolves.toEqual([
      createMovement(),
    ]);
    expect(supabaseClient.selectedColumns).toBe(
      "id,product_id,type,quantity_change,sale_id,created_at",
    );
    expect(supabaseClient.eqColumn).toBe("product_id");
    expect(supabaseClient.eqValue).toBe("product-1");
    expect(supabaseClient.orderedColumn).toBe("created_at");
    expect(supabaseClient.orderOptions).toEqual({ ascending: true });
  });

  it("lists all stock movements ordered by most recent first", async () => {
    const supabaseClient = new FakeSupabaseStockMovementClient(
      { data: null, error: null },
      {
        data: [
          {
            created_at: "2026-06-10T12:00:00.000Z",
            id: "movement-1",
            product_id: "product-1",
            quantity_change: 10,
            sale_id: null,
            type: "initial_adjustment",
          },
        ],
        error: null,
      },
    );
    const repository = new SupabaseStockMovementRepository(supabaseClient);

    await expect(repository.listAll()).resolves.toEqual([createMovement()]);
    expect(supabaseClient.selectedColumns).toBe(
      "id,product_id,type,quantity_change,sale_id,created_at",
    );
    expect(supabaseClient.orderedColumn).toBe("created_at");
    expect(supabaseClient.orderOptions).toEqual({ ascending: false });
  });

  it("returns an empty list when listing fails", async () => {
    const supabaseClient = new FakeSupabaseStockMovementClient(
      { data: null, error: null },
      {
        data: null,
        error: {
          code: "PGRST000",
          message: "Unexpected error",
        },
      },
    );
    const repository = new SupabaseStockMovementRepository(supabaseClient);

    await expect(repository.listByProductId("product-1")).resolves.toEqual([]);
  });

  it("loads every stock balance page in stable product order", async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({
      product_id: `product-${index.toString().padStart(4, "0")}`,
      quantity_on_hand: index,
    }));
    const calls: unknown[][] = [];
    const query = {
      order(column: string, options: unknown) {
        calls.push(["order", column, options]);
        return query;
      },
      async range(from: number, to: number) {
        calls.push(["range", from, to]);
        return { data: rows.slice(from, to + 1), error: null };
      },
    };
    const client = {
      from(table: string) {
        calls.push(["from", table]);
        return { select: () => query };
      },
    };
    const repository = new SupabaseStockMovementRepository(client as never);

    const result = await repository.listBalances();

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.balances).toHaveLength(1001);
      expect(result.balances.at(-1)).toEqual({
        productId: "product-1000",
        quantityOnHand: 1000,
      });
    }
    expect(calls.filter(([method]) => method === "range")).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
    ]);
    expect(calls.filter(([method]) => method === "order")).toEqual([
      ["order", "product_id", { ascending: true }],
      ["order", "product_id", { ascending: true }],
    ]);
  });

  it("returns confirmed zero only when a product has no balance row", async () => {
    const client = createBalanceLookupClient({ data: null, error: null });
    const repository = new SupabaseStockMovementRepository(client as never);

    await expect(
      repository.findBalanceByProductId("product-without-movements"),
    ).resolves.toEqual({ balance: 0, success: true });
    expect(client.calls).toContainEqual([
      "eq",
      "product_id",
      "product-without-movements",
    ]);
  });

  it("does not turn a balance read error into zero", async () => {
    const client = createBalanceLookupClient({
      data: null,
      error: { message: "offline" },
    });
    const repository = new SupabaseStockMovementRepository(client as never);

    await expect(
      repository.findBalanceByProductId("product-1"),
    ).resolves.toEqual({ error: "unknown", success: false });
  });

  it("filters and paginates movement history with an exact count", async () => {
    const calls: unknown[][] = [];
    const row = {
      created_at: "2026-06-10T12:00:00.000Z",
      id: "movement-1",
      product_id: "product-1",
      quantity_change: -2,
      sale_id: "sale-1",
      type: "sale" as const,
    };
    const pageQuery = {
      eq(column: string, value: string) {
        calls.push(["page-eq", column, value]);
        return pageQuery;
      },
      order(column: string, options: unknown) {
        calls.push(["order", column, options]);
        return pageQuery;
      },
      async range(from: number, to: number) {
        calls.push(["range", from, to]);
        return { data: [row], error: null };
      },
    };
    const countQuery = {
      eq(column: string, value: string) {
        calls.push(["count-eq", column, value]);
        return countQuery;
      },
      then(resolve: (value: unknown) => unknown) {
        return Promise.resolve({ count: 37, error: null }).then(resolve);
      },
    };
    const client = {
      from(table: string) {
        calls.push(["from", table]);
        return {
          select(columns: string, options: unknown) {
            calls.push(["select", columns, options]);
            return (options as { head?: boolean } | undefined)?.head
              ? countQuery
              : pageQuery;
          },
        };
      },
    };
    const repository = new SupabaseStockMovementRepository(client as never);

    await expect(
      repository.listPage({ page: 2, pageSize: 10, type: "sale" }),
    ).resolves.toEqual({
      movements: [
        {
          createdAt: new Date("2026-06-10T12:00:00.000Z"),
          id: "movement-1",
          productId: "product-1",
          quantityChange: -2,
          saleId: "sale-1",
          type: "sale",
        },
      ],
      page: 2,
      pageSize: 10,
      success: true,
      totalCount: 37,
    });
    expect(calls).toEqual([
      ["from", "stock_movements"],
      ["select", "id", { count: "exact", head: true }],
      ["count-eq", "type", "sale"],
      ["from", "stock_movements"],
      [
        "select",
        "id,product_id,type,quantity_change,sale_id,created_at",
        undefined,
      ],
      ["page-eq", "type", "sale"],
      ["order", "created_at", { ascending: false }],
      ["order", "id", { ascending: false }],
      ["range", 10, 19],
    ]);
  });

  it("clamps the range before querying PostgREST when the page is above the total", async () => {
    const ranges: number[][] = [];
    const countQuery = {
      then(resolve: (value: unknown) => unknown) {
        return Promise.resolve({ count: 4, error: null }).then(resolve);
      },
    };
    const pageQuery = {
      order() {
        return pageQuery;
      },
      async range(from: number, to: number) {
        ranges.push([from, to]);
        return { data: [], error: null };
      },
    };
    const client = {
      from() {
        return {
          select(_columns: string, options?: { head?: boolean }) {
            return options?.head ? countQuery : pageQuery;
          },
        };
      },
    };
    const repository = new SupabaseStockMovementRepository(client as never);

    await expect(
      repository.listPage({ page: 999, pageSize: 8 }),
    ).resolves.toMatchObject({ page: 1, success: true, totalCount: 4 });
    expect(ranges).toEqual([[0, 7]]);
  });

  it("records adjustments through the atomic RPC", async () => {
    const calls: unknown[][] = [];
    const movement = createMovement({
      quantityChange: -2,
      type: "manual_adjustment",
    });
    const client = {
      async rpc(functionName: string, payload: unknown) {
        calls.push([functionName, payload]);
        return { data: movement.id, error: null };
      },
    };
    const repository = new SupabaseStockMovementRepository(client as never);

    await expect(repository.recordAdjustment(movement)).resolves.toEqual({
      movement,
      success: true,
    });
    expect(calls).toEqual([
      [
        "record_stock_adjustment_v1",
        {
          p_movement_id: "movement-1",
          p_product_id: "product-1",
          p_quantity_change: -2,
          p_type: "manual_adjustment",
        },
      ],
    ]);
  });
});

function createBalanceLookupClient(response: {
  data: { product_id: string; quantity_on_hand: number } | null;
  error: { message: string } | null;
}) {
  const calls: unknown[][] = [];
  return {
    calls,
    from(table: string) {
      calls.push(["from", table]);
      return {
        select(columns: string) {
          calls.push(["select", columns]);
          return {
            eq(column: string, value: string) {
              calls.push(["eq", column, value]);
              return { maybeSingle: async () => response };
            },
          };
        },
      };
    },
  };
}

function createMovement(overrides: Partial<StockMovement> = {}): StockMovement {
  return {
    createdAt: new Date("2026-06-10T12:00:00.000Z"),
    id: "movement-1",
    productId: "product-1",
    quantityChange: 10,
    type: "initial_adjustment",
    ...overrides,
  };
}
