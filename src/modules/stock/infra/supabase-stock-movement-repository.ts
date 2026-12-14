import { z } from "zod";

import type {
  FindStockBalanceResult,
  ListStockBalancesResult,
  ListStockMovementsPageResult,
  SaveStockMovementResult,
  StockAdjustmentRepository,
  StockBalance,
  StockBalanceRepository,
  StockMovementHistoryRepository,
  StockMovementPageInput,
  StockMovementRepository,
} from "../application/stock-movement-repository";
import type {
  StockMovement,
  StockMovementType,
} from "../domain/stock-movement";

const stockMovementTypeSchema = z.enum([
  "initial_adjustment",
  "manual_adjustment",
  "sale",
  "sale_cancellation",
]);

const stockMovementRowSchema = z.object({
  created_at: z.iso.datetime({ offset: true }),
  id: z.string().min(1),
  product_id: z.string().min(1),
  quantity_change: z.number().int().safe(),
  sale_id: z.string().nullable(),
  type: stockMovementTypeSchema,
});

const stockBalanceRowSchema = z.object({
  product_id: z.string().min(1),
  quantity_on_hand: z.number().int().safe(),
});

type SupabaseStockMovementRow = z.infer<typeof stockMovementRowSchema>;
type SupabaseStockBalanceRow = z.infer<typeof stockBalanceRowSchema>;

type SupabaseStockMovementInsert = {
  created_at: string;
  id: string;
  product_id: string;
  quantity_change: number;
  sale_id: string | null;
  type: StockMovementType;
};

type SupabaseError = {
  code?: string;
  message?: string;
};

type SupabaseSingleStockMovementResult = PromiseLike<{
  data: SupabaseStockMovementRow | null;
  error: SupabaseError | null;
}>;

type SupabaseStockMovementListResult = PromiseLike<{
  data: SupabaseStockMovementRow[] | null;
  error: SupabaseError | null;
}>;

type SupabaseStockBalanceResult = PromiseLike<{
  data: SupabaseStockBalanceRow | null;
  error: SupabaseError | null;
}>;

type SupabaseStockBalanceListResult = PromiseLike<{
  data: SupabaseStockBalanceRow[] | null;
  error: SupabaseError | null;
}>;

type SupabaseStockMovementPageResult = PromiseLike<{
  data: SupabaseStockMovementRow[] | null;
  error: SupabaseError | null;
}>;

type SupabaseStockMovementCountResult = PromiseLike<{
  count: number | null;
  error: SupabaseError | null;
}>;

type SupabaseRpcResult = PromiseLike<{
  data: string | null;
  error: SupabaseError | null;
}>;

type SupabaseStockBalanceQuery = {
  eq(
    column: "product_id",
    value: string,
  ): {
    maybeSingle(): SupabaseStockBalanceResult;
  };
  order(
    column: "product_id",
    options: { ascending: true },
  ): {
    range(from: number, to: number): SupabaseStockBalanceListResult;
  };
};

type SupabaseStockBalanceClient = {
  from(table: "stock_balances"): {
    select(columns: string): SupabaseStockBalanceQuery;
  };
};

type SupabaseStockMovementPageQuery = {
  eq(column: "type", value: StockMovementType): SupabaseStockMovementPageQuery;
  order(
    column: "created_at" | "id",
    options: { ascending: false },
  ): SupabaseStockMovementPageQuery;
  range(from: number, to: number): SupabaseStockMovementPageResult;
};

type SupabaseStockMovementCountQuery = SupabaseStockMovementCountResult & {
  eq(column: "type", value: StockMovementType): SupabaseStockMovementCountQuery;
};

type SupabaseStockMovementPageClient = {
  from(table: "stock_movements"): {
    select(
      columns: "id",
      options: { count: "exact"; head: true },
    ): SupabaseStockMovementCountQuery;
    select(columns: string): SupabaseStockMovementPageQuery;
  };
};

type SupabaseStockAdjustmentClient = {
  rpc(
    functionName: "record_stock_adjustment_v1",
    payload: {
      p_movement_id: string;
      p_product_id: string;
      p_quantity_change: number;
      p_type: StockMovementType;
    },
  ): SupabaseRpcResult;
};

export type SupabaseStockMovementClient = {
  from(table: "stock_movements"): {
    insert(payload: SupabaseStockMovementInsert): {
      select(columns: string): {
        single(): SupabaseSingleStockMovementResult;
      };
    };
    select(columns: string): {
      order(
        column: "created_at",
        options: { ascending: boolean },
      ): SupabaseStockMovementListResult;
      eq(
        column: "product_id",
        value: string,
      ): {
        order(
          column: "created_at",
          options: { ascending: true },
        ): SupabaseStockMovementListResult;
      };
    };
  };
};

const stockMovementColumns =
  "id,product_id,type,quantity_change,sale_id,created_at" as const;

