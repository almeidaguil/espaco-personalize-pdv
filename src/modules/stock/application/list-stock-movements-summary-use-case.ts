import type { ProductRepository } from "@/modules/products/application/product-repository";
import type { Product } from "@/modules/products/domain/product";

import type {
  StockMovement,
  StockMovementType,
} from "../domain/stock-movement";
import type {
  StockBalance,
  StockBalanceRepository,
  StockMovementHistoryRepository,
} from "./stock-movement-repository";

export type StockMovementSummaryItem = {
  createdAt: Date;
  id: string;
  productId: string;
  productLabel: string;
  quantityChange: number;
  type: StockMovementType;
};

export type StockProductBalanceSummary = {
  productId: string;
  productLabel: string;
  quantityOnHand: number;
};

export type ListStockMovementsSummaryResult =
  | {
      balances: StockProductBalanceSummary[];
      movementPage: number;
      movementPageSize: number;
      movementTotalCount: number;
      movementType?: StockMovementType;
      movements: StockMovementSummaryItem[];
      success: true;
    }
  | {
      formError: string;
      success: false;
    };

type ListStockMovementsSummaryDependencies = {
  movementPage?: number;
  movementPageSize?: number;
  movementType?: StockMovementType;
  productRepository: ProductRepository;
  stockMovementRepository: StockBalanceRepository &
    StockMovementHistoryRepository;
};

export async function listStockMovementsSummaryUseCase({
  productRepository,
  stockMovementRepository,
  movementPage = 1,
  movementPageSize = 8,
  movementType,
}: ListStockMovementsSummaryDependencies): Promise<ListStockMovementsSummaryResult> {
  const productResult = await productRepository.list();

  if (!productResult.success) {
    return {
      formError: "Nao foi possivel carregar os produtos.",
      success: false,
    };
  }

  const productsById = new Map(
    productResult.products.map((product) => [product.id, product]),
  );
  const [balancesResult, initialMovementsResult] = await Promise.all([
    stockMovementRepository.listBalances(),
    stockMovementRepository.listPage({
      page: movementPage,
      pageSize: movementPageSize,
      ...(movementType ? { type: movementType } : {}),
    }),
  ]);

  if (!balancesResult.success) {
    return {
      formError: "Nao foi possivel carregar os saldos de estoque.",
      success: false,
    };
  }

  if (!initialMovementsResult.success) {
    return {
      formError: "Nao foi possivel carregar o historico de estoque.",
      success: false,
    };
  }

  let movementsResult = initialMovementsResult;
  const lastMovementPage = Math.max(
    1,
    Math.ceil(movementsResult.totalCount / movementsResult.pageSize),
  );
  if (movementsResult.page > lastMovementPage) {
    const lastPageResult = await stockMovementRepository.listPage({
      page: lastMovementPage,
      pageSize: movementPageSize,
      ...(movementType ? { type: movementType } : {}),
    });
    if (!lastPageResult.success) {
      return {
        formError: "Nao foi possivel carregar o historico de estoque.",
        success: false,
      };
    }
    movementsResult = lastPageResult;
  }

  return {
    balances: buildBalanceSummaries(balancesResult.balances, productsById),
    movementPage: movementsResult.page,
    movementPageSize: movementsResult.pageSize,
    movementTotalCount: movementsResult.totalCount,
    ...(movementType ? { movementType } : {}),
    movements: movementsResult.movements.map((movement) =>
      toStockMovementSummaryItem(movement, productsById),
    ),
    success: true,
  };
}

function buildBalanceSummaries(
  balances: StockBalance[],
  productsById: Map<string, Product>,
): StockProductBalanceSummary[] {
  return balances
    .map((balance) => {
      const product = productsById.get(balance.productId);
      return {
        productId: balance.productId,
        productLabel: product ? toProductLabel(product) : "Produto removido",
        quantityOnHand: balance.quantityOnHand,
      };
    })
    .sort(
      (first, second) =>
        first.productLabel.localeCompare(second.productLabel, "pt-BR") ||
        first.productId.localeCompare(second.productId),
    );
}

function toStockMovementSummaryItem(
  movement: StockMovement,
  productsById: Map<string, Product>,
): StockMovementSummaryItem {
  const product = productsById.get(movement.productId);

  return {
    createdAt: movement.createdAt,
    id: movement.id,
    productId: movement.productId,
    productLabel: product ? toProductLabel(product) : "Produto removido",
    quantityChange: movement.quantityChange,
    type: movement.type,
  };
}

function toProductLabel(product: Product): string {
  return product.sku ? `${product.name} (${product.sku})` : product.name;
}
