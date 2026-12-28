import { describe, expect, it } from "vitest";
import {
  createCatalog,
  InMemoryPriceStore,
  InMemoryProductStore,
  type Price,
  type Product,
} from "../src/index.js";
import { makeStripeStub } from "./stripe-stub.js";

/** Stores that hand out copies, as a database does. The defaults share references. */
class CopyingProducts extends InMemoryProductStore {
  override find(id: string, opts?: { withTrashed?: boolean }) { return structuredClone(super.find(id, opts)); }
  override save(row: Product) { super.save(structuredClone(row)); return row; }
}
class CopyingPrices extends InMemoryPriceStore {
  override find(id: string, opts?: { withTrashed?: boolean }) { return structuredClone(super.find(id, opts)); }
  override forProduct(id: string, opts?: { withTrashed?: boolean }) { return structuredClone(super.forProduct(id, opts)); }
  override save(row: Price) { super.save(structuredClone(row)); return row; }
}

describe.each([
  ["shared references", () => ({})],
  ["copies", () => ({ products: new CopyingProducts(), prices: new CopyingPrices() })],
])("lastSyncedAt, with a store that returns %s", (_name, makeStore) => {
  async function setup() {
    const { stub, stripe } = makeStripeStub();
    const catalog = createCatalog({ stripe, store: makeStore() });
    const product = await catalog.createProduct({ name: "Pro" });
    const price = await catalog.createPrice({
      productId: product.id, currency: "USD", unitAmount: 1900, type: "one_time",
    });
    /** Runs `edit` while the first call to a Stripe method is in flight. */
    const during = (resource: "products" | "prices", edit: () => Promise<void>) => {
      const create = stub[resource].create.getMockImplementation()!;
      stub[resource].create.mockImplementationOnce(async (data: Record<string, unknown>) => {
        await edit();
        return create(data);
      });
    };
    return { stub, catalog, product, price, during };
  }

  it("is set on the product and its prices when nothing changed", async () => {
    const { catalog, product, price } = await setup();
    await catalog.syncProductAndPrices(product);

    expect((await catalog.products.find(product.id))!.lastSyncedAt).toBeInstanceOf(Date);
    expect((await catalog.prices.find(price.id))!.lastSyncedAt).toBeInstanceOf(Date);
  });

  it("is not set on a product edited during the sync, and the edit survives", async () => {
    const { stub, catalog, product, during } = await setup();
    during("products", async () => {
      const row = (await catalog.products.find(product.id))!;
      row.name = "Pro Max";
      await catalog.products.save(row);
    });

    await catalog.syncProductAndPrices(product);

    const after = (await catalog.products.find(product.id))!;
    expect(stub.products.create.mock.calls[0]![0].name).toBe("Pro");
    expect(after.name).toBe("Pro Max");
    expect(after.externalId).toBeTruthy();
    expect(after.lastSyncedAt ?? null).toBeNull();
  });

  it("is not set on a price edited during the sync, and the edit survives", async () => {
    const { catalog, product, price, during } = await setup();
    during("prices", async () => {
      const row = (await catalog.prices.find(price.id))!;
      row.unitAmount = 2900;
      await catalog.prices.save(row);
    });

    await catalog.syncProductAndPrices(product);

    const after = (await catalog.prices.find(price.id))!;
    expect(after.unitAmount).toBe(2900);
    expect(after.externalId).toBeTruthy();
    expect(after.lastSyncedAt ?? null).toBeNull();
    expect((await catalog.products.find(product.id))!.lastSyncedAt).toBeInstanceOf(Date);
  });

  it("is cleared when an earlier stamp would hide the edit", async () => {
    const { stub, catalog, product } = await setup();
    await catalog.syncProductAndPrices(product);

    stub.products.update.mockImplementationOnce(async (id: string) => {
      const row = (await catalog.products.find(product.id))!;
      row.name = "Pro Max"; // an app that does not maintain `updatedAt`
      await catalog.products.save(row);
      return { id };
    });
    await catalog.syncProductAndPrices((await catalog.products.find(product.id))!);

    expect((await catalog.products.find(product.id))!.lastSyncedAt).toBeNull();
  });

  it("is not set on a price added after the prices were sent", async () => {
    const { catalog, product, during } = await setup();
    let added = "";
    during("prices", async () => {
      added = (await catalog.createPrice({ productId: product.id, currency: "USD", unitAmount: 5, type: "one_time" })).id;
    });

    await catalog.syncProductAndPrices(product);

    const row = (await catalog.prices.find(added))!;
    expect(row.externalId ?? null).toBeNull();
    expect(row.lastSyncedAt ?? null).toBeNull();
  });
});
