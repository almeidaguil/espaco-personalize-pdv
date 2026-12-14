import { describe, expect, it } from "vitest";

import type { CurrentUserProfileRepository } from "@/modules/auth/application/current-user-profile-repository";
import type {
  CashSessionRepository,
  FindOpenCashSessionResult,
  ListOpenCashSessionsResult,
  SaveCashSessionResult,
} from "@/modules/cash/application/cash-session-repository";
import type { CashSession } from "@/modules/cash/domain/cash-session";
import type {
  FindProductByIdResult,
  ListProductsResult,
  ProductRepository,
  SaveProductResult,
  UpdateProductResult,
} from "@/modules/products/application/product-repository";
import { Money } from "@/modules/products/domain/money";
import type { Product } from "@/modules/products/domain/product";
import type {
  FindStockBalanceResult,
  StockBalanceRepository,
} from "@/modules/stock/application/stock-movement-repository";

import { createSaleUseCase } from "./create-sale-use-case";
import type { SaleRepository, SaveSaleResult } from "./sale-repository";
import type { Sale } from "../domain/sale";

class FakeCashSessionRepository implements CashSessionRepository {
  public findOperatorId?: string;

  constructor(
    private readonly findResult: FindOpenCashSessionResult = {
      session: createCashSession(),
      success: true,
    },
  ) {}

  async findOpenById(
    _cashSessionId: string,
  ): Promise<FindOpenCashSessionResult> {
    void _cashSessionId;

    return {
      session: null,
      success: true,
    };
  }

  async findOpenByOperator(
    operatorId: string,
  ): Promise<FindOpenCashSessionResult> {
    this.findOperatorId = operatorId;

    return this.findResult;
  }

  async listOpenByOperator(
    _operatorId: string,
  ): Promise<ListOpenCashSessionsResult> {
    void _operatorId;
    return {
      sessions: [],
      success: true,
    };
  }

  async open(_input: {
    openingAmountInReais: number;
  }): Promise<SaveCashSessionResult> {
    void _input;
    return {
      session: createCashSession(),
      success: true,
    };
  }

  async close(): Promise<SaveCashSessionResult> {
    return {
      session: createCashSession(),
      success: true,
    };
  }
}

class FakeProductRepository implements ProductRepository {
  public listCalls = 0;
  constructor(
    private readonly result: ListProductsResult = {
      products: [createProduct()],
      success: true,
    },
  ) {}

  async findById(): Promise<FindProductByIdResult> {
    return {
      error: "not_found",
      success: false,
    };
  }

  async list(): Promise<ListProductsResult> {
    this.listCalls += 1;
    return this.result;
  }

  async save(product: Product): Promise<SaveProductResult> {
    return {
      product,
      success: true,
    };
  }

  async update(product: Product): Promise<UpdateProductResult> {
    return {
      product,
      success: true,
    };
  }
}

class FakeStockMovementRepository implements StockBalanceRepository {
  public findProductIds: string[] = [];

  constructor(
    private readonly result: FindStockBalanceResult = {
      balance: 0,
      success: true,
    },
  ) {}

  async findBalanceByProductId(
    productId: string,
  ): Promise<FindStockBalanceResult> {
    this.findProductIds.push(productId);
    return this.result;
  }

  async listBalances() {
    return { balances: [], success: true as const };
  }
}

class FakeSaleRepository implements SaleRepository {
  public savedSale?: Sale;

  constructor(private readonly result?: SaveSaleResult) {}

  async save(sale: Sale): Promise<SaveSaleResult> {
    this.savedSale = sale;

    return (
      this.result ?? {
        sale,
        success: true,
      }
    );
  }
}

