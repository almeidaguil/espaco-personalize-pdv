import { describe, expect, it } from "vitest";

import type { StockMovement } from "../domain/stock-movement";
import { adjustInitialStockUseCase } from "./adjust-initial-stock-use-case";
import type {
  FindStockBalanceResult,
  SaveStockMovementResult,
  StockAdjustmentRepository,
  StockBalanceRepository,
} from "./stock-movement-repository";

class FakeStockMovementRepository
  implements StockBalanceRepository, StockAdjustmentRepository
{
  public listedProductId?: string;
  public savedMovement?: StockMovement;

  constructor(
    private readonly balanceResult: FindStockBalanceResult = {
      balance: 0,
      success: true,
    },
    private readonly saveResult?: SaveStockMovementResult,
  ) {}

  async listBalances() {
    return { balances: [], success: true as const };
  }

  async findBalanceByProductId(
    productId: string,
  ): Promise<FindStockBalanceResult> {
    this.listedProductId = productId;

    return this.balanceResult;
  }

  async recordAdjustment(
    movement: StockMovement,
  ): Promise<SaveStockMovementResult> {
    this.savedMovement = movement;

    return (
      this.saveResult ?? {
        movement,
        success: true,
      }
    );
  }
}

describe("adjustInitialStockUseCase", () => {
  it("creates an initial stock movement and returns the new balance", async () => {
    const repository = new FakeStockMovementRepository({
      balance: 2,
      success: true,
    });

    const result = await adjustInitialStockUseCase(
      {
        productId: " product-1 ",
        quantity: 10,
      },
      {
        generateStockMovementId: () => "movement-1",
        getCurrentDate: () => new Date("2026-06-10T12:00:00.000Z"),
        stockMovementRepository: repository,
      },
    );

    expect(result).toEqual({
      movement: {
        createdAt: new Date("2026-06-10T12:00:00.000Z"),
        id: "movement-1",
        productId: "product-1",
        quantityChange: 10,
        type: "initial_adjustment",
      },
      quantityOnHand: 12,
      success: true,
    });
    expect(repository.listedProductId).toBe("product-1");
    expect(repository.savedMovement).toEqual({
      createdAt: new Date("2026-06-10T12:00:00.000Z"),
      id: "movement-1",
      productId: "product-1",
      quantityChange: 10,
      type: "initial_adjustment",
    });
  });

  it("returns field errors when input is invalid", async () => {
    const repository = new FakeStockMovementRepository();

    const result = await adjustInitialStockUseCase(
      {
        productId: "",
        quantity: 0,
      },
      {
        generateStockMovementId: () => "movement-1",
        getCurrentDate: () => new Date("2026-06-10T12:00:00.000Z"),
        stockMovementRepository: repository,
      },
    );

    expect(result).toEqual({
      fieldErrors: {
        productId: "Informe o produto.",
        quantity: "Informe uma quantidade maior que zero.",
      },
      success: false,
    });
    expect(repository.savedMovement).toBeUndefined();
  });

  it("maps persistence errors", async () => {
    const repository = new FakeStockMovementRepository(
      { balance: 0, success: true },
      {
        error: "unknown",
        success: false,
      },
    );

    const result = await adjustInitialStockUseCase(
      {
        productId: "product-1",
        quantity: 10,
      },
      {
        generateStockMovementId: () => "movement-1",
        getCurrentDate: () => new Date("2026-06-10T12:00:00.000Z"),
        stockMovementRepository: repository,
      },
    );

    expect(result).toEqual({
      formError: "Nao foi possivel registrar a movimentacao de estoque.",
      success: false,
    });
  });

  it("does not create initial stock when the balance read fails", async () => {
    const repository = new FakeStockMovementRepository({
      error: "unknown",
      success: false,
    });

    const result = await adjustInitialStockUseCase(
      { productId: "product-1", quantity: 10 },
      {
        generateStockMovementId: () => "movement-1",
        getCurrentDate: () => new Date("2026-06-10T12:00:00.000Z"),
        stockMovementRepository: repository,
      },
    );

    expect(result).toEqual({
      formError: "Nao foi possivel confirmar o saldo do produto.",
      success: false,
    });
    expect(repository.savedMovement).toBeUndefined();
  });
});
