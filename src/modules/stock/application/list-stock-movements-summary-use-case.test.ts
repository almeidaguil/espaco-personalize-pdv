import { describe, expect, it } from "vitest";

import type {
  FindProductByIdResult,
  ProductRepository,
} from "@/modules/products/application/product-repository";
import { Money } from "@/modules/products/domain/money";
import type { Product } from "@/modules/products/domain/product";

import type { StockMovement } from "../domain/stock-movement";
import type {
  ListStockBalancesResult,
  ListStockMovementsPageResult,
  StockBalanceRepository,
  StockMovementHistoryRepository,
  StockMovementPageInput,
} from "./stock-movement-repository";
import { listStockMovementsSummaryUseCase } from "./list-stock-movements-summary-use-case";

class FakeProductRepository implements ProductRepository {
  constructor(private readonly products: Product[]) {}

  async findById(): Promise<FindProductByIdResult> {
    return {
      error: "not_found",
      success: false,
    };
  }

  async list() {
    return {
      products: this.products,
      success: true as const,
    };
  }

  async save(product: Product) {
    return {
      product,
      success: true as const,
    };
  }

  async update(product: Product) {
    return {
      product,
      success: true as const,
    };
  }
}

class FailingProductRepository implements ProductRepository {
  async findById() {
    return {
      error: "not_found" as const,
      success: false as const,
    };
  }

  async list() {
    return {
      error: "unknown" as const,
      success: false as const,
    };
  }

  async save() {
    return {
      error: "unknown" as const,
      success: false as const,
    };
  }

  async update() {
    return {
      error: "unknown" as const,
      success: false as const,
    };
  }
}

class FakeStockMovementRepository
  implements StockBalanceRepository, StockMovementHistoryRepository
{
  public pageInput?: StockMovementPageInput;
  public readonly pageInputs: StockMovementPageInput[] = [];

  constructor(
    private readonly balancesResult: ListStockBalancesResult,
    private readonly pageResult:
      | ListStockMovementsPageResult
      | ListStockMovementsPageResult[],
  ) {}

  async findBalanceByProductId() {
    return { balance: 0, success: true as const };
  }

  async listBalances(): Promise<ListStockBalancesResult> {
    return this.balancesResult;
  }

  async listPage(
    input: StockMovementPageInput,
  ): Promise<ListStockMovementsPageResult> {
    this.pageInput = input;
    this.pageInputs.push(input);
    return Array.isArray(this.pageResult)
      ? this.pageResult[
          Math.min(this.pageInputs.length - 1, this.pageResult.length - 1)
        ]
      : this.pageResult;
  }
}

describe("listStockMovementsSummaryUseCase", () => {
  it("builds movement history and product balances", async () => {
    const stockMovementRepository = new FakeStockMovementRepository(
      {
        balances: [{ productId: "product-1", quantityOnHand: 7 }],
        success: true,
      },
      {
        movements: [
          createMovement({
            id: "movement-2",
            productId: "product-1",
            quantityChange: -3,
            type: "manual_adjustment",
          }),
        ],
        page: 2,
        pageSize: 8,
        success: true,
        totalCount: 9,
      },
    );
    const result = await listStockMovementsSummaryUseCase({
      movementPage: 2,
      movementPageSize: 8,
      movementType: "manual_adjustment",
      productRepository: new FakeProductRepository([
        createProduct({
          id: "product-1",
          name: "Caneca personalizada",
          sku: "CANECA-001",
        }),
        createProduct({
          id: "product-2",
          name: "Chaveiro",
        }),
      ]),
      stockMovementRepository,
    });

    expect(result).toEqual({
      balances: [
        {
          productId: "product-1",
          productLabel: "Caneca personalizada (CANECA-001)",
          quantityOnHand: 7,
        },
      ],
      movements: [
        {
          createdAt: new Date("2026-06-10T12:00:00.000Z"),
          id: "movement-2",
          productId: "product-1",
          productLabel: "Caneca personalizada (CANECA-001)",
          quantityChange: -3,
          type: "manual_adjustment",
        },
      ],
      movementPage: 2,
      movementPageSize: 8,
      movementTotalCount: 9,
      movementType: "manual_adjustment",
      success: true,
    });
    expect(stockMovementRepository.pageInput).toEqual({
      page: 2,
      pageSize: 8,
      type: "manual_adjustment",
    });
  });

  it("maps missing products in movement history", async () => {
    const result = await listStockMovementsSummaryUseCase({
      productRepository: new FakeProductRepository([]),
      stockMovementRepository: new FakeStockMovementRepository(
        { balances: [], success: true },
        {
          movements: [createMovement({ productId: "removed-product" })],
          page: 1,
          pageSize: 8,
          success: true,
          totalCount: 1,
        },
      ),
    });

    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.movements[0]?.productLabel).toBe("Produto removido");
    }
  });

  it("clamps a movement page above the last available page", async () => {
    const stockMovementRepository = new FakeStockMovementRepository(
      { balances: [], success: true },
      [
        {
          movements: [],
          page: 999,
          pageSize: 8,
          success: true,
          totalCount: 9,
        },
        {
          movements: [createMovement({ id: "movement-last" })],
          page: 2,
          pageSize: 8,
          success: true,
          totalCount: 9,
        },
      ],
    );

    const result = await listStockMovementsSummaryUseCase({
      movementPage: 999,
      movementPageSize: 8,
      productRepository: new FakeProductRepository([]),
      stockMovementRepository,
    });

    expect(result).toMatchObject({
      movementPage: 2,
      movementTotalCount: 9,
      success: true,
    });
    expect(stockMovementRepository.pageInputs).toEqual([
      { page: 999, pageSize: 8 },
      { page: 2, pageSize: 8 },
    ]);
  });

  it("returns an error when products cannot be loaded", async () => {
    await expect(
      listStockMovementsSummaryUseCase({
        productRepository: new FailingProductRepository(),
        stockMovementRepository: new FakeStockMovementRepository(
          { balances: [], success: true },
          {
            movements: [],
            page: 1,
            pageSize: 8,
            success: true,
            totalCount: 0,
          },
        ),
      }),
    ).resolves.toEqual({
      formError: "Nao foi possivel carregar os produtos.",
      success: false,
    });
  });

  it("returns an error when balances cannot be loaded", async () => {
    await expect(
      listStockMovementsSummaryUseCase({
        productRepository: new FakeProductRepository([]),
        stockMovementRepository: new FakeStockMovementRepository(
          { error: "unknown", success: false },
          { error: "unknown", success: false },
        ),
      }),
    ).resolves.toEqual({
      formError: "Nao foi possivel carregar os saldos de estoque.",
      success: false,
    });
  });

  it("returns an error when movement history cannot be loaded", async () => {
    await expect(
      listStockMovementsSummaryUseCase({
        productRepository: new FakeProductRepository([]),
        stockMovementRepository: new FakeStockMovementRepository(
          { balances: [], success: true },
          { error: "unknown", success: false },
        ),
      }),
    ).resolves.toEqual({
      formError: "Nao foi possivel carregar o historico de estoque.",
      success: false,
    });
  });
});

function createProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: "product-1",
    isActive: true,
    name: "Produto",
    price: Money.fromReais(10),
    ...overrides,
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
