/**
 * StripeCatalogSync — the Node port of the PHP `StripeCatalogService`.
 * Syncs Products and Prices to Stripe via an INJECTED `Stripe` instance
 * (the `stripe` SDK is an optional-but-expected peer dependency; never
 * bundled here). Preserves the PHP semantics exactly:
 *   - products.create / products.update (+ external_id capture)
 *   - prices are IMMUTABLE: change detection re-creates a new price and
 *     archives the old (`active: false`); the shared internal `price_id`
 *     ULID rides in metadata so archived + replacement prices stay linked.
 */

import type Stripe from "stripe";
import type { Price, Product, ConnectionTestResult } from "./types.js";
import type { PriceStore, ProductStore } from "./stores.js";
import { rowContents } from "./row-contents.js";
import { stripeIdempotencyKey } from "./stripe-idempotency-key.js";
import { stripeMetadata } from "./stripe-metadata.js";

/** A logger sink; defaults to no-op (PHP used Laravel's Log facade). */
export interface CatalogLogger {
  error(message: string, context?: Record<string, unknown>): void;
}

const noopLogger: CatalogLogger = { error() {} };

export interface StripeCatalogSyncOptions {
  stripe: Stripe;
  products: ProductStore;
  prices: PriceStore;
  logger?: CatalogLogger;
}

/** Deep equality that does not care about object key order. Arrays keep theirs. */
function sameShape(a: unknown, b: unknown): boolean {
  const left = a ?? {};
  const right = b ?? {};
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return left === right;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, i) => sameShape(item, right[i]));
  }
  const lk = Object.keys(left as Record<string, unknown>).sort();
  const rk = Object.keys(right as Record<string, unknown>).sort();
  if (lk.length !== rk.length || lk.some((k, i) => k !== rk[i])) return false;
  return lk.every((k) =>
    sameShape((left as Record<string, unknown>)[k], (right as Record<string, unknown>)[k]),
  );
}

export class StripeCatalogSync {
  private readonly stripe: Stripe;
  private readonly products: ProductStore;
  private readonly prices: PriceStore;
  private readonly logger: CatalogLogger;

  constructor(opts: StripeCatalogSyncOptions) {
    this.stripe = opts.stripe;
    this.products = opts.products;
    this.prices = opts.prices;
    this.logger = opts.logger ?? noopLogger;
  }

  /**
   * Sync a Product to Stripe — create or update the Stripe Product and
   * capture its id into `externalId`. Port of `syncProduct()`.
   */
  async syncProduct(product: Product): Promise<Product> {
    try {
      const stripeProductData: Stripe.ProductCreateParams = {
        name: product.name,
        active: product.active,
        metadata: stripeMetadata(product.metadata, {
          product_id: product.id,
          // Stripe Products do not support lookup keys directly; store in metadata.
          product_lookup_key: product.lookupKey ?? "",
        }),
      };

      if (product.description) {
        stripeProductData.description = product.description;
      }
      if (product.statementDescriptor) {
        stripeProductData.statement_descriptor = product.statementDescriptor;
      }
      if (product.unitLabel) {
        stripeProductData.unit_label = product.unitLabel;
      }
      if (product.images && product.images.length > 0) {
        stripeProductData.images = product.images;
      }

      if (product.externalId) {
        await this.stripe.products.update(product.externalId, {
          ...stripeProductData,
          // Stripe keeps a field the request leaves out, and clears one that is
          // sent empty. For unitLabel and images null means the app does not manage
          // the field, so whatever Stripe has stays. Stripe has no way to clear
          // statement_descriptor.
          description: product.description || "",
          ...(product.unitLabel != null ? { unit_label: product.unitLabel } : {}),
          ...(product.images != null ? { images: product.images.length ? product.images : "" } : {}),
        });
      } else {
        const before = await storedContents(this.products, product.id);
        const key = await stripeIdempotencyKey("product", product.id, stripeProductData);
        const stripeProduct = await this.stripe.products.create(
          stripeProductData,
          ...(key ? [{ idempotencyKey: key }] : []),
        );
        await saveExternalId(this.products, product, before, stripeProduct.id);
      }

      return product;
    } catch (e) {
      this.logger.error("Stripe product sync failed", {
        product_id: product.id,
        error: errorMessage(e),
      });
      throw e;
    }
  }

