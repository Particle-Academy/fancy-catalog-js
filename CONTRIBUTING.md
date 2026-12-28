# Contributing to @particle-academy/fancy-catalog

Notes for anyone, human or agent, working ON this package's code. How to USE the
package is in [AGENTS.md](./AGENTS.md); what it is, is in [README.md](./README.md).
`CLAUDE.md` is a symlink to this file, so Claude Code reads these notes when it
works in this repo.

The Node twin of `particle-academy/laravel-catalog`: a Stripe catalog —
products, prices, plans, checkout — framework-free.

This file describes **this repository's code**. Process rules — publishing,
versioning, backports, the support lifecycle — live in the envelope's
`RULES.md` and are deliberately not repeated here, because a copy in a repo
freezes at whatever the rule was when the branch was cut.

## The one concept to hold

**A plan is a Product with a recurring Price. There is no Plan model.** Every
product needs at least one price before it can sync.

Stores are injected (`InMemoryProductStore` and friends ship for tests); the
package owns no persistence.

## Prices are immutable, and that shapes everything

Stripe will not let you edit a price's amount. So a pricing change means:
archive the existing price (`active: false`) and create a replacement. That is
why `pricingChanged()` matters more than it looks — a false positive there
**churns a live price id** and orphans whatever referenced it, silently.

Traps that have already cost something:

- **Key order is not a pricing change.** `transform_quantity` is an object, and the
  two sides come from different places — Stripe returns its own key order, we build
  ours. Compare it with `sameShape`, never as a JSON string.

- **Stripe does not return a price as it was sent.** Tiers come back only
  with `expand`, with every amount written twice and `up_to: null` for `inf`;
  `custom_unit_amount` comes back without `enabled`. Compare them with
  `comparableTiers` and `comparableCustomAmount`. The order of the tiers **is**
  meaningful and stays compared.

- **`lookup_key` must be sent natively, not just in metadata.**
  `prices.list({ lookup_keys: [...] })` reads only the real field — which is the
  entire reason a lookup key exists. Send `transfer_lookup_key` with it, or the
  first reprice of anything with a key fails with *"lookup key already exists"*.
  Send both on the plain update too, or changing only the key never reaches Stripe.
  Send neither when there is no key: passing null clears a key already on Stripe.

- **`unitAmount` is `number | null`, and null is not zero.** A tiered or
  custom-amount price has no unit amount — Stripe sets none, the tiers carry the
  money. It must be OMITTED from the payload rather than sent as null (an API
  error alongside `tiers`) or as 0 (a free price). Compare amounts with
  `sameAmount`, never `!==`: null vs undefined is not a price change, and a
  false change archives a live price.

- **Only `resource_missing` from `prices.retrieve` means a price is gone.** Every
  other Stripe error is thrown. Creating a price after any other error leaves two on
  sale. `stripe-sync-errors.test.ts` has the same cases as the tests in
  `laravel-catalog` and `fancy-catalog-py`.

- **Every create sends an idempotency key, and the key covers everything sent.**
  `stripeIdempotencyKey` hashes the row's id, all the parameters and the Stripe id being
  replaced. Leave one out and Stripe refuses the key, or returns the archived price when
  an amount changes and changes back. No time or randomness: a retry must give the same key.
  Change it together with `laravel-catalog` and `fancy-catalog-py`: `tests/fixtures/stripe-idempotency-keys.json` is the same file in all three.

## Recording a sync

- **A row edited while the sync ran is not stamped.** `rowContents` compares what
  the store held before and after, because an app need not maintain `updatedAt`.
- **`save()` writes a whole row,** so `saveExternalId` puts the Stripe id on the
  edited row rather than saving the old one over it. Test with stores that return
  copies as well as the in-memory ones, which share references and hide this.
- **`stripeMetadata` and `src/StripeMetadata.php` in `laravel-catalog` give the
  same strings,** and so does `stripe_metadata.py` in `fancy-catalog-py`. Change
  them together. `tests/fixtures/stripe-metadata-strings.json` is the same file
  in all three.

## Features

`fancy-features` owns the `FeatureSource` contract; this package mirrors it and
re-exports from `./features`. The contract changes there first.

`overageLimit` is a **ceiling** on billable consumption past
`includedQuantity`, honoured by `fancy-features` 0.5.0+. This package only
populates it from the pivot; the semantics live over there.

## Parity

The PHP twin is the reference for behaviour; where they disagree, that is a
finding, not a choice — and both have been wrong together at least once. Money
arithmetic belongs in `fancy-conformance` as a fixture row, not in prose:
integer minor units throughout, never floats. `src/money.ts` runs the
`shared/money-minor-units` rows in `tests/money.test.ts`; its refusals are tested
there too, because a table of return values cannot express them. The suite
version is pinned by `PINNED_SUITE_VERSION`: move it with the devDependency.

## Testing

`npm test` (vitest). **No network, ever** — Stripe is driven through
`tests/stripe-stub.ts`. Note the stub's price field is `externalId`; a test that
sets something else silently takes the create-from-scratch branch and proves
nothing.
