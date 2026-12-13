import { describe, expect, it } from "vitest";

import { Money } from "../domain/money";
import type { Product } from "../domain/product";
import { SupabaseProductRepository } from "./supabase-product-repository";

type FakeSupabaseResponse = {
  data: FakeSupabaseProductRow | null;
  error: {
    code?: string;
    details?: string;
    message?: string;
  } | null;
};

type FakeSupabaseProductRow = {
  description: string | null;
  id: string;
  is_active: boolean;
  name: string;
  price_in_cents: number;
  sku: string | null;
};

class FakeSupabaseProductClient {
  public insertedPayload?: unknown;
  public orderedColumn?: string;
  public orderOptions?: unknown;
  public orderCalls: Array<[string, unknown]> = [];
  public ranges: Array<[number, number]> = [];
  public selectedColumns?: string;
  public updatedPayload?: unknown;
  public whereColumn?: string;
  public whereValue?: string;

  constructor(
    private readonly response: FakeSupabaseResponse,
    private readonly listResponse: {
      data: FakeSupabaseProductRow[] | null;
      error: FakeSupabaseResponse["error"];
    } = { data: [], error: null },
    private readonly findResponse: FakeSupabaseResponse = {
      data: null,
      error: null,
    },
    private readonly updateResponse: FakeSupabaseResponse = {
      data: null,
      error: null,
    },
  ) {}

  from(table: "products") {
    expect(table).toBe("products");

    return {
      insert: (payload: unknown) => {
        this.insertedPayload = payload;

        return {
          select: (columns: string) => {
            this.selectedColumns = columns;

            return {
              single: async () => this.response,
            };
          },
        };
      },
      select: (columns: string) => {
        this.selectedColumns = columns;

        return {
          eq: (column: "id", value: string) => {
            this.whereColumn = column;
            this.whereValue = value;

            return {
              maybeSingle: async () => this.findResponse,
            };
          },
          order: (column: "name", options: { ascending: true }) => {
            this.orderedColumn = column;
            this.orderOptions = options;
            this.orderCalls.push([column, options]);

            return {
              order: (idColumn: "id", idOptions: { ascending: true }) => {
                this.orderCalls.push([idColumn, idOptions]);

                return {
                  range: async (from: number, to: number) => {
                    this.ranges.push([from, to]);
                    return this.listResponse;
                  },
                };
              },
            };
          },
        };
      },
      update: (payload: unknown) => {
        this.updatedPayload = payload;

        return {
          eq: (column: "id", value: string) => {
            this.whereColumn = column;
            this.whereValue = value;

            return {
              select: (columns: string) => {
                this.selectedColumns = columns;

                return {
                  maybeSingle: async () => this.updateResponse,
                };
              },
            };
          },
        };
      },
    };
  }
}

