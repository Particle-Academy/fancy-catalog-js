/** Change it whenever the key is made in another way. */
const VERSION = "catalog-v1";

/**
 * The idempotency key of a Stripe create. When Stripe did the create but its answer
 * was lost, the next sync sends the same key and gets that object back instead of
 * making a second one. https://docs.stripe.com/api/idempotent_requests
 *
 * Everything the create sends is in the key, because Stripe refuses a used key with
 * other parameters. So is the Stripe id being replaced: without it, an amount changed
 * and changed back would get the archived first price.
 *
 * Null for a row without an id. Two such rows can look the same, and with one key
 * Stripe would give both the same object.
 *
 * `laravel-catalog` (`StripeIdempotencyKey`) and `fancy-catalog-py`
 * (`stripe_idempotency_key`) give the same key for the same parameters.
 */
export async function stripeIdempotencyKey(
  kind: "product" | "price",
  id: string,
  params: object,
  replaces?: string | null,
): Promise<string | null> {
  if (id == null || id === "") return null;

  const pairs = pairsOf(params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const text = JSON.stringify([VERSION, kind, String(id), replaces ?? "", pairs]);
  // Web Crypto, not `node:crypto`, so the build stays platform-neutral.
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `${VERSION}-${Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The parameters as names and texts, the way the Stripe SDK sends them:
 * `["recurring[interval]", "month"]`. A number and the same number as text are one
 * value to Stripe, and a row read back from a database may hold either.
 */
function pairsOf(params: object, parent = ""): [string, string][] {
  return Object.entries(params).flatMap(([key, value]): [string, string][] => {
    const name = parent ? `${parent}[${key}]` : key;
    if (value === undefined) return [];
    if (typeof value === "object" && value !== null) return pairsOf(value, name);
    return [[name, String(value ?? "")]];
  });
}
