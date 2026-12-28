/**
 * Turns a row's metadata into what Stripe accepts: a flat map of strings.
 *
 * The app's store stays the source of truth and keeps its nested shape. A nested
 * value goes to Stripe as one JSON string under its top-level key, so it can be
 * read back whole. What cannot fit is refused by name before it is sent, never
 * cut short or left out.
 *
 * `laravel-catalog` (`StripeMetadata`) does the same. Limits:
 * https://docs.stripe.com/api/metadata
 */

const MAX_KEYS = 50;
const MAX_KEY_LENGTH = 40;
const MAX_VALUE_LENGTH = 500;

/** Product or price metadata does not fit Stripe's limits, so it was not sent. */
export class StripeMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StripeMetadataError";
  }
}

/** Characters, not UTF-16 units: an emoji is one. */
const length = (text: string): number => [...text].length;

/** `internal` holds the package's own keys, which win on a clash. */
export function stripeMetadata(
  metadata: Record<string, unknown> | null | undefined,
  internal: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};

  for (const [key, value] of Object.entries({ ...metadata, ...internal })) {
    if (value == null) continue;
    const text: string | undefined = typeof value === "string" ? value : JSON.stringify(value);
    if (text === undefined) continue; // A function or symbol has no JSON form.

    if (length(key) > MAX_KEY_LENGTH) {
      throw new StripeMetadataError(
        `Stripe metadata key "${key}" is ${length(key)} characters; the limit is ${MAX_KEY_LENGTH}.`,
      );
    }
    if (/[[\]]/.test(key)) {
      throw new StripeMetadataError(
        `Stripe metadata key "${key}" contains square brackets, which Stripe does not allow.`,
      );
    }
    if (length(text) > MAX_VALUE_LENGTH) {
      throw new StripeMetadataError(
        `Stripe metadata value "${key}" is ${length(text)} characters as text; the limit is ${MAX_VALUE_LENGTH}.`,
      );
    }
    out[key] = text;
  }

  // Stripe reads an empty value as "no such key", so it takes no room.
  const count = Object.values(out).filter((text) => text !== "").length;
  if (count > MAX_KEYS) {
    const added = Object.values(internal).filter((text) => text !== "").length;
    throw new StripeMetadataError(
      `Stripe metadata holds at most ${MAX_KEYS} keys, and this has ${count}, including the ${added} this package adds.`,
    );
  }

  return out;
}