  /**
   * Test the Stripe connection by listing products. Port of `testConnection()`.
   * Returns a generic failure message — never leaks raw Stripe API errors.
   */
  async testConnection(): Promise<ConnectionTestResult> {
    try {
      const products = await this.stripe.products.list({ limit: 10 });
      const count = products.data.length;
      return {
        success: true,
        message: `Success! Connected to Stripe. Found ${count} product(s) in your Stripe account.`,
        productCount: count,
      };
    } catch (e) {
      this.logger.error("catalog.stripe.test_connection_failed", {
        message: errorMessage(e),
      });
      return {
        success: false,
        message: "Could not reach Stripe. Check your API credentials and try again.",
      };
    }
  }

  /**
   * Sync a Price to Stripe. Prices are immutable, so a pricing change archives
   * the old price (`active: false`) and creates a new one. Port of `syncPrice()`.
   */
  async syncPrice(price: Price): Promise<Price> {
    try {
      // Ensure the product is synced first (need its externalId).
      const product = await this.products.find(price.productId);
      if (!product) {
        throw new Error(`Price ${price.id} references missing product ${price.productId}.`);
      }
      if (!product.externalId) {
        await this.syncProduct(product);
      }

      const stripePriceData = this.buildPriceData(price, product);
      const before = await storedContents(this.prices, price.id);

      const create = async () => {
        // externalId still names the price this one replaces, if there is one.
        const key = await stripeIdempotencyKey("price", price.id, stripePriceData, price.externalId);
        const created = await this.stripe.prices.create(
          stripePriceData,
          ...(key ? [{ idempotencyKey: key }] : []),
        );
        await saveExternalId(this.prices, price, before, created.id);
      };

      const existing = price.externalId ? await this.findStripePrice(price.externalId) : null;
      if (!price.externalId || !existing) {
        await create();
      } else if (this.pricingChanged(existing, price, stripePriceData)) {
        // Archive old (immutable) price, then create the replacement. If either
        // fails, externalId still names the old price, so the next sync does
        // this again.
        await this.stripe.prices.update(price.externalId, { active: false });
        await create();
      } else {
        // Only metadata / active status / lookup key changed. Without the key here,
        // changing just the key would be saved locally and never reach Stripe.
        await this.stripe.prices.update(price.externalId, {
          active: price.active,
          metadata: stripePriceData.metadata,
          ...(price.lookupKey ? { lookup_key: price.lookupKey, transfer_lookup_key: true } : {}),
        });
      }

      return price;
    } catch (e) {
      this.logger.error("Stripe price sync failed", {
        price_id: price.id,
        error: errorMessage(e),
      });
      throw e;
    }
  }

  /** Sync a Product and all of its (non-trashed) Prices. Port of `syncProductAndPrices()`. */
  async syncProductAndPrices(product: Product): Promise<Product> {
    await this.syncProduct(product);
    const prices = await this.prices.forProduct(product.id);
    for (const price of prices) {
      await this.syncPrice(price);
    }
    return (await this.products.find(product.id)) ?? product;
  }

