import { describe, expect, it } from "vitest";
import { createCatalog, type Price } from "../src/index.js";
import { makeStripeStub } from "./stripe-stub.js";

/**
 * What a sync does to a price Stripe already has. The PHP and Python versions of
 * this package run the same cases.
 */

/** Stripe's errors, by the fields the SDK gives them. */
const stripeError = (fields: Record<string, unknown>) => Object.assign(new Error("Stripe failed"), fields);

const SERVER_ERROR = stripeError({ statusCode: 500 });
const MISSING = stripeError({ statusCode: 404, code: "resource_missing" });
const FAILURES: [string, Error][] = [
  ["timeout", stripeError({ type: "StripeConnectionError" })],
  ["rate limit", stripeError({ statusCode: 429, code: "rate_limit" })],
  ["wrong key", stripeError({ statusCode: 401 })],
  ["server error", SERVER_ERROR],
];

/** A stored price, and the one Stripe holds for it. */
async function setUp(stored: Partial<Price> = {}, atStripe: Record<string, unknown> = {}) {
  const { stub, stripe } = makeStripeStub({
    retrievePrice: {
      id: "price_old",
      active: true,
      currency: "usd",
      unit_amount: 1900,
      billing_scheme: "per_unit",
      tiers_mode: null,
      transform_quantity: null,
      custom_unit_amount: null,
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
      ...atStripe,
    },
  });
  const catalog = createCatalog({ stripe });
  const product = await catalog.createProduct({ name: "Pro", externalId: "prod_x" });
  const price = await catalog.createPrice({
    productId: product.id,
    externalId: "price_old",
    currency: "USD",
    unitAmount: 1900,
    type: "recurring",
    recurringInterval: "month",
    ...stored,
  });
  const storedId = async () => (await catalog.prices.find(price.id))!.externalId;
  return { stub, catalog, price, storedId };
}

describe("a price Stripe already has", () => {
  it("is created again when Stripe says it is missing", async () => {
    const { stub, catalog, price, storedId } = await setUp();
    stub.prices.retrieve.mockRejectedValueOnce(MISSING);

    await catalog.syncPrice(price);

    expect(stub.prices.create).toHaveBeenCalledTimes(1);
    expect(await storedId()).not.toBe("price_old");
  });

  it.each(FAILURES)("gets no second price when reading it fails: %s", async (_name, error) => {
    const { stub, catalog, price, storedId } = await setUp();
    stub.prices.retrieve.mockRejectedValueOnce(error);

    await expect(catalog.syncPrice(price)).rejects.toBe(error);

    expect(stub.prices.create).not.toHaveBeenCalled();
    expect(await storedId()).toBe("price_old");
  });

  it.each<[string, Error]>([...FAILURES, ["missing", MISSING]])(
    "gets no second price when an update fails: %s",
    async (_name, error) => {
      const { stub, catalog, price, storedId } = await setUp();
      stub.prices.update.mockRejectedValueOnce(error);

      await expect(catalog.syncPrice(price)).rejects.toBe(error);

      expect(stub.prices.create).not.toHaveBeenCalled();
      expect(await storedId()).toBe("price_old");
    },
  );

  it("gets no replacement when it cannot be archived", async () => {
    const { stub, catalog, price, storedId } = await setUp({ unitAmount: 2900 });
    stub.prices.update.mockRejectedValueOnce(SERVER_ERROR);

    await expect(catalog.syncPrice(price)).rejects.toBe(SERVER_ERROR);

    expect(stub.prices.create).not.toHaveBeenCalled();
    expect(await storedId()).toBe("price_old");
  });

  it("gets a failed replacement tried once, and the next sync makes it", async () => {
    const { stub, catalog, price, storedId } = await setUp({ unitAmount: 2900 });
    stub.prices.create.mockRejectedValueOnce(SERVER_ERROR);

    await expect(catalog.syncPrice(price)).rejects.toBe(SERVER_ERROR);
    expect(stub.prices.create).toHaveBeenCalledTimes(1);
    expect(await storedId()).toBe("price_old");

    await catalog.syncPrice(price);
    expect(stub.prices.create).toHaveBeenCalledTimes(2);
    expect(await storedId()).not.toBe("price_old");
  });
});

describe("a tiered price", () => {
  type Tier = NonNullable<Price["tiers"]>[number];

  // The shape Stripe returns tiers in is not the shape it takes them in.
  const AT_STRIPE = {
    unit_amount: null,
    billing_scheme: "tiered",
    tiers_mode: "graduated",
    tiers: [
      { flat_amount: null, flat_amount_decimal: null, unit_amount: 500, unit_amount_decimal: "500", up_to: 10 },
      { flat_amount: 1000, flat_amount_decimal: "1000", unit_amount: null, unit_amount_decimal: "0.5", up_to: null },
    ],
  };
  const withTiers = (...tiers: Tier[]) =>
    setUp({ unitAmount: null, billingScheme: "tiered", tiersMode: "graduated", tiers }, AT_STRIPE);

  it.each<[string, Tier, Tier]>([
    ["as Stripe takes them", { up_to: 10, unit_amount: 500 }, { up_to: "inf", flat_amount: 1000, unit_amount_decimal: "0.5" }],
    [
      "written another way",
      { unit_amount_decimal: "500.00", flat_amount: 0, up_to: 10 },
      { unit_amount_decimal: "0.50", flat_amount: 1000, up_to: null },
    ],
  ])("is kept when its tiers did not change: %s", async (_name, first, last) => {
    const { stub, catalog, price, storedId } = await withTiers(first, last);

    await catalog.syncPrice(price);

    expect(stub.prices.create).not.toHaveBeenCalled();
    expect(await storedId()).toBe("price_old");
    expect(stub.prices.update.mock.calls[0]![1]).toMatchObject({ active: true });
  });

  it.each<[string, Tier]>([
    ["unit amount", { up_to: "inf", flat_amount: 1000, unit_amount_decimal: "0.6" }],
    ["flat amount", { up_to: "inf", flat_amount: 2000, unit_amount_decimal: "0.5" }],
    ["limit", { up_to: 20, flat_amount: 1000, unit_amount_decimal: "0.5" }],
  ])("is replaced when its tiers changed: %s", async (_name, last) => {
    const { stub, catalog, price } = await withTiers({ up_to: 10, unit_amount: 500 }, last);

    await catalog.syncPrice(price);

    expect(stub.prices.create).toHaveBeenCalledTimes(1);
    expect(stub.prices.update.mock.calls).toEqual([["price_old", { active: false }]]);
  });
});

