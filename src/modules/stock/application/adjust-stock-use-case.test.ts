import { describe, expect, it } from "vitest";

import type { StockMovement } from "../domain/stock-movement";
import type {
  FindStockBalanceResult,
  SaveStockMovementResult,
  StockAdjustmentRepository,
  StockBalanceRepository,
} from "./stock-movement-repository";
import { adjustStockUseCase } from "./adjust-stock-use-case";

class FakeStockMovementRepository
  implements StockBalanceRepository, StockAdjustmentRepository
{
  public savedMovement?: StockMovement;

  constructor(
    private readonly balanceResult: FindStockBalanceResult = {
      balance: 0,
      success: true,
    },
    private readonly saveResult?: SaveStockMovementResult,
  ) {}

  async findBalanceByProductId(): Promise<FindStockBalanceResult> {
    return this.balanceResult;
  }

  async listBalances() {
    return { balances: [], success: true as const };
  }

  async recordAdjustment(
    movement: StockMovement,
  ): Promise<SaveStockMovementResult> {
    this.savedMovement = movement;

    return this.saveResult ?? { movement, success: true };
  }
}

describe("adjustStockUseCase", () => {
  it("creates initial stock adjustments", async () => {
    const repository = new FakeStockMovementRepository();

    const result = await adjustStockUseCase(
      {
        productId: "product-1",
        quantity: 10,
        type: "initial_adjustment",
      },
      createDependencies(repository),
    );

    expect(result).toEqual({
      movement: {
        createdAt: new Date("2026-06-10T12:00:00.000Z"),
        id: "movement-1",
        productId: "product-1",
        quantityChange: 10,
        type: "initial_adjustment",
      },
      quantityOnHand: 10,
      success: true,
    });
  });

  it.each([
    [5, 15],
    [-3, 7],
    [-10, 0],
  ])(
    "applies manual adjustment %s with balance %s",
    async (quantity, balance) => {
      const repository = new FakeStockMovementRepository({
        balance: 10,
        success: true,
      });

      const result = await adjustStockUseCase(
        {
          productId: "product-1",
          quantity,
          type: "manual_adjustment",
        },
        createDependencies(repository),
      );

      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.quantityOnHand).toBe(balance);
        expect(result.movement.type).toBe("manual_adjustment");
        expect(result.movement.quantityChange).toBe(quantity);
        expect(repository.savedMovement).toEqual(result.movement);
      }
    },
  );

  it.each([1.5, Number.NaN, "abc"])(
    "rejects invalid manual quantity %s",
    async (quantity) => {
      const repository = new FakeStockMovementRepository();
      const result = await adjustStockUseCase(
        { productId: "product-1", quantity, type: "manual_adjustment" },
        createDependencies(repository),
      );
      expect(result.success).toBe(false);
      expect(repository.savedMovement).toBeUndefined();
    },
  );

  it("prevents manual adjustments from making stock negative", async () => {
    const repository = new FakeStockMovementRepository({
      balance: 2,
      success: true,
    });

    await expect(
      adjustStockUseCase(
        {
          productId: "product-1",
          quantity: -3,
          type: "manual_adjustment",
        },
        createDependencies(repository),
      ),
    ).resolves.toEqual({
      formError: "Estoque nao pode ficar negativo.",
      success: false,
    });
  });

  it("rejects zero manual adjustments", async () => {
    await expect(
      adjustStockUseCase(
        {
          productId: "product-1",
          quantity: 0,
          type: "manual_adjustment",
        },
        createDependencies(new FakeStockMovementRepository()),
      ),
    ).resolves.toEqual({
      fieldErrors: {
        productId: undefined,
        quantity: "Informe uma quantidade diferente de zero.",
        type: undefined,
      },
      success: false,
    });
  });

  it("blocks an adjustment when the current balance cannot be confirmed", async () => {
    const repository = new FakeStockMovementRepository({
      error: "unknown",
      success: false,
    });

    await expect(
      adjustStockUseCase(
        {
          productId: "product-1",
          quantity: 2,
          type: "manual_adjustment",
        },
        createDependencies(repository),
      ),
    ).resolves.toEqual({
      formError: "Nao foi possivel confirmar o saldo do produto.",
      success: false,
    });
    expect(repository.savedMovement).toBeUndefined();
  });

  it("maps an atomic adjustment rejection without reporting success", async () => {
    const repository = new FakeStockMovementRepository(
      { balance: 5, success: true },
      { error: "unknown", success: false },
    );

    await expect(
      adjustStockUseCase(
        {
          productId: "product-1",
          quantity: -2,
          type: "manual_adjustment",
        },
        createDependencies(repository),
      ),
    ).resolves.toEqual({
      formError: "Nao foi possivel registrar a movimentacao de estoque.",
      success: false,
    });
  });
});

function createDependencies(
  repository: StockBalanceRepository & StockAdjustmentRepository,
) {
  return {
    generateStockMovementId: () => "movement-1",
    getCurrentDate: () => new Date("2026-06-10T12:00:00.000Z"),
    stockMovementRepository: repository,
  };
}
