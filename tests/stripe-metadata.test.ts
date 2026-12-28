import { describe, expect, it } from "vitest";
import { createCatalog, StripeMetadataError } from "../src/index.js";
import { makeStripeStub } from "./stripe-stub.js";

/** The PHP twin runs the same cases in `StripeMetadataTest.php`. */
async function rows(metadata: Record<string, unknown>) {
  const { stub, stripe } = makeStripeStub();
  const catalog = createCatalog({ stripe });
  const product = await catalog.createProduct({ name: "Pro", lookupKey: "pro", metadata });
  const parent = await catalog.createProduct({ name: "Parent", externalId: "prod_x" });
  const price = await catalog.createPrice({
    productId: parent.id, currency: "USD", unitAmount: 1900, type: "one_time", metadata,
  });
  return { stub, catalog, product, price };
}

const keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, "v"]));

describe("metadata sent to Stripe", () => {
  it("sends a nested value as one JSON string per top-level key", async () => {
    const metadata = { storefront: { plan: { show: true, recommended: false } }, tier: "gold", seats: 5, beta: true, gone: null };
    const { stub, catalog, product, price } = await rows(metadata);
    const flat = { storefront: '{"plan":{"show":true,"recommended":false}}', tier: "gold", seats: "5", beta: "true" };

    await catalog.syncProduct(product);
    expect(stub.products.create.mock.calls[0]![0].metadata).toEqual({ ...flat, product_id: product.id, product_lookup_key: "pro" });

    await catalog.syncPrice(price);
    expect(stub.prices.create.mock.calls[0]![0].metadata).toEqual({ ...flat, price_id: price.id, product_id: price.productId, lookup_key: "" });
    expect(product.metadata).toEqual(metadata);
  });

  it.each([
    ["a long value", { notes: "é".repeat(501) }, /"notes" is 501 characters/],
    ["a long nested value", { storefront: { copy: "x".repeat(500) } }, /"storefront" is 511 characters/],
    ["a long key", { ["k".repeat(41)]: "v" }, /is 41 characters/],
    ["a bracket in a key", { "a[b]": "v" }, /square brackets/],
    ["too many keys", keys(50), /at most 50/],
  ])("refuses %s by name, before sending it", async (_name, metadata, message) => {
    const { stub, catalog, product, price } = await rows(metadata);

    for (const sync of [() => catalog.syncProduct(product), () => catalog.syncPrice(price)]) {
      const error = await sync().then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(StripeMetadataError);
      expect((error as Error).message).toMatch(message);
    }
    expect(stub.products.create).not.toHaveBeenCalled();
    expect(stub.prices.create).not.toHaveBeenCalled();
  });

  it("accepts metadata exactly at the limits, counted in characters", async () => {
    const { stub, catalog, product } = await rows({ ...keys(47), ["k".repeat(40)]: "😀".repeat(500) });
    await catalog.syncProduct(product);
    expect(Object.keys(stub.products.create.mock.calls[0]![0].metadata)).toHaveLength(50);
  });

  it("does not count an empty value, which Stripe treats as no key", async () => {
    const { stub, catalog, product } = await rows(keys(49));
    product.lookupKey = null;
    await catalog.syncProduct(product);
    expect(stub.products.create).toHaveBeenCalledTimes(1);
  });
});
