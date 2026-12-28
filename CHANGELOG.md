# Changelog

Notable changes to `@particle-academy/fancy-catalog`.

**BREAKING** marks anything that can stop working on upgrade. This package is
pre-1.0, so breaking changes land in MINOR releases — read those entries before
upgrading.

> Entries below **1.0** were reconstructed from git history when this file was
> introduced, so they summarise commit subjects rather than consumer impact.
> Everything from the next release onward is written by hand, in the same commit
> as the change.

---

## [Unreleased]

## [0.9.2] - 2026-12-28

### Fixed

- **A lost answer from Stripe no longer makes a second product or price.** When Stripe
  created one but the answer never arrived, for example after a timeout, the next sync
  created another. Every create now carries an idempotency key, so the next sync gets the
  first one back.

  What to do: nothing to turn on. After an error, sync again within 24 hours and before
  you edit the product or price: Stripe may forget the key after that, and changed
  fields count as a new create. Two things to know during those 24 hours. If Stripe
  answered a create with a server error (500), it repeats that error to every retry, so
  look in the Stripe Dashboard for what was made. And if you delete a product at Stripe
  and clear its `externalId`, an unchanged product gets the deleted id back: change a
  field, such as its metadata, before you sync.

  If you wrap the Stripe client, pass on the second argument of `products.create` and
  `prices.create`: the key is there. A test that expects exactly one argument needs the
  second one added.

### Security

- Syncing a tiered price no longer takes very long when a tier amount holds an extremely
  long run of zeros; you do not need to do anything.

## [0.9.1] - 2026-12-28

**If you have tiered prices, or prices where the customer chooses the amount:** until
now every sync replaced those prices at Stripe. You may find archived copies there, and
subscriptions on older copies keep running on them.

### Fixed

- **A Stripe error no longer makes a second price.** `syncPrice` took every error as
  "Stripe does not have this price" and created another one: after a timeout, a rate
  limit, a wrong key, or when a later update failed. Now it creates a price again only
  when Stripe says it does not exist (`resource_missing`). Any other error is thrown, and `externalId` stays
  as it was.

  What to do: usually nothing. Be ready for `syncPrice` to throw Stripe's error, and sync
  again. If you wrap the Stripe client and throw your own errors, keep Stripe's `code` on
  them: that is how a missing price is recognised.

  To find second prices that were already made, list the active ones that share a
  `price_id`. This only reads:

  ```ts
  const active = new Map<string, string[]>();
  for await (const price of stripe.prices.list({ active: true, limit: 100 })) {
    const id = price.metadata.price_id;
    if (id) active.set(id, [...(active.get(id) ?? []), price.id]);
  }
  const duplicates = [...active].filter(([, ids]) => ids.length > 1);
  ```

  Per `price_id`, the price in your own `externalId` is the current one. Look at the
  subscriptions on the others before you archive them in Stripe: a customer on an
  old price keeps paying it.
- **A tiered price is no longer replaced on every sync.** Stripe leaves the tiers out
  of its answer unless they are asked for, and returns them in another form, so they
  always looked changed: each sync archived the price and made a new one. The same
  happened to a price where the customer chooses the amount. Nothing to do. The
  archived copies can stay.
- **A removed description is now removed at Stripe too.** It was left out of the
  update, so Stripe kept the old one. Usually nothing to do. If somebody typed a
  description only in Stripe's dashboard, put it in your app before the next sync, which
  clears it otherwise.
- **An emptied unit label or image list is now cleared at Stripe too.** Only an empty
  string or an empty list clears it. `null` means your app does not manage the field, and
  what Stripe has stays. Nothing to do if you store `null`. If you store an empty value and
  keep the real one only in Stripe's dashboard, store `null` instead. A statement
  descriptor cannot be cleared at Stripe.
- **A price switched between recurring and one-time is now replaced at Stripe,** like any
  other change of pricing. Switching to one-time was never noticed. Usually nothing to
  do. A price you switched earlier is replaced on its next sync.