  /**
   * The price Stripe holds, or null when Stripe says there is none.
   *
   * Any other error is thrown: after a timeout or a rate limit the price may well
   * exist, and creating it again would leave two on sale. The error is known by
   * Stripe's `code`, because the `stripe` package is only a peer dependency.
   */
  private async findStripePrice(id: string): Promise<Stripe.Price | null> {
    try {
      // Stripe leaves the tiers out unless they are asked for.
      return await this.stripe.prices.retrieve(id, { expand: ["tiers"] });
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code === "resource_missing") return null;
      throw e;
    }
  }

  /** Build the Stripe price create/compare payload (port of the PHP `$stripePriceData`). */
  private buildPriceData(price: Price, product: Product): Stripe.PriceCreateParams {
    const data: Stripe.PriceCreateParams = {
      product: product.externalId ?? undefined,
      currency: price.currency.toLowerCase(),
      active: price.active,
      metadata: stripeMetadata(price.metadata, {
        // Shared internal ULID linking archived + replacement Stripe prices.
        price_id: price.id,
        product_id: price.productId,
        lookup_key: price.lookupKey ?? "",
      }),
    };

    // Stripe Prices support lookup_key NATIVELY, and the metadata copy above is
    // not a substitute: `prices.list({ lookup_keys: [...] })` reads only the
    // real field, which is the entire reason a lookup key exists. Sent only when
    // set -- passing null would clear a key already on the Stripe price.
    //
    // `transfer_lookup_key` is what makes this survive the sync's own
    // lifecycle. Prices are immutable, so a changed amount archives the old
    // price and creates a replacement; without the transfer that create fails
    // with "lookup key already exists" the first time anyone reprices something
    // that has a key.
    if (price.lookupKey) {
      data.lookup_key = price.lookupKey;
      data.transfer_lookup_key = true;
    }

    // Sent only when there IS one. Stripe sets no unit amount on a `tiered` or
    // `custom_unit_amount` price — the tiers carry the money — and passing
    // `unit_amount` alongside `tiers` is an API error. Passing 0 instead would
    // be worse: a free price, silently.
    if (price.unitAmount !== null && price.unitAmount !== undefined) {
      data.unit_amount = price.unitAmount;
    }

    if (price.billingScheme) {
      data.billing_scheme = price.billingScheme;
    }
    if (price.billingScheme === "tiered" && price.tiers) {
      data.tiers = price.tiers as unknown as Stripe.PriceCreateParams.Tier[];
      if (price.tiersMode) {
        data.tiers_mode = price.tiersMode;
      }
    }
    if (price.transformQuantity) {
      data.transform_quantity = price.transformQuantity;
    }
    if (price.customUnitAmount) {
      const cua = price.customUnitAmount;
      data.custom_unit_amount = {
        enabled: cua.enabled,
        ...(cua.maximum != null ? { maximum: cua.maximum } : {}),
        ...(cua.minimum != null ? { minimum: cua.minimum } : {}),
        ...(cua.preset != null ? { preset: cua.preset } : {}),
      };
    }

    if (price.type === "recurring") {
      const usageType: "metered" | "licensed" =
        price.pricingModel === "usage_recurring" ? "metered" : "licensed";
      data.recurring = {
        interval: (price.recurringInterval ?? "month") as Stripe.PriceCreateParams.Recurring.Interval,
        interval_count: price.recurringIntervalCount ?? 1,
        usage_type: usageType,
      };
      if (price.recurringTrialPeriodDays) {
        data.recurring.trial_period_days = price.recurringTrialPeriodDays;
      }
    }

    return data;
  }

  /**
   * Detect whether a pricing change requires a new (immutable) Stripe price.
   * Mirrors the PHP `$pricingChanged` comparison exactly: unit_amount,
   * currency, recurring interval/count/usage_type, billing_scheme, tiers_mode,
   * tiers, transform_quantity, custom_unit_amount.
   */
  private pricingChanged(
    existing: Stripe.Price,
    price: Price,
    data: Stripe.PriceCreateParams,
  ): boolean {
    // Both sides normalised. `null` is a real value here — a tiered price has no
    // unit amount and Stripe returns null for it — so null and 0 must stay
    // DIFFERENT: one means "the tiers carry the money", the other means free.
    // Prices are immutable, so a false difference archives a live price and
    // creates a replacement, churning the id and orphaning whatever referenced
    // it, silently.
    if (!sameAmount(existing.unit_amount, price.unitAmount)) return true;
    if (existing.currency !== price.currency.toLowerCase()) return true;

    if (Boolean(existing.recurring) !== Boolean(data.recurring)) return true;
    if (price.type === "recurring") {
      const desired = data.recurring;
      if (existing.recurring?.interval !== desired?.interval) return true;
      if (existing.recurring?.interval_count !== (desired?.interval_count ?? 1)) return true;
      const existingUsage = existing.recurring?.usage_type ?? "licensed";
      const desiredUsage = desired?.usage_type ?? "licensed";
      if (existingUsage !== desiredUsage) return true;
    }

    if ((existing.billing_scheme ?? "per_unit") !== (data.billing_scheme ?? "per_unit")) {
      return true;
    }
    if ((existing.tiers_mode ?? null) !== (data.tiers_mode ?? null)) return true;

    if (comparableTiers(existing.tiers) !== comparableTiers(data.tiers)) return true;
    // Compared order-INSENSITIVELY: these are objects, and the two sides come
    // from different places -- Stripe returns its own key order, we build ours.
    // A plain JSON compare called identical pricing "changed", which archived a
    // live price and created a replacement, churning the price id and orphaning
    // whatever referenced it. `tiers` above stays order-sensitive because it is
    // an array, where order is part of the meaning.
    if (!sameShape(existing.transform_quantity, data.transform_quantity)) {
      return true;
    }
    if (
      comparableCustomAmount(existing.custom_unit_amount) !==
      comparableCustomAmount(data.custom_unit_amount)
    ) {
      return true;
    }

    return false;
  }
}

