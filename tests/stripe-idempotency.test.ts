import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createCatalog, type Price } from "../src/index.js";
import { stripeIdempotencyKey } from "../src/stripe-idempotency-key.js";
import { makeStripeStub, type StripeStub } from "./stripe-stub.js";

/**
 * The idempotency key on every create, so a create whose answer was lost is not
 * done twice. The PHP and Python versions of this package run the same cases.
 */

const KEY = /^catalog-v1-[0-9a-f]{64}$/;
const TIMEOUT = Object.assign(new Error("Timed out"), { type: "StripeConnectionError" });
const MISSING = Object.assign(new Error("No such price"), { code: "resource_missing" });

const keys = (stub: StripeStub, kind: "products" | "prices") =>
  stub[kind].create.mock.calls.map((call) => (call[1] as { idempotencyKey?: string } | undefined)?.idempotencyKey);

async function setUp(fields: Partial<Price> = {}) {
  const { stub, stripe } = makeStripeStub();
  const catalog = createCatalog({ stripe });
  const product = await catalog.createProduct({ name: "Pro", externalId: "prod_x" });
  const price = await catalog.createPrice({
    productId: product.id,
    currency: "USD",
    unitAmount: 1900,
    type: "recurring",
    recurringInterval: "month",
    ...fields,
  });
  /** Changes the amount and syncs, with Stripe holding the amount from before. */
  const reprice = async (amount: number) => {
    stub.prices.retrieve.mockResolvedValueOnce({
      id: price.externalId,
      currency: "usd",
      unit_amount: price.unitAmount,
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
    });
    price.unitAmount = amount;
    await catalog.syncPrice(price);
  };
  return { stub, catalog, price, reprice };
}

describe("a create that times out", () => {
  it("sends the product again with the same key", async () => {
    const { stub, catalog } = await setUp();
    const product = await catalog.createProduct({ name: "New", metadata: { tier: 2 } });
    stub.products.create.mockRejectedValueOnce(TIMEOUT);
    await expect(catalog.syncProduct(product)).rejects.toBe(TIMEOUT);

    await catalog.syncProduct({ ...product });

    const [first, second] = keys(stub, "products");
    expect(first).toMatch(KEY);
    expect(second).toBe(first);
  });

  it.each([["a new price", null], ["a replacement", "price_old"]])(
    "sends the price again with the same key: %s",
    async (_name, externalId) => {
      const { stub, catalog, price } = await setUp({ externalId });
      stub.prices.create.mockRejectedValueOnce(TIMEOUT);
      await expect(catalog.syncPrice(price)).rejects.toBe(TIMEOUT);

      await catalog.syncPrice({ ...price });

      const [first, second] = keys(stub, "prices");
      expect(first).toMatch(KEY);
      expect(second).toBe(first);
    },
  );

  it("sends another key when the amount changed since", async () => {
    const { stub, catalog, price } = await setUp();
    stub.prices.create.mockRejectedValueOnce(TIMEOUT);
    await expect(catalog.syncPrice(price)).rejects.toBe(TIMEOUT);

    price.unitAmount = 2900;
    await catalog.syncPrice(price);

    const [first, second] = keys(stub, "prices");
    expect(first).toMatch(KEY);
    expect(second).toMatch(KEY);
    expect(second).not.toBe(first);
  });
});

it("sends three keys when an amount changes and changes back", async () => {
  const { stub, catalog, price, reprice } = await setUp();
  await catalog.syncPrice(price);
  await reprice(2900);
  await reprice(1900);

  const sent = stub.prices.create.mock.calls.map((call) => call[0]);
  expect(sent).toHaveLength(3);
  expect(sent[2]).toEqual(sent[0]);
  for (const key of keys(stub, "prices")) expect(key).toMatch(KEY);
  expect(new Set(keys(stub, "prices")).size).toBe(3);
});

it("sends another key when Stripe says the price is missing", async () => {
  const { stub, catalog, price } = await setUp();
  await catalog.syncPrice(price);
  stub.prices.retrieve.mockRejectedValueOnce(MISSING);
  await catalog.syncPrice(price);

  const [first, second] = stub.prices.create.mock.calls;
  expect(second![0]).toEqual(first![0]);
  for (const key of keys(stub, "prices")) expect(key).toMatch(KEY);
  expect(new Set(keys(stub, "prices")).size).toBe(2);
});

it("sends no key for a row without an id", async () => {
  const { stub, catalog } = await setUp();
  await catalog.syncProduct({ id: "", name: "No id", active: true });

  expect(stub.products.create.mock.calls[0]).toHaveLength(1);
});

it("works with a client whose create takes only the params", async () => {
  const { stub, catalog, price } = await setUp();
  stub.prices.create.mockImplementation(async (params: Record<string, unknown>) => ({ id: "price_new", ...params }));
  await catalog.syncPrice(price);

  expect(price.externalId).toBe("price_new");
});

type Case = {
  name: string;
  kind: "product" | "price";
  id: string;
  replaces: string | null;
  params: Record<string, unknown>;
  key: string;
};
const cases: Case[] = JSON.parse(
  readFileSync(new URL("./fixtures/stripe-idempotency-keys.json", import.meta.url), "utf8"),
);

it.each(cases.map((c) => [c.name, c] as const))("gives the same key as the other languages: %s", async (_name, c) => {
  expect(await stripeIdempotencyKey(c.kind, c.id, c.params, c.replaces)).toBe(c.key);
});