describe("SupabaseProductRepository", () => {
  it("finds a product by id", async () => {
    const supabaseClient = new FakeSupabaseProductClient(
      { data: null, error: null },
      { data: [], error: null },
      {
        data: {
          description: null,
          id: "product-1",
          is_active: true,
          name: "Caneca personalizada",
          price_in_cents: 3500,
          sku: "CANECA-001",
        },
        error: null,
      },
    );
    const repository = new SupabaseProductRepository(supabaseClient);

    await expect(repository.findById("product-1")).resolves.toEqual({
      product: {
        description: null,
        id: "product-1",
        isActive: true,
        name: "Caneca personalizada",
        price: Money.fromReais(35),
        sku: "CANECA-001",
      },
      success: true,
    });
    expect(supabaseClient.whereColumn).toBe("id");
    expect(supabaseClient.whereValue).toBe("product-1");
  });

  it("returns not found when product does not exist", async () => {
    const repository = new SupabaseProductRepository(
      new FakeSupabaseProductClient({ data: null, error: null }),
    );

    await expect(repository.findById("missing")).resolves.toEqual({
      error: "not_found",
      success: false,
    });
  });

  it("saves a product mapping BRL money to persisted cents", async () => {
    const supabaseClient = new FakeSupabaseProductClient({
      data: {
        description: null,
        id: "product-1",
        is_active: true,
        name: "Caneca personalizada",
        price_in_cents: 3500,
        sku: "CANECA-001",
      },
      error: null,
    });
    const repository = new SupabaseProductRepository(supabaseClient);
    const product: Product = {
      description: null,
      id: "product-1",
      isActive: true,
      name: "Caneca personalizada",
      price: Money.fromReais(35),
      sku: "CANECA-001",
    };

    const result = await repository.save(product);

    expect(supabaseClient.insertedPayload).toEqual({
      description: null,
      id: "product-1",
      is_active: true,
      name: "Caneca personalizada",
      price_in_cents: 3500,
      sku: "CANECA-001",
    });
    expect(supabaseClient.selectedColumns).toBe(
      "id,name,description,sku,price_in_cents,is_active",
    );
    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.product.price.toReais()).toBe(35);
      expect(result.product.price.toCents()).toBe(3500);
    }
  });

  it("updates a product mapping BRL money to persisted cents", async () => {
    const supabaseClient = new FakeSupabaseProductClient(
      { data: null, error: null },
      { data: [], error: null },
      { data: null, error: null },
      {
        data: {
          description: null,
          id: "product-1",
          is_active: false,
          name: "Caneca premium",
          price_in_cents: 4250,
          sku: "CANECA-002",
        },
        error: null,
      },
    );
    const repository = new SupabaseProductRepository(supabaseClient);

    const result = await repository.update({
      description: null,
      id: "product-1",
      isActive: false,
      name: "Caneca premium",
      price: Money.fromReais(42.5),
      sku: "CANECA-002",
    });

    expect(supabaseClient.updatedPayload).toEqual({
      description: null,
      id: "product-1",
      is_active: false,
      name: "Caneca premium",
      price_in_cents: 4250,
      sku: "CANECA-002",
    });
    expect(result).toEqual({
      product: {
        description: null,
        id: "product-1",
        isActive: false,
        name: "Caneca premium",
        price: Money.fromReais(42.5),
        sku: "CANECA-002",
      },
      success: true,
    });
  });

  it("maps empty SKU to null on insert and omits it from the domain product", async () => {
    const supabaseClient = new FakeSupabaseProductClient({
      data: {
        description: null,
        id: "product-1",
        is_active: true,
        name: "Caneca personalizada",
        price_in_cents: 3500,
        sku: null,
      },
      error: null,
    });
    const repository = new SupabaseProductRepository(supabaseClient);

    const result = await repository.save({
      description: null,
      id: "product-1",
      isActive: true,
      name: "Caneca personalizada",
      price: Money.fromReais(35),
    });

    expect(supabaseClient.insertedPayload).toMatchObject({
      sku: null,
    });
    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.product).not.toHaveProperty("sku");
    }
  });

  it("maps SKU unique violations to repository errors", async () => {
    const supabaseClient = new FakeSupabaseProductClient({
      data: null,
      error: {
        code: "23505",
        details: "Key (sku)=(CANECA-001) already exists.",
        message:
          'duplicate key value violates unique constraint "products_sku_unique_idx"',
      },
    });
    const repository = new SupabaseProductRepository(supabaseClient);

    const result = await repository.save({
      description: null,
      id: "product-1",
      isActive: true,
      name: "Caneca personalizada",
      price: Money.fromReais(35),
      sku: "CANECA-001",
    });

    expect(result).toEqual({
      error: "sku_already_exists",
      success: false,
    });
  });

  it("maps not found on update when no row is returned", async () => {
    const repository = new SupabaseProductRepository(
      new FakeSupabaseProductClient({ data: null, error: null }),
    );

    await expect(
      repository.update({
        id: "missing",
        isActive: true,
        name: "Produto",
        price: Money.fromReais(10),
      }),
    ).resolves.toEqual({
      error: "not_found",
      success: false,
    });
  });

  it("maps SKU unique violations even when Supabase omits details", async () => {
    const supabaseClient = new FakeSupabaseProductClient({
      data: null,
      error: {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "products_sku_unique_idx"',
      },
    });
    const repository = new SupabaseProductRepository(supabaseClient);

    const result = await repository.save({
      description: null,
      id: "product-1",
      isActive: true,
      name: "Caneca personalizada",
      price: Money.fromReais(35),
      sku: "CANECA-001",
    });

    expect(result).toEqual({
      error: "sku_already_exists",
      success: false,
    });
  });

  it("maps unknown Supabase errors", async () => {
    const supabaseClient = new FakeSupabaseProductClient({
      data: null,
      error: {
        code: "PGRST000",
        message: "Unexpected error",
      },
    });
    const repository = new SupabaseProductRepository(supabaseClient);

    const result = await repository.save({
      description: null,
      id: "product-1",
      isActive: true,
      name: "Caneca personalizada",
      price: Money.fromReais(35),
    });

    expect(result).toEqual({
      error: "unknown",
      success: false,
    });
  });

  it("lists products ordered by name mapping persisted cents to BRL money", async () => {
    const supabaseClient = new FakeSupabaseProductClient(
      { data: null, error: null },
      {
        data: [
          {
            description: null,
            id: "product-1",
            is_active: true,
            name: "Caneca personalizada",
            price_in_cents: 3500,
            sku: "CANECA-001",
          },
          {
            description: null,
            id: "product-2",
            is_active: false,
            name: "Chaveiro",
            price_in_cents: 1200,
            sku: null,
          },
        ],
        error: null,
      },
    );
    const repository = new SupabaseProductRepository(supabaseClient);

    const result = await repository.list();

    expect(supabaseClient.selectedColumns).toBe(
      "id,name,description,sku,price_in_cents,is_active",
    );
    expect(supabaseClient.orderedColumn).toBe("name");
    expect(supabaseClient.orderOptions).toEqual({ ascending: true });
    expect(supabaseClient.orderCalls).toEqual([
      ["name", { ascending: true }],
      ["id", { ascending: true }],
    ]);
    expect(supabaseClient.ranges).toEqual([[0, 999]]);
    expect(result.success).toBe(true);

    if (result.success) {
      expect(result.products).toHaveLength(2);
      expect(result.products[0]?.price.toReais()).toBe(35);
      expect(result.products[1]).not.toHaveProperty("sku");
      expect(result.products[1]?.isActive).toBe(false);
    }
  });

  it("maps list errors to unknown repository errors", async () => {
    const supabaseClient = new FakeSupabaseProductClient(
      { data: null, error: null },
      {
        data: null,
        error: {
          code: "PGRST000",
          message: "Unexpected error",
        },
      },
    );
    const repository = new SupabaseProductRepository(supabaseClient);

    await expect(repository.list()).resolves.toEqual({
      error: "unknown",
      success: false,
    });
  });

  it("loads every product page with stable name and id ordering", async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({
      description: null,
      id: `product-${index.toString().padStart(4, "0")}`,
      is_active: true,
      name: "Produto repetido",
      price_in_cents: 1000,
      sku: null,
    }));
    const orderCalls: Array<[string, unknown]> = [];
    const ranges: Array<[number, number]> = [];
    const query = {
      order(column: string, options: unknown) {
        orderCalls.push([column, options]);
        return query;
      },
      async range(from: number, to: number) {
        ranges.push([from, to]);
        return { data: rows.slice(from, to + 1), error: null };
      },
    };
    const client = {
      from: (table: string) => {
        expect(table).toBe("products");
        return { select: () => query };
      },
    };
    const repository = new SupabaseProductRepository(client as never);

    const result = await repository.list();

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.products).toHaveLength(1001);
      expect(result.products.at(-1)?.id).toBe("product-1000");
    }
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(orderCalls).toEqual([
      ["name", { ascending: true }],
      ["id", { ascending: true }],
      ["name", { ascending: true }],
      ["id", { ascending: true }],
    ]);
  });
});