- **A changed lookup key now reaches Stripe when nothing else about the price changed.**
  It was saved in your store and sent only as metadata, so looking the price up by its new
  key found nothing. Nothing to do: the next sync sends it.

## [0.9.0] - 2026-12-28

**If you sell in Ugandan shillings (UGX), check your prices before you upgrade.
If you have no UGX prices, do nothing.**

Stripe takes UGX amounts with two decimals that are always 00: 5 UGX is `500`
([special cases](https://docs.stripe.com/currencies#special-cases)). This package
treated UGX as a currency without decimals. So a price stored as `5000` to mean
5,000 UGX has been charging 50 UGX. Upgrading does not change the stored number or
what Stripe charges for it, but the same price now also reads as 50 UGX.

To list them (this only reads):

```ts
(await catalog.prices.all()).filter((price) => price.currency.toUpperCase() === "UGX");
```

Each of them charges its amount divided by 100. Compare that with the price you meant:

- If they match, leave the price alone.
- If you meant 100 times more, multiply the amount by 100, once, and sync the
  product. Do the same for amounts in its tiers or custom amount. A Stripe price
  cannot be edited, so the sync archives the old one and creates a new one.
  Subscriptions already running stay on the old price until you move them.
- An amount that is not a multiple of 100 is wrong either way: UGX has no fractions.

### Fixed

- **BREAKING for UGX:** `currencyExponent("UGX")` is now `2`, not `0`, and UGX
  is no longer in `ZERO_DECIMAL_CURRENCIES`.
  `toMinorUnits("5000", currencyExponent("UGX"))` is `500000`, and
  `formatMinorUnits(5000, currencyExponent("UGX"))` is `"50.00"`.
  If you multiply UGX amounts by 100 yourself to correct for the old answer, stop
  when you upgrade.

### Added

- `toMinorUnitsFor("5000", "UGX")` converts an amount in a named currency. It refuses
  a fraction the currency cannot have, such as `5.50` UGX, ISK or JPY, with
  `MoneyPrecisionError`. `toMinorUnits` takes only a number of decimals, so it cannot
  tell UGX from USD and accepts `5.50`. `WHOLE_UNIT_CURRENCIES` lists ISK
  and UGX. Nothing to do; use it where you convert what a person typed.

### Changed

- Tests: the fancy-conformance pin moved to 0.74.0, which has eight new rows for UGX,
  ISK, HUF and TWD (dev-only). Nothing to do.

## [0.8.0] - 2026-12-28

### Fixed

- A product or price edited while `syncProductAndPrices` was running was marked
  as synced (`lastSyncedAt`) although Stripe never got the edit, and so was a
  price added during the run. Such a row is no longer stamped, and an earlier
  stamp that would hide the edit is cleared. Nothing to do.
- With a store that returns copies, such as a database, an edit made while Stripe
  was creating the product or price was overwritten when the new Stripe id was
  saved. The id is now saved onto the edited row. Nothing to do; a sync reads
  your store a few more times than before.
- Metadata over Stripe's limits (50 keys, 40-character keys, 500-character
  values, no square brackets in keys) is refused with the new
  `StripeMetadataError`, which names the key, before that product or price is
  sent. Metadata within the limits is sent as before. If you catch Stripe's own
  error for this case, catch the new one too.

### Changed

- Tests: the text of metadata values is checked against a list the PHP and Python packages also run. No runtime change; nothing to do.
- Tests: the fancy-conformance pin moved from 0.71.0 to 0.72.0 (dev-only). No runtime change; nothing to do.
- Tests: the fancy-conformance pin moved from 0.70.0 to 0.71.0 (dev-only). No runtime change; nothing to do.

## [0.7.0] - 2026-12-26

### Added

- **Exact money conversion:** `toMinorUnits("19.99", 2)` is `1999`,
  `formatMinorUnits(1999, 2)` is `"19.99"`, `lineTotal(unitAmount, quantity)`,
  and `currencyExponent("JPY")` is `0`. No float is involved, so
  `Math.trunc(19.99 * 100) = 1998` cannot happen. Input it cannot convert
  exactly is refused: a number, text that is not a plain decimal, a result past
  `Number.MAX_SAFE_INTEGER`, or more decimals than the currency has
  (`MoneyPrecisionError`). New exports; nothing to do unless you convert prices
  by hand, in which case use these instead.
- Tests: the shared `shared/money-minor-units` suite from `fancy-conformance`,
  a new dev dependency. The PHP and Python versions run the same 26 rows.

### Changed

- Tests: the fancy-conformance pin moved from 0.69.0 to 0.70.0 (dev-only). No runtime change; nothing to do.
- **CI: the lab-certificate gate verifies against the lab's rotated key list.**
  The lab's first signing key is retired: certificates it already issued still
  verify, and nothing new it signs ever can. Consumers do nothing.

- **Releases need a lab-run certificate.** `publish.yml` gains a read-only
  `lab-certificate` job that every publishing job needs: a tag is published only
  when the fancy-labs lab has certified that exact version and commit. Consumers
  do nothing; this changes how releases are cut, not what the package does.
- Rebranded the display name to Fancy Dev Kit (README and package description). Package names, the npm scope, URLs and the `fancy-ui` MCP id are unchanged.
- **Docs:** `AGENTS.md` is now the guide to using this package (install, its entries on the Fancy MCP catalog server, API essentials, traps), and it ships in the package. The contributor notes it held moved to `CONTRIBUTING.md`, and `CLAUDE.md` is now a symlink to it. The README points to the MCP server and to `AGENTS.md`. No code changed; nothing to do.
- CI: re-pin org third-party allowlist to 2614224

### Fixed

- **A unit amount stored as a numeric string no longer looks like a price
  change.** Some database drivers return a `bigint` column as a string. `syncPrice`
  compared `"1999"` with Stripe's `1999` by type, so every sync archived the live
  price and created a replacement with a new id. The two are now compared as
  numbers, as the PHP and Python versions do. Nothing to change in your code. If
  your price store returns strings, look in Stripe for archived duplicates of
  prices that did not change, and point anything that still uses an archived id
  at the active one.
- **`CHANGELOG.md` is now in the published tarball.** `files` did not whitelist it, so npm never shipped it — and this package puts breaking changes in MINOR releases and tells you in the README to read the entry before taking one. The instruction existed for the author, who has the file, and not for the consumer, who is the only one being instructed. Nothing for you to do; the file simply arrives from this release on.

### Security

- Patch the Vite development dependency tree for GHSA-p4f5-76q4-ffq7; dev-server only; the published package is unchanged.

- Update Vitest to 4.1.12 for security fixes; dev toolchain only, nothing to do.

- `source-map-js` is pinned forward to `^1.2.2` via `overrides`. Versions up to
  1.2.1 allow an event-loop denial of service through indexed source-map section
  offsets, and it arrives here transitively through the build toolchain.
  **Nothing for a consumer to do, and no runtime change**: an npm package does
  not ship a lockfile, so this governs builds OF this repo, not anything
  installed FROM it. Recorded rather than left silent because the override it
  sits beside — `shell-quote` `^1.9.0`, added for an earlier advisory — was
  carried with no note of why, and had drifted back inside the vulnerable range
  before anyone looked.
- **Dev toolchain only — no runtime change, nothing for consumers to do.** The
  lockfile now resolves `vite` 8.3.5 (was 8.2.2), whose bundled
  `launch-editor` fixes GHSA-587h-7wmj-h5pm (HIGH, `fs.existsSync()` check
  bypassable on Windows), GHSA-698v-4r3x-3vcv (`escapeCmdArgs()` omits `%`
  escaping on Windows) and GHSA-r825-w8mm-5pxw (editor CLI flag
  misinterpretation). `vite` is only reached through the test/dev toolchain
  and the published package does not ship our lockfile, so the exposure was
  this repo's own dev server.

## 0.6.1 — 2026-09-13

### Removed

- **The `ulid` dependency.** It was this package's only runtime dependency, so
  every consumer installed it, and its upstream (ulid/javascript) last released
  on 2025-11-30 — past the suite's rule that third-party code must be actively
  maintained. The ids `createProduct`, `createPrice`, `createProductFeature` and
  `attachFeature` assign when you pass no `id` now come from a first-party
  generator in `src/ulid.ts`, the same one the Python twin already had.

  **They are the same kind of id.** 26 characters of upper-case Crockford
  base32, the millisecond timestamp in the first 10, 80 random bits in the last
  16, sorting by time as a string. `tests/ulid.test.ts` was written against the
  package first and passed there, and pins the new code against vectors the
  package itself produced — including whole ids it generated — so ids already
  in your store interleave with new ones in time order. Like the package's
  `ulid()`, it is not monotonic within a single millisecond.

  **What you must do:** nothing. The generator is internal, no export changed,
  and ids you pass explicitly are kept as before. If your own code imported
  `ulid` and relied on this package to install it, add it to your own
  dependencies.

## 0.6.0 — 2026-08-19

Matches `laravel-catalog` 0.13.0. Full argument:
`.ai/plans/fancy-commerce-gating-rulings.md`.

### Fixed

- **BREAKING (types only): a tiered price could not be represented.**
  `Price.unitAmount` was typed `number`, and Stripe sets **no** unit amount on a
  `tiered` or `custom_unit_amount` price — the tiers carry the money. This
  package models `tiers`, `tiersMode` and `customUnitAmount`, sends them, and
  compares them on the way back, and then made every one of them impossible one
  field away.

  `unitAmount` is now `number | null`, and it is **omitted from the Stripe
  payload entirely** when null — not sent as `null`, which is an API error
  alongside `tiers`, and emphatically not as `0`, which is a free price.

  **What to do:** nothing at runtime — an existing price with a number still
  behaves identically. **TypeScript will flag every place you read
  `price.unitAmount` as a number**, which is the point: those places now have a
  case they did not have before. Narrow with `?? 0` only where a missing amount
  genuinely means free, which for a tiered price it does not.

- **`pricingChanged` compared unit amounts with `!==`.** Prices are immutable, so
  "changed" means archive the live price and create a replacement — a churned
  price id and orphaned references, silently. With `null` now a real value, a
  strict comparison against `undefined` (a price object built without the field)
  reads as a change on every sync. Amounts go through the new exported
  `sameAmount()`, which treats `null` and `undefined` as the same absence and
  keeps both distinct from `0`.

  Same class of fix as the key-order comparison in 0.5.0, on a scalar.

### Changed

- **`FeatureGrant.overageLimit` now means something**, in the package that owns
  the contract. It was "soft cap before block" in a comment and nothing in code.
  It is a **ceiling** on billable consumption past `includedQuantity`, honoured
  by `@particle-academy/fancy-features` 0.5.0. This package's job is unchanged:
  it populates the field from the pivot. *No consumer action.*

## 0.5.0 - 2026-08-18

### Fixed

- **Key order was treated as a pricing change, archiving live prices for
  nothing.** `transform_quantity` and `custom_unit_amount` were compared as JSON
  strings. Both are objects, and the two sides come from different places -
  Stripe returns its own key order, this library builds its own - so identical
  pricing compared unequal. Prices are immutable, so "changed" means archive the
  old one and create a replacement: a churned price id, anything referencing the
  old one orphaned, and no indication it happened.

  Both are now compared without regard to key order. `tiers` deliberately stays
  order-sensitive, because it is an array and its order is part of the meaning.

## 0.4.0 — 2026-08-18

### Fixed

- **Prices were synced without Stripe's native `lookup_key`, so they could not
  be looked up by it.** The key was written into `metadata` only, and metadata
  is not a substitute: `prices.list({ lookup_keys: [...] })` reads the real
  field and nothing else — which is the entire reason a lookup key exists. Every
  price this library synced was unfindable by the key it was given.

  `transfer_lookup_key` is now sent with it. Stripe prices are immutable, so a
  changed amount archives the old price and creates a replacement; without the
  transfer, that create fails with *"lookup key already exists"* the first time
  anyone reprices something that has a key.

  Both are sent only when a key is set — passing null would clear a key already
  on the Stripe price.

  The PHP twin has had both, with a comment explaining exactly this. This is the
  Node side catching up.

  **What to do:** prices synced before this release carry the key in metadata
  only. Re-syncing them attaches the real field.

## [0.3.2] - 2026-08-12

### Fixed

- **`stripe` is now an OPTIONAL peer dependency.** It was declared
  `optional: false` while every reference to it in source is `import type` — the
  SDK is injected by the host and never bundled, which this package's own
  docblock already described as "optional-but-expected".

  That mismatch broke consumers' clean installs. npm auto-installs non-optional
  peers, and `npm ci` REFUSES a tree whose lockfile lacks one, so an app that
  never touches Stripe from JavaScript failed with
  `Missing: stripe@22.5.0 from lock file`.

  **What to do:** nothing, unless you were relying on this package to pull the
  Stripe SDK in for you. If you use the Stripe-backed paths — `syncCatalog`,
  `createCheckoutSession` — you were already passing a configured `Stripe`
  instance, and you install `stripe` yourself as you always did.

  A test now fails if any peer this package does not runtime-import is marked
  required.

## 0.3.1 — 2026-08-09

### Fixed

- **The Live Contract parity test never ran in CI.** It compares this package's
  contract against `LaravelCatalog\LiveContract`, reading the PHP source — from a
  hard-coded `../../laravel-catalog/`, which resolves only inside the `.agi`
  envelope. In CI the repo is not checked out, the read failed, and every
  assertion hit `if (php === null) return;` and passed having compared nothing.

  Now: CI checks out `laravel-catalog`, the path comes from `CATALOG_PHP_SRC`
  (sibling path as fallback), and a missing twin **throws in CI** rather than
  returning early. Locally a skip is still right — in CI it is a hole.

  Verified in three states: correct path passes, a bad path under `CI=1` fails 4
  of 7 cases, and a bad path without `CI` still skips.

## 0.3.0 — 2026-08-07

### Added

- **`catalogLive` — this package's Live Contract.** Pure data declaring which
  broadcast events the catalog emits and which client query keys each one
  invalidates, so a host can wire live updates without hand-maintaining an
  event→key map that drifts from the backend.

  ```ts
  import { catalogLive } from "@particle-academy/fancy-catalog";
  import { toEchoMap, useFancyEchoInvalidation } from "@particle-academy/fancy-query";

  useFancyEchoInvalidation(catalogLive.channel, toEchoMap(catalogLive));
  ```

  `fancy-query` is a **type-only** import here, so this adds no dependency —
  a host that does not want live behaviour pays nothing for the declaration.

  `LaravelCatalog\LiveContract` declares the identical list, and a parity test
  on each side asserts they match. That test is the point: drift between a
  mirror pair is silent, because a renamed event does not throw — the browser
  listens for a name nobody broadcasts and the UI quietly stops updating.

  **What you must do:** nothing. Additive.

## 0.2.0 — 2026-08-07

### Changed

- **BREAKING — Node 18 is no longer supported.** `engines.node` moves from `>=18` to `>=22`.

  **What you must do:** on Node 22 or newer, nothing. Note npm only *warns* on an `engines` mismatch while **pnpm fails the install**, so this surfaces differently depending on your package manager. Node 18 is end-of-life and 20 is maintenance-only.

### Why

These are the kit 0.5 platform floors, applied across every package at once so a consumer never has to resolve a mix. **No API changed, nothing was removed, nothing was renamed** — only what the package requires.

## 0.1.1 — 2026-07-04

- Maintenance only (3 internal commits).

## 0.1.0 — 2026-06-23

### Added

- initial commit — @particle-academy/fancy-catalog (Node/TS mirror of laravel-catalog)