describe("createSaleUseCase", () => {
  it("finds the current operator cash session and uses it for the sale", async () => {
    const saleRepository = new FakeSaleRepository();
    const cashSessionRepository = new FakeCashSessionRepository();
    const stockMovementRepository = new FakeStockMovementRepository({
      balance: 3,
      success: true,
    });

    const result = await createSaleUseCase(createInput(), {
      cashSessionRepository,
      currentUserProfileRepository: createCurrentUserProfileRepository(),
      generateSaleId: () => "sale-1",
      getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
      productRepository: new FakeProductRepository(),
      saleRepository,
      stockMovementRepository,
    });

    expect(result.success).toBe(true);
    expect(cashSessionRepository.findOperatorId).toBe("operator-1");
    expect(saleRepository.savedSale).toMatchObject({
      cashSessionId: "cash-session-current",
      id: "sale-1",
      items: [
        {
          productId: "product-1",
          productName: "Chaveiro Polvo",
          quantity: 2,
          totalInCents: 3000,
          unitPriceInCents: 1500,
        },
      ],
      payments: [
        {
          amountInCents: 5000,
          changeInCents: 2000,
          method: "cash",
        },
      ],
      discountInCents: 0,
      subtotalInCents: 3000,
      totalInCents: 3000,
    });
    expect(stockMovementRepository.findProductIds).toEqual(["product-1"]);
  });

  it("rejects sales when there is no open cash session", async () => {
    const productRepository = new FakeProductRepository();
    const result = await createSaleUseCase(createInput(), {
      cashSessionRepository: new FakeCashSessionRepository({
        session: null,
        success: true,
      }),
      currentUserProfileRepository: createCurrentUserProfileRepository(),
      generateSaleId: () => "sale-1",
      getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
      productRepository,
      saleRepository: new FakeSaleRepository(),
      stockMovementRepository: new FakeStockMovementRepository({
        balance: 3,
        success: true,
      }),
    });

    expect(result).toEqual({
      formError: "Nao ha caixa aberto para esta venda.",
      success: false,
    });
    expect(productRepository.listCalls).toBe(0);
  });

  it("asks the operator to reopen the cash when the trusted session closes before persistence", async () => {
    const saleRepository = new FakeSaleRepository({
      error: "cash_session_closed",
      success: false,
    });
    const result = await createSaleUseCase(createInput(), {
      cashSessionRepository: new FakeCashSessionRepository(),
      currentUserProfileRepository: createCurrentUserProfileRepository(),
      generateSaleId: () => "sale-1",
      getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
      productRepository: new FakeProductRepository(),
      saleRepository,
      stockMovementRepository: new FakeStockMovementRepository({
        balance: 3,
        success: true,
      }),
    });

    expect(result).toEqual({
      formError:
        "O caixa foi fechado durante a venda. Abra um novo caixa e tente novamente.",
      success: false,
    });
    expect(saleRepository.savedSale?.cashSessionId).toBe(
      "cash-session-current",
    );
  });

  it("rejects inactive products", async () => {
    const result = await createSaleUseCase(createInput(), {
      cashSessionRepository: new FakeCashSessionRepository(),
      currentUserProfileRepository: createCurrentUserProfileRepository(),
      generateSaleId: () => "sale-1",
      getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
      productRepository: new FakeProductRepository({
        products: [{ ...createProduct(), isActive: false }],
        success: true,
      }),
      saleRepository: new FakeSaleRepository(),
      stockMovementRepository: new FakeStockMovementRepository({
        balance: 3,
        success: true,
      }),
    });

    expect(result).toEqual({
      formError: "Produto indisponivel para venda.",
      success: false,
    });
  });

  it("rejects sales with insufficient stock", async () => {
    const result = await createSaleUseCase(createInput(), {
      cashSessionRepository: new FakeCashSessionRepository(),
      currentUserProfileRepository: createCurrentUserProfileRepository(),
      generateSaleId: () => "sale-1",
      getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
      productRepository: new FakeProductRepository(),
      saleRepository: new FakeSaleRepository(),
      stockMovementRepository: new FakeStockMovementRepository({
        balance: 1,
        success: true,
      }),
    });

    expect(result).toEqual({
      formError: "Estoque insuficiente para Chaveiro Polvo (CHAVEIRO-001).",
      success: false,
    });
  });

  it("blocks a sale when the projected balance cannot be confirmed", async () => {
    const saleRepository = new FakeSaleRepository();
    const result = await createSaleUseCase(createInput(), {
      cashSessionRepository: new FakeCashSessionRepository(),
      currentUserProfileRepository: createCurrentUserProfileRepository(),
      generateSaleId: () => "sale-1",
      getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
      productRepository: new FakeProductRepository(),
      saleRepository,
      stockMovementRepository: new FakeStockMovementRepository({
        error: "unknown",
        success: false,
      }),
    });

    expect(result).toEqual({
      formError:
        "Nao foi possivel confirmar o estoque de Chaveiro Polvo (CHAVEIRO-001).",
      success: false,
    });
    expect(saleRepository.savedSale).toBeUndefined();
  });

  it("rejects insufficient payments", async () => {
    const result = await createSaleUseCase(
      {
        ...createInput(),
        payments: [
          {
            amountInCents: 1000,
            method: "cash",
          },
        ],
      },
      {
        cashSessionRepository: new FakeCashSessionRepository(),
        currentUserProfileRepository: createCurrentUserProfileRepository(),
        generateSaleId: () => "sale-1",
        getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
        productRepository: new FakeProductRepository(),
        saleRepository: new FakeSaleRepository(),
        stockMovementRepository: new FakeStockMovementRepository({
          balance: 3,
          success: true,
        }),
      },
    );

    expect(result).toEqual({
      formError: "Payment contributions must match the sale total exactly.",
      success: false,
    });
  });

  it("accepts pix payments when the amount matches the total", async () => {
    const saleRepository = new FakeSaleRepository();

    const result = await createSaleUseCase(
      {
        ...createInput(),
        payments: [
          {
            amountInCents: 3000,
            method: "pix",
          },
        ],
      },
      {
        cashSessionRepository: new FakeCashSessionRepository(),
        currentUserProfileRepository: createCurrentUserProfileRepository(),
        generateSaleId: () => "sale-1",
        getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
        productRepository: new FakeProductRepository(),
        saleRepository,
        stockMovementRepository: new FakeStockMovementRepository({
          balance: 3,
          success: true,
        }),
      },
    );

    expect(result.success).toBe(true);
    expect(saleRepository.savedSale?.payments).toEqual([
      {
        amountInCents: 3000,
        changeInCents: 0,
        method: "pix",
      },
    ]);
  });

  it("accepts two distinct payments and preserves credit installments", async () => {
    const saleRepository = new FakeSaleRepository();

    const result = await createSaleUseCase(
      {
        ...createInput(),
        payments: [
          { amountInCents: 1000, method: "pix" },
          {
            amountInCents: 2000,
            installmentCount: 2,
            method: "credit_card",
          },
        ],
      },
      {
        cashSessionRepository: new FakeCashSessionRepository(),
        currentUserProfileRepository: createCurrentUserProfileRepository(),
        generateSaleId: () => "sale-1",
        getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
        productRepository: new FakeProductRepository(),
        saleRepository,
        stockMovementRepository: new FakeStockMovementRepository({
          balance: 3,
          success: true,
        }),
      },
    );

    expect(result.success).toBe(true);
    expect(saleRepository.savedSale?.payments).toEqual([
      {
        amountInCents: 1000,
        changeInCents: 0,
        method: "pix",
      },
      {
        amountInCents: 2000,
        changeInCents: 0,
        installmentCount: 2,
        method: "credit_card",
      },
    ]);
  });

  it("calculates and persists a valid sale discount from current product prices", async () => {
    const saleRepository = new FakeSaleRepository();
    const result = await createSaleUseCase(
      {
        ...createInput(),
        discountInCents: 500,
        payments: [{ amountInCents: 3000, method: "cash" }],
      },
      {
        cashSessionRepository: new FakeCashSessionRepository(),
        currentUserProfileRepository: createCurrentUserProfileRepository(),
        generateSaleId: () => "sale-1",
        getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
        productRepository: new FakeProductRepository(),
        saleRepository,
        stockMovementRepository: new FakeStockMovementRepository({
          balance: 3,
          success: true,
        }),
      },
    );

    expect(result.success).toBe(true);
    expect(saleRepository.savedSale).toMatchObject({
      discountInCents: 500,
      subtotalInCents: 3000,
      totalInCents: 2500,
      payments: [{ amountInCents: 3000, changeInCents: 500 }],
    });
  });

  it("rejects a discount that consumes the subtotal before persistence", async () => {
    const saleRepository = new FakeSaleRepository();
    const result = await createSaleUseCase(
      {
        ...createInput(),
        discountInCents: 3000,
        payments: [{ amountInCents: 0, method: "cash" }],
      },
      {
        cashSessionRepository: new FakeCashSessionRepository(),
        currentUserProfileRepository: createCurrentUserProfileRepository(),
        generateSaleId: () => "sale-1",
        getCurrentDate: () => new Date("2026-07-10T12:00:00.000Z"),
        productRepository: new FakeProductRepository(),
        saleRepository,
        stockMovementRepository: new FakeStockMovementRepository({
          balance: 3,
          success: true,
        }),
      },
    );

    expect(result).toEqual({
      formError: "Sale discount must be lower than the subtotal.",
      success: false,
    });
    expect(saleRepository.savedSale).toBeUndefined();
  });
});

function createInput() {
  return {
    cashSessionId: "forged-cash-session",
    discountInCents: 0,
    items: [
      {
        productId: "product-1",
        quantity: 2,
      },
    ],
    payments: [
      {
        amountInCents: 5000,
        method: "cash" as const,
      },
    ],
  };
}

function createCurrentUserProfileRepository(): CurrentUserProfileRepository {
  return {
    getCurrent: async () => ({
      profile: {
        id: "operator-1",
        role: "operator",
      },
      success: true,
    }),
  };
}

function createCashSession(): CashSession {
  return {
    id: "cash-session-current",
    openedAt: new Date("2026-07-10T09:00:00.000Z"),
    openingAmountInReais: 150.5,
    operatorId: "operator-1",
    status: "open",
  };
}

function createProduct(): Product {
  return {
    id: "product-1",
    isActive: true,
    name: "Chaveiro Polvo",
    price: Money.fromReais(15),
    sku: "CHAVEIRO-001",
  };
}