/** `1.50` as `1.5` and `2.00` as `2`. A whole number such as `100` stays as it is. */
export function withoutTrailingZeros(value: string): string {
  if (!value.includes(".")) return value;
  // Counted by hand: a trailing-zeros regex backtracks on a long run of zeros.
  let end = value.length;
  while (value[end - 1] === "0") end--;
  if (value[end - 1] === ".") end--;
  return value.slice(0, end);
}

type TierLike = Stripe.Price.Tier | Stripe.PriceCreateParams.Tier;

/**
 * Tiers in one form, so the ones Stripe returns compare with the ones it was sent.
 * Stripe returns every amount twice (`unit_amount` and `unit_amount_decimal`), null
 * for what was left out, and `up_to: null` for the `inf` it was given.
 */
function comparableTiers(tiers: readonly TierLike[] | null | undefined): string {
  const amount = (decimal: unknown, whole: unknown) => withoutTrailingZeros(String(decimal ?? whole ?? 0));
  return JSON.stringify(
    (tiers ?? []).map((tier) => [
      String(tier.up_to ?? "inf"),
      amount(tier.flat_amount_decimal, tier.flat_amount),
      amount(tier.unit_amount_decimal, tier.unit_amount),
    ]),
  );
}

/**
 * The limits of a customer-chosen amount. Stripe takes `enabled` but does not
 * return it, and returns null for a limit that was left out.
 */
function comparableCustomAmount(
  custom: Stripe.Price.CustomUnitAmount | Stripe.PriceCreateParams.CustomUnitAmount | null | undefined,
): string {
  if (!custom || ("enabled" in custom && !custom.enabled)) return "none";
  return JSON.stringify(
    [custom.maximum, custom.minimum, custom.preset].map((limit) => (limit == null ? null : Number(limit))),
  );
}

/** A row as the store has it now, or null when it is not stored yet. */
async function storedContents(
  store: ProductStore | PriceStore,
  id: string,
): Promise<string | null> {
  const row = await store.find(id, { withTrashed: true });
  return row ? rowContents(row) : null;
}

/**
 * Save the id Stripe assigned. `save()` writes a whole row, so when the stored
 * row was edited while Stripe was answering, the id goes onto the edited row
 * instead of writing the old one over it.
 */
async function saveExternalId<T extends Product | Price>(
  store: {
    find(id: string, opts?: { withTrashed?: boolean }): T | null | Promise<T | null>;
    save(row: T): T | Promise<T>;
  },
  row: T,
  before: string | null,
  externalId: string,
): Promise<void> {
  row.externalId = externalId;
  const current = await store.find(row.id, { withTrashed: true });
  const edited = current !== null && before !== null && rowContents(current) !== before;
  if (edited) current.externalId = externalId;
  await store.save(edited ? current : row);
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Do two unit amounts mean the same money?
 *
 * `null` and `undefined` both mean "no unit amount" and compare equal to each
 * other; either compares UNEQUAL to a number, including 0.
 *
 * Everything else is compared as a number, as the PHP and Python versions do.
 * Stripe returns a number, while a store may hand back the string its database
 * driver gave it (Postgres `bigint`). `1999 === "1999"` is false, and a false
 * difference here archives a live price.
 */
export function sameAmount(
  a: number | string | null | undefined,
  b: number | string | null | undefined,
): boolean {
  const an = a ?? null;
  const bn = b ?? null;
  if (an === null || bn === null) {
    return an === null && bn === null;
  }
  return Number(an) === Number(bn);
}
