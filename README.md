# @particle-academy/fancy-catalog

[![Fancified](art/fancified.svg)](https://particle.academy)

Headless **Stripe catalog** — products, prices, plans, and checkout — with a
pluggable feature source. The framework-agnostic Node/TypeScript mirror of the
PHP [`particle-academy/laravel-catalog`](https://github.com/Particle-Academy/laravel-catalog).
Same models, same Stripe sync semantics, **zero framework assumption**:
persistence is behind store adapters (in-memory by default) and the `stripe`
SDK is injected.

```ts
import Stripe from "stripe";
import { createCatalog } from "@particle-academy/fancy-catalog";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const catalog = createCatalog({ stripe }); // in-memory stores by default

const product = await catalog.createProduct({ name: "Pro Plan" });
const price = await catalog.createPrice({
  productId: product.id,
  currency: "USD",
  unitAmount: 2900, // minor units; toMinorUnitsFor("29.00", "USD") converts what a person typed
  type: "recurring",
  recurringInterval: "month",
  pricingModel: "flat_recurring",
});

// Push the product + its prices to Stripe (immutable-price re-creation on change).
await catalog.syncProductAndPrices(product);

// Hosted Checkout (the Cashier "owner" becomes a Stripe customer id you supply).
const session = await catalog.subscriptionCheckout(price, {
  customer: "cus_123",
  successUrl: "https://app.example/success",
  cancelUrl: "https://app.example/pricing",
});
// → session.url
```

<!-- fancy-agents-note:start -->
> **For agents.** This package is listed on the Fancy MCP catalog server at
> `https://ui.particle.academy/mcp` (streamable HTTP, no API key; MCP id `fancy-ui`),
> with install commands and docs, alongside the rest of the kit. How an agent
> installs and uses this package is in [AGENTS.md](https://github.com/Particle-Academy/fancy-catalog-js/blob/main/AGENTS.md).
<!-- fancy-agents-note:end -->

## API

### `.` (default subpath)

- **`createCatalog({ stripe, store?, logger?, onProductSynced? })` → `Catalog`**
  - stores: `catalog.products` / `catalog.prices` / `catalog.productFeatures`
  - authoring: `createProduct` / `createPrice` / `createProductFeature` / `attachFeature`
  - Stripe sync: `syncProduct` / `syncPrice` / `syncProductAndPrices` / `testConnection`
  - checkout: `subscriptionCheckout` / `oneTimeCheckout` / `getSubscriptionCheckoutUrl` / `getOneTimeCheckoutUrl`
- **`StripeCatalogSync`** — products `create`/`update`; prices `create`/`update`/`retrieve` with
  **immutable-price re-creation + change detection** (compares unit_amount, currency, recurring
  interval/count/usage_type, billing_scheme, tiers_mode, tiers, transform_quantity,
  custom_unit_amount), archiving the old price (`active: false`) and carrying the shared `price_id`
  ULID in metadata.
- **Errors** — when Stripe answers with an error, the sync throws it and `externalId` stays as it was,
  so you can sync again. The one exception is a price Stripe says does not exist (`code` is
  `resource_missing`): the sync creates it again. Every create carries an idempotency key.
  Sync again within 24 hours, before you edit the row:
  Stripe then returns what a lost create already made.
- **Emptied fields** — syncing a product that is already on Stripe clears its description there when
  yours is empty or `null`. `unitLabel` and `images` are cleared only by an empty string and an empty
  list; `null` leaves what Stripe has. Stripe has no way to clear a statement descriptor.
- **Metadata** — your store keeps `metadata` as you wrote it. Stripe accepts only strings, so its
  copy has each nested value as one JSON string: `{ storefront: { plan: { show: true } } }` becomes
  `storefront` = `{"plan":{"show":true}}`. Metadata over Stripe's limits (50 keys, 40-character keys,
  500-character values, no square brackets in keys) throws `StripeMetadataError`, which names the key,
  and that product or price is not sent.
- **`lastSyncedAt`** — `syncProductAndPrices` sets it on the product and its prices, except on a row
  edited while the sync ran: that edit still needs a sync.
- **`StripeCheckout`** — `checkout.sessions.create` for subscription (`subscription_data.metadata` +
  `trial_period_days`) and one-time (`payment_intent_data.metadata` + `invoice_creation`).
- **Stores** — `ProductStore` / `PriceStore` / `ProductFeatureStore` interfaces + soft-delete-aware
  in-memory defaults (`InMemoryProductStore`, …).
- **Types** — `Product`, `Price`, `ProductFeature`, `ProductFeatureConfig` (match the PHP migration
  columns/casts).

### `./features` subpath

- **`createCatalogFeatureSource(catalog, { resolveSubscription })` → `FeatureSource`** — maps a
  subject → subscription → product → product-feature pivot rows into `FeatureGrant[]`. Mirrors the
  `FeatureType` / `FeatureGrant` / `FeatureSource` contract from
  `@particle-academy/fancy-features` (canonical) verbatim — no runtime dependency on it.

```ts
import { createCatalogFeatureSource } from "@particle-academy/fancy-catalog/features";
import { createFeatures } from "@particle-academy/fancy-features";

const features = createFeatures({
  sources: [createCatalogFeatureSource(catalog, { resolveSubscription })],
  usage: myUsageStore,
});
await features.canAccess("use-mcp", user);
await features.remaining("ai-tokens", user);
```

## Stripe is injected

`stripe` is an optional-but-expected **peer dependency** — pass your own
configured `Stripe` instance. `@particle-academy/fancy-features` is an
**optional** peer (structural typing only; never imported at runtime), so this
package is fully standalone.

---

## ⭐ Star Fancy Dev Kit

If this package is useful to you, a quick ⭐ on the repo really helps us build a better kit. Thank you!