it.each([["the same", 500, 0], ["changed", 600, 1]] as const)(
  "replaces a customer-chosen amount only when its limits changed: %s",
  async (_name, minimum, created) => {
    const { stub, catalog, price } = await setUp(
      { unitAmount: null, customUnitAmount: { enabled: true, minimum } },
      { unit_amount: null, custom_unit_amount: { maximum: null, minimum: 500, preset: null } },
    );

    await catalog.syncPrice(price);

    expect(stub.prices.create).toHaveBeenCalledTimes(created);
  },
);

const ONE_TIME: Partial<Price> = { type: "one_time", recurringInterval: null };

it.each<[string, Partial<Price>, Record<string, unknown>, number]>([
  ["to one-time", ONE_TIME, {}, 1],
  ["to recurring", {}, { recurring: null }, 1],
  ["still one-time", ONE_TIME, { recurring: null }, 0],
])("replaces a price switched between recurring and one-time: %s", async (_name, stored, atStripe, created) => {
  const { stub, catalog, price, storedId } = await setUp(stored, atStripe);

  await catalog.syncPrice(price);

  expect(stub.prices.create).toHaveBeenCalledTimes(created);
  expect((await storedId()) === "price_old").toBe(created === 0);
  if (created) {
    expect(stub.prices.update.mock.calls).toEqual([["price_old", { active: false }]]);
    expect("recurring" in stub.prices.create.mock.calls[0]![0]).toBe(price.type === "recurring");
  }
});

it("creates a one-time price without a type, which Stripe does not know", async () => {
  const { stub, catalog, price } = await setUp({ ...ONE_TIME, externalId: null });

  await catalog.syncPrice(price);

  const sent = stub.prices.create.mock.calls[0]![0];
  expect(sent).not.toHaveProperty("type");
  expect(sent).not.toHaveProperty("recurring");
});

it.each<[string, string | null, Record<string, unknown>]>([
  ["a key", "pro-monthly", { lookup_key: "pro-monthly", transfer_lookup_key: true }],
  ["no key", null, {}],
])("sends a lookup key when only that changed, and none when there is none: %s", async (_name, lookupKey, sent) => {
  const { stub, catalog, price } = await setUp({ lookupKey });

  await catalog.syncPrice(price);

  expect(stub.prices.create).not.toHaveBeenCalled();
  const { active: _active, metadata: _metadata, ...rest } = stub.prices.update.mock.calls[0]![1];
  expect(rest).toEqual(sent);
});

describe("a product's optional fields", () => {
  it("are left alone when the app does not manage them, but a removed description is cleared", async () => {
    const { stub, catalog } = await setUp();
    const fields = { description: null, unitLabel: null, images: null };
    await catalog.syncProduct(await catalog.createProduct({ name: "Pro", externalId: "prod_y", ...fields }));
    await catalog.syncProduct(await catalog.createProduct({ name: "Pro", externalId: "prod_z" }));

    for (const [, sent] of stub.products.update.mock.calls) {
      expect(sent).toMatchObject({ description: "" });
      expect(sent).not.toHaveProperty("unit_label");
      expect(sent).not.toHaveProperty("images");
    }
  });

  it("are cleared at Stripe when the app emptied them", async () => {
    const { stub, catalog } = await setUp();
    const fields = { description: "", unitLabel: "", images: [] };
    await catalog.syncProduct(await catalog.createProduct({ name: "Pro", externalId: "prod_y", ...fields }));

    const sent = stub.products.update.mock.calls[0]![1];
    expect(sent).toMatchObject({ description: "", unit_label: "", images: "" });
    // Stripe documents no way to clear this one.
    expect(sent).not.toHaveProperty("statement_descriptor");
  });

  it("are sent when set, and left out of a new product when empty", async () => {
    const { stub, catalog } = await setUp();
    const fields = { description: "All of it", unitLabel: "seat", images: ["https://example.com/a.png"] };
    await catalog.syncProduct(await catalog.createProduct({ name: "Pro", externalId: "prod_y", ...fields }));
    await catalog.syncProduct(await catalog.createProduct({ name: "New", description: "", unitLabel: "", images: [] }));

    expect(stub.products.update.mock.calls[0]![1]).toMatchObject({
      description: "All of it",
      unit_label: "seat",
      images: ["https://example.com/a.png"],
    });
    const created = stub.products.create.mock.calls[0]![0];
    for (const key of ["description", "unit_label", "images"]) expect(created).not.toHaveProperty(key);
  });
});
