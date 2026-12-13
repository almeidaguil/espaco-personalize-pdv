import type {
  StockMovement,
  StockMovementType,
} from "../domain/stock-movement";

type StockRepositoryFailure = {
  error: "unknown";
  success: false;
};

export type StockBalance = {
  productId: string;
  quantityOnHand: number;
};

export type ListStockBalancesResult =
  | {
      balances: StockBalance[];
      success: true;
    }
  | StockRepositoryFailure;

export type FindStockBalanceResult =
  | {
      balance: number;
      success: true;
    }
  | StockRepositoryFailure;

export type StockMovementPageInput = {
  page: number;
  pageSize: number;
  type?: StockMovementType;
};

export type ListStockMovementsPageResult =
  | {
      movements: StockMovement[];
      page: number;
      pageSize: number;
      success: true;
      totalCount: number;
    }
  | StockRepositoryFailure;

export type SaveStockMovementResult =
  | {
      movement: StockMovement;
      success: true;
    }
  | {
      error: "unknown";
      success: false;
    };

export type StockBalanceRepository = {
  findBalanceByProductId(productId: string): Promise<FindStockBalanceResult>;
  listBalances(): Promise<ListStockBalancesResult>;
};

export type StockMovementHistoryRepository = {
  listPage(
    input: StockMovementPageInput,
  ): Promise<ListStockMovementsPageResult>;
};

export type StockAdjustmentRepository = {
  recordAdjustment(movement: StockMovement): Promise<SaveStockMovementResult>;
};

export type StockMovementRepository = {
  listAll(): Promise<StockMovement[]>;
  listByProductId(productId: string): Promise<StockMovement[]>;
  save(movement: StockMovement): Promise<SaveStockMovementResult>;
};
