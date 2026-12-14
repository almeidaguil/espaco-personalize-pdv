import { z } from "zod";

import { Money } from "../domain/money";
import type { Product } from "../domain/product";
import type {
  FindProductByIdResult,
  ListProductsResult,
  ProductRepository,
  SaveProductResult,
  UpdateProductResult,
} from "../application/product-repository";

const productRowSchema = z.object({
  description: z.string().nullable(),
  id: z.string().min(1),
  is_active: z.boolean(),
  name: z.string().min(1),
  price_in_cents: z.number().int().nonnegative().safe(),
  sku: z.string().nullable(),
});

type SupabaseProductRow = z.infer<typeof productRowSchema>;

type SupabaseProductInsert = {
  description: string | null;
  id: string;
  is_active: boolean;
  name: string;
  price_in_cents: number;
  sku: string | null;
};

type SupabaseError = {
  code?: string;
  details?: string;
  message?: string;
};

type SupabaseSingleProductResult = PromiseLike<{
  data: SupabaseProductRow | null;
  error: SupabaseError | null;
}>;

type SupabaseMaybeSingleProductResult = PromiseLike<{
  data: SupabaseProductRow | null;
  error: SupabaseError | null;
}>;

type SupabaseProductListResult = PromiseLike<{
  data: SupabaseProductRow[] | null;
  error: SupabaseError | null;
}>;

type SupabaseProductListRange = {
  range(from: number, to: number): SupabaseProductListResult;
};

type SupabaseProductListIdOrder = {
  order(column: "id", options: { ascending: true }): SupabaseProductListRange;
};

export type SupabaseProductClient = {
  from(table: "products"): {
    insert(payload: SupabaseProductInsert): {
      select(columns: string): {
        single(): SupabaseSingleProductResult;
      };
    };
    select(columns: string): {
      eq(
        column: "id",
        value: string,
      ): {
        maybeSingle(): SupabaseMaybeSingleProductResult;
      };
      order(
        column: "name",
        options: { ascending: true },
      ): SupabaseProductListIdOrder;
    };
    update(payload: SupabaseProductInsert): {
      eq(
        column: "id",
        value: string,
      ): {
        select(columns: string): {
          maybeSingle(): SupabaseMaybeSingleProductResult;
        };
      };
    };
  };
};

export class SupabaseProductRepository implements ProductRepository {
  constructor(private readonly supabaseClient: SupabaseProductClient) {}

  async findById(productId: string): Promise<FindProductByIdResult> {
    const { data, error } = await this.supabaseClient
      .from("products")
      .select("id,name,description,sku,price_in_cents,is_active")
      .eq("id", productId)
      .maybeSingle();

    if (error) {
      return {
        error: "unknown",
        success: false,
      };
    }

    if (!data) {
      return {
        error: "not_found",
        success: false,
      };
    }

    const parsedProduct = productRowSchema.safeParse(data);
    if (!parsedProduct.success) {
      return {
        error: "unknown",
        success: false,
      };
    }

    return {
      product: toProduct(parsedProduct.data),
      success: true,
    };
  }

  async list(): Promise<ListProductsResult> {
    const products: Product[] = [];
    const batchSize = 1000;

    for (let start = 0; ; start += batchSize) {
      const { data, error } = await this.supabaseClient
        .from("products")
        .select("id,name,description,sku,price_in_cents,is_active")
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        .range(start, start + batchSize - 1);
      const parsedProducts = z.array(productRowSchema).safeParse(data);

      if (error || !parsedProducts.success) {
        return {
          error: "unknown",
          success: false,
        };
      }

      products.push(...parsedProducts.data.map(toProduct));
      if (parsedProducts.data.length < batchSize) break;
    }

    return {
      products,
      success: true,
    };
  }

  async save(product: Product): Promise<SaveProductResult> {
    const { data, error } = await this.supabaseClient
      .from("products")
      .insert(toProductInsert(product))
      .select("id,name,description,sku,price_in_cents,is_active")
      .single();

    if (error) {
      return {
        error: isSkuUniqueViolation(error) ? "sku_already_exists" : "unknown",
        success: false,
      };
    }

    if (!data) {
      return {
        error: "unknown",
        success: false,
      };
    }

    const parsedProduct = productRowSchema.safeParse(data);
    if (!parsedProduct.success) {
      return {
        error: "unknown",
        success: false,
      };
    }

    return {
      product: toProduct(parsedProduct.data),
      success: true,
    };
  }

  async update(product: Product): Promise<UpdateProductResult> {
    const { data, error } = await this.supabaseClient
      .from("products")
      .update(toProductInsert(product))
      .eq("id", product.id)
      .select("id,name,description,sku,price_in_cents,is_active")
      .maybeSingle();

    if (error) {
      return {
        error: isSkuUniqueViolation(error) ? "sku_already_exists" : "unknown",
        success: false,
      };
    }

    if (!data) {
      return {
        error: "not_found",
        success: false,
      };
    }

    const parsedProduct = productRowSchema.safeParse(data);
    if (!parsedProduct.success) {
      return {
        error: "unknown",
        success: false,
      };
    }

    return {
      product: toProduct(parsedProduct.data),
      success: true,
    };
  }
}

function toProductInsert(product: Product): SupabaseProductInsert {
  return {
    description: product.description ?? null,
    id: product.id,
    is_active: product.isActive,
    name: product.name,
    price_in_cents: product.price.toCents(),
    sku: product.sku ?? null,
  };
}

function toProduct(row: SupabaseProductRow): Product {
  return {
    description: row.description,
    id: row.id,
    isActive: row.is_active,
    name: row.name,
    price: Money.fromCents(row.price_in_cents),
    ...(row.sku ? { sku: row.sku } : {}),
  };
}

function isSkuUniqueViolation(error: SupabaseError): boolean {
  const errorText = `${error.code ?? ""} ${error.details ?? ""} ${
    error.message ?? ""
  }`.toLowerCase();

  return errorText.includes("23505") && errorText.includes("sku");
}