export class SupabaseStockMovementRepository
  implements
    StockMovementRepository,
    StockBalanceRepository,
    StockMovementHistoryRepository,
    StockAdjustmentRepository
{
  constructor(private readonly supabaseClient: SupabaseStockMovementClient) {}

  async listBalances(): Promise<ListStockBalancesResult> {
    const balances: StockBalance[] = [];
    const batchSize = 1000;
    const balanceClient = this
      .supabaseClient as unknown as SupabaseStockBalanceClient;

    for (let start = 0; ; start += batchSize) {
      const response = await balanceClient
        .from("stock_balances")
        .select("product_id,quantity_on_hand")
        .order("product_id", { ascending: true })
        .range(start, start + batchSize - 1);
      const parsedBalances = z
        .array(stockBalanceRowSchema)
        .safeParse(response.data);

      if (response.error || !parsedBalances.success) {
        return { error: "unknown", success: false };
      }

      balances.push(
        ...parsedBalances.data.map((row) => ({
          productId: row.product_id,
          quantityOnHand: row.quantity_on_hand,
        })),
      );
      if (parsedBalances.data.length < batchSize) break;
    }

    return { balances, success: true };
  }

  async findBalanceByProductId(
    productId: string,
  ): Promise<FindStockBalanceResult> {
    const balanceClient = this
      .supabaseClient as unknown as SupabaseStockBalanceClient;
    const response = await balanceClient
      .from("stock_balances")
      .select("product_id,quantity_on_hand")
      .eq("product_id", productId)
      .maybeSingle();

    if (response.error) return { error: "unknown", success: false };
    if (!response.data) return { balance: 0, success: true };

    const parsedBalance = stockBalanceRowSchema.safeParse(response.data);
    if (!parsedBalance.success) return { error: "unknown", success: false };

    return {
      balance: parsedBalance.data.quantity_on_hand,
      success: true,
    };
  }

  async listPage(
    input: StockMovementPageInput,
  ): Promise<ListStockMovementsPageResult> {
    const pageClient = this
      .supabaseClient as unknown as SupabaseStockMovementPageClient;
    let countQuery = pageClient
      .from("stock_movements")
      .select("id", { count: "exact", head: true });
    if (input.type) countQuery = countQuery.eq("type", input.type);
    const countResponse = await countQuery;
    if (
      countResponse.error ||
      countResponse.count === null ||
      !Number.isSafeInteger(countResponse.count)
    ) {
      return { error: "unknown", success: false };
    }

    const page = Math.min(
      input.page,
      Math.max(1, Math.ceil(countResponse.count / input.pageSize)),
    );
    let pageQuery = pageClient
      .from("stock_movements")
      .select(stockMovementColumns);
    if (input.type) pageQuery = pageQuery.eq("type", input.type);
    const start = (page - 1) * input.pageSize;
    const response = await pageQuery
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(start, start + input.pageSize - 1);
    const parsedMovements = z
      .array(stockMovementRowSchema)
      .safeParse(response.data);

    if (response.error || !parsedMovements.success) {
      return { error: "unknown", success: false };
    }

    return {
      movements: parsedMovements.data.map(toStockMovement),
      page,
      pageSize: input.pageSize,
      success: true,
      totalCount: countResponse.count,
    };
  }

  async recordAdjustment(
    movement: StockMovement,
  ): Promise<SaveStockMovementResult> {
    const adjustmentClient = this
      .supabaseClient as unknown as SupabaseStockAdjustmentClient;
    const response = await adjustmentClient.rpc("record_stock_adjustment_v1", {
      p_movement_id: movement.id,
      p_product_id: movement.productId,
      p_quantity_change: movement.quantityChange,
      p_type: movement.type,
    });

    if (response.error || response.data !== movement.id) {
      return { error: "unknown", success: false };
    }

    return { movement, success: true };
  }

  async listAll(): Promise<StockMovement[]> {
    const { data, error } = await this.supabaseClient
      .from("stock_movements")
      .select(stockMovementColumns)
      .order("created_at", { ascending: false });

    if (error || !data) {
      return [];
    }

    const parsedMovements = z.array(stockMovementRowSchema).safeParse(data);
    if (!parsedMovements.success) return [];

    return parsedMovements.data.map(toStockMovement);
  }

  async listByProductId(productId: string): Promise<StockMovement[]> {
    const { data, error } = await this.supabaseClient
      .from("stock_movements")
      .select(stockMovementColumns)
      .eq("product_id", productId)
      .order("created_at", { ascending: true });

    if (error || !data) {
      return [];
    }

    const parsedMovements = z.array(stockMovementRowSchema).safeParse(data);
    if (!parsedMovements.success) return [];

    return parsedMovements.data.map(toStockMovement);
  }

  async save(movement: StockMovement): Promise<SaveStockMovementResult> {
    const { data, error } = await this.supabaseClient
      .from("stock_movements")
      .insert(toStockMovementInsert(movement))
      .select(stockMovementColumns)
      .single();

    if (error || !data) {
      return {
        error: "unknown",
        success: false,
      };
    }

    const parsedMovement = stockMovementRowSchema.safeParse(data);
    if (!parsedMovement.success) {
      return {
        error: "unknown",
        success: false,
      };
    }

    return {
      movement: toStockMovement(parsedMovement.data),
      success: true,
    };
  }
}

function toStockMovementInsert(
  movement: StockMovement,
): SupabaseStockMovementInsert {
  return {
    created_at: movement.createdAt.toISOString(),
    id: movement.id,
    product_id: movement.productId,
    quantity_change: movement.quantityChange,
    sale_id: movement.saleId ?? null,
    type: movement.type,
  };
}

function toStockMovement(row: SupabaseStockMovementRow): StockMovement {
  return {
    createdAt: new Date(row.created_at),
    id: row.id,
    productId: row.product_id,
    quantityChange: row.quantity_change,
    ...(row.sale_id ? { saleId: row.sale_id } : {}),
    type: row.type,
  };
}
