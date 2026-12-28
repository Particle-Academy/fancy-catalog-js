/**
 * Money in integer minor units, with no float anywhere in the path.
 *
 * A price's `unitAmount` is a whole number of the currency's smallest unit:
 * 1999 for $19.99, 1000 for JPY 1000, 1005 for KWD 1.005. `Math.trunc(19.99 * 100)`
 * is 1998, and rounding only moves the error (`8.615 * 1000` is 8614.999...). So
 * the conversion works on the digits.
 *
 * Pinned by the shared `shared/money-minor-units` conformance suite, which the
 * PHP and Python versions of this package also run.
 */

/**
 * Currencies whose amounts Stripe takes as they are. Stripe also lists UGX as
 * zero-decimal, but takes its amounts with two decimals: see below.
 */
export const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA",
  "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF",
]);

/**
 * Currencies that have no fractions, but whose amounts Stripe takes with two
 * decimals that are always 00: 5 UGX is 500.
 * https://docs.stripe.com/currencies#special-cases
 */
export const WHOLE_UNIT_CURRENCIES: ReadonlySet<string> = new Set(["ISK", "UGX"]);

/**
 * Currencies with three minor digits. Stripe also wants these amounts to be a
 * multiple of 10. That is an API rule, not arithmetic, so it is not enforced here.
 */
export const THREE_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

/**
 * An amount carries more precision than its currency has. Refused rather than
 * rounded: only the caller knows whether the extra digit is a rounding question
 * or a typo.
 */
export class MoneyPrecisionError extends Error {
  override name = "MoneyPrecisionError";
}

/** How many minor digits Stripe's amounts in a currency have: 0, 2 or 3. */
export function currencyExponent(currency: string): number {
  const code = currency.trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  return THREE_DECIMAL_CURRENCIES.has(code) ? 3 : 2;
}

/**
 * An amount in a named currency to whole minor units: `"5"` UGX is 500.
 *
 * Unlike `toMinorUnits`, it knows the currency, so it also refuses a fraction of
 * one that has two decimals on Stripe but no fractions (ISK, UGX).
 *
 * @throws MoneyPrecisionError when the currency cannot have the amount's fraction
 * @throws RangeError when it is not a plain decimal, or the result is past `Number.MAX_SAFE_INTEGER`
 * @throws TypeError for anything but a string
 */
export function toMinorUnitsFor(amount: string, currency: string): number {
  const code = currency.trim().toUpperCase();
  const exponent = currencyExponent(code);

  if (exponent === 0 || WHOLE_UNIT_CURRENCIES.has(code)) {
    try {
      toMinorUnits(amount, 0);
    } catch (error) {
      if (!(error instanceof MoneyPrecisionError)) throw error;
      throw new MoneyPrecisionError(`${code} cannot have a fraction. Round it deliberately before converting.`);
    }
  }
  return toMinorUnits(amount, exponent);
}

/**
 * A plain decimal string to whole minor units, exactly. "19.99" is 1999.
 *
 * A number is refused, even a whole one: 19.99 has already been rounded by the
 * time it gets here, and code that passes 20 today passes 19.99 tomorrow.
 *
 * @throws MoneyPrecisionError when the amount has more digits than the currency
 * @throws RangeError when it is not a plain decimal, or the result is past `Number.MAX_SAFE_INTEGER`
 * @throws TypeError for anything but a string
 */
export function toMinorUnits(amount: string, exponent = 2): number {
  if (typeof amount !== "string") {
    throw new TypeError(
      `An amount must be a decimal string, ${typeof amount} given. A number has already lost the digits this needs.`,
    );
  }
  assertExponent(exponent);

  const match = /^([+-]?)(?=[.]?[0-9])([0-9]*)(?:[.]([0-9]*))?$/.exec(amount.trim());
  if (!match) throw new RangeError("The amount is not a plain decimal number.");

  const fraction = match[3] ?? "";
  // Counted by hand: a trailing-zeros regex backtracks on a long run of zeros.
  let used = fraction.length;
  while (used > 0 && fraction[used - 1] === "0") used--;
  if (used > exponent) {
    throw new MoneyPrecisionError(
      `The amount has more than ${exponent} decimal places. Round it deliberately before converting.`,
    );
  }

  const minor = Number(match[2] + fraction.slice(0, used).padEnd(exponent, "0"));
  if (!Number.isSafeInteger(minor)) throw new RangeError("The amount is too large to hold exactly as a number.");
  return match[1] === "-" && minor !== 0 ? -minor : minor;
}

/**
 * Whole minor units back to a plain decimal string. 7 is "0.07".
 *
 * No symbol, no separators, no locale: this is the machine form.
 */
export function formatMinorUnits(minor: number, exponent = 2): string {
  assertWhole(minor, "Minor units");
  assertExponent(exponent);
  if (exponent === 0) return String(minor);

  const digits = String(Math.abs(minor)).padStart(exponent + 1, "0");
  return `${minor < 0 ? "-" : ""}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/**
 * Unit amount times quantity, exactly.
 *
 * @throws RangeError where the product would silently lose digits
 */
export function lineTotal(unitAmount: number, quantity: number): number {
  assertWhole(unitAmount, "A unit amount");
  assertWhole(quantity, "A quantity");
  const total = unitAmount * quantity;
  if (!Number.isSafeInteger(total)) throw new RangeError("The line total is too large to hold exactly as a number.");
  return total === 0 ? 0 : total; // never -0
}

function assertWhole(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new TypeError(`${what} must be a whole number that a number holds exactly.`);
}

function assertExponent(exponent: number): void {
  if (!Number.isSafeInteger(exponent) || exponent < 0) {
    throw new RangeError(`A minor-unit exponent is a whole number of 0 or more; got ${exponent}.`);
  }
}