it.each(["Algodão\nManga curta", null])(
  "persists and reads description %s through every repository operation",
  async (description) => {
    const row = {
      id: "product-1",
      name: "Camisa",
      description,
      is_active: false,
      price_in_cents: 3500,
      sku: "CAM-1",
    };
    const response = { data: row, error: null };
    const client = new FakeSupabaseProductClient(
      response,
      { data: [row], error: null },
      response,
      response,
    );
    const repository = new SupabaseProductRepository(client);
    const product = {
      id: row.id,
      name: row.name,
      description,
      isActive: false,
      price: Money.fromReais(35),
      sku: "CAM-1",
    };
    expect(await repository.save(product)).toEqual({ success: true, product });
    expect(client.insertedPayload).toEqual(row);
    expect(await repository.update(product)).toEqual({
      success: true,
      product,
    });
    expect(client.updatedPayload).toEqual(row);
    expect(await repository.findById(row.id)).toEqual({
      success: true,
      product,
    });
    expect(await repository.list()).toEqual({
      success: true,
      products: [product],
    });
    expect(client.selectedColumns).toBe(
      "id,name,description,sku,price_in_cents,is_active",
    );
  },
);

it("sends null when a domain caller omits description", async () => {
  const client = new FakeSupabaseProductClient({
    data: {
      id: "product-1",
      description: null,
      name: "Camisa",
      price_in_cents: 3500,
      is_active: true,
      sku: null,
    },
    error: null,
  });
  const repository = new SupabaseProductRepository(client);
  const result = await repository.save({
    id: "product-1",
    name: "Camisa",
    price: Money.fromReais(35),
    isActive: true,
  });
  expect(client.insertedPayload).toMatchObject({ description: null });
  expect(result).toMatchObject({
    success: true,
    product: { description: null },
  });
});
